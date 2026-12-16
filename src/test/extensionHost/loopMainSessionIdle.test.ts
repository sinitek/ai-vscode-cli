import test = require("node:test");
import assert = require("node:assert/strict");
import type { CliName } from "../../cli/types";
import type { SessionMetaStore } from "../../interactive/metaStore";
import {
  createLoopMainSessionActivityTracker, isLoopMainSessionIdle,
} from "../../extensionHost/loopMainSessionIdle";

type IdleDeps = Parameters<typeof isLoopMainSessionIdle>[3];

function check(overrides: Partial<IdleDeps> = {}, cli: CliName = "dsh", sessionId = "native") {
  return isLoopMainSessionIdle(cli, sessionId, "later", {
    readSessionMeta: () => ({}),
    getTabs: () => [],
    isTabBusy: () => false,
    hasPendingRunnerDisposal: () => false,
    getActiveSessions: () => [],
    hasAutoCompaction: () => false,
    getSessionMainTaskIds: () => ["original", "later"],
    getSessionRecordTaskIds: () => [],
    getActiveLoopTaskIds: () => [],
    readTask: () => null,
    isTaskClaimed: () => false,
    ...overrides,
  });
}

test("proves an absent DSH main Tab idle while another CLI or session is busy", () => {
  assert.equal(check({
    getTabs: () => [{ id: "unrelated", cli: "dsh", sessionId: "other", sessionIdByCli: { dsh: "other" }, createdAt: 1 }],
    isTabBusy: () => true,
    getActiveSessions: () => [{ cli: "dsh", sessionId: "other" }, { cli: "codex", sessionId: "native" }],
    getActiveLoopTaskIds: () => ["other-task"],
    readTask: id => ({ id, cli: "dsh", sessionId: "other" }),
  }), true);
});

test("rejects a native-session alias held by a Tab even after switching its CLI", () => {
  assert.equal(check({
    readSessionMeta: () => ({ byCli: { codex: { local_alias: { threadId: "native", frozenThreadIds: [], updatedAt: 1 } } } }),
    getTabs: () => [{ id: "aliased", cli: "dsh", sessionId: "other", sessionIdByCli: { codex: "local_alias" }, createdAt: 1 }],
  }, "codex"), false);
});

test("rejects live and unidentified same-CLI operations without a Tab", () => {
  for (const sessionId of ["native", "local_unmapped", null]) {
    assert.equal(check({ getActiveSessions: () => [{ cli: "dsh", sessionId }] }), false);
  }
  assert.equal(check({ getActiveSessions: () => [{ cli: null, sessionId: "other" }] }), false);
  assert.equal(check({
    getTabs: () => [{ id: "starting", cli: "dsh", sessionId: null, sessionIdByCli: {}, createdAt: 1 }],
    isTabBusy: () => true,
  }), false);
});

test("checks deferred compaction under either side of a native binding", () => {
  const readSessionMeta = () => ({ byCli: { pi: { local_alias: { sessionFile: "native", updatedAt: 1 } } } });
  for (const compacting of ["local_alias", "native"]) {
    assert.equal(check({ readSessionMeta, hasAutoCompaction: id => id === compacting }, "pi", "local_alias"), false);
  }
  assert.equal(check({ readSessionMeta, hasPendingRunnerDisposal: (_cli, id) => id === "local_alias" }, "pi", "local_alias"), false);
  assert.equal(check({ readSessionMeta, hasAutoCompaction: id => id === "other" }, "pi", "local_alias"), true);
});

test("a running controller or claimed task blocks only when its session could overlap", () => {
  for (const owner of ["original", "later"]) {
    assert.equal(check({ isTaskClaimed: id => id === owner }), false);
  }
  assert.equal(check({ isTaskClaimed: id => id === "different-history" }), true);
  assert.equal(check({
    getSessionRecordTaskIds: id => id === "native" ? ["starting-without-message"] : [],
    isTaskClaimed: id => id === "starting-without-message",
  }), false);
  const getActiveLoopTaskIds = () => ["active"];
  assert.equal(check({ getActiveLoopTaskIds, readTask: id => ({ id, cli: "dsh", sessionId: "native" }) }), false);
  assert.equal(check({ getActiveLoopTaskIds, readTask: id => ({ id, cli: "dsh" }) }), false);
  assert.equal(check({ getActiveLoopTaskIds, readTask: () => ({ id: "different-id", cli: "dsh", sessionId: "other" }) }), false);
  assert.equal(check({ getActiveLoopTaskIds }), false);
});

test("unresolved binding and unavailable host evidence both prevent proof", () => {
  const unavailable = () => { throw new Error("synthetic read failure"); };
  assert.equal(check({}, "codex", "local_unmapped"), false);
  assert.equal(check({ readSessionMeta: unavailable }, "codex"), false);
  const readInvalidMeta = () => ({ byCli: { claude: { local_alias: {} } } }) as unknown as SessionMetaStore;
  assert.equal(check({ readSessionMeta: readInvalidMeta }, "claude"), false);
  assert.equal(check({ getSessionMainTaskIds: () => [] }), false);
  assert.equal(check({ isTaskClaimed: unavailable }), false);
});

test("async activity retains the old session through rebinding and releases only after settlement", async () => {
  const tracker = createLoopMainSessionActivityTracker();
  const binding = { cli: "dsh" as const, sessionId: "native" };
  let stop!: (reason: Error) => void;
  const pending = tracker.track(binding, () => new Promise((_, reject) => { stop = reject; }));
  const finishing = tracker.track(binding, async () => undefined);
  binding.sessionId = "other";
  await finishing;
  assert.equal(check({ getActiveSessions: tracker.activeSessions }), false);
  const settled = assert.rejects(pending, /settled/u);
  stop(new Error("settled"));
  await settled;
  assert.equal(check({ getActiveSessions: tracker.activeSessions }), true);
});
