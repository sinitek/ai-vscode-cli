import type { CliName } from "./cli/types";
import { getMappedThreadId } from "./interactive/metaStore";
import {
  findSupersedingSessionId,
  isLocalSessionId,
  mergeSessionMessages,
  mergeSessionRecords,
} from "./interactive/sessionHistoryRepair";
import type { SessionMessageRepository } from "./sessionMessageRepository";
import type { SessionRecord, SessionStore } from "./sessionStore";
import type { ChatMessage } from "./webview/types";

export type SessionMigrationOptions = {
  notifyPanel?: boolean;
  source?: "activation" | "workspace-switch" | "resume" | "history-repair" | "session-adoption";
};

/** Owns the shared lookup and migration transaction for one lifecycle instance. */
export function createSessionMigrationService(deps: {
  sessionStore: () => SessionStore;
  readSessionMetaStore: () => ReturnType<typeof import("./interactive/metaStore").readSessionMeta>;
  loadMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  saveMessages: (cli: CliName, sessionId: string, messages: ChatMessage[]) => void;
  messageRepository: Pick<SessionMessageRepository, "inheritPruning">;
  getCurrentSessionId: (cli: CliName) => string | null;
  setCurrentSession: (cli: CliName, sessionId: string | null, options?: { syncConversationTab?: boolean }) => void;
  replaceTabSessionReferences: (cli: CliName, from: string, to: string) => string[];
  replaceRuntimeSessionReferences: (cli: CliName, from: string, to: string) => void;
  deleteArtifacts: (cli: CliName, sessionId: string) => void;
  persistSessionStore: (store: SessionStore) => void;
  postPanelState: () => void | Promise<void>;
  logEssential: (event: string, payload?: unknown) => void | Promise<void>;
}) {
  const findSupersedingLocalSessionTarget = (cli: CliName, sessionId: string): string | null => {
    if (!isLocalSessionId(sessionId)) return null;
    const mappedId = getMappedThreadId(deps.readSessionMetaStore(), cli, sessionId);
    if (mappedId && mappedId !== sessionId) return mappedId;
    const sessions = deps.sessionStore()[cli].sessions;
    const localRecord = sessions.find((session) => session.id === sessionId) ?? null;
    if (!localRecord) return null;
    return findSupersedingSessionId(localRecord, sessions, {
      getMessages: (candidateSessionId) => deps.loadMessages(cli, candidateSessionId),
    });
  };

  const migrateLocalSessionToTargetSession = (
    cli: CliName,
    localSessionId: string,
    targetSessionId: string,
    options: SessionMigrationOptions = {},
  ): void => {
    if (!localSessionId || !targetSessionId || localSessionId === targetSessionId) return;
    const store = deps.sessionStore();
    const sessions = store[cli].sessions;
    const localRecord = sessions.find((session) => session.id === localSessionId) ?? null;
    const targetRecord = sessions.find((session) => session.id === targetSessionId) ?? null;
    if (!localRecord && !targetRecord) return;

    const localMessages = deps.loadMessages(cli, localSessionId);
    const targetMessages = deps.loadMessages(cli, targetSessionId);
    const mergedMessages = mergeSessionMessages(targetMessages, localMessages);
    deps.messageRepository.inheritPruning(mergedMessages, targetMessages, localMessages);
    deps.saveMessages(cli, targetSessionId, mergedMessages);

    const targetIndex = sessions.findIndex((session) => session.id === targetSessionId);
    if (localRecord && targetIndex >= 0 && targetRecord) {
      sessions[targetIndex] = mergeSessionRecords(targetRecord, localRecord) as SessionRecord;
    } else if (localRecord && targetIndex < 0) {
      sessions.push({ ...localRecord, id: targetSessionId });
    }
    const removableLocalIndex = sessions.findIndex((session) => session.id === localSessionId);
    if (removableLocalIndex >= 0) sessions.splice(removableLocalIndex, 1);

    if (deps.getCurrentSessionId(cli) === localSessionId) {
      deps.setCurrentSession(cli, targetSessionId, { syncConversationTab: false });
    }
    const updatedTabIds = deps.replaceTabSessionReferences(cli, localSessionId, targetSessionId);
    deps.replaceRuntimeSessionReferences(cli, localSessionId, targetSessionId);
    deps.deleteArtifacts(cli, localSessionId);
    deps.persistSessionStore(store);
    if (options.notifyPanel !== false) void deps.postPanelState();
    void Promise.resolve(deps.logEssential("session-local-promoted", {
      cli,
      localSessionId,
      targetSessionId,
      source: options.source ?? "session-adoption",
      updatedTabIds,
      mergedMessageCount: mergedMessages.length,
    })).catch(() => undefined);
  };

  const repairSupersededLocalSession = (
    cli: CliName,
    sessionId: string,
    options: SessionMigrationOptions = {},
  ): string => {
    const targetSessionId = findSupersedingLocalSessionTarget(cli, sessionId);
    if (!targetSessionId || targetSessionId === sessionId) return sessionId;
    migrateLocalSessionToTargetSession(cli, sessionId, targetSessionId, {
      ...options,
      source: options.source ?? "history-repair",
    });
    return targetSessionId;
  };

  const repairSupersededLocalSessions = (cliList: readonly CliName[], options: SessionMigrationOptions = {}): void => {
    cliList.forEach((cli) => {
      const localSessionIds = deps.sessionStore()[cli].sessions
        .map((session) => session.id)
        .filter((sessionId) => isLocalSessionId(sessionId));
      localSessionIds.forEach((sessionId) => repairSupersededLocalSession(cli, sessionId, options));
    });
  };

  return {
    findSupersedingLocalSessionTarget,
    migrateLocalSessionToTargetSession,
    repairSupersededLocalSession,
    repairSupersededLocalSessions,
  };
}
