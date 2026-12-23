import type { CliName } from "./cli/types";
import { getMappedThreadId } from "./interactive/metaStore";
import {
  findSupersedingSessionId,
  isLocalSessionId,
  mergeSessionMessages,
  mergeSessionRecords,
} from "./interactive/sessionHistoryRepair";
import type { SessionMessageRepository } from "./sessionMessageRepository";
import { resolveSessionHealth } from "./sessionHealth";
import type { SessionRecord, SessionStore } from "./sessionStore";
import type { ChatMessage } from "./webview/types";

export type SessionMigrationOptions = {
  notifyPanel?: boolean;
  source?: "activation" | "workspace-switch" | "resume" | "history-repair" | "session-adoption";
  sourceMessages?: ChatMessage[];
};

/** Owns the shared lookup and migration transaction for one lifecycle instance. */
export function createSessionMigrationService(deps: {
  activeWorkspaceKey: () => string;
  sessionStore: () => SessionStore;
  readSessionMetaStore: () => ReturnType<typeof import("./interactive/metaStore").readSessionMeta>;
  getLiveSourceMessages: (cli: CliName, sessionId: string) => ChatMessage[] | undefined;
  messageRepository: Pick<SessionMessageRepository, "readMigrationHistory" | "persistMigrationHistory">;
  commitSessionMigrationIndex: (workspace: string, store: SessionStore) => boolean;
  cleanupCommittedSource: (workspace: string, store: SessionStore, cli: CliName, sourceId: string, targetId: string) => void;
  replaceTabSessionReferences: (cli: CliName, from: string, to: string) => string[];
  replaceRuntimeSessionReferences: (cli: CliName, from: string, to: string) => void;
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
      getMessages: (candidateSessionId) => deps.messageRepository.readMigrationHistory(cli, candidateSessionId)?.messages ?? [],
    });
  };

  const migrateLocalSessionToTargetSession = (
    cli: CliName,
    localSessionId: string,
    targetSessionId: string,
    options: SessionMigrationOptions = {},
  ): boolean => {
    if (!localSessionId || !targetSessionId) return false;
    if (localSessionId === targetSessionId) return true;
    const workspace = deps.activeWorkspaceKey();
    const store = deps.sessionStore();
    const bucket = store[cli];
    const sessions = bucket.sessions;
    const localRecord = sessions.find((session) => session.id === localSessionId) ?? null;
    const targetRecord = sessions.find((session) => session.id === targetSessionId) ?? null;
    const local = deps.messageRepository.readMigrationHistory(
      cli, localSessionId, options.sourceMessages ?? deps.getLiveSourceMessages(cli, localSessionId),
    );
    if (!local) return false;
    const target = deps.messageRepository.readMigrationHistory(cli, targetSessionId);
    if (!target) return false;
    const baseRecord = targetRecord ?? localRecord;
    if (!baseRecord) return local.messages.length === 0;
    if (workspace !== deps.activeWorkspaceKey() || store !== deps.sessionStore()) return false;

    if (local.missing && local.messages.length > 0 && !deps.messageRepository.persistMigrationHistory(
      workspace, cli, localSessionId, local.messages, local.retentionPruned,
    )) return false;
    const mergedMessages = mergeSessionMessages(target.messages, local.messages);
    const persisted = deps.messageRepository.persistMigrationHistory(
      workspace, cli, targetSessionId, mergedMessages, target.retentionPruned || local.retentionPruned,
    );
    if (!persisted) return false;

    const targetIndex = sessions.findIndex((session) => session.id === targetSessionId);
    const currentIsLocal = bucket.currentId === localSessionId;
    const record = targetRecord && localRecord
      ? mergeSessionRecords(targetRecord, localRecord) : baseRecord;
    const nextTarget: SessionRecord = {
      ...record,
      id: targetSessionId,
      lastUsedAt: currentIsLocal ? Date.now() : record.lastUsedAt,
      health: resolveSessionHealth(record.health, persisted.messages),
    };
    const nextSessions = sessions.slice();
    if (targetIndex >= 0) nextSessions[targetIndex] = nextTarget;
    else nextSessions.push(nextTarget);
    const nextBucket = {
      currentId: currentIsLocal ? targetSessionId : bucket.currentId,
      sessions: nextSessions.filter((session) => session.id !== localSessionId),
    };
    const nextStore = { ...store, [cli]: nextBucket };
    if (!deps.commitSessionMigrationIndex(workspace, nextStore)) return false;

    store[cli] = nextBucket;
    persisted.publish();
    const updatedTabIds = deps.replaceTabSessionReferences(cli, localSessionId, targetSessionId);
    deps.replaceRuntimeSessionReferences(cli, localSessionId, targetSessionId);
    deps.cleanupCommittedSource(workspace, nextStore, cli, localSessionId, targetSessionId);
    if (options.notifyPanel !== false) void deps.postPanelState();
    void Promise.resolve(deps.logEssential("session-local-promoted", {
      cli,
      localSessionId,
      targetSessionId,
      source: options.source ?? "session-adoption",
      updatedTabIds,
      mergedMessageCount: mergedMessages.length,
    })).catch(() => undefined);
    return true;
  };

  const repairSupersededLocalSession = (
    cli: CliName,
    sessionId: string,
    options: SessionMigrationOptions = {},
  ): string => {
    const targetSessionId = findSupersedingLocalSessionTarget(cli, sessionId);
    if (!targetSessionId || targetSessionId === sessionId) return sessionId;
    const migrated = migrateLocalSessionToTargetSession(cli, sessionId, targetSessionId, {
      ...options,
      source: options.source ?? "history-repair",
    });
    return migrated ? targetSessionId : sessionId;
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
