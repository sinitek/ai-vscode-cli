import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createCliRecord } from "../../cli/types";
import { createSessionStoreGateway } from "../../sessionStoreGateway";
import { getSessionFilePath, type SessionRecord, type SessionStore } from "../../sessionStore";

type GatewayDeps = Parameters<typeof createSessionStoreGateway>[0];

function createEmptyStore(): SessionStore {
  return createCliRecord(() => ({ currentId: null, sessions: [] }));
}

function createRecord(
  id: string,
  label: string,
  createdAt: number,
  lastUsedAt: number | null = createdAt,
): SessionRecord {
  return {
    id,
    label,
    createdAt,
    ...(lastUsedAt === null ? {} : { lastUsedAt }),
  } as SessionRecord;
}

function createGatewayHarness(options: { failGlobalStateUpdates?: boolean; sessionDirIsFile?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "session-store-gateway-"));
  const workspace = "workspace-a";
  const workspaceKeyFallback = "default-workspace";
  const legacySessionFile = path.join(root, "legacy-sessions.json");
  const sessionDir = path.join(root, "sessions");
  if (options.sessionDirIsFile) {
    fs.writeFileSync(sessionDir, "blocked", "utf8");
  }
  const globalState = new Map<string, unknown>();
  const persistedStores: SessionStore[] = [];
  const logs: Array<{ level: "info" | "error"; event: string; payload?: unknown }> = [];
  const getSessionStoreKey = (key = workspace): string => `session-store:${key}`;
  const deps: GatewayDeps = {
    workspaceKeyFallback,
    legacySessionFile,
    sessionDir,
    sessionStoreKey: "session-store",
    globalStateGet: <T>(key: string): T | undefined => globalState.get(key) as T | undefined,
    globalStateUpdate: async (key, value) => {
      if (options.failGlobalStateUpdates) {
        throw new Error("mock global state update failure");
      }
      if (value === undefined) {
        globalState.delete(key);
      } else {
        globalState.set(key, value);
      }
    },
    getSessionStoreKey,
    normalizeSessionStore: (sourceStore) => sourceStore ?? createEmptyStore(),
    persistSessionStore: (store) => {
      persistedStores.push(store);
    },
    logInfo: (event, payload) => {
      logs.push({ level: "info", event, payload });
    },
    logError: (event, payload) => {
      logs.push({ level: "error", event, payload });
    },
  };
  const indexPath = (workspaceKey = workspace): string => getSessionFilePath(workspaceKey, {
    workspaceKeyFallback,
    legacySessionFile,
    sessionDir,
  });
  const writeDisk = (value: unknown, workspaceKey = workspace): void => {
    const filePath = indexPath(workspaceKey);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, typeof value === "string" ? value : JSON.stringify(value), "utf8");
  };
  return {
    gateway: createSessionStoreGateway(deps),
    workspace,
    globalState,
    persistedStores,
    logs,
    getSessionStoreKey,
    indexPath,
    writeDisk,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test("load recovers a valid global snapshot when the disk index is corrupt", () => {
  const harness = createGatewayHarness();
  try {
    const globalStore = createEmptyStore();
    globalStore.codex.currentId = "global-session";
    globalStore.codex.sessions.push(createRecord("global-session", "Global", 10));
    harness.globalState.set(harness.getSessionStoreKey(), globalStore);
    harness.writeDisk("{broken");

    const restored = harness.gateway.load(harness.workspace);

    assert.equal(restored.codex.currentId, "global-session");
    assert.deepEqual(restored.codex.sessions.map((session) => session.id), ["global-session"]);
    assert.equal(harness.persistedStores.length, 0);
    assert.ok(harness.logs.some((entry) => entry.event === "session-store-recovered-from-global-state"));
  } finally {
    harness.cleanup();
  }
});

test("load returns a normalized empty store when damaged indexes cannot be recovered", () => {
  const harness = createGatewayHarness();
  try {
    harness.writeDisk("{broken");

    const restored = harness.gateway.load(harness.workspace);

    assert.deepEqual(restored, createEmptyStore());
    assert.equal(harness.persistedStores.length, 0);
    assert.ok(harness.logs.some((entry) => entry.event === "session-store-recovery-unavailable"));
  } finally {
    harness.cleanup();
  }
});

test("load merges divergent snapshots by lastUsedAt or createdAt and keeps disk currentId priority", () => {
  const harness = createGatewayHarness();
  try {
    const diskStore = createEmptyStore();
    diskStore.codex.currentId = "disk-current";
    diskStore.codex.sessions.push(
      createRecord("shared", "Disk older", 10, 10),
      createRecord("disk-only", "Disk only", 20),
    );
    const globalStore = createEmptyStore();
    globalStore.codex.currentId = "global-current";
    globalStore.codex.sessions.push(
      createRecord("shared", "Global createdAt wins", 50, null),
      createRecord("global-only", "Global only", 30),
    );
    harness.writeDisk(diskStore);
    harness.globalState.set(harness.getSessionStoreKey(), globalStore);

    const merged = harness.gateway.load(harness.workspace);

    assert.equal(merged.codex.currentId, "disk-current");
    assert.equal(merged.codex.sessions.find((session) => session.id === "shared")?.label, "Global createdAt wins");
    assert.deepEqual(merged.codex.sessions.map((session) => session.id).sort(), ["disk-only", "global-only", "shared"]);
    assert.equal(harness.persistedStores.length, 0);
    assert.ok(harness.logs.some((entry) => entry.event === "session-store-divergent-snapshots-merged"));
  } finally {
    harness.cleanup();
  }
});

test("retention snapshots reject damaged, invalid-global, and divergent indexes", () => {
  const harness = createGatewayHarness();
  try {
    harness.writeDisk("{broken", "corrupt");
    assert.deepEqual(harness.gateway.readRetentionSnapshot("corrupt"), {
      status: "skip",
      diskStatus: "corrupt",
      reason: "session index cannot be confirmed",
    });

    harness.globalState.set(harness.getSessionStoreKey("invalid-global"), { invalid: true });
    assert.deepEqual(harness.gateway.readRetentionSnapshot("invalid-global"), {
      status: "skip",
      diskStatus: "missing",
      reason: "global state session index is invalid",
    });

    const diskStore = createEmptyStore();
    diskStore.codex.sessions.push(createRecord("disk", "Disk", 10));
    const globalStore = createEmptyStore();
    globalStore.codex.sessions.push(createRecord("global", "Global", 20));
    harness.writeDisk(diskStore, "divergent");
    harness.globalState.set(harness.getSessionStoreKey("divergent"), globalStore);
    assert.deepEqual(harness.gateway.readRetentionSnapshot("divergent"), {
      status: "skip",
      diskStatus: "valid",
      reason: "disk and global state session indexes diverge",
    });
  } finally {
    harness.cleanup();
  }
});

test("retention snapshots expose a trusted source without merging it", () => {
  const harness = createGatewayHarness();
  try {
    const diskStore = createEmptyStore();
    diskStore.codex.sessions.push(createRecord("disk", "Disk", 10));
    harness.writeDisk(diskStore);

    assert.deepEqual(harness.gateway.readRetentionSnapshot(harness.workspace), {
      status: "ready",
      sourceStore: diskStore,
    });
  } finally {
    harness.cleanup();
  }
});

test("commitRetention writes non-empty stores and deletes empty stores from both persistence paths", async () => {
  const harness = createGatewayHarness();
  try {
    const store = createEmptyStore();
    store.codex.currentId = "kept";
    store.codex.sessions.push(createRecord("kept", "Kept", 10));

    assert.deepEqual(await harness.gateway.commitRetention(harness.workspace, store), {
      fileCommitted: true,
      globalStateCommitted: true,
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(harness.indexPath(), "utf8")), store);
    assert.deepEqual(harness.globalState.get(harness.getSessionStoreKey()), store);

    assert.deepEqual(await harness.gateway.commitRetention(harness.workspace, createEmptyStore()), {
      fileCommitted: true,
      globalStateCommitted: true,
    });
    assert.equal(fs.existsSync(harness.indexPath()), false);
    assert.equal(harness.globalState.has(harness.getSessionStoreKey()), false);
  } finally {
    harness.cleanup();
  }
});

test("commitRetention reports partial and total persistence failures", async () => {
  const partial = createGatewayHarness({ failGlobalStateUpdates: true });
  try {
    const store = createEmptyStore();
    store.codex.sessions.push(createRecord("kept", "Kept", 10));
    assert.deepEqual(await partial.gateway.commitRetention(partial.workspace, store), {
      fileCommitted: true,
      globalStateCommitted: false,
    });
    assert.equal(fs.existsSync(partial.indexPath()), true);
    assert.ok(partial.logs.some((entry) => entry.event === "session-store-global-state-write-error"));
  } finally {
    partial.cleanup();
  }

  const total = createGatewayHarness({ failGlobalStateUpdates: true, sessionDirIsFile: true });
  try {
    const store = createEmptyStore();
    store.codex.sessions.push(createRecord("kept", "Kept", 10));
    assert.deepEqual(await total.gateway.commitRetention(total.workspace, store), {
      fileCommitted: false,
      globalStateCommitted: false,
    });
    assert.ok(total.logs.some((entry) => entry.event === "session-file-write-error"));
    assert.ok(total.logs.some((entry) => entry.event === "session-store-global-state-write-error"));
  } finally {
    total.cleanup();
  }
});
