import * as fs from "fs";
import { CLI_LIST } from "./cli/types";
import type { SessionMetaStore } from "./interactive/metaStore";
import type { SessionMessageRepository } from "./sessionMessageRepository";
import type { SessionStoreGateway } from "./sessionStoreGateway";
import {
  cleanupWorkspaceMessageFiles,
  collectStaleSessionIds,
  collectWorkspaceKeysForSessionCleanup,
  getMessageFile,
  type SessionStore,
} from "./sessionStore";

export function createSessionRetentionService(deps: {
  gateway: SessionStoreGateway;
  workspaceKeyFallback: string;
  legacySessionFile: string;
  legacyMessageDir: string;
  messageDirRoot: string;
  sessionDir: string;
  sessionStoreKey: string;
  historyRetentionDays: number | (() => number);
  globalStateKeys: () => readonly string[];
  readSessionMetaStore: (workspaceKey?: string) => SessionMetaStore;
  writeSessionMetaStore: (meta: SessionMetaStore, workspaceKey?: string) => void;
  getSessionMetaFilePath: (workspaceKey?: string) => string;
  messageRepository: Pick<SessionMessageRepository, "evictSession">;
  normalizeSessionStore: (sourceStore: SessionStore | undefined) => SessionStore;
  logInfo: (event: string, payload?: unknown) => void;
  logError: (event: string, payload?: unknown) => void;
}) {
  const messagePathOptions = () => ({
    workspaceKeyFallback: deps.workspaceKeyFallback,
    legacyMessageDir: deps.legacyMessageDir,
    messageDirRoot: deps.messageDirRoot,
  });

  const deleteSessionMetaStoreFile = (workspaceKey: string): void => {
    try {
      const filePath = deps.getSessionMetaFilePath(workspaceKey);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (error) {
      deps.logError("session-meta-delete-error", {
        workspace: workspaceKey,
        error: String(error),
      });
    }
  };

  const isSessionMetaStoreEmpty = (meta: SessionMetaStore): boolean => {
    return !meta.byCli || Object.keys(meta.byCli).length === 0;
  };

  const pruneStaleSessionMetaMappings = (meta: SessionMetaStore, retainedStore: SessionStore): boolean => {
    let changed = false;
    const retainedIds = {
      codex: new Set(retainedStore.codex.sessions.map((session) => session.id)),
      claude: new Set(retainedStore.claude.sessions.map((session) => session.id)),
    };

    if (meta.byCli?.codex) {
      Object.keys(meta.byCli.codex).forEach((sessionId) => {
        if (!retainedIds.codex.has(sessionId)) {
          delete meta.byCli?.codex?.[sessionId];
          changed = true;
        }
      });
      if (Object.keys(meta.byCli.codex).length === 0) {
        delete meta.byCli.codex;
        changed = true;
      }
    }

    if (meta.byCli?.claude) {
      Object.keys(meta.byCli.claude).forEach((sessionId) => {
        if (!retainedIds.claude.has(sessionId)) {
          delete meta.byCli?.claude?.[sessionId];
          changed = true;
        }
      });
      if (Object.keys(meta.byCli.claude).length === 0) {
        delete meta.byCli.claude;
        changed = true;
      }
    }

    if (meta.byCli && Object.keys(meta.byCli).length === 0) {
      delete meta.byCli;
      changed = true;
    }

    return changed;
  };

  const cleanupStaleSessionArtifacts = (
    sourceStore: SessionStore | undefined,
    retainedStore: SessionStore,
    workspaceKey: string,
  ): void => {
    const staleSessionIds = collectStaleSessionIds(sourceStore, retainedStore, CLI_LIST);

    for (const cli of CLI_LIST) {
      for (const sessionId of staleSessionIds[cli]) {
        deps.messageRepository.evictSession(cli, sessionId, { workspaceKey, clearLoadError: true });
        try {
          const filePath = getMessageFile(cli, sessionId, workspaceKey, messagePathOptions());
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
          }
        } catch (error) {
          deps.logError("session-messages-retention-delete-error", {
            cli,
            sessionId,
            error: String(error),
          });
        }
      }
    }

    const meta = deps.readSessionMetaStore(workspaceKey);
    if (pruneStaleSessionMetaMappings(meta, retainedStore)) {
      if (isSessionMetaStoreEmpty(meta)) {
        deleteSessionMetaStoreFile(workspaceKey);
      } else {
        deps.writeSessionMetaStore(meta, workspaceKey);
      }
    }

    const removedCount = CLI_LIST.reduce((total, cli) => total + staleSessionIds[cli].length, 0);
    if (removedCount > 0) {
      deps.logInfo("session-history-retention-pruned", {
        workspace: workspaceKey,
        retentionDays: typeof deps.historyRetentionDays === "function"
          ? deps.historyRetentionDays()
          : deps.historyRetentionDays,
        removedCount,
        removedByCli: staleSessionIds,
      });
    }
  };

  const cleanupAcrossWorkspaces = async (): Promise<void> => {
    const workspaceKeys = collectWorkspaceKeysForSessionCleanup({
      cliList: CLI_LIST,
      legacySessionFile: deps.legacySessionFile,
      messageDirRoot: deps.messageDirRoot,
      sessionDir: deps.sessionDir,
      sessionStoreKey: deps.sessionStoreKey,
      workspaceKeyFallback: deps.workspaceKeyFallback,
      globalStateKeys: deps.globalStateKeys(),
    });
    for (const workspaceKey of workspaceKeys) {
      const migrationRevision = deps.gateway.getMigrationRevision(workspaceKey);
      const snapshot = deps.gateway.readRetentionSnapshot(workspaceKey);
      if (snapshot.status === "skip") {
        deps.logError("session-retention-workspace-skipped", {
          workspace: workspaceKey,
          diskStatus: snapshot.diskStatus,
          reason: snapshot.reason,
        });
        continue;
      }
      const normalized = deps.normalizeSessionStore(snapshot.sourceStore);
      const commit = await deps.gateway.commitRetention(workspaceKey, normalized);
      // A migration can publish a new target before retention resumes from the backup write.
      const superseded = deps.gateway.getMigrationRevision(workspaceKey) !== migrationRevision;
      if (superseded || (!commit.fileCommitted && !commit.globalStateCommitted)) {
        deps.logError("session-retention-cleanup-skipped", {
          workspace: workspaceKey,
          reason: superseded ? "session index superseded by migration" : "session index persistence failed",
        });
        continue;
      }
      cleanupStaleSessionArtifacts(snapshot.sourceStore, normalized, workspaceKey);
      cleanupWorkspaceMessageFiles(workspaceKey, normalized, {
        cliList: CLI_LIST,
        workspaceKeyFallback: deps.workspaceKeyFallback,
        legacyMessageDir: deps.legacyMessageDir,
        messageDirRoot: deps.messageDirRoot,
        logError: (event, payload) => deps.logError(event, payload),
      });
    }
  };

  return { cleanupAcrossWorkspaces };
}

export type SessionRetentionService = ReturnType<typeof createSessionRetentionService>;
