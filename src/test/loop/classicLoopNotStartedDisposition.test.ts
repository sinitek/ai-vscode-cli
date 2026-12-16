import test = require("node:test");
import assert = require("node:assert/strict");
import type { LoopMainDecision, LoopTaskRecord } from "../../loopTaskStore";
import { getUnresolvedLoopUnstartedNotices, normalizeLoopOrphanNotices } from "../../loopOrphanNotice";
import { transitionLoopMainDecision } from "../../extensionHost/loopTaskStateMachine";

function unstartedNotice(overrides: Record<string, unknown> = {}) {
  return {
    key: "loop-unstarted:[\"task-1\",\"child-1\",\"dispatch-100\"]",
    subtaskId: "child-1",
    attemptId: "dispatch-100",
    sessionId: null,
    text: "未启动通知",
    state: "not-started" as const,
    delivered: true as const,
    ...overrides,
  };
}

function task(overrides: Partial<LoopTaskRecord> = {}): LoopTaskRecord {
  return {
    id: "task-1",
    schedulingMode: "classic",
    status: "running",
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [{ id: "child-1", title: "原子任务", prompt: "原始任务说明", status: "pending", updatedAt: 200 }],
    loopOrphanNotices: [unstartedNotice()],
    supplementalRequirements: ["未启动通知"],
    rounds: [],
    ...overrides,
  } as LoopTaskRecord;
}

function completedDecision(): LoopMainDecision {
  return {
    status: "completed",
    estimatedRemainingRounds: 0,
    progressPercent: 100,
    finalSummary: "目标完成",
    answerConclusion: "目标完成",
  } as LoopMainDecision;
}

function waitingDecision(): LoopMainDecision {
  return {
    status: "waiting",
    estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 },
    batchDelivery: "all",
  } as LoopMainDecision;
}

test("only the latest unresolved notice for an inactive pending dispatch remains open", () => {
  const current = unstartedNotice();
  const old = unstartedNotice({ key: "old-notice", attemptId: "dispatch-50", text: "旧通知" });
  const latestResolved = unstartedNotice({ disposition: "redispatched" });

  assert.deepEqual(getUnresolvedLoopUnstartedNotices(task()), [current]);
  assert.deepEqual(getUnresolvedLoopUnstartedNotices(task({
    loopOrphanNotices: [old, latestResolved],
  })), []);
  assert.deepEqual(getUnresolvedLoopUnstartedNotices(task({
    loopOrphanNotices: [{ ...current, state: undefined }],
  })), [], "legacy notices do not create a new terminal gate");
});

test("completed decisions retain a current unresolved notice as an explicit review item", () => {
  const current = task();
  const result = transitionLoopMainDecision({ task: current, decision: completedDecision(), now: 300 });

  assert.equal(result.status, "blocked");
  assert.equal(result.patch.status, "needs-review");
  assert.match(result.patch.finalSummary ?? "", /child-1/u);
  assert.equal(result.patch.loopOrphanNotices, undefined, "the rejection does not consume the notice");
  assert.equal(current.loopOrphanNotices?.[0].disposition, undefined, "delivery does not mutate the source task");
});

test("waiting preserves the pending notice and names its unresolved member", () => {
  const result = transitionLoopMainDecision({ task: task(), decision: waitingDecision(), now: 300 });

  assert.equal(result.status, "blocked");
  assert.equal(result.patch.status, "needs-review");
  assert.match(result.patch.finalSummary ?? "", /child-1/u);
  assert.equal(result.patch.loopOrphanNotices, undefined);
});

test("a committed same-ID continue records the explicit redispatch disposition", () => {
  const current = task();
  const result = transitionLoopMainDecision({
    task: current,
    decision: {
      status: "continue",
      estimatedRemainingRounds: 1,
      subtasks: [{ id: "child-1", title: "续派原任务", prompt: "沿原 ID 继续尚未启动的工作", continueFromSubtaskId: "child-1" }],
    } as LoopMainDecision,
    now: 300,
  });

  assert.equal(result.status, "continue");
  assert.equal(result.patch.loopOrphanNotices?.[0].disposition, "redispatched");
  assert.equal(current.loopOrphanNotices?.[0].disposition, undefined, "the source record changes only through the returned patch");
  assert.deepEqual(getUnresolvedLoopUnstartedNotices({ ...current, ...result.patch }), []);
  assert.ok(result.patch.activeSubtaskIds?.includes("child-1"));
});

test("other dispatches leave the unstarted member outstanding", () => {
  const current = task();
  const result = transitionLoopMainDecision({
    task: current,
    decision: {
      status: "continue",
      estimatedRemainingRounds: 1,
      subtasks: [{ id: "child-2", title: "独立工作", prompt: "推进另一个独立工作项" }],
    } as LoopMainDecision,
    now: 300,
  });

  assert.equal(result.patch.loopOrphanNotices?.[0].disposition, undefined);
  assert.deepEqual(getUnresolvedLoopUnstartedNotices({ ...current, ...result.patch }).map(notice => notice.subtaskId), ["child-1"]);
});

test("a newer active attempt, a completed member, and Loop+ retain their existing completion behavior", () => {
  for (const changedTask of [
    task({ activeSubtaskIds: ["child-1"], subTasks: [{ ...task().subTasks[0], classicAttemptId: "attempt-new" }] }),
    task({ subTasks: [{ ...task().subTasks[0], status: "completed" }] }),
    task({ schedulingMode: "event_driven" }),
  ]) {
    assert.deepEqual(getUnresolvedLoopUnstartedNotices(changedTask), []);
    const result = transitionLoopMainDecision({ task: changedTask, decision: completedDecision(), now: 300 });
    assert.equal(result.status, "completed");
    assert.equal(result.patch.status, "completed");
    assert.equal(result.patch.loopOrphanNotices?.[0].disposition, undefined);
  }
});

test("notice normalization preserves only the supported redispatch disposition", () => {
  assert.deepEqual(normalizeLoopOrphanNotices([
    unstartedNotice({ disposition: "redispatched" }),
    unstartedNotice({ key: "unknown-disposition", disposition: "skipped" }),
  ])?.map(notice => notice.disposition), ["redispatched", undefined]);
});
