import assert = require("node:assert/strict");
import test = require("node:test");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// Isolate before importing modules that capture os.homedir() at load time.
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-loop-plus-panel-state-"));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
assert.equal(os.homedir(), testHome);
test.after(() => {
  try {
    assert.equal(path.dirname(testHome), path.resolve(os.tmpdir()));
    assert.ok(path.basename(testHome).startsWith("sinitek-loop-plus-panel-state-"));
    fs.rmSync(testHome, { recursive: true, force: true });
    assert.equal(fs.existsSync(testHome), false);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
  }
});

import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  buildLoopGroupChatPanelStateWithDeps,
  projectLoopPlusPanel,
} = require("../../panelStateBuilder") as typeof import("../../panelStateBuilder");
const {
  createLoopPlusScheduler,
} = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
const {
  LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES,
} = require("../../loopPlusAcceptancePlan") as typeof import("../../loopPlusAcceptancePlan");
const {
  getLoopPlusDefaultAcceptanceCriteria,
  LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
} = require("../../loopPlusAcceptancePolicy") as typeof import("../../loopPlusAcceptancePolicy");

type LoopPlusScheduler = ReturnType<typeof createLoopPlusScheduler>;
type LoopPlusSchedulerSnapshot = ReturnType<LoopPlusScheduler["snapshot"]>;
type LoopTaskRecord = import("../../loopTaskStore").LoopTaskRecord;
const { normalizeLoopTaskRecord } = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
let activeReviewIds: string[] = [];

function submitAcceptance(scheduler: LoopPlusScheduler, eventId: string, acceptance: "passed" | "failed" | "cancelled", repairParts?: import("../../loopPlusRepairAnalysis").LoopPlusRepairPart[]) {
  const snapshot = scheduler.snapshot();
  const review = [snapshot.currentReview, ...snapshot.reviewQueue].find((item) => item?.eventId === eventId);
  assert.ok(review);
  const version = review.acceptancePolicyVersion ?? LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION;
  if (acceptance === "cancelled") {
    return scheduler.submitReviewBatch([eventId], [{
      eventId,
      acceptance,
      reason: "需求变更，不再交付",
      acceptancePolicyVersion: version,
    }]);
  }
  const checks = LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name).map((criterion) => ({
      id: criterion.id,
      priority: criterion.priority,
      passed: criterion.priority === "high" && (acceptance !== "failed" || criterion.id !== "required_delivery"),
      detail: `evidence for ${criterion.id}`,
    }));
    return {
      name,
      passed: criteria.filter((criterion) => criterion.priority === "high").every((criterion) => criterion.passed),
      detail: "panel projection test evidence",
      criteria,
    };
  });
  const failed = acceptance === "failed" || review.outcome === "failed" || review.outcome === "stopped";
  return scheduler.submitReviewBatch([eventId], [{
    eventId,
    acceptance,
    acceptancePolicyVersion: version,
    acceptanceEvidenceVersion: review.acceptanceEvidenceVersion,
    checks,
    acceptancePlanResults: [],
    expectedAcceptancePlanKeys: [],
    ...(repairParts ? { repairParts } : {}),
    ...(failed ? {
      reason: "Acceptance evidence requires repair.",
      repairGuidance: "Repair the failed high-priority criterion and rerun its verification.",
    } : {}),
  }]);
}

function spec(subtaskId: string, attemptId: string, title?: string) {
  return {
    subtaskId,
    attemptId,
    ...(title ? { title } : {}),
    writeFiles: [`loop-plus/${subtaskId}-${attemptId}.txt`],
  };
}

function dispatchAndFinish(
  scheduler: LoopPlusScheduler,
  subtaskId: string,
  attemptId: string,
  detail?: string,
): void {
  const dispatched = scheduler.dispatch([spec(subtaskId, attemptId, subtaskId)]);
  assert.equal(dispatched.rejected.length, 0);
  assert.equal(dispatched.started.length, 1);
  const finished = scheduler.finish({
    subtaskId,
    attemptId,
    outcome: "completed",
    ...(detail ? { detail } : {}),
  });
  assert.equal(finished.applied, true);
}

function parallelSnapshot(): LoopPlusSchedulerSnapshot {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1", "<script>alert(1)</script>");
  dispatchAndFinish(scheduler, "B", "b-1", "report-B");
  dispatchAndFinish(scheduler, "C", "c-1", "report-C");
  const running = scheduler.dispatch([spec("D", "d-1", "<b>running</b>")]);
  assert.equal(running.started[0]?.subtaskId, "D");
  const pending = scheduler.dispatch([spec("E", "e-1", "Echo")]);
  assert.equal(pending.started.length, 0);
  assert.equal(pending.decisions[0]?.admission, "pending");
  return scheduler.snapshot();
}

function queueWithoutRunningSnapshot(): LoopPlusSchedulerSnapshot {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  dispatchAndFinish(scheduler, "B", "b-1");
  dispatchAndFinish(scheduler, "C", "c-1");
  const current = scheduler.snapshot().currentReview;
  assert.ok(current);
  const submitted = scheduler.submitReview(current.eventId);
  assert.equal(submitted.ok, true);
  const snapshot = scheduler.snapshot();
  assert.equal(snapshot.currentReview, null);
  assert.deepEqual(snapshot.reviewQueue.map((item) => item.subtaskId), ["B", "C"]);
  assert.equal(snapshot.running.length, 0);
  return snapshot;
}

function stoppedAndResumed(): { stopped: LoopPlusSchedulerSnapshot; resumed: LoopPlusSchedulerSnapshot } {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  dispatchAndFinish(scheduler, "B", "b-1");
  const stoppedResult = scheduler.stopParent();
  assert.equal(stoppedResult.reason, "stopped");
  const stopped = scheduler.snapshot();
  const resumedResult = scheduler.resumeParent();
  assert.equal(resumedResult.ok, true);
  assert.equal(resumedResult.reason, "resumed");
  assert.equal(resumedResult.wake, true);
  return { stopped, resumed: scheduler.snapshot() };
}

function task(
  loopPlus: unknown,
  overrides: Partial<LoopTaskRecord> = {},
  frozenEventIds?: readonly string[],
): LoopTaskRecord {
  const value = loopPlus as { currentReview?: { eventId?: string } | null } | null;
  activeReviewIds = value?.currentReview?.eventId
    ? frozenEventIds
      ? [...frozenEventIds]
      : [value.currentReview.eventId]
    : [];
  return {
    id: "loop-plus-task",
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: "/tmp/loop-plus-tasks.json",
    rootPrompt: "Review each finished subtask.",
    schedulingMode: "event_driven",
    status: "running",
    createdAt: 10,
    updatedAt: 20,
    maxRounds: 6,
    currentRound: 4,
    communicationDir: "/tmp/loop-plus-task",
    mainCommunicationFile: "/tmp/loop-plus-task/main.md",
    activeSubtaskIds: [],
    subTasks: [
      { id: "A", title: "Alpha", status: "completed", updatedAt: 11 },
      { id: "B", title: "Bravo", status: "completed", updatedAt: 12 },
      { id: "C", title: "Charlie", status: "completed", updatedAt: 13 },
      { id: "D", title: "Delta", status: "running", updatedAt: 14 },
      { id: "E", title: "Echo", status: "pending", updatedAt: 15 },
    ],
    rounds: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
    loopPlus,
    ...overrides,
  };
}

function deps(writes: { count: number } = { count: 0 }, runningTaskIds: readonly string[] = ["loop-plus-task"]) {
  return {
    collectRunningLoopTaskIds: () => new Set(runningTaskIds),
    readTextFileIfNonEmpty: () => "# Loop chat\n\nstatus line\n",
    fileExists: () => true,
    writeTextFileEnsuringDir: () => {
      writes.count += 1;
      return true;
    },
    getActiveLoopSubtaskIds: () => [],
    getActiveReviewEventIds: () => activeReviewIds,
    buildLoopCompletedConclusionAndSummaryMarkdown: () => "done",
    t: (key: string) => key,
  };
}

test("projects the current review, FIFO queue, running work, and pending work from the snapshot", () => {
  const snapshot = parallelSnapshot();
  const source = task(snapshot);
  const before = JSON.stringify(snapshot);
  const writes = { count: 0 };
  const state = buildLoopGroupChatPanelStateWithDeps(source, deps(writes));
  const projection = state.loopPlus;

  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(writes.count, 0);
  assert.ok(projection?.ok);
  if (!projection?.ok) {
    return;
  }
  assert.equal(projection.phase, "reviewing");
  assert.equal(projection.activity, "reviewing");
  assert.equal(projection.currentReview?.subtaskId, "A");
  assert.equal(projection.currentReview?.attemptId, "a-1");
  assert.equal(projection.currentReview?.outcome, "completed");
  assert.deepEqual(projection.reviewQueue.map((item) => `${item.subtaskId}:${item.attemptId}`), ["B:b-1", "C:c-1"]);
  assert.deepEqual(projection.running.map((item) => `${item.subtaskId}:${item.attemptId}`), ["D:d-1"]);
  assert.deepEqual(projection.pending.map((item) => `${item.subtaskId}:${item.attemptId}`), ["E:e-1"]);
  assert.equal(projection.currentReviewCount, 1);
  assert.equal(projection.reviewQueueCount, 2);
  assert.equal(projection.visibleReviewCount, 3);
  assert.equal(projection.runningCount, 1);
  assert.equal(projection.pendingCount, 1);
  assert.equal(projection.seenAttempts.filter((item) => item.disposition === "reviewed").length, 0);
  assert.equal(state.task.currentRound, 4);
  assert.equal(state.rounds[0]?.loopRound, 4);
  assert.equal(state.rounds[0]?.status, "reviewing");
  assert.equal(state.rounds[0]?.activeSpeaker, undefined);
  assert.equal(state.rounds[0]?.completedAt, undefined);
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "main")?.status, "reviewing");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "A")?.status, "reviewing");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "C")?.status, "queued_review");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "D")?.status, "running");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "E")?.status, "pending");
  assert.equal(state.task.canStop, true);
  assert.equal(state.task.canSupplement, true);
  assert.equal(state.task.canContinue, false);
});

test("normalized duplicate subtask IDs preserve first reservation and status plus any blocked state", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const dispatch = scheduler.dispatch([spec("D", "d-1", "Delta")]);
  assert.equal(dispatch.started[0]?.attemptId, "d-1");
  const snapshot = scheduler.snapshot();
  const build = (subTasks: LoopTaskRecord["subTasks"]) => {
    const normalized = normalizeLoopTaskRecord(task(snapshot, { subTasks }));
    assert.ok(normalized);
    if (!normalized) throw new Error("Expected duplicate subtasks to normalize");
    return buildLoopGroupChatPanelStateWithDeps(normalized, deps());
  };
  const reservation = { attemptId: "d-1", state: "waiting" as const };
  const firstBlocked = build([
    { id: "D", title: "首条", status: "blocked", launchReservation: reservation, updatedAt: 11 },
    { id: "D", title: "末条", status: "running", updatedAt: 12 },
  ]);
  assert.ok(firstBlocked.loopPlus?.ok);
  if (!firstBlocked.loopPlus?.ok) return;
  assert.equal(firstBlocked.loopPlus.running[0]?.waitingForStorage, true);
  assert.equal(firstBlocked.loopPlus.running[0]?.interrupted, true);
  assert.equal(firstBlocked.loopPlus.runningCount, 0);
  assert.equal(firstBlocked.loopPlus.pendingCount, 1);
  assert.equal(firstBlocked.rounds[0]?.participants.find((item) => item.id === "D")?.status, "pending");
  assert.equal(firstBlocked.rounds[0]?.participants.find((item) => item.id === "D")?.summary, "等待任务存储确认启动");

  const lastBlocked = build([
    { id: "D", title: "首条", status: "running", launchReservation: reservation, updatedAt: 11 },
    { id: "D", title: "末条", status: "blocked", updatedAt: 12 },
  ]);
  assert.ok(lastBlocked.loopPlus?.ok);
  if (!lastBlocked.loopPlus?.ok) return;
  assert.equal(lastBlocked.loopPlus.running[0]?.interrupted, true);
  assert.equal(lastBlocked.rounds[0]?.participants.find((item) => item.id === "D")?.status, "pending");

  const noReservation = build([
    { id: "D", title: "首条", status: "running", updatedAt: 11 },
    { id: "D", title: "末条", status: "blocked", updatedAt: 12 },
  ]);
  assert.equal(noReservation.rounds[0]?.participants.find((item) => item.id === "D")?.status, "waiting_continuation");
});

test("dependency labels keep the last normalized duplicate subtask index", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(scheduler.dispatch([spec("B", "b-1")]).started[0]?.attemptId, "b-1");
  assert.equal(scheduler.dispatch([{ ...spec("A", "a-1"), dependsOn: ["B"] }]).started.length, 0);
  const normalized = normalizeLoopTaskRecord(task(scheduler.snapshot(), {
    subTasks: [
      { id: "B", title: "first", status: "running", updatedAt: 11 },
      { id: "A", title: "dependent", status: "pending", updatedAt: 12 },
      { id: "B", title: "last", status: "running", updatedAt: 13 },
    ],
  }));
  assert.ok(normalized);
  if (!normalized) return;
  const projection = projectLoopPlusPanel(normalized);
  assert.ok(projection?.ok);
  if (!projection?.ok) return;
  assert.deepEqual(projection.pending.find((item) => item.subtaskId === "A")?.blockingDependencyLabels, ["子任务 3"]);
});

test("keeps snapshot projection read-only while host ownership controls stop and continue", () => {
  const snapshot = parallelSnapshot();
  const before = JSON.stringify(snapshot);
  const writes = { count: 0 };
  const orphan = buildLoopGroupChatPanelStateWithDeps(task(snapshot), deps(writes, []));
  const wrongOwner = buildLoopGroupChatPanelStateWithDeps(task(snapshot), deps(writes, ["another-task"]));
  for (const state of [orphan, wrongOwner]) {
    assert.equal(state.loopPlus?.ok, true);
    assert.equal(state.loopPlus?.ok && state.loopPlus.runningCount, 1);
    assert.equal(state.task.canStop, true);
    assert.equal(state.task.canContinue, true);
  }
  const limited = buildLoopGroupChatPanelStateWithDeps(task(snapshot, {
    mainAiFailureLimitReached: true,
  }), deps(writes, []));
  assert.equal(limited.task.canContinue, true);
  assert.equal(limited.task.canSupplement, true);
  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(writes.count, 0);
});

test("shows an interrupted idle Loop+ task as paused and resumable", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const source = task(scheduler.snapshot(), {
    status: "stopped",
    runtimeInterrupted: true,
    loopPlusProgressPercent: 92,
  });
  const state = buildLoopGroupChatPanelStateWithDeps(source, deps({ count: 0 }, []));

  assert.equal(state.loopPlus?.ok, true);
  if (!state.loopPlus?.ok) return;
  assert.equal(state.loopPlus.phase, "idle");
  assert.equal(state.loopPlus.activity, "paused");
  assert.equal(state.rounds[0]?.participants.find((participant) => participant.id === "main")?.status, "paused");
  assert.equal(state.task.progressPercent, 92);
  assert.equal(state.task.canContinue, true);
});

test("reprompt shows the corrected title for the same subtask in the group chat", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("D", "d-1", "原始执行目标")]);
  const source = task(scheduler.snapshot(), {
    subTasks: [{ id: "D", title: "原始执行目标", status: "running", updatedAt: 14 }],
  });
  const before = buildLoopGroupChatPanelStateWithDeps(source, deps());
  assert.equal(before.rounds[0]?.participants.find((item) => item.id === "D")?.title, "子任务 1：原始执行目标");

  const nextTitle = "按补充要求修正执行目标";
  const controlled = scheduler.applyControls([{
    subtaskId: "D",
    action: "reprompt",
    replacement: spec("D", "d-2", nextTitle),
  }]);
  assert.equal(controlled.ok, true);
  source.loopPlus = scheduler.snapshot();
  source.subTasks[0] = { ...source.subTasks[0], title: nextTitle, updatedAt: 21 };
  const after = buildLoopGroupChatPanelStateWithDeps(source, deps());
  assert.equal(after.rounds[0]?.participants.find((item) => item.id === "D")?.title, `子任务 1：${nextTitle}`);
  assert.ok(after.loopPlus?.ok);
  if (after.loopPlus?.ok) {
    assert.equal(after.loopPlus.running[0]?.title, nextTitle);
    assert.equal(after.loopPlus.running[0]?.attemptId, "d-2");
  }
});

test("shows persisted overall progress in the Loop+ main member title and completes at 100 percent", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const base = task(scheduler.snapshot(), { subTasks: [] });
  for (const progressPercent of [0, 23, 99, -1, 100.5]) {
    const state = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot(), {
      subTasks: [],
      loopPlusProgressPercent: progressPercent,
    }), deps());
    const expected = Number.isInteger(progressPercent) && progressPercent >= 0 && progressPercent <= 99
      ? progressPercent
      : 0;
    assert.equal(state.rounds[0]?.participants.find((item) => item.id === "main")?.title, `主任务 ${expected}%`);
  }
  assert.equal(scheduler.complete().ok, true);
  const completed = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot(), {
    ...base,
    loopPlus: scheduler.snapshot(),
    status: "completed",
    loopPlusProgressPercent: 23,
  }), deps());
  assert.equal(completed.rounds[0]?.participants.find((item) => item.id === "main")?.title, "主任务 100%");
  const classic = buildLoopGroupChatPanelStateWithDeps(task(undefined, {
    ...base,
    schedulingMode: "classic",
    loopPlus: undefined,
    loopPlusProgressPercent: 23,
  }), deps());
  assert.equal(classic.rounds[0]?.participants.find((item) => item.id === "main")?.title, "主任务 0%");
  assert.equal(classic.task.progressPercent, 0);
});

test("projects classic Loop progress into the header and member title without reading Loop+ progress", () => {
  for (const status of ["running", "stopped", "error", "needs-review", "completed"] as const) {
    for (const progressPercent of [undefined, 0, 42, 99, 100, -1, 100.5]) {
      const state = buildLoopGroupChatPanelStateWithDeps(task(undefined, {
        schedulingMode: "classic",
        status,
        loopProgressPercent: progressPercent,
        loopPlusProgressPercent: 77,
      }), deps());
      const expected = status === "completed" ? 100
        : typeof progressPercent === "number" && Number.isInteger(progressPercent) && progressPercent >= 0 && progressPercent <= 100
          ? Math.min(progressPercent, 99) : 0;
      assert.equal(state.task.progressPercent, expected);
      assert.equal(state.rounds[0]?.participants.find((item) => item.id === "main")?.title, `主任务 ${expected}%`);
    }
  }
});

test("shows waiting instead of a generating main task while only executions are running", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const dispatched = scheduler.dispatch([spec("D", "d-1")]);
  assert.equal(dispatched.started.length, 1);
  const state = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot(), {
    subTasks: [{ id: "D", title: "Delta", status: "completed", updatedAt: 14 }],
  }), deps());
  const projection = state.loopPlus;
  assert.ok(projection?.ok);
  if (!projection?.ok) {
    return;
  }
  assert.equal(projection.phase, "waiting");
  assert.equal(projection.activity, "waiting");
  assert.equal(projection.currentReview, null);
  assert.equal(projection.reviewQueueCount, 0);
  assert.equal(projection.visibleReviewCount, 0);
  assert.equal(projection.runningCount, 1);
  assert.equal(state.rounds[0]?.activeSpeaker, undefined);
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "main")?.status, "waiting");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "D")?.status, "running");
});

test("does not present a review queue as complete when nothing is running", () => {
  const snapshot = queueWithoutRunningSnapshot();
  const state = buildLoopGroupChatPanelStateWithDeps(task(snapshot), deps());
  const projection = state.loopPlus;
  assert.ok(projection?.ok);
  if (!projection?.ok) {
    return;
  }
  assert.equal(projection.phase, "review_ready");
  assert.equal(projection.activity, "review_pending");
  assert.equal(projection.runningCount, 0);
  assert.equal(projection.pendingCount, 0);
  assert.equal(projection.currentReviewCount, 0);
  assert.equal(projection.reviewQueueCount, 2);
  assert.equal(projection.visibleReviewCount, 2);
  assert.deepEqual(projection.reviewQueue.map((item) => item.subtaskId), ["B", "C"]);
  assert.notEqual(projection.phase, "completed");
  assert.equal(state.rounds[0]?.status, "review_ready");
  assert.equal(state.rounds[0]?.completedAt, undefined);
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "A")?.status, "acceptance_passed");
  assert.equal(projection.seenAttempts.find((item) => item.attemptId === "a-1")?.outcome, "completed");
  assert.equal(projection.seenAttempts.find((item) => item.attemptId === "a-1")?.acceptance, "passed");
});

test("keeps a damaged or missing event-driven snapshot from looking idle or complete", () => {
  const missing = projectLoopPlusPanel(task(undefined));
  const absent = projectLoopPlusPanel(task(null));
  const broken = projectLoopPlusPanel(task({}));
  const classic = projectLoopPlusPanel(task(parallelSnapshot(), { schedulingMode: "classic" }));
  assert.equal(missing?.ok, false);
  assert.equal(absent?.ok, false);
  assert.equal(broken?.ok, false);
  assert.equal(classic, null);
  if (!missing || missing.ok || !absent || absent.ok || !broken || broken.ok) {
    return;
  }
  assert.equal(missing.error, "missing");
  assert.equal(absent.error, "missing");
  assert.match(broken.error, /Invalid Loop\+ scheduler snapshot/u);
  assert.equal(missing.phase, "invalid");
  assert.equal("reviewQueue" in missing, false);

  const ambiguous = parallelSnapshot();
  assert.ok(ambiguous.currentReview);
  ambiguous.currentReview.eventId = "loop-plus-finish:A:a-1";
  const invalidEvent = buildState(ambiguous);
  assert.equal(invalidEvent.loopPlus?.ok, false);
  if (!invalidEvent.loopPlus || invalidEvent.loopPlus.ok) {
    return;
  }
  assert.match(invalidEvent.loopPlus.error, /currentReview/u);
  assert.equal(invalidEvent.rounds[0]?.status, "invalid");
  assert.equal(invalidEvent.rounds[0]?.activeSpeaker, undefined);
  assert.equal(invalidEvent.rounds[0]?.participants.every((item) => item.status === "invalid"), true);
});

test("shows stopped and resumed snapshots without treating them as automatic review or completion", () => {
  const { stopped, resumed } = stoppedAndResumed();
  stopped.wakePending = true;
  const stoppedBefore = JSON.stringify(stopped);
  const stoppedState = buildState(stopped);
  assert.equal(JSON.stringify(stopped), stoppedBefore);
  const stoppedProjection = stoppedState.loopPlus;
  assert.ok(stoppedProjection?.ok);
  if (!stoppedProjection?.ok) {
    return;
  }
  assert.equal(stoppedProjection.phase, "stopped");
  assert.equal(stoppedProjection.activity, "stopped");
  assert.equal(stoppedProjection.wakePending, false);
  assert.equal(stoppedProjection.currentReview?.subtaskId, "A");
  assert.deepEqual(stoppedProjection.reviewQueue.map((item) => item.subtaskId), ["B"]);
  assert.equal(stoppedState.rounds[0]?.participants.find((item) => item.id === "main")?.status, "stopped");
  assert.equal(stoppedState.rounds[0]?.participants.find((item) => item.id === "A")?.status, "queued_review");
  assert.equal(stoppedState.rounds[0]?.activeSpeaker, undefined);

  const resumedState = buildState(resumed);
  const resumedProjection = resumedState.loopPlus;
  assert.ok(resumedProjection?.ok);
  if (!resumedProjection?.ok) {
    return;
  }
  assert.equal(resumedProjection.phase, "review_ready");
  assert.equal(resumedProjection.activity, "review_pending");
  assert.equal(resumedProjection.wakePending, true);
  assert.equal(resumedProjection.currentReview, null);
  assert.deepEqual(resumedProjection.reviewQueue.map((item) => `${item.subtaskId}:${item.attemptId}`), ["A:a-1", "B:b-1"]);
  assert.equal(resumedProjection.visibleReviewCount, 2);
  assert.notEqual(resumedProjection.phase, "completed");
  assert.notEqual(resumedProjection.phase, "stopped");
});

test("preserves retry attempt identity and does not change the classic main speaker", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const current = scheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(scheduler.submitReview(current.eventId).ok, true);
  const retried = scheduler.dispatch([spec("A", "a-2", "Alpha retry")]);
  assert.equal(retried.started[0]?.attemptId, "a-2");
  const retriedState = buildState(scheduler.snapshot());
  const retriedProjection = retriedState.loopPlus;
  assert.ok(retriedProjection?.ok);
  if (!retriedProjection?.ok) {
    return;
  }
  assert.deepEqual(
    retriedProjection.seenAttempts.map((item) => `${item.attemptId}:${item.disposition}`),
    ["a-1:reviewed", "a-2:open"],
  );
  assert.equal(retriedProjection.running[0]?.attemptId, "a-2");
  assert.equal(retriedState.rounds[0]?.participants.find((item) => item.id === "A")?.status, "running");

  const classicTask = task(parallelSnapshot(), {
    schedulingMode: undefined,
    subTasks: [],
    activeSubtaskIds: [],
  });
  const classic = buildLoopGroupChatPanelStateWithDeps(classicTask, { ...deps(), mainModelRunning: true });
  assert.equal(classic.loopPlus, undefined);
  assert.equal(classic.rounds[0]?.activeSpeaker?.kind, "main");
  assert.equal(classic.rounds[0]?.participants.find((item) => item.id === "main")?.status, "running");
  assert.equal(classic.rounds[0]?.status, "running");

  const idleClassic = buildLoopGroupChatPanelStateWithDeps(classicTask, { ...deps(), mainModelRunning: false });
  assert.equal(idleClassic.rounds[0]?.activeSpeaker, undefined);
  assert.equal(idleClassic.rounds[0]?.participants.find((item) => item.id === "main")?.status, "waiting");
});

test("distinguishes an idle validated snapshot from a fully closed Loop+ task", () => {
  const idleScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const idle = buildState(idleScheduler.snapshot());
  assert.equal(idle.loopPlus?.ok, true);
  if (!idle.loopPlus?.ok) {
    return;
  }
  assert.equal(idle.loopPlus.phase, "idle");
  assert.equal(idle.loopPlus.activity, "idle");
  assert.equal(idle.loopPlus.visibleReviewCount, 0);
  assert.notEqual(idle.loopPlus.phase, "completed");

  const completed = idleScheduler.complete();
  assert.equal(completed.ok, true);
  const closed = buildState(idleScheduler.snapshot());
  assert.equal(closed.loopPlus?.ok, true);
  if (!closed.loopPlus?.ok) {
    return;
  }
  assert.equal(closed.loopPlus.phase, "completed");
  assert.equal(closed.loopPlus.activity, "completed");
  assert.equal(closed.rounds[0]?.completedAt, 20);
});

function buildState(loopPlus: unknown): ReturnType<typeof buildLoopGroupChatPanelStateWithDeps> {
  return buildLoopGroupChatPanelStateWithDeps(task(loopPlus), deps());
}

test("shows needs-review and error as a display pause without hiding the kernel phase or queue", () => {
  const heldScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(heldScheduler, "A", "a-1");
  dispatchAndFinish(heldScheduler, "B", "b-1");
  assert.equal(heldScheduler.dispatch([spec("D", "d-1")]).started.length, 1);
  assert.equal(heldScheduler.dispatch([spec("E", "e-1")]).started.length, 0);
  const heldSnapshot = heldScheduler.snapshot();
  const heldBefore = JSON.stringify(heldSnapshot);
  const writes = { count: 0 };
  const held = buildLoopGroupChatPanelStateWithDeps(task(heldSnapshot, {
    status: "needs-review",
    activeSubtaskIds: [],
  }), deps(writes));
  assert.equal(JSON.stringify(heldSnapshot), heldBefore);
  assert.equal(writes.count, 0);
  const heldProjection = held.loopPlus;
  assert.ok(heldProjection?.ok);
  if (!heldProjection?.ok) {
    return;
  }
  assert.equal(heldProjection.phase, "reviewing");
  assert.equal(heldProjection.activity, "paused");
  assert.equal(heldProjection.currentReview?.subtaskId, "A");
  assert.equal(heldProjection.currentReview?.attemptId, "a-1");
  assert.deepEqual(heldProjection.reviewQueue.map((item) => item.subtaskId), ["B"]);
  assert.deepEqual(heldProjection.running.map((item) => item.subtaskId), ["D"]);
  assert.deepEqual(heldProjection.pending.map((item) => item.subtaskId), ["E"]);
  assert.equal(heldProjection.currentReviewCount, 1);
  assert.equal(heldProjection.reviewQueueCount, 1);
  assert.equal(heldProjection.visibleReviewCount, 2);
  assert.equal(heldProjection.runningCount, 1);
  assert.equal(heldProjection.pendingCount, 1);
  assert.equal(held.rounds[0]?.status, "reviewing");
  assert.equal(held.rounds[0]?.activeSpeaker, undefined);
  assert.equal(held.rounds[0]?.participants.find((item) => item.id === "main")?.status, "paused");
  assert.equal(held.rounds[0]?.participants.find((item) => item.id === "A")?.status, "queued_review");
  assert.equal(held.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");
  assert.equal(held.rounds[0]?.participants.find((item) => item.id === "D")?.status, "running");
  assert.equal(held.rounds[0]?.participants.find((item) => item.id === "E")?.status, "pending");
  assert.equal(held.task.canContinue, true);
  assert.equal(held.task.canStop, true);

  const errored = buildLoopGroupChatPanelStateWithDeps(task(heldSnapshot, { status: "error" }), deps(writes));
  assert.equal(errored.task.status, "error");
  assert.ok(errored.loopPlus?.ok);
  assert.equal(errored.loopPlus.activity, "paused");
  assert.equal(errored.loopPlus.currentReview?.subtaskId, "A");
  assert.deepEqual(errored.loopPlus.reviewQueue.map((item) => item.subtaskId), ["B"]);
  assert.deepEqual(errored.loopPlus.activeReviewEventIds, [errored.loopPlus.currentReview?.eventId]);
  assert.equal(errored.rounds[0]?.participants.find((item) => item.id === "main")?.status, "paused");
  assert.equal(errored.rounds[0]?.participants.find((item) => item.id === "A")?.status, "queued_review");
  assert.equal(errored.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");
  assert.equal(JSON.stringify(heldSnapshot), heldBefore);
  assert.equal(writes.count, 0);

  const inactive = buildLoopGroupChatPanelStateWithDeps(task(heldSnapshot, {}, []), deps());
  assert.equal(inactive.loopPlus?.activity, "review_pending");
  assert.equal(inactive.rounds[0]?.participants.find((item) => item.id === "A")?.status, "queued_review");
  assert.equal(inactive.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");

  const continued = buildLoopGroupChatPanelStateWithDeps(task(heldSnapshot, {
    status: "running",
    activeSubtaskIds: [],
  }), deps());
  assert.equal(JSON.stringify(heldSnapshot), heldBefore);
  const continuedProjection = continued.loopPlus;
  assert.ok(continuedProjection?.ok);
  if (!continuedProjection?.ok) {
    return;
  }
  assert.equal(continuedProjection.phase, "reviewing");
  assert.equal(continuedProjection.activity, "reviewing");
  assert.equal(continuedProjection.visibleReviewCount, 2);
  assert.equal(continued.rounds[0]?.participants.find((item) => item.id === "main")?.status, "reviewing");
  assert.equal(continued.rounds[0]?.participants.find((item) => item.id === "A")?.status, "reviewing");
  assert.equal(continued.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");
  assert.equal(continued.rounds[0]?.activeSpeaker, undefined);

  const queueScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(queueScheduler, "A", "a-1");
  dispatchAndFinish(queueScheduler, "B", "b-1");
  const current = queueScheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(queueScheduler.submitReview(current.eventId).ok, true);
  const queueSnapshot = queueScheduler.snapshot();
  const queueBefore = JSON.stringify(queueSnapshot);
  const queued = buildLoopGroupChatPanelStateWithDeps(task(queueSnapshot, {
    status: "error",
    activeSubtaskIds: [],
  }), deps());
  assert.equal(JSON.stringify(queueSnapshot), queueBefore);
  const queuedProjection = queued.loopPlus;
  assert.ok(queuedProjection?.ok);
  if (!queuedProjection?.ok) {
    return;
  }
  assert.equal(queuedProjection.phase, "review_ready");
  assert.equal(queuedProjection.activity, "paused");
  assert.equal(queuedProjection.currentReview, null);
  assert.deepEqual(queuedProjection.reviewQueue.map((item) => `${item.subtaskId}:${item.attemptId}`), ["B:b-1"]);
  assert.equal(queuedProjection.visibleReviewCount, 1);
  assert.equal(queuedProjection.runningCount, 0);
  assert.equal(queued.rounds[0]?.status, "review_ready");
  assert.equal(queued.rounds[0]?.activeSpeaker, undefined);
  assert.equal(queued.rounds[0]?.participants.find((item) => item.id === "main")?.status, "paused");
  assert.equal(queued.rounds[0]?.participants.find((item) => item.id === "B")?.status, "queued_review");
  const queueContinued = buildLoopGroupChatPanelStateWithDeps(task(queueSnapshot, {
    status: "running",
    activeSubtaskIds: [],
  }), deps());
  assert.equal(JSON.stringify(queueSnapshot), queueBefore);
  assert.equal(queueContinued.loopPlus?.ok, true);
  if (!queueContinued.loopPlus?.ok) {
    return;
  }
  assert.equal(queueContinued.loopPlus.phase, "review_ready");
  assert.equal(queueContinued.loopPlus.activity, "review_pending");
  assert.equal(queueContinued.loopPlus.visibleReviewCount, 1);

  const waitingScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(waitingScheduler.dispatch([spec("D", "d-1")]).started.length, 1);
  const waitingPaused = buildLoopGroupChatPanelStateWithDeps(task(waitingScheduler.snapshot(), {
    status: "needs-review",
    activeSubtaskIds: [],
  }), deps());
  assert.equal(waitingPaused.loopPlus?.ok, true);
  if (!waitingPaused.loopPlus?.ok) {
    return;
  }
  assert.equal(waitingPaused.loopPlus.phase, "waiting");
  assert.equal(waitingPaused.loopPlus.activity, "paused");
  assert.equal(waitingPaused.loopPlus.runningCount, 1);
  assert.equal(waitingPaused.loopPlus.visibleReviewCount, 0);
  assert.equal(waitingPaused.rounds[0]?.activeSpeaker, undefined);

  const { stopped } = stoppedAndResumed();
  const stoppedState = buildLoopGroupChatPanelStateWithDeps(task(stopped, { status: "needs-review" }), deps());
  assert.equal(stoppedState.loopPlus?.ok, true);
  if (!stoppedState.loopPlus?.ok) {
    return;
  }
  assert.equal(stoppedState.loopPlus.phase, "stopped");
  assert.equal(stoppedState.loopPlus.activity, "stopped");
  assert.equal(stoppedState.loopPlus.currentReview?.subtaskId, "A");
  assert.deepEqual(stoppedState.loopPlus.reviewQueue.map((item) => item.subtaskId), ["B"]);

  const completedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(completedScheduler.complete().ok, true);
  const completed = buildLoopGroupChatPanelStateWithDeps(task(completedScheduler.snapshot(), {
    status: "error",
  }), deps());
  assert.equal(completed.loopPlus?.ok, true);
  if (!completed.loopPlus?.ok) {
    return;
  }
  assert.equal(completed.loopPlus.phase, "completed");
  assert.equal(completed.loopPlus.activity, "completed");

  const missing = projectLoopPlusPanel(task(undefined, { status: "error" }));
  const broken = projectLoopPlusPanel(task({}, { status: "needs-review" }));
  assert.equal(missing?.ok, false);
  assert.equal(broken?.ok, false);
  if (!missing || missing.ok || !broken || broken.ok) {
    return;
  }
  assert.equal(missing.activity, "invalid");
  assert.equal(missing.phase, "invalid");
  assert.equal(missing.error, "missing");
  assert.equal("reviewQueue" in missing, false);
  assert.match(broken.error, /Invalid Loop\+ scheduler snapshot/u);

  const classic = buildLoopGroupChatPanelStateWithDeps(task(heldSnapshot, {
    schedulingMode: undefined,
    status: "needs-review",
    subTasks: [],
    activeSubtaskIds: [],
  }), deps());
  assert.equal(classic.loopPlus, undefined);
  assert.equal(classic.rounds[0]?.activeSpeaker, undefined);
  assert.equal(classic.rounds[0]?.status, "needs-review");

});

test("projects a failed reviewed execution as acceptance_failed and keeps a legacy snapshot binary", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(scheduler.dispatch([spec("B", "b-1")]).started.length, 1);
  assert.equal(scheduler.finish({
    subtaskId: "B",
    attemptId: "b-1",
    outcome: "failed",
  }).applied, true);
  const current = scheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(scheduler.submitReview(current.eventId).ok, true);
  const failed = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot()), deps());
  assert.equal(failed.loopPlus?.ok, true);
  if (!failed.loopPlus?.ok) {
    return;
  }
  assert.equal(failed.loopPlus.seenAttempts.find((item) => item.attemptId === "b-1")?.acceptance, "failed");
  assert.equal(failed.rounds[0]?.participants.find((item) => item.id === "B")?.status, "acceptance_failed");

  const legacy = scheduler.snapshot();
  delete legacy.seenAttempts.find((item) => item.attemptId === "b-1")?.outcome;
  const legacyState = buildLoopGroupChatPanelStateWithDeps(task(legacy, {
    subTasks: [{ id: "B", title: "Bravo", status: "blocked", updatedAt: 12 }],
  }), deps());
  assert.equal(legacyState.loopPlus?.ok, true);
  if (!legacyState.loopPlus?.ok) {
    return;
  }
  assert.equal(legacyState.loopPlus.seenAttempts.find((item) => item.attemptId === "b-1")?.acceptance, "failed");
  assert.equal(legacyState.rounds[0]?.participants.find((item) => item.id === "B")?.status, "acceptance_failed");
});

test("shows a failed delivery awaiting its repair while preserving its acceptance verdict", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(scheduler.dispatch([spec("A", "a-1")]).started.length, 1);
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-1", outcome: "completed" }).applied, true);
  const current = scheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(submitAcceptance(scheduler, current.eventId, "failed").ok, true);
  const state = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot()), deps());
  assert.equal(state.loopPlus?.ok, true);
  if (!state.loopPlus?.ok) {
    return;
  }
  assert.equal(state.loopPlus.seenAttempts.find((item) => item.attemptId === "a-1")?.outcome, "completed");
  assert.equal(state.loopPlus.seenAttempts.find((item) => item.attemptId === "a-1")?.acceptance, "failed");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "A")?.status, "waiting_repair");

  const passed = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(passed.dispatch([spec("A", "a-2")]).started.length, 1);
  assert.equal(passed.finish({ subtaskId: "A", attemptId: "a-2", outcome: "completed" }).applied, true);
  const passedCurrent = passed.snapshot().currentReview;
  assert.ok(passedCurrent);
  assert.equal(submitAcceptance(passed, passedCurrent.eventId, "passed").ok, true);
  const passedState = buildLoopGroupChatPanelStateWithDeps(task(passed.snapshot()), deps());
  assert.equal(passedState.loopPlus?.ok, true);
  if (!passedState.loopPlus?.ok) {
    return;
  }
  assert.equal(passedState.loopPlus.seenAttempts.find((item) => item.attemptId === "a-2")?.acceptance, "passed");
  assert.equal(passedState.rounds[0]?.participants.find((item) => item.id === "A")?.status, "acceptance_passed");
});

test("shows a closed Loop+ subtask as closed even after an older acceptance", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(scheduler.dispatch([spec("A", "a-1", "Alpha")]).started.length, 1);
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-1", outcome: "completed" }).applied, true);
  const reviewed = scheduler.snapshot().currentReview;
  assert.ok(reviewed);
  assert.equal(scheduler.submitReview(reviewed.eventId).ok, true);
  assert.equal(scheduler.dispatch([spec("A", "a-2", "Alpha")]).started.length, 1);
  assert.equal(scheduler.applyControls([{ subtaskId: "A", action: "close" }]).ok, true);
  const state = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "blocked", updatedAt: 12 }],
  }), deps());
  assert.equal(state.loopPlus?.ok, true);
  if (!state.loopPlus?.ok) {
    return;
  }
  assert.equal(state.loopPlus.seenAttempts.find((item) => item.attemptId === "a-2")?.disposition, "closed");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "A")?.status, "closed");
});

test("撤销验收在恢复后仍显示独立状态和撤销原因", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const eventId = scheduler.snapshot().currentReview!.eventId;
  assert.equal(submitAcceptance(scheduler, eventId, "cancelled").ok, true);
  const restored = JSON.parse(JSON.stringify(scheduler.snapshot()));
  const state = buildLoopGroupChatPanelStateWithDeps(task(restored), deps());
  assert.equal(state.loopPlus?.ok, true);
  if (!state.loopPlus?.ok) return;
  assert.equal(state.loopPlus.visibleReviewCount, 0);
  assert.equal(state.loopPlus.seenAttempts[0].acceptanceReason, "需求变更，不再交付");
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "A")?.status, "acceptance_cancelled");
});

test("counts only a live uninterrupted repair and keeps other phases out of repairing", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const subTasks: LoopTaskRecord["subTasks"] = [
    { id: "A", title: "Alpha", status: "running", updatedAt: 11 },
    { id: "B", title: "Bravo", status: "running", updatedAt: 12 },
    { id: "C", title: "Charlie", status: "pending", updatedAt: 13 },
  ];
  const statusOf = (state: ReturnType<typeof buildLoopGroupChatPanelStateWithDeps>, id: string) => (
    state.rounds[0]?.participants.find((item) => item.id === id)?.status
  );
  const project = (snapshot = scheduler.snapshot(), tasks = subTasks, localExecutionInactive = false) => {
    const state = buildLoopGroupChatPanelStateWithDeps(task(snapshot, { subTasks: tasks }, []), {
      ...deps(),
      ...(localExecutionInactive ? { localExecutionInactive: true } : {}),
    });
    assert.equal(state.loopPlus?.ok, true);
    if (!state.loopPlus?.ok) throw new Error("expected a valid Loop+ projection");
    return { state, projection: state.loopPlus };
  };
  dispatchAndFinish(scheduler, "A", "a-1");
  const firstReview = scheduler.snapshot().currentReview;
  assert.ok(firstReview);
  assert.equal(submitAcceptance(scheduler, firstReview.eventId, "failed").ok, true);
  const sharedFiles = ["src/shared.ts"];
  assert.equal(scheduler.dispatch([{ ...spec("B", "b-1"), writeFiles: sharedFiles }]).started.length, 1);
  assert.equal(scheduler.dispatch([{ ...spec("A", "a-2"), writeFiles: sharedFiles }]).started.length, 0);
  assert.equal(scheduler.dispatch([{ ...spec("C", "c-1"), writeFiles: sharedFiles }]).started.length, 0);

  const pending = project();
  assert.equal(pending.projection.running.find((item) => item.attemptId === "b-1")?.repairing, undefined);
  assert.equal(pending.projection.pending.find((item) => item.attemptId === "a-2")?.repairing, true);
  assert.equal(pending.projection.pending.find((item) => item.attemptId === "c-1")?.repairing, undefined);
  assert.equal(pending.projection.currentReview, null);
  assert.equal(pending.projection.reviewQueue.every((item) => item.repairRound === undefined), true);
  assert.equal(statusOf(pending.state, "A"), "waiting_repair");
  assert.equal(statusOf(pending.state, "B"), "running");
  assert.equal(statusOf(pending.state, "C"), "pending");

  assert.equal(scheduler.finish({ subtaskId: "B", attemptId: "b-1", outcome: "completed" }).applied, true);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "a-2");
  const running = project();
  assert.equal(running.projection.running.find((item) => item.attemptId === "a-2")?.repairing, true);
  assert.equal(running.projection.running.find((item) => item.attemptId === "a-2")?.interrupted, undefined);
  assert.equal(running.projection.pending.find((item) => item.attemptId === "c-1")?.repairing, undefined);
  assert.equal(running.projection.repairRoundsBySubtask?.A, 1);
  assert.equal(statusOf(running.state, "A"), "repairing");
  assert.equal(statusOf(running.state, "B"), "queued_review");
  assert.equal(statusOf(running.state, "C"), "pending");
  const bravoReview = [running.projection.currentReview, ...running.projection.reviewQueue]
    .find((item) => item?.subtaskId === "B");
  assert.equal(bravoReview?.repairRound, undefined);

  const blocked = subTasks.map((item) => item.id === "A" ? { ...item, status: "blocked" as const } : item);
  const interrupted = project(scheduler.snapshot(), blocked);
  assert.equal(interrupted.projection.running.find((item) => item.attemptId === "a-2")?.interrupted, true);
  assert.equal(interrupted.projection.running.find((item) => item.attemptId === "a-2")?.repairing, undefined);
  assert.equal(statusOf(interrupted.state, "A"), "waiting_continuation");

  const inactive = project(scheduler.snapshot(), subTasks, true);
  assert.equal(inactive.projection.running.every((item) => item.repairing !== true && item.interrupted === true), true);
  assert.equal(statusOf(inactive.state, "A"), "waiting_continuation");

  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-2", outcome: "completed" }).applied, true);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "c-1");
  const awaiting = project();
  assert.equal(awaiting.projection.running.some((item) => item.repairing), false);
  assert.equal(awaiting.projection.pending.some((item) => item.repairing), false);
  const repairReview = [awaiting.projection.currentReview, ...awaiting.projection.reviewQueue]
    .find((item) => item?.attemptId === "a-2");
  assert.equal(repairReview?.repairRound, 1);
  assert.equal(statusOf(awaiting.state, "A"), "queued_review");
  assert.equal(statusOf(awaiting.state, "C"), "running");

  const ahead = scheduler.snapshot().currentReview;
  assert.equal(ahead?.subtaskId, "B");
  assert.ok(ahead);
  assert.equal(submitAcceptance(scheduler, ahead.eventId, "passed").ok, true);
  const claimed = scheduler.claimNextReview();
  assert.equal(claimed.item?.attemptId, "a-2");
  assert.equal(submitAcceptance(scheduler, claimed.item!.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([{ ...spec("A", "a-3"), writeFiles: sharedFiles }]).started.length, 0);
  const stillQueued = project();
  assert.equal(stillQueued.projection.pending.find((item) => item.attemptId === "a-3")?.repairing, true);
  assert.equal(statusOf(stillQueued.state, "A"), "waiting_repair");
  assert.equal(statusOf(stillQueued.state, "C"), "running");

  assert.equal(scheduler.finish({ subtaskId: "C", attemptId: "c-1", outcome: "completed" }).applied, true);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "a-3");
  const charlie = scheduler.snapshot().currentReview;
  assert.equal(charlie?.attemptId, "c-1");
  assert.ok(charlie);
  assert.equal(submitAcceptance(scheduler, charlie.eventId, "passed").ok, true);
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-3", outcome: "failed" }).applied, true);
  const second = scheduler.claimNextReview();
  assert.equal(second.item?.attemptId, "a-3");
  assert.equal(submitAcceptance(scheduler, second.item!.eventId, "failed").ok, false);
  assert.equal(submitAcceptance(scheduler, second.item!.eventId, "failed", [
    { title: "解析", prompt: "校验输入", verification: "空输入报错" },
    { title: "转换", prompt: "转换数据", verification: "输出保序" },
  ]).ok, true);
  const historical = project();
  assert.equal(historical.projection.running.some((item) => item.repairing), false);
  assert.equal(historical.projection.pending.some((item) => item.repairing), false);
  assert.equal(historical.projection.repairRoundsBySubtask?.A, 2);
  assert.equal(statusOf(historical.state, "A"), "waiting_split");
  assert.equal(historical.projection.seenAttempts.find((item) => item.attemptId === "a-3")?.acceptance, "failed");
  assert.equal([historical.projection.currentReview, ...historical.projection.reviewQueue]
    .every((item) => item?.repairRound === undefined || item.attemptId !== "a-1"), true);
  assert.equal(historical.projection.currentReview?.attemptId === "a-3"
    || historical.projection.reviewQueue.some((item) => item.attemptId === "a-3"), false);
});

test("keeps a reprompted repair in the same round and ignores ordinary or closed replacements", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const subTasks: LoopTaskRecord["subTasks"] = [
    { id: "A", title: "Alpha", status: "running", updatedAt: 11 },
    { id: "B", title: "Bravo", status: "running", updatedAt: 12 },
  ];
  const project = (tasks: LoopTaskRecord["subTasks"] = subTasks, localExecutionInactive = false) => {
    const state = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot(), { subTasks: tasks }, []), {
      ...deps(),
      ...(localExecutionInactive ? { localExecutionInactive: true } : {}),
    });
    assert.equal(state.loopPlus?.ok, true);
    if (!state.loopPlus?.ok) throw new Error("expected a valid Loop+ projection");
    return {
      projection: state.loopPlus,
      status: (id: string) => state.rounds[0]?.participants.find((item) => item.id === id)?.status,
    };
  };
  const reprompt = (subtaskId: string, attemptId: string) => scheduler.applyControls([{
    subtaskId,
    action: "reprompt",
    replacement: spec(subtaskId, attemptId),
  }]);

  dispatchAndFinish(scheduler, "A", "a-1");
  const failed = scheduler.snapshot().currentReview;
  assert.ok(failed);
  assert.equal(submitAcceptance(scheduler, failed.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([spec("B", "b-1")]).started.length, 1);
  assert.equal(scheduler.dispatch([{ ...spec("A", "a-2"), dependsOn: ["B"] }]).started.length, 0);
  assert.equal(reprompt("A", "a-3").ok, true);
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "a-3")?.replacesAttemptId, "a-2");
  const queued = project();
  assert.equal(queued.projection.pending.find((item) => item.attemptId === "a-3")?.repairing, true);
  assert.equal(queued.status("A"), "waiting_repair");
  assert.equal(queued.status("B"), "running");

  assert.equal(scheduler.finish({ subtaskId: "B", attemptId: "b-1", outcome: "completed" }).applied, true);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "a-3");
  const running = project();
  assert.equal(running.projection.running.find((item) => item.attemptId === "a-3")?.repairing, true);
  assert.equal(running.projection.repairRoundsBySubtask?.A, 1);
  assert.equal(running.status("A"), "repairing");

  const blocked = subTasks.map((item) => item.id === "A" ? { ...item, status: "blocked" as const } : item);
  const interrupted = project(blocked);
  assert.equal(interrupted.projection.running.find((item) => item.attemptId === "a-3")?.repairing, undefined);
  assert.equal(interrupted.projection.running.find((item) => item.attemptId === "a-3")?.interrupted, true);
  assert.equal(interrupted.status("A"), "waiting_continuation");
  const inactive = project(subTasks, true);
  assert.equal(inactive.projection.running.find((item) => item.attemptId === "a-3")?.repairing, undefined);
  assert.equal(inactive.status("A"), "waiting_continuation");

  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-3", outcome: "completed" }).applied, true);
  const awaiting = project();
  const repairReview = [awaiting.projection.currentReview, ...awaiting.projection.reviewQueue]
    .find((item) => item?.attemptId === "a-3");
  assert.equal(repairReview?.repairRound, 1);
  assert.equal(awaiting.status("A"), "queued_review");
  assert.equal(awaiting.projection.running.some((item) => item.repairing), false);

  const ahead = scheduler.snapshot().currentReview;
  assert.equal(ahead?.attemptId, "b-1");
  assert.ok(ahead);
  assert.equal(submitAcceptance(scheduler, ahead.eventId, "passed").ok, true);
  const claimed = scheduler.claimNextReview();
  assert.equal(claimed.item?.attemptId, "a-3");
  assert.equal(submitAcceptance(scheduler, claimed.item!.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([spec("A", "a-4")]).started.length, 1);
  assert.equal(reprompt("A", "a-5").ok, true);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "a-5");
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "a-5")?.replacesAttemptId, "a-4");
  const second = project();
  assert.equal(second.projection.running.find((item) => item.attemptId === "a-5")?.repairing, true);
  assert.equal(second.projection.repairRoundsBySubtask?.A, 2);
  assert.equal(second.status("A"), "repairing");
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-5", outcome: "completed" }).applied, true);
  const recheck = project();
  assert.equal([recheck.projection.currentReview, ...recheck.projection.reviewQueue]
    .find((item) => item?.attemptId === "a-5")?.repairRound, 2);
  assert.equal(recheck.status("A"), "queued_review");

  const ordinary = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(ordinary.dispatch([spec("C", "c-1")]).started.length, 1);
  assert.equal(ordinary.applyControls([{
    subtaskId: "C",
    action: "reprompt",
    replacement: spec("C", "c-2"),
  }]).ok, true);
  const ordinaryState = buildLoopGroupChatPanelStateWithDeps(task(ordinary.snapshot(), {
    subTasks: [{ id: "C", title: "Charlie", status: "running", updatedAt: 13 }],
  }, []), deps());
  assert.equal(ordinaryState.loopPlus?.ok, true);
  if (!ordinaryState.loopPlus?.ok) return;
  assert.equal(ordinaryState.loopPlus.running[0]?.repairing, undefined);
  assert.equal(ordinaryState.loopPlus.repairRoundsBySubtask, undefined);
  assert.equal(ordinaryState.rounds[0]?.participants.find((item) => item.id === "C")?.status, "running");

  const closed = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(closed, "A", "a-1");
  const closedReview = closed.snapshot().currentReview;
  assert.ok(closedReview);
  assert.equal(submitAcceptance(closed, closedReview.eventId, "failed").ok, true);
  assert.equal(closed.dispatch([spec("A", "a-2")]).started.length, 1);
  assert.equal(closed.applyControls([{ subtaskId: "A", action: "close" }]).ok, true);
  assert.equal(closed.dispatch([spec("A", "a-4")]).started.length, 1);
  assert.equal(closed.snapshot().seenAttempts.find((item) => item.attemptId === "a-4")?.replacesAttemptId, undefined);
  const independent = buildLoopGroupChatPanelStateWithDeps(task(closed.snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "running", updatedAt: 14 }],
  }, []), deps());
  assert.equal(independent.loopPlus?.ok, true);
  if (!independent.loopPlus?.ok) return;
  assert.equal(independent.loopPlus.running[0]?.attemptId, "a-4");
  assert.equal(independent.loopPlus.running[0]?.repairing, undefined);
  assert.equal(independent.rounds[0]?.participants.find((item) => item.id === "A")?.status, "running");
});
