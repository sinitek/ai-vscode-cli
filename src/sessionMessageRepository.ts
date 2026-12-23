import type { CliName } from "./cli/types";
import { buildErrorDetail } from "./errorDisplay";
import { collapseGrokConsecutiveThinkingMessages } from "./interactive/grokThinkingBubbles";
import { mergeSessionMessages } from "./interactive/sessionHistoryRepair";
import { getSessionKey, readMessageFile, readMessageFileResult, sanitizeMessages, writeMessageFile } from "./sessionStore";
import type { ChatMessage } from "./webview/types";

export type SessionMessageRepository = ReturnType<typeof createSessionMessageRepository>;

/** One lifecycle's message state; workspace identity is always resolved at operation time. */
export function createSessionMessageRepository(deps: {
  activeWorkspaceKey: () => string;
  workspaceKeyFallback: string;
  legacyMessageDir: string;
  messageDirRoot: string;
  sessionMessageCache: Map<string, ChatMessage[]>;
  sessionMessageLoadErrors: Map<string, string>;
  recoverClaudeMessagesFromTranscript: (sessionId: string, messages: ChatMessage[]) => ChatMessage[] | null;
  updateSessionHealth: (cli: CliName, sessionId: string, messages: ChatMessage[]) => void;
  logInfo: (event: string, payload?: unknown) => void;
  logError: (event: string, payload?: unknown) => void;
}) {
  const retentionPrunedSessions = new Set<string>();
  const retentionPrunedArrays = new WeakSet<ChatMessage[]>();
  const messagePathOptions = () => ({
    workspaceKeyFallback: deps.workspaceKeyFallback,
    legacyMessageDir: deps.legacyMessageDir,
    messageDirRoot: deps.messageDirRoot,
  });
  const messageIoOptions = (workspace = deps.activeWorkspaceKey()) => ({
    activeWorkspaceKey: workspace,
    ...messagePathOptions(),
    logError: deps.logError,
  });

  const loadMessages = (cli: CliName, sessionId: string): ChatMessage[] => {
    const key = getSessionKey(deps.activeWorkspaceKey(), cli, sessionId);
    const cached = deps.sessionMessageCache.get(key);
    if (cached) {
      deps.updateSessionHealth(cli, sessionId, cached);
      return cached;
    }
    const messages = readMessageFile(cli, sessionId, {
      activeWorkspaceKey: deps.activeWorkspaceKey(),
      ...messagePathOptions(),
      buildErrorDetail,
      loadErrors: deps.sessionMessageLoadErrors,
      logError: (event, payload) => deps.logError(event, payload),
      onRetentionPruned: () => retentionPrunedSessions.add(key),
    });
    const pruned = retentionPrunedSessions.has(key);
    const { messages: storedMessages, changed } = restoreMessages(cli, sessionId, messages, !pruned);
    if (changed) {
      writeMessageFile(cli, sessionId, storedMessages, {
        activeWorkspaceKey: deps.activeWorkspaceKey(),
        ...messagePathOptions(),
        logError: (event, payload) => deps.logError(event, payload),
        retentionPruned: retentionPrunedSessions.has(key),
      });
    }
    if (retentionPrunedSessions.has(key)) {
      retentionPrunedArrays.add(storedMessages);
    }
    deps.sessionMessageCache.set(key, storedMessages);
    deps.updateSessionHealth(cli, sessionId, storedMessages);
    return storedMessages;
  };

  const restoreMessages = (cli: CliName, sessionId: string, messages: ChatMessage[], recoverClaude: boolean) => {
    const sanitized = sanitizeMessages(messages, cli);
    const recovered = recoverClaude ? maybeRecoverClaudeSessionMessages(cli, sessionId, sanitized.messages) : null;
    const resolved = recovered ?? sanitized.messages;
    const collapsed = cli === "grok"
      ? collapseGrokConsecutiveThinkingMessages(resolved)
      : { messages: resolved, changed: false };
    return { messages: collapsed.messages, changed: !!recovered || sanitized.changed || collapsed.changed };
  };

  const maybeRecoverClaudeSessionMessages = (
    cli: CliName,
    sessionId: string,
    messages: ChatMessage[]
  ): ChatMessage[] | null => {
    if (cli !== "claude") {
      return null;
    }
    const hasConversationContent = messages.some((message) => message.role === "assistant" || message.role === "trace");
    if (hasConversationContent) {
      return null;
    }
    const hasAnyUserMessage = messages.some((message) =>
      message.role === "user" && typeof message.content === "string" && message.content.trim());
    if (!hasAnyUserMessage) {
      return null;
    }
    try {
      const recovered = deps.recoverClaudeMessagesFromTranscript(sessionId, messages);
      if (recovered) {
        deps.logInfo("claude-session-recovered-from-transcript", {
          sessionId,
          originalSize: messages.length,
          recoveredSize: recovered.length,
        });
      }
      return recovered;
    } catch (error) {
      deps.logError("claude-session-recover-failed", {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  // Read the file even with a live snapshot, so cached state cannot conceal unreadable input.
  const readMigrationHistory = (cli: CliName, sessionId: string, live?: ChatMessage[]) => {
    const options = messageIoOptions();
    const key = getSessionKey(options.activeWorkspaceKey, cli, sessionId);
    const result = readMessageFileResult(cli, sessionId, {
      ...options,
      buildErrorDetail,
      loadErrors: deps.sessionMessageLoadErrors,
    });
    if (result.status === "error") return null;
    if (result.status === "valid" && result.messages.some((message) =>
      !message || typeof message !== "object" || Array.isArray(message) || typeof message.role !== "string")) {
      deps.logError("session-migration-invalid-messages", { cli, sessionId });
      return null;
    }
    const cached = live ?? deps.sessionMessageCache.get(key);
    const diskPruned = result.status === "valid" && result.retentionPruned;
    const cachedPruned = cached !== undefined
      && (retentionPrunedArrays.has(cached) || retentionPrunedSessions.has(key));
    const retentionPruned = diskPruned || cachedPruned;
    const missing = result.status === "missing";
    const diskMessages = result.status === "valid" ? result.messages : [];

    // When only one snapshot records pruning, the other can still contain deleted messages.
    if (!cached || (diskPruned && !cachedPruned)) {
      return { messages: restoreMessages(cli, sessionId, diskMessages, !retentionPruned).messages, retentionPruned, missing };
    }
    if (missing || (cachedPruned && !diskPruned)) {
      return { messages: cached.map((message) => ({ ...message })), retentionPruned, missing };
    }
    const sanitizedDisk = restoreMessages(cli, sessionId, diskMessages, false).messages;
    return { messages: mergeSessionMessages(cached, sanitizedDisk), retentionPruned, missing };
  };

  const persistMigrationHistory = (
    workspace: string, cli: CliName, sessionId: string, messages: ChatMessage[], retentionPruned: boolean,
  ) => {
    const options = messageIoOptions(workspace);
    const key = getSessionKey(workspace, cli, sessionId);
    const sanitized = sanitizeMessages(messages, cli).messages;
    if (!writeMessageFile(cli, sessionId, sanitized, { ...options, atomic: true, retentionPruned })) return null;
    return {
      messages: sanitized,
      publish: () => {
        if (retentionPruned) {
          retentionPrunedSessions.add(key);
          retentionPrunedArrays.add(sanitized);
        }
        deps.sessionMessageCache.set(key, sanitized);
      },
    };
  };

  const saveMessages = (cli: CliName, sessionId: string, messages: ChatMessage[]): void => {
    const key = getSessionKey(deps.activeWorkspaceKey(), cli, sessionId);
    if (retentionPrunedArrays.has(messages)) {
      retentionPrunedSessions.add(key);
    }
    const sanitized = sanitizeMessages(messages, cli);
    if (retentionPrunedSessions.has(key)) {
      retentionPrunedArrays.add(sanitized.messages);
    }
    deps.updateSessionHealth(cli, sessionId, sanitized.messages);
    deps.sessionMessageCache.set(key, sanitized.messages);
    writeMessageFile(cli, sessionId, sanitized.messages, {
      activeWorkspaceKey: deps.activeWorkspaceKey(),
      ...messagePathOptions(),
      logError: (event, payload) => deps.logError(event, payload),
      retentionPruned: retentionPrunedSessions.has(key),
    });
  };

  return {
    loadMessages,
    saveMessages,
    readMigrationHistory,
    persistMigrationHistory,
    // Call only after lifecycle has authorized deletion; failure leaves all memory untouched.
    persistPrunedMessages: (cli: CliName, sessionId: string, messages: ChatMessage[]): boolean => writeMessageFile(cli, sessionId, messages, {
      activeWorkspaceKey: deps.activeWorkspaceKey(),
      ...messagePathOptions(),
      retentionPruned: true,
      logError: (event, payload) => deps.logError(event, payload),
    }),
    markPrunedArray: (messages: ChatMessage[]): void => {
      retentionPrunedArrays.add(messages);
    },
    inheritPruning: (messages: ChatMessage[], ...sources: ChatMessage[][]): void => {
      if (sources.some((source) => retentionPrunedArrays.has(source))) {
        retentionPrunedArrays.add(messages);
      }
    },
    rememberPrunedSession: (cli: CliName, sessionId: string, messages: ChatMessage[]): void => {
      const key = getSessionKey(deps.activeWorkspaceKey(), cli, sessionId);
      retentionPrunedSessions.add(key);
      deps.sessionMessageCache.set(key, messages);
    },
    getLoadError: (cli: CliName, sessionId: string): string | undefined => {
      return deps.sessionMessageLoadErrors.get(getSessionKey(deps.activeWorkspaceKey(), cli, sessionId));
    },
    evictSession: (cli: CliName, sessionId: string, options: { workspaceKey?: string; clearLoadError?: boolean } = {}): void => {
      const key = getSessionKey(options.workspaceKey ?? deps.activeWorkspaceKey(), cli, sessionId);
      deps.sessionMessageCache.delete(key);
      retentionPrunedSessions.delete(key);
      if (options.clearLoadError) {
        deps.sessionMessageLoadErrors.delete(key);
      }
    },
    // Preserve the original clear-all scope: array provenance and load errors survive.
    clearCachedSessions: (): void => {
      deps.sessionMessageCache.clear();
      retentionPrunedSessions.clear();
    },
  };
}
