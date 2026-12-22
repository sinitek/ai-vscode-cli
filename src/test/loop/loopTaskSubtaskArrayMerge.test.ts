import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopSubtaskRecord, LoopTaskRecord } from "../../loopTaskStore";

const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-loop-subtask-merge-"));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
const { bindLoopSubtaskSession } = require("../../loopSubtaskSession") as typeof import("../../loopSubtaskSession");
const { transitionLoopMainDecision } = require("../../extensionHost/loopTaskStateMachine") as typeof import("../../extensionHost/loopTaskStateMachine");

test.after(() => {
  fs.rmSync(testHome, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
});

const session = { cli: "codex" as const, sessionId: "child-session", configId: null };
const otherSession = { ...session, sessionId: "new-child-session" };
let taskSequence = 0;

function readTask(id: string): LoopTaskRecord {
  const task = store.readLoopTaskRecord(id);
  assert.ok(task);
  return task;
}

function createTask(subTasks: LoopSubtaskRecord[]): LoopTaskRecord {
  const id = `subtask-merge-${++taskSequence}`;
  const now = Date.now();
  const activeSubtaskIds = subTasks.map(row => row.id);
  const communication = store.getLoopCommunicationPaths(id);
  const task: LoopTaskRecord = {
    id, cli: "codex", workspaceKey: id, sessionId: null,
    taskStoreFile: store.buildLoopTaskStoreFile("codex", id, null, id),
    rootPrompt: "Run independent child tasks.",
    status: "running", createdAt: now, updatedAt: now, maxRounds: 2, currentRound: 1,
    communicationDir: communication.dir, mainCommunicationFile: communication.mainFile,
    activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds, subTasks,
    rounds: [], supplementalRequirements: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  store.appendLoopTaskRecord(task.taskStoreFile, task);
  return readTask(id);
}

function commitSuccess(task: LoopTaskRecord, id: string, summary = "交付已汇报", progressReportedAt = 50): void {
  const activeSubtaskIds = task.activeSubtaskIds!.filter(activeId => activeId !== id);
  const saved = store.updateLoopTaskRecord(task.id, {
    activeSubtaskId: activeSubtaskIds[0] ?? null,
    activeSubtaskIds,
    subTasks: task.subTasks.map(row => row.id === id ? {
      ...row, status: "completed", summary, progressReportedAt, progressCredited: true,
    } : row),
  });
  assert.equal(saved?.subTasks.find(row => row.id === id)?.status, "completed");
}

test("classic store reads, merge and update returns share a symbol that survives spreads but stays out of JSON", () => {
  const child: LoopSubtaskRecord = { id: "child", title: "Child", writeFiles: [], status: "running" };
  const snapshot = createTask([child]);
  const known = store.readKnownOrdinaryLoopTaskRecord(snapshot.id, snapshot);
  assert.ok(known);
  const merged = store.mergeLoopTaskRecordPatch(snapshot, {});
  const saved = store.updateLoopTaskRecord(snapshot.id, { subTasks: snapshot.subTasks.map(row => ({ ...row })) });
  assert.ok(saved);
  const taskStoreFile = store.buildLoopTaskStoreFile(snapshot.cli, snapshot.workspaceKey, "moved-session", snapshot.id);
  const moved = store.updateLoopTaskRecord(snapshot.id, { taskStoreFile, sessionId: "moved-session" });
  assert.ok(moved);
  assert.equal(moved.taskStoreFile, taskStoreFile);

  const symbols = Object.getOwnPropertySymbols(snapshot.subTasks[0]);
  assert.equal(symbols.length, 1);
  for (const task of [snapshot, known, merged, saved, moved]) {
    const [row] = task.subTasks;
    assert.deepEqual(Object.getOwnPropertySymbols(row), symbols);
    assert.deepEqual(Object.getOwnPropertySymbols({ ...row }), symbols);
    assert.ok(Reflect.get(row, symbols[0]));
    assert.equal(Reflect.get({ ...row }, symbols[0]), Reflect.get(row, symbols[0]));
    assert.deepEqual(JSON.parse(JSON.stringify(row)), child);
  }
  const persisted = JSON.parse(fs.readFileSync(moved.taskStoreFile, "utf8"));
  assert.deepEqual(persisted.tasks[0].subTasks, [child]);
});

for (const status of ["pending", "running"] as const) {
  test(`a sibling session binding preserves an intervening success from a stale ${status} snapshot`, () => {
    const snapshot = createTask([
      { id: "reported", title: "Reported", status, updatedAt: 20, classicAttemptId: "reported-attempt" },
      { id: "binding", title: "Binding", status: "running", classicAttemptId: "binding-attempt", classicAttemptPhase: "running" },
    ]);
    const staleBinding = bindLoopSubtaskSession(snapshot.subTasks, "binding", session);
    commitSuccess(readTask(snapshot.id), "reported");
    const concurrent = readTask(snapshot.id);
    assert.ok(store.updateLoopTaskRecord(snapshot.id, {
      activeSubtaskIds: ["binding", "new"],
      subTasks: [...concurrent.subTasks, { id: "new", title: "New", status: "pending" }],
    }, { expectedOrdinaryRun: concurrent }));
    assert.ok(store.updateLoopTaskRecord(snapshot.id, { subTasks: staleBinding }));

    const persisted = readTask(snapshot.id);
    assert.deepEqual(persisted.activeSubtaskIds, ["binding", "new"]);
    assert.deepEqual(persisted.subTasks.map(row => row.id), ["reported", "binding", "new"]);
    assert.equal(persisted.subTasks[0].status, "completed");
    assert.equal(persisted.subTasks[0].summary, "交付已汇报");
    assert.equal(persisted.subTasks[0].progressReportedAt, 50);
    assert.equal(persisted.subTasks[0].progressCredited, true);
    assert.equal(persisted.subTasks[0].classicAttemptId, "reported-attempt");
    assert.deepEqual(persisted.subTasks[1].executionSession, session);
    assert.equal(persisted.subTasks[1].classicAttemptPhase, "running");
  });
}

test("concurrent success patches preserve both reports and remove only their own active IDs", () => {
  const snapshot = createTask([
    { id: "first", title: "First", status: "running", classicAttemptId: "first-attempt" },
    { id: "second", title: "Second", status: "running", classicAttemptId: "second-attempt" },
  ]);
  commitSuccess(readTask(snapshot.id), "first", "First result", 50);
  commitSuccess(snapshot, "second", "Second result", 60);

  const persisted = readTask(snapshot.id);
  assert.deepEqual(persisted.activeSubtaskIds, []);
  assert.equal(persisted.activeSubtaskId, null);
  assert.deepEqual(persisted.subTasks.map(({ id, status, summary, progressReportedAt, progressCredited }) =>
    ({ id, status, summary, progressReportedAt, progressCredited })), [
    { id: "first", status: "completed", summary: "First result", progressReportedAt: 50, progressCredited: true },
    { id: "second", status: "completed", summary: "Second result", progressReportedAt: 60, progressCredited: true },
  ]);
});

test("stale membership and activity deltas preserve deletions, current edits and proposed order", () => {
  const initial = createTask([
    { id: "keep", title: "Keep", status: "running" },
    { id: "deleted", title: "Concurrent removal", status: "running" },
    { id: "remove", title: "Proposed removal", status: "running" },
    { id: "changed", title: "Concurrent edit", status: "running" },
    { id: "activate", title: "Activate", status: "pending" },
    { id: "skipped", title: "Skipped", status: "skipped" },
  ]);
  const snapshot = store.updateLoopTaskRecord(initial.id, {
    activeSubtaskId: "deleted", activeSubtaskIds: ["keep", "remove", "changed"],
  });
  assert.ok(snapshot);
  const [keep, deleted, remove, changed, activate, skipped] = snapshot.subTasks;
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    activeSubtaskId: "new", activeSubtaskIds: ["keep", "remove", "changed"],
    subTasks: [keep, remove, { ...changed, title: "Committed title" }, activate, skipped,
      { id: "new", title: "New", status: "pending" }],
  }, { expectedOrdinaryRun: snapshot }));
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    activeSubtaskId: "activate", activeSubtaskIds: ["keep", "skipped"],
    subTasks: [{ ...activate, status: "running" }, { ...deleted, status: "completed" }, keep, skipped],
  }));

  const persisted = readTask(snapshot.id);
  assert.deepEqual(persisted.subTasks.map(row => row.id), ["activate", "keep", "skipped", "changed", "new"]);
  assert.equal(persisted.subTasks[3].title, "Committed title");
  assert.deepEqual(persisted.activeSubtaskIds, ["new", "keep", "activate"]);
  assert.equal(persisted.activeSubtaskId, "new");
});

test("stale results for legacy pending rows apply only when the row still belongs to the same dispatch", () => {
  const snapshot = createTask([
    { id: "same", title: "Same dispatch", status: "pending", updatedAt: 20 },
    { id: "restarted", title: "New dispatch", status: "pending", updatedAt: 20 },
  ]);
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: snapshot.subTasks.map(row => row.id === "restarted" ? { ...row, updatedAt: 21 } : row),
  }));
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: snapshot.subTasks.map(row => ({ ...row, status: "completed", summary: "Late result", updatedAt: 30 })),
  }));

  const persisted = readTask(snapshot.id);
  assert.deepEqual(persisted.subTasks.map(({ status, summary, updatedAt }) => ({ status, summary, updatedAt })), [
    { status: "completed", summary: "Late result", updatedAt: 30 },
    { status: "pending", summary: undefined, updatedAt: 21 },
  ]);
  assert.deepEqual(persisted.activeSubtaskIds, ["restarted"]);
  assert.equal(persisted.activeSubtaskId, "restarted");
});

test("an identity lock retry merges the stale binding with the already committed report", (t) => {
  const snapshot = createTask([
    { id: "reported", title: "Reported", status: "pending" },
    { id: "binding", title: "Binding", status: "running" },
  ]);
  commitSuccess(readTask(snapshot.id), "reported");
  const lockFile = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  fs.writeFileSync(lockFile, "simulated concurrent writer", { flag: "wx" });
  const wait = t.mock.method(Atomics, "wait", () => {
    fs.unlinkSync(lockFile);
    return "timed-out";
  });
  try {
    assert.equal(store.readLoopTaskRecord(snapshot.id), null);
    assert.ok(store.updateLoopTaskRecord(snapshot.id, {
      subTasks: bindLoopSubtaskSession(snapshot.subTasks, "binding", session),
    }));
    assert.equal(wait.mock.callCount(), 1);
    const persisted = readTask(snapshot.id);
    assert.deepEqual(persisted.activeSubtaskIds, ["binding"]);
    assert.equal(persisted.subTasks[0].status, "completed");
    assert.equal(persisted.subTasks[0].progressReportedAt, 50);
    assert.deepEqual(persisted.subTasks[1].executionSession, session);
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
});

test("a guarded same-ID redispatch can clear the result and a stale binding cannot change its new attempt", () => {
  const snapshot = createTask([
    { id: "child", title: "Child", status: "running", classicAttemptId: "old-attempt", updatedAt: 20 },
  ]);
  const staleBinding = bindLoopSubtaskSession(snapshot.subTasks, "child", session);
  commitSuccess(readTask(snapshot.id), "child");
  const completed = readTask(snapshot.id);
  const redispatch = transitionLoopMainDecision({
    task: completed,
    decision: { status: "continue", subtasks: [{ id: "child", title: "Child", prompt: "Continue in a new attempt." }] },
    now: 20,
  });
  assert.equal(store.updateLoopTaskRecord(snapshot.id, redispatch.patch, { expectedOrdinaryRun: snapshot }), null);
  const pending = store.updateLoopTaskRecord(snapshot.id, redispatch.patch, { expectedOrdinaryRun: completed });
  assert.ok(pending);
  assert.deepEqual(pending.activeSubtaskIds, ["child"]);
  assert.equal(pending.subTasks[0].status, "pending");
  assert.equal(pending.subTasks[0].classicAttemptId, undefined);
  assert.equal(pending.subTasks[0].summary, undefined);
  assert.equal(pending.subTasks[0].progressReportedAt, undefined);
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: pending.subTasks.map(row => ({
      ...row,
      classicAttemptId: "new-attempt", classicAttemptPhase: "launching", executionSession: otherSession,
    })),
  }));
  assert.ok(store.updateLoopTaskRecord(snapshot.id, { subTasks: staleBinding }));
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: snapshot.subTasks.map(row => ({ ...row, status: "completed", summary: "迟到结果" })),
  }));

  const persisted = readTask(snapshot.id);
  assert.deepEqual(persisted.activeSubtaskIds, ["child"]);
  assert.equal(persisted.subTasks[0].status, "pending");
  assert.equal(persisted.subTasks[0].summary, undefined);
  assert.equal(persisted.subTasks[0].progressReportedAt, undefined);
  assert.equal(persisted.subTasks[0].classicAttemptId, "new-attempt");
  assert.equal(persisted.subTasks[0].classicAttemptPhase, "launching");
  assert.deepEqual(persisted.subTasks[0].executionSession, otherSession);
});

test("a same-attempt session binding can land after the report without replaying the member state", () => {
  const snapshot = createTask([
    { id: "child", title: "Child", status: "running", classicAttemptId: "attempt" },
  ]);
  commitSuccess(readTask(snapshot.id), "child");
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: bindLoopSubtaskSession(snapshot.subTasks, "child", session),
  }));
  const persisted = readTask(snapshot.id).subTasks[0];
  assert.equal(persisted.status, "completed");
  assert.equal(persisted.progressReportedAt, 50);
  assert.deepEqual(persisted.executionSession, session);

  const unboundSnapshot = bindLoopSubtaskSession(snapshot.subTasks, "child", otherSession);
  assert.ok(store.updateLoopTaskRecord(snapshot.id, { subTasks: unboundSnapshot }));
  assert.deepEqual(readTask(snapshot.id).subTasks[0].executionSession, session);
});

test("a legacy array without source metadata preserves a strictly newer stored row", () => {
  const snapshot = createTask([
    { id: "first", title: "First", status: "running", updatedAt: 10 },
    { id: "second", title: "Second", status: "running", updatedAt: 10 },
  ]);
  const legacy = JSON.parse(JSON.stringify(snapshot.subTasks)) as LoopSubtaskRecord[];
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: snapshot.subTasks.map(row => row.id === "first"
      ? { ...row, status: "completed", summary: "持久化汇报", progressReportedAt: 20, updatedAt: 20 }
      : row),
  }));
  assert.ok(store.updateLoopTaskRecord(snapshot.id, { subTasks: bindLoopSubtaskSession(legacy, "second", session) }));
  const persisted = readTask(snapshot.id);
  assert.equal(persisted.subTasks[0].status, "completed");
  assert.equal(persisted.subTasks[0].summary, "持久化汇报");
  assert.deepEqual(persisted.subTasks[1].executionSession, session);
});

test("stale metadata merges independently without splitting the committed execution result", () => {
  const snapshot = createTask([
    { id: "child", title: "Child", status: "running", classicAttemptId: "attempt", updatedAt: 20 },
  ]);
  const [original] = snapshot.subTasks;
  const communicationFile = path.join(snapshot.communicationDir, "subtask.md");
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: [{
      ...original, status: "completed", summary: "Committed result", progressReportedAt: 25,
      progressCredited: true, executionSession: session, updatedAt: 30,
    }],
  }));

  const stale = {
    ...original, status: "blocked" as const, summary: "Stale result", progressReportedAt: 40,
    progressCredited: undefined, executionSession: otherSession,
  };
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: [{ ...stale, communicationFile, updatedAt: 40 }],
  }));
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: [{ ...stale, communicationFile: path.join(snapshot.communicationDir, "stale.md"), updatedAt: 50 }],
  }));

  const row = readTask(snapshot.id).subTasks[0];
  assert.equal(row.status, "completed");
  assert.equal(row.summary, "Committed result");
  assert.equal(row.progressReportedAt, 25);
  assert.equal(row.progressCredited, true);
  assert.deepEqual(row.executionSession, session);
  assert.equal(row.communicationFile, communicationFile);
  assert.equal(row.updatedAt, 40);
});

test("a JSON round-trip without source metadata cannot replay a same-timestamp member or remove a new member", () => {
  const snapshot = createTask([
    { id: "reported", title: "Reported", status: "running", classicAttemptId: "reported-attempt", updatedAt: 30 },
    { id: "binding", title: "Binding", status: "running", classicAttemptId: "binding-attempt", updatedAt: 30 },
  ]);
  const detached = JSON.parse(JSON.stringify(snapshot.subTasks)) as LoopSubtaskRecord[];
  commitSuccess(readTask(snapshot.id), "reported");
  const current = readTask(snapshot.id);
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    activeSubtaskId: "binding",
    activeSubtaskIds: ["binding", "new-member"],
    subTasks: [...current.subTasks, { id: "new-member", title: "New member", status: "pending" }],
  }, { expectedOrdinaryRun: current }));

  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: bindLoopSubtaskSession(detached, "binding", session),
  }));
  const persisted = readTask(snapshot.id);
  assert.deepEqual(persisted.activeSubtaskIds, ["binding", "new-member"]);
  assert.deepEqual(persisted.subTasks.map(row => row.id), ["reported", "binding", "new-member"]);
  assert.equal(persisted.subTasks[0].status, "completed");
  assert.equal(persisted.subTasks[0].summary, "交付已汇报");
  assert.equal(persisted.subTasks[0].progressReportedAt, 50);
  assert.deepEqual(persisted.subTasks[1].executionSession, session);
});

test("a source-free JSON row can replace the execution result at a strictly newer member timestamp", () => {
  const snapshot = createTask([
    { id: "child", title: "Child", status: "running", updatedAt: 20 },
  ]);
  const communicationFile = path.join(snapshot.communicationDir, "subtask.md");
  const detached = JSON.parse(JSON.stringify(snapshot.subTasks)) as LoopSubtaskRecord[];
  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: [{ ...detached[0], updatedAt: 20, status: "blocked", executionSession: session, communicationFile }],
  }));
  const current = readTask(snapshot.id).subTasks[0];
  assert.equal(current.status, "running");
  assert.deepEqual(current.executionSession, session);
  assert.equal(current.communicationFile, communicationFile);

  assert.ok(store.updateLoopTaskRecord(snapshot.id, {
    subTasks: [{ ...detached[0], updatedAt: 21, status: "completed", summary: "New result" }],
  }));
  const persisted = readTask(snapshot.id).subTasks[0];
  assert.equal(persisted.status, "completed");
  assert.equal(persisted.summary, "New result");
  assert.equal(persisted.updatedAt, 21);
});

test("event-driven mode or a Loop+ snapshot on either side bypasses classic rebasing", () => {
  const snapshot = createTask([
    { id: "child", title: "Child", status: "completed", updatedAt: 20 },
  ]);
  const patch: Partial<LoopTaskRecord> = {
    subTasks: [{ id: "child", title: "Child", status: "pending", updatedAt: 20 }],
  };
  assert.equal(store.mergeLoopTaskRecordPatch(snapshot, patch).subTasks[0].status, "completed");
  for (const mode of [
    { schedulingMode: "event_driven" as const },
    { loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot() },
  ]) {
    assert.equal(store.mergeLoopTaskRecordPatch({ ...snapshot, ...mode }, patch).subTasks[0].status, "pending");
    assert.equal(store.mergeLoopTaskRecordPatch(snapshot, { ...patch, ...mode }).subTasks[0].status, "pending");
  }
});

test("appendLoopRound retries a cross-host file race against the latest full store", () => {
  const task = createTask([
    { id: "reported", title: "Reported", status: "running", classicAttemptId: "reported-attempt" },
    { id: "round-writer", title: "Round writer", status: "running", classicAttemptId: "round-attempt" },
  ]);
  const otherTask = {
    ...task,
    id: `${task.id}-other`,
    rootPrompt: "Keep this other task record.",
    activeSubtaskIds: [],
    activeSubtaskId: null,
    subTasks: [],
  };
  store.appendLoopTaskRecord(task.taskStoreFile, otherTask);
  const lockFile = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  const open = fs.openSync;
  const mutableFs = fs as unknown as { openSync: typeof fs.openSync };
  let raced = false;
  mutableFs.openSync = ((file: fs.PathLike, ...args: unknown[]) => {
    if (!raced && file === lockFile) {
      raced = true;
      mutableFs.openSync = open;
      commitSuccess(readTask(task.id), "reported");
      assert.ok(store.updateLoopTaskRecord(otherTask.id, { finalSummary: "Other record update" }));
    }
    return (open as (...values: unknown[]) => number)(file, ...args);
  }) as typeof fs.openSync;
  try {
    store.appendLoopRound(task.id, {
      round: 2, role: "subtask", subtaskId: "round-writer", status: "end", startedAt: 40, endedAt: 50,
    });
  } finally {
    mutableFs.openSync = open;
  }

  const persisted = readTask(task.id);
  assert.equal(raced, true);
  assert.equal(persisted.subTasks[0].status, "completed");
  assert.equal(persisted.subTasks[0].progressReportedAt, 50);
  assert.deepEqual(persisted.activeSubtaskIds, ["round-writer"]);
  assert.equal(persisted.rounds.some(round => round.subtaskId === "round-writer" && round.round === 2), true);
  const persistedOther = store.readLoopTaskRecord(otherTask.id);
  assert.ok(persistedOther);
  assert.equal(persistedOther.finalSummary, "Other record update");
});
