import { CLI_LIST, createCliRecord } from "./cli/types";
import {
  deleteSessionFile,
  isSessionStoreEmpty,
  readSessionFileResult,
  validateSessionStore,
  writeSessionFile,
  type SessionFileReadResult,
  type SessionRecord,
  type SessionStore,
} from "./sessionStore";

export type SessionStoreRetentionSnapshot =
  | { status: "ready"; sourceStore: SessionStore | undefined }
  | {
    status: "skip";
    diskStatus: SessionFileReadResult["status"];
    reason: "session index cannot be confirmed" | "global state session index is invalid" | "disk and global state session indexes diverge";
  };

export type SessionStoreRetentionCommit = {
  fileCommitted: boolean;
  globalStateCommitted: boolean;
};

function mergeDivergentSessionStores(diskStore: SessionStore, globalStore: SessionStore): SessionStore {
  const merged = createCliRecord(() => ({ currentId: null as string | null, sessions: [] as SessionRecord[] }));
  for (const cli of CLI_LIST) {
    const byId = new Map<string, SessionRecord>();
    for (const record of [...(globalStore[cli]?.sessions ?? []), ...(diskStore[cli]?.sessions ?? [])]) {
      const existing = byId.get(record.id);
      if (!existing || (record.lastUsedAt ?? record.createdAt) >= (existing.lastUsedAt ?? existing.createdAt)) {
        byId.set(record.id, record);
      }
    }
    merged[cli] = {
      currentId: diskStore[cli]?.currentId ?? globalStore[cli]?.currentId ?? null,
      sessions: Array.from(byId.values()),
    };
  }
  return merged;
}

export function createSessionStoreGateway(deps: {
  workspaceKeyFallback: string;
  legacySessionFile: string;
  sessionDir: string;
  sessionStoreKey: string;
  globalStateGet: <T>(key: string) => T | undefined;
  globalStateUpdate: (key: string, value: unknown) => Thenable<void>;
  getSessionStoreKey: (workspaceKey?: string) => string;
  normalizeSessionStore: (sourceStore: SessionStore | undefined) => SessionStore;
  persistSessionStore: (store: SessionStore) => void;
  logInfo: (event: string, payload?: unknown) => void;
  logError: (event: string, payload?: unknown) => void;
}) {
  const sessionPathOptions = () => ({
    workspaceKeyFallback: deps.workspaceKeyFallback,
    legacySessionFile: deps.legacySessionFile,
    sessionDir: deps.sessionDir,
    logError: (event: string, payload: Record<string, unknown>) => deps.logError(event, payload),
  });

  const load = (workspaceKey: string): SessionStore => {
    const disk = readSessionFileResult(workspaceKey, sessionPathOptions());
    const globalStore = deps.globalStateGet<SessionStore>(deps.getSessionStoreKey(workspaceKey));
    const hasValidGlobalStore = validateSessionStore(globalStore);
    if (disk.status !== "valid" && disk.status !== "missing") {
      if (hasValidGlobalStore) {
        deps.logInfo("session-store-recovered-from-global-state", {
          workspace: workspaceKey,
          diskStatus: disk.status,
        });
        return deps.normalizeSessionStore(globalStore);
      }
      deps.logError("session-store-recovery-unavailable", {
        workspace: workspaceKey,
        diskStatus: disk.status,
        globalStateValid: false,
      });
      return deps.normalizeSessionStore(undefined);
    }
    if (disk.status === "missing" && globalStore !== undefined && !hasValidGlobalStore) {
      deps.logError("session-store-recovery-unavailable", {
        workspace: workspaceKey,
        diskStatus: disk.status,
        globalStateValid: false,
      });
      return deps.normalizeSessionStore(undefined);
    }
    if (disk.status === "valid" && hasValidGlobalStore && JSON.stringify(disk.store) !== JSON.stringify(globalStore)) {
      deps.logInfo("session-store-divergent-snapshots-merged", { workspace: workspaceKey });
      return deps.normalizeSessionStore(mergeDivergentSessionStores(disk.store, globalStore));
    }
    const stored = disk.status === "valid"
      ? disk.store
      : hasValidGlobalStore ? globalStore : undefined;
    const normalized = deps.normalizeSessionStore(stored);
    deps.persistSessionStore(normalized);
    return normalized;
  };

  const readRetentionSnapshot = (workspaceKey: string): SessionStoreRetentionSnapshot => {
    const disk = readSessionFileResult(workspaceKey, sessionPathOptions());
    if (disk.status !== "valid" && disk.status !== "missing") {
      return { status: "skip", diskStatus: disk.status, reason: "session index cannot be confirmed" };
    }
    const globalStore = deps.globalStateGet<SessionStore>(deps.getSessionStoreKey(workspaceKey));
    if (disk.status === "missing" && globalStore !== undefined && !validateSessionStore(globalStore)) {
      return { status: "skip", diskStatus: disk.status, reason: "global state session index is invalid" };
    }
    if (disk.status === "valid" && validateSessionStore(globalStore)
      && JSON.stringify(disk.store) !== JSON.stringify(globalStore)) {
      return { status: "skip", diskStatus: disk.status, reason: "disk and global state session indexes diverge" };
    }
    return {
      status: "ready",
      sourceStore: disk.status === "valid" ? disk.store : globalStore as SessionStore | undefined,
    };
  };

  const commitRetention = async (workspaceKey: string, store: SessionStore): Promise<SessionStoreRetentionCommit> => {
    const empty = isSessionStoreEmpty(store, CLI_LIST);
    const fileCommitted = empty
      ? deleteSessionFile(workspaceKey, sessionPathOptions())
      : writeSessionFile(store, workspaceKey, sessionPathOptions());
    let globalStateCommitted = false;
    try {
      await deps.globalStateUpdate(deps.getSessionStoreKey(workspaceKey), empty ? undefined : store);
      globalStateCommitted = true;
    } catch (error) {
      deps.logError("session-store-global-state-write-error", {
        workspace: workspaceKey,
        error: String(error),
      });
    }
    return { fileCommitted, globalStateCommitted };
  };

  return { load, readRetentionSnapshot, commitRetention };
}

export type SessionStoreGateway = ReturnType<typeof createSessionStoreGateway>;
