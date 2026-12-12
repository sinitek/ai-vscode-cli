import { withLoopBlockerFixture, loopBlockerFixture } from "../loopBlockerFixture";
import { buildLoopBlockerSummary } from "../../loopBlocker";
import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as identityCatalog from "../../loopTaskIdentityCatalog";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import { createLoopSupplementAppender } from "../../extensionHost/loopSupplementAppend";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import { LOOP_PLUS_DECISION_SUBTASK_MAX } from "../../loopPlusDecision";
import type { LoopPlusRepairAnalysis } from "../../loopPlusRepairAnalysis";
import { projectLoopPlusPanel } from "../../loopPlusPanelProjection";
import { withLoopPlusMainAdmission } from "../../extensionHost/loopPlusMainAdmission";
import { setTimeout as delay } from "node:timers/promises";

import {
  createLoopPlusOrchestrationHost,
  evaluateLoopPlusLaunchGate,
  LOOP_PLUS_CONSUMER_FAILURE_SUMMARY,
  projectLoopPlusSubtaskRecord,
  projectLoopPlusSubtaskRecords,
  resolveLoopPlusEntry,
  resolveLoopPlusPauseFinalSummary,
  type LoopPlusAttemptRequest,
  type LoopPlusAttemptResult,
  type LoopPlusMainHandle,
  type LoopPlusMainRequest,
  type LoopPlusOrchestrationDeps,
  type LoopPlusPromptTarget,
  type LoopPlusRunOptions,
  type LoopPlusRunResult,
} from "../../extensionHost/loopPlusOrchestration";
import { LoopPlusUpdateUnconfirmedError, summarizeLoopPlusProtocolRejection } from "../../extensionHost/loopPlusDiagnostics";
import { loopPlusFrozenBatchKey, loopPlusProtocolBranchDiagnostic } from "../../loopPlusProtocolDiagnostics";
import { buildLoopPlusProtocolPauseSummary } from "../../loopPlusProtocolRepair";
import { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "../../loopPlusAcceptancePlan";
import { buildLoopGroupChatFinalStatusSection } from "../../loopFinalSummary";
import { readLoopGroupChatAcceptanceTime } from "../../loopGroupChatAcceptance";
import type { LoopPlusSubtaskChatNotice } from "../../extensionHost/loopPlusSubtaskChat";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler, type LoopPlusSchedulerSnapshot, type LoopPlusSeenAttempt } from "../../loopPlusScheduler";
import { normalizeLoopTaskRecord, OrdinaryUpdateIdentityLockBusy, type LoopSubtaskDecision, type LoopTaskRecord } from "../../loopTaskStore";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION } from "../../loopPlusAcceptancePolicy";
import { writeLoopPlusDecisionReceipt } from "../../loopPlusDecisionReceipt";
import { loopPlusAcceptanceChecksFixture, loopPlusReviewVerdictFixture, withLoopPlusAcceptReviews } from "../loopPlusAcceptFixture";
import { helperContextFromPrompt, invokeDecisionHelper, withDecisionHelperHome } from "../loopPlusDecisionHelperFixture";
import { loopSubtaskAutoCompactions, scheduleAutoCompactAfterPrompt } from "../../loopSubtaskAutoCompact";
import { startLoopWaitWatchdog } from "../../loopWaitWatchdog";
import { createLoopOrphanNoticeReceiver } from "../../extensionHost/loopOrphanNoticeReceiver";
import type { ChatMessage } from "../../webview/types";
import { createRunStatusHarness } from "../webview/tabRunStatusHarness";
import {
  loopClarificationScope,
  submitOrchestratorClarification,
  rejectOrchestratorClarification,
} from "../../orchestratorClarification";

test("Loop+ launch gate and single projection scale by one snapshot and one target record", () => {
  const defaultConcurrency = LOOP_PLUS_DECISION_SUBTASK_MAX;
  const gateBase = createLoopPlusScheduler({ maxConcurrency: defaultConcurrency }).snapshot();
  const gateSnapshot = { ...gateBase, running: [{ subtaskId: "target", attemptId: "attempt-target" } as never] };
  const launchInput = {
    stopRequested: false, autoPaused: false, released: false,
    currentEpoch: 3, epoch: 3, mainGeneration: 5, currentMainGeneration: 5,
    hasAttempt: false, attemptId: "attempt-target", snapshot: () => gateSnapshot,
  };
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, stopRequested: true, snapshot: () => { throw new Error("stop short-circuits snapshot"); } }), "stop");
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, snapshot: () => ({ ...gateSnapshot, parentStopped: true }) }), "stop");
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, autoPaused: true }), "pause");
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, currentEpoch: 4 }), "stale");
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, released: true }), "stale");
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, snapshot: () => ({ ...gateSnapshot, completed: true }) }), "stale");
  assert.equal(evaluateLoopPlusLaunchGate({ ...launchInput, hasAttempt: true }), "stale");
  for (const historicalCount of [100, 1_000]) {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: defaultConcurrency });
    const base = scheduler.snapshot();
    const running = [{ subtaskId: "target", attemptId: "attempt-target", title: "target", conflictGroup: null, writeFiles: [], state: "running" }] as unknown as LoopPlusSchedulerSnapshot["running"];
    const history = Array.from({ length: historicalCount }, (_, index) => ({
      subtaskId: `history-${index}`,
      attemptId: `attempt-${index}`,
      disposition: "reported",
      outcome: "completed",
      acceptance: "pending",
    } as unknown as LoopPlusSeenAttempt));
    history[historicalCount - 1] = { ...history[historicalCount - 1], subtaskId: "target" };
    const snapshot = { ...base, running, seenAttempts: history };

    let snapshotCalls = 0;
    const gate = evaluateLoopPlusLaunchGate({
      stopRequested: false, autoPaused: false, released: false,
      currentEpoch: 3, epoch: 3, mainGeneration: 5, currentMainGeneration: 5,
      hasAttempt: false, attemptId: "attempt-target",
      snapshot: () => { snapshotCalls += 1; return snapshot; },
    });
    assert.equal(gate, "ready");
    assert.equal(snapshotCalls, 1, `one synchronous decision at default concurrency ${defaultConcurrency} with ${historicalCount} historical rows`);

    const entries: Array<[string, { decision: { id: string; title: string; prompt: string; writeFiles: string[] } }]> = Array.from({ length: historicalCount }, (_, index) => [`task-${index}`, {
      decision: { id: `task-${index}`, title: `task ${index}`, prompt: `prompt ${index}`, writeFiles: [`file-${index}`] },
    }]);
    const counts = { get: [] as string[], forEach: 0, visited: 0 };
    class CountedMetaMap extends Map<string, { decision: { id: string; title: string; prompt: string; writeFiles: string[] } }> {
      override get(key: string) { counts.get.push(key); return super.get(key); }
      override forEach(callbackfn: (value: { decision: { id: string; title: string; prompt: string; writeFiles: string[] } }, key: string, map: Map<string, { decision: { id: string; title: string; prompt: string; writeFiles: string[] } }>) => void, thisArg?: unknown): void {
        counts.forEach += 1;
        return super.forEach((value, key, map) => { counts.visited += 1; callbackfn.call(thisArg, value, key, map); });
      }
    }
    const metas = new CountedMetaMap(entries);
    const projected = projectLoopPlusSubtaskRecord(metas, `task-${historicalCount - 1}`, [], base, 123);
    assert.equal(projected.id, `task-${historicalCount - 1}`);
    assert.deepEqual(counts.get, [`task-${historicalCount - 1}`]);
    assert.equal(counts.forEach, 0);
    assert.equal(counts.visited, 0, `single projection visits one metadata record out of ${historicalCount}`);

    counts.get.length = 0;
    const batch = projectLoopPlusSubtaskRecords(metas, [], base, () => 123);
    assert.equal(batch.length, historicalCount);
    assert.equal(counts.forEach, 1);
    assert.equal(counts.visited, historicalCount, `batch persistence projects all ${historicalCount} records once`);
  }
});

test("single and batch Loop+ projections share status and legacy-field rules", () => {
  const base = createLoopPlusScheduler({ maxConcurrency: LOOP_PLUS_DECISION_SUBTASK_MAX }).snapshot();
  const attempt = (overrides: Record<string, unknown> = {}) => ({
    subtaskId: "alpha", attemptId: "a2", disposition: "reviewed", outcome: "completed", acceptance: "passed", ...overrides,
  } as unknown as LoopPlusSeenAttempt);
  const previous = {
    id: "alpha", title: "old", status: "error" as never, progressWeightPercent: 17,
    executionSession: { sessionId: "session-1" } as never,
    repairSource: { subtaskId: "source", attemptId: "source-attempt", finishEventId: "finish" },
    communicationFile: "/old/report.md", lastStartedAt: 22, summary: "old summary",
  };
  const meta = {
    decision: { id: "alpha", title: "new", prompt: "new prompt", dependsOn: ["dep"], continueFromSubtaskId: "source",
      progressWeightPercent: 0, conflictGroup: "group", writeFiles: ["src/new.ts"], codingDelivery: true, requiresAcceptance: false },
    communicationFile: "/new/report.md", lastStartedAt: 44, executionStatus: "pending" as const,
  };
  const metas = new Map([["alpha", meta]]);
  const completionSnapshot = { ...base, seenAttempts: [attempt()] };
  const projected = projectLoopPlusSubtaskRecord(metas, "alpha", [previous], completionSnapshot, 100);
  const batch = projectLoopPlusSubtaskRecords(metas, [previous], completionSnapshot, () => 100);
  assert.deepEqual(projected, batch[0]);
  assert.deepEqual(batch.map((item) => item.id), ["alpha"], "existing order is stable while metadata updates in place");
  assert.equal(projected.status, "completed", "latest accepted completion outranks an old error status");
  assert.equal(projected.progressWeightPercent, 0, "zero is a valid replacement weight");
  assert.equal(projected.continueFromSubtaskId, "source");
  assert.deepEqual(projected.executionSession, previous.executionSession);
  assert.deepEqual(projected.repairSource, previous.repairSource);
  assert.equal(projected.communicationFile, "/new/report.md");
  assert.equal(projected.lastStartedAt, 44);
  assert.equal(projected.taskType, undefined, "legacy decisions keep optional delivery fields absent");

  const updated = { ...meta, decision: { ...meta.decision, title: "updated", progressWeightPercent: undefined }, lastStartedAt: undefined };
  const second = projectLoopPlusSubtaskRecord(new Map([["alpha", updated]]), "alpha", [projected], base, 101);
  assert.equal(second.title, "updated");
  assert.equal(second.progressWeightPercent, 0, "a later update without a weight preserves the prior value");
  assert.equal(second.lastStartedAt, 44, "a missing new timestamp preserves the prior timestamp");

  const blockedMeta = { ...meta, executionStatus: "blocked" as const, executionFailure: "worker failed" };
  const blockedSnapshot = { ...base, running: [{ subtaskId: "alpha", attemptId: "a2" } as never] };
  const blocked = projectLoopPlusSubtaskRecord(new Map([["alpha", blockedMeta]]), "alpha", [previous], blockedSnapshot, 102);
  assert.equal(blocked.status, "blocked", "blocked execution state wins over the running reservation");
  assert.equal(blocked.executionFailure, "worker failed");

  const missingMeta = projectLoopPlusSubtaskRecord(new Map(), "legacy", [{ id: "legacy", title: "legacy", status: "pending", updatedAt: 1 }], base, 103);
  assert.deepEqual(missingMeta, { id: "legacy", title: "legacy", status: "pending", updatedAt: 1 });
  const missingRecord = projectLoopPlusSubtaskRecord(new Map(), "missing", [], base, 104);
  assert.deepEqual(missingRecord, { id: "missing", title: "missing", status: "running", updatedAt: 104 });
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

type MainCall = {
  request: LoopPlusMainRequest;
  invocationPrompt: string;
  invocationModelPrompt: string;
  resolve: (value: string | null) => void;
  releaseAbort: (value?: string | null) => void;
  reject: (error: Error) => void;
  abortCount: number;
};

type AttemptReport = {
  subtaskId: string;
  attemptId: string;
  outcome: string;
  detail: string | null;
};

type AttemptCall = {
  request: LoopPlusAttemptRequest;
  resolve: (value: LoopPlusAttemptResult) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function tickMainWatchdog(host: { checkWaitingMainTasks(): void }): Promise<void> {
  await flush();
  host.checkWaitingMainTasks();
  await flush();
}

function longPrompt(title: string, files: readonly string[]): string {
  return `Implement ${title} without editing the parent task record or scheduler snapshot. Write scope: ${files.join(", ")}. Report only the attempt result.`;
}

function subtask(id: string, files: string[], conflictGroup?: string): LoopSubtaskDecision {
  return {
    id,
    title: id,
    prompt: longPrompt(id, files),
    progressWeightPercent: 10,
    writeFiles: files,
    ...(conflictGroup ? { conflictGroup } : {}),
  };
}

function decisionJson(value: unknown): string {
  const enriched = withLoopPlusAcceptReviews(withLoopBlockerFixture(value));
  if (enriched && typeof enriched === "object" && !Array.isArray(enriched)) {
    const decision = enriched as Record<string, unknown>;
    const progressPercent = typeof decision.progressPercent === "number" && Number.isInteger(decision.progressPercent)
      ? Math.max(0, Math.min(decision.progressPercent, 99))
      : decision.status === "accept" ? 23 : 0;
    return JSON.stringify({
      ...decision,
      ...(decision.status === "accept" && !Object.prototype.hasOwnProperty.call(decision, "progressPercent") ? { progressPercent: 23 } : {}),
      ...(!Object.prototype.hasOwnProperty.call(decision, "progressEstimate") ? {
        progressEstimate: { delivered: progressPercent, implementation: 100 - progressPercent, verification: 0, rework: 0 },
      } : {}),
    });
  }
  return JSON.stringify(enriched);
}

function acceptWithIndependentWork(reviewEventIds: readonly string[], subtasks: LoopSubtaskDecision[]): string {
  return decisionJson({
    status: "accept", reviewEventIds,
    reviews: reviewEventIds.map((reviewEventId) => ({ reviewEventId, acceptance: "passed" })),
    independentSubtaskIds: subtasks.map((item) => item.id), subtasks,
  });
}

function completedDecision(extra: Record<string, unknown> = {}): string {
  return decisionJson({
    status: "completed",
    answerConclusion: "finished",
    finalSummary: "everything passed",
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    requirementCoverage: [{ name: "scope", passed: true }],
    ...extra,
  });
}

function directCompletionDecision(): string {
  return decisionJson({
    status: "completed", directCompletion: true,
    answerConclusion: "已处理简单事项", finalSummary: "直接处理完成，未新增子任务或验收。",
  });
}

test("trivial work completes in one main call without subtasks or acceptance feedback", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "处理一个明确、低风险的简单事项" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.match(env.mains[0].request.prompt, /Direct completion available: yes/);
  env.mains[0].resolve(directCompletionDecision());
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(env.tasks.get(run.taskId ?? "")?.answerConclusion, "已处理简单事项");
  assert.equal(env.attempts.length, 0);
  assert.equal(env.mains.length, 1);
  assert.equal(env.acceptanceFeedback.length, 0);
});

test("refuses a legacy department Loop+ record without modifying it", async () => {
  let writes = 0;
  const env = harness({
    beforeUpdateTask: () => { writes += 1; },
    projectReadTask: (task) => task && task.id === "legacy-department"
      ? { ...task, departmentInvalid: true } as LoopTaskRecord
      : task,
  });
  const legacy = { ...baseTask("legacy-department"), departmentInvalid: true };
  env.tasks.set(legacy.id, legacy);

  const result = env.host.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: legacy.id });

  assert.equal(result.handled, true);
  assert.equal(result.taskId, null);
  assert.equal(writes, 0);
  assert.equal(env.tasks.get(legacy.id), legacy);
  assert.equal(env.mains.length, 0);
  assert.equal(env.attempts.length, 0);
});

test("refuses a legacy department identity before creating a Loop+ task or calling a model", async () => {
  let writes = 0;
  const legacy = baseTask("legacy-owned");
  const env = harness({
    beforeUpdateTask: () => { writes += 1; },
    projectReadTask: (task) => task?.id === legacy.id
      ? { ...task, department: { role: "leader" } } as unknown as LoopTaskRecord
      : task,
  });
  env.tasks.set(legacy.id, legacy);
  const run = env.host.tryRun({ displayPrompt: "must not run" }, env.target, { resumeTaskId: legacy.id });
  assert.equal(run.handled, true);
  assert.equal(run.taskId, null);
  assert.equal(env.tasks.get(legacy.id), legacy);
  assert.equal(writes, 0);
  assert.equal(env.mains.length, 0);
  assert.equal(env.attempts.length, 0);
});

test("ordinary Loop+ identities retain dependency-gated FIFO dispatch and completion acceptance", async () => {
  const env = harness({ maxConcurrency: 2 });
  const run = env.host.tryRun({ displayPrompt: "ordinary task" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    { ...subtask("prerequisite", ["src/a.ts"]), dependsOn: [] },
    { ...subtask("dependent", ["src/b.ts"]), dependsOn: ["prerequisite"] },
  ] }));
  await flush();
  assert.deepEqual(env.attempts.map(({ request }) => request.subtaskId), ["prerequisite"]);
  const firstAttemptId = env.attempts[0].request.attemptId;
  env.attempts[0].resolve({ outcome: "completed", detail: "first done" });
  await flush();
  assert.deepEqual(env.attempts.map(({ request }) => request.subtaskId), ["prerequisite", "dependent"]);
  const dependentAttemptId = env.attempts[1].request.attemptId;
  const prerequisiteReview = env.mains[1].request.reviewEventIds;
  assert.deepEqual(prerequisiteReview, [buildLoopPlusFinishEventId("prerequisite", firstAttemptId)]);
  env.mains[1].resolve(acceptWithIndependentWork(prerequisiteReview, []));
  await flush();
  env.attempts[1].resolve({ outcome: "completed", detail: "second done" });
  await flush();
  const dependentReview = env.mains[2].request.reviewEventIds;
  assert.deepEqual(dependentReview, [buildLoopPlusFinishEventId("dependent", dependentAttemptId)]);
  env.mains[2].resolve(acceptWithIndependentWork(dependentReview, []));
  await flush();
  env.mains[3].resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
  assert.equal(env.attempts.length, 2);
});

test("main admission rejects a legacy department identity before invoking the model", async () => {
  const legacy = { ...baseTask("legacy-admission"), departmentInvalid: true } as unknown as LoopTaskRecord;
  let calls = 0;
  await assert.rejects(withLoopPlusMainAdmission(legacy.id, () => legacy, new AbortController().signal, async () => {
    calls += 1;
    return "unexpected";
  }));
  assert.equal(calls, 0);
});

test("ordinary main admission retries a transient identity lock before opening once", async () => {
  const task = baseTask("ordinary-lock-retry");
  let reads = 0;
  let invocations = 0;
  const result = await withLoopPlusMainAdmission(task.id, (taskId, options) => {
    reads += 1;
    if (reads === 1) {
      options?.onUnavailable?.("identity-lock-present");
      return null;
    }
    return taskId === task.id ? task : null;
  }, new AbortController().signal, async (_parent, admission) => {
    invocations += 1;
    admission.onRunOpened();
    return "opened";
  });
  assert.equal(result, "opened");
  assert.equal(invocations, 1);
  assert.ok(reads >= 3);
});

test("an acceptance can return a next-step plan that launches a separate main decision", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "先完成首项交付，再按验收结果继续" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("first", ["src/first.ts"])] }));
  await flush();

  const firstAttemptId = env.attempts[0].request.attemptId;
  env.attempts[0].resolve({ outcome: "completed", detail: "首项实现完成" });
  await flush();
  const firstReviewId = buildLoopPlusFinishEventId("first", firstAttemptId);
  env.mains[1].resolve(decisionJson({
    status: "accept",
    reviewEventId: firstReviewId,
    subtasks: [],
    nextStepPlan: { objective: "根据首项验收结果推进后续交付", acceptanceCriteria: ["不重复已完成工作"] },
  }));
  await flush();

  assert.equal(env.mains.length, 3);
  assert.match(env.mains[2].request.prompt, /Objective: 根据首项验收结果推进后续交付/);
  assert.deepEqual(env.tasks.get(taskId)?.loopPlusNextStepPlan, {
    objective: "根据首项验收结果推进后续交付",
    acceptanceCriteria: ["不重复已完成工作"],
  });
  env.mains[2].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("second", ["src/second.ts"])],
    nextStepPlan: { objective: "验收后核对整体交付" },
  }));
  await flush();
  assert.deepEqual(env.tasks.get(taskId)?.loopPlusNextStepPlan, { objective: "验收后核对整体交付" });

  const secondAttemptId = env.attempts[1].request.attemptId;
  env.attempts[1].resolve({ outcome: "completed", detail: "后续交付完成" });
  await flush();
  assert.match(env.mains[3].request.prompt, /Objective: 验收后核对整体交付/);
  env.mains[3].resolve(completedDecision({
    reviewEventId: buildLoopPlusFinishEventId("second", secondAttemptId),
  }));
  await flush();
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.loopPlusNextStepPlan, undefined);
});

test("a premature dispatch retains the frozen event and the accepted follow-up starts once", async () => {
  const env = harness({ maxConcurrency: 1 });
  const run = env.host.tryRun({ displayPrompt: "先派发独立交付再验收" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("first", ["src/first.ts"])] }));
  await flush();
  const firstAttemptId = env.attempts[0].request.attemptId;
  env.attempts[0].resolve({ outcome: "completed", detail: "首项交付已完成" });
  await flush();

  const frozenEventId = buildLoopPlusFinishEventId("first", firstAttemptId);
  const dispatchFirst = env.mains[1];
  assert.deepEqual(dispatchFirst.request.reviewEventIds, [frozenEventId]);
  assert.doesNotMatch(dispatchFirst.request.prompt, /One-time dispatch-first check/);
  dispatchFirst.resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("independent", ["src/independent.ts"])],
    nextStepPlan: { objective: "检查并验收首项冻结批次" },
  }));
  await flush();

  assert.equal(env.attempts.length, 1);
  const review = env.mains[2];
  assert.deepEqual(review.request.reviewEventIds, [frozenEventId]);
  review.resolve(acceptWithIndependentWork([frozenEventId], [subtask("independent", ["src/independent.ts"])]));
  await flush();
  assert.equal(env.attempts[1].request.subtaskId, "independent");
  assert.equal(env.tasks.get(taskId)?.loopPlusNextStepPlan, undefined);
  assert.equal(env.tasks.get(taskId)?.status, "running");

  const independentAttemptId = env.attempts[1].request.attemptId;
  env.attempts[1].resolve({ outcome: "completed", detail: "独立交付已完成" });
  await flush();
  env.mains[3].resolve(completedDecision({
    reviewEventId: buildLoopPlusFinishEventId("independent", independentAttemptId),
  }));
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
});

test("protocol miss logs the host dispatch window, not the presence of an acceptance item", async (context) => {
  const env = protocolHarness(context, { maxConcurrency: 1 });
  const run = env.host.tryRun({ displayPrompt: "先派发再验收" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["src/source.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "完成" });
  await flush();
  const review = env.mains[1];
  const eventId = review.request.reviewEventId!;
  review.resolve(decisionJson({ status: "dispatch", subtasks: [subtask("independent", ["src/independent.ts"]) ] }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.acceptanceFeedback.length, 0);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.eventId, eventId);
  assert.equal((env.logs.find((item) => item.event === "loop-plus-protocol-miss")?.payload as { dispatchWindow?: string }).dispatchWindow, "closed");
  const retry = env.mains[2];
  assert.deepEqual(retry.request.reviewEventIds, [eventId]);
  assert.doesNotMatch(retry.request.prompt, /One-time dispatch-first check/);
  retry.resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("independent", ["src/independent.ts"])],
    nextStepPlan: { objective: "验收保留的批次" },
  }));
  await tickMainWatchdog(env.host);
  assert.equal(env.attempts.length, 1);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).pending, []);
  assert.deepEqual(env.logs.filter((item) => item.event === "loop-plus-protocol-miss")
    .map((item) => (item.payload as { dispatchWindow: string }).dispatchWindow), ["closed", "closed"]);
  assert.deepEqual(env.mains[3].request.reviewEventIds, [eventId]);
  assert.match(env.mains[3].request.prompt, /state\.review_batch_open\.dispatch_forbidden/);
  env.mains[3].resolve(decisionJson({ status: "accept", reviewEventId: eventId,
    reviews: [{ reviewEventId: eventId, acceptance: "passed" }], subtasks: [],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.acceptanceFeedback.length, 1);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("does not dispatch a successor that depends on the frozen review result", async () => {
  const env = harness({ maxConcurrency: 1 });
  const run = env.host.tryRun({ displayPrompt: "验收前不能派发依赖任务" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("prerequisite", ["src/prerequisite.ts"])] }));
  await flush();
  const prerequisite = env.attempts[0];
  prerequisite.resolve({ outcome: "completed", detail: "前置交付已完成，等待验收" });
  await flush();
  const frozenEventId = buildLoopPlusFinishEventId("prerequisite", prerequisite.request.attemptId);
  env.mains[1].resolve(decisionJson({
    status: "dispatch",
    subtasks: [dependentSubtask("successor", ["prerequisite"])],
    nextStepPlan: { objective: "之后再处理依赖交付" },
  }));
  await flush();

  assert.equal(env.attempts.length, 1);
  assert.equal(env.tasks.get(run.taskId ?? "")?.loopPlusNextStepPlan, undefined);
  assert.deepEqual(env.mains[2].request.reviewEventIds, [frozenEventId]);
  assert.doesNotMatch(env.mains[2].request.prompt, /One-time dispatch-first check/);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("invalid main responses retain the pending next-step plan beyond the old retry ceiling", async (context) => {
  const env = protocolHarness(context);
  const task = baseTask("next-plan-recovery", createLoopPlusScheduler({ maxConcurrency: 2 }).snapshot());
  task.loopPlusNextStepPlan = { objective: "完成尚未处理的后续交付" };
  env.tasks.set(task.id, task);
  const host = env.reloadHost();
  const run = host.tryRun({ displayPrompt: "继续" }, env.target, {
    resumeTaskId: task.id,
    resumeRequested: true,
  });
  await continueProtocolRejections({ ...env, host }, run, 0, (main) => {
    assert.match(main.request.prompt, /Objective: 完成尚未处理的后续交付/);
    return decisionJson({ status: "unknown" });
  });
  assert.deepEqual(env.tasks.get(task.id)?.loopPlusNextStepPlan, task.loopPlusNextStepPlan);
  assert.equal(env.tasks.get(task.id)?.status, "running");
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  assert.deepEqual(env.retryNotices.map(({ taskId, attempt }) => [taskId, attempt]),
    [1, 2, 3, 4, 5, 6].map((attempt) => [task.id, attempt]));
  assert.ok(env.retryNotices.every(({ reason }) => reason.includes("原因码")));
  host.stopParent(task.id);
  await run.done;
  assert.equal(env.retryNotices.length, 6);
  assert.equal(env.tasks.get(task.id)?.status, "stopped");
  assert.equal(env.tasks.get(task.id)?.loopPlusNextStepPlan, undefined);
});

test("clarification preserves a pending plan for the post-answer main request", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成主任务" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("clarify-source", ["src/source.ts"])],
    nextStepPlan: { objective: "澄清后按确认范围完成剩余工作" },
  }));
  await flush();
  const attemptId = env.attempts[0].request.attemptId;
  env.attempts[0].resolve({ outcome: "completed", detail: "等待主任务确认范围" });
  await flush();
  const review = env.mains[1];
  assert.match(review.request.prompt, /Objective: 澄清后按确认范围完成剩余工作/);
  review.resolve(clarificationDecision());
  await flush();
  const waiting = env.tasks.get(taskId);
  assert.deepEqual(waiting?.loopPlusNextStepPlan, { objective: "澄清后按确认范围完成剩余工作" });
  assert.equal(submitOrchestratorClarification(
    loopClarificationScope(taskId),
    waiting?.pendingClarification?.interactionId ?? "",
    { scope: "api" },
  ).ok, true);
  await flush();
  assert.match(env.mains[2].request.prompt, /Objective: 澄清后按确认范围完成剩余工作/);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).currentReview?.eventId, buildLoopPlusFinishEventId("clarify-source", attemptId));
  env.host.stopParent(taskId);
  await run.done;
});

test("no-acceptance completion wakes the main task to read its report and continue dispatching", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "汇总验证结果并完成交付" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [{ ...subtask("report-a", []), requiresAcceptance: false }],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  const firstAttemptId = env.attempts[0].request.attemptId;

  env.attempts[0].resolve({ outcome: "completed", detail: "npm test 通过；未覆盖真实宿主集成" });
  await flush();
  const reportDecision = env.mains[1];
  const firstReportId = buildLoopPlusFinishEventId("report-a", firstAttemptId);
  assert.equal(reportDecision.request.kind, "continue");
  assert.deepEqual(reportDecision.request.reportEventIds, [firstReportId]);
  assert.match(reportDecision.request.prompt, /npm test 通过；未覆盖真实宿主集成/);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).reportQueue?.length, 1);

  env.mains[1].resolve(decisionJson({
    status: "dispatch",
    reportEventIds: [firstReportId],
    subtasks: [{ ...subtask("report-b", []), requiresAcceptance: false }],
  }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).reportQueue?.length ?? 0, 0);
  assert.equal(env.attempts.length, 2);
  const secondAttemptId = env.attempts[1].request.attemptId;

  env.attempts[1].resolve({ outcome: "completed", detail: "报告生成完成" });
  await flush();
  const secondReportId = buildLoopPlusFinishEventId("report-b", secondAttemptId);
  assert.deepEqual(env.mains[2].request.reportEventIds, [secondReportId]);
  env.mains[2].resolve(completedDecision({ reportEventIds: [secondReportId] }));
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.every((item) => item.disposition === "reported"), true);
  assert.equal(env.acceptanceFeedback.length, 0);
});

test("keeps reports arriving during a frozen acceptance for the next main decision", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成实现并读取独立验证报告" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [
      subtask("reviewed-delivery", ["src/delivery.ts"]),
      { ...subtask("late-report", []), requiresAcceptance: false },
    ],
  }));
  await flush();
  const reviewedAttemptId = env.attempts[0].request.attemptId;
  const reportAttemptId = env.attempts[1].request.attemptId;
  env.attempts[0].resolve({ outcome: "completed", detail: "实现交付完成" });
  await flush();
  const review = env.mains[1];
  assert.equal(review.request.kind, "review");
  assert.deepEqual(review.request.reportEventIds, []);

  env.attempts[1].resolve({ outcome: "completed", detail: "late report evidence" });
  await flush();
  assert.doesNotMatch(review.request.prompt, /late report evidence/);
  review.resolve(decisionJson({
    status: "accept",
    reviewEventId: buildLoopPlusFinishEventId("reviewed-delivery", reviewedAttemptId),
    subtasks: [],
  }));
  await flush();

  const report = env.mains[2];
  const reportEventId = buildLoopPlusFinishEventId("late-report", reportAttemptId);
  assert.equal(report.request.kind, "continue");
  assert.deepEqual(report.request.reportEventIds, [reportEventId]);
  assert.match(report.request.prompt, /late report evidence/);
  report.resolve(completedDecision({ reportEventIds: [reportEventId] }));
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  await run.done;
});

test("report continuation consumes visible user messages and preserves late reports and messages", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "汇总两个报告" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    { ...subtask("report-a", []), requiresAcceptance: false },
    { ...subtask("report-b", []), requiresAcceptance: false },
  ] }));
  await flush();
  env.host.submitUserMessage(taskId, "先检查报告范围");
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "报告 A" });
  env.host.submitUserMessage(taskId, "随后汇总报告");
  await flush();
  env.mains[1].resolve(decisionJson({ status: "wait" }));
  await flush();
  const firstReport = env.mains[2];
  const firstId = buildLoopPlusFinishEventId("report-a", env.attempts[0].request.attemptId);
  assert.equal(firstReport.request.kind, "continue");
  assert.equal(firstReport.request.userMessageCount, 1);
  assert.deepEqual(firstReport.request.reportEventIds, [firstId]);
  assert.match(firstReport.request.prompt, /随后汇总报告/);
  env.host.submitUserMessage(taskId, "补充最终说明");
  env.attempts[1].resolve({ outcome: "completed", detail: "报告 B" });
  await flush();
  firstReport.resolve(completedDecision({ reportEventIds: [firstId] }));
  await flush();
  const secondReport = env.mains[3];
  const secondId = buildLoopPlusFinishEventId("report-b", env.attempts[1].request.attemptId);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(secondReport.request.kind, "continue");
  assert.equal(secondReport.request.userMessageCount, 1);
  assert.deepEqual(secondReport.request.reportEventIds, [secondId]);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, ["补充最终说明"]);
  secondReport.resolve(completedDecision({ reportEventIds: [secondId] }));
  await flush();
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.mains.length, 4);
  assert.equal(env.acceptanceFeedback.length, 0);
});

test("reprompt decides acceptance for the new attempt instead of inheriting the old exemption", async () => {
  for (const requiresAcceptance of [undefined, false, true]) {
    const env = harness();
    const run = env.host.tryRun({ displayPrompt: "先调查再调整工作" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId ?? "";
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      { ...subtask("redirected", []), requiresAcceptance: false },
    ] }));
    await flush();
    env.host.submitUserMessage(taskId, "重新安排此任务");
    await flush();
    env.mains[1].resolve(decisionJson({ status: "steer", controls: [{
      id: "redirected", action: "reprompt", title: "调整后任务", prompt: longPrompt("adjusted", []),
      ...(requiresAcceptance !== undefined ? { requiresAcceptance } : {}),
    }] }));
    await flush();
    assert.equal(env.attempts.length, 2);
    const snapshot = snapshotOf(env.tasks.get(taskId));
    assert.equal(snapshot.running[0]?.requiresAcceptance, requiresAcceptance);
    assert.equal(env.tasks.get(taskId)?.subTasks[0]?.requiresAcceptance, requiresAcceptance);
    env.attempts[1].resolve({ outcome: "completed", detail: "新 attempt 结果" });
    await flush();
    assert.equal(env.mains[2].request.kind, requiresAcceptance === false ? "continue" : "review");
    env.host.stopParent(taskId);
    await flush();
    await run.done;
  }
});

test("restores a pending no-acceptance report and wakes the resumed main task", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "restored-report", attemptId: "restored-report-1", requiresAcceptance: false }]);
  scheduler.finish({
    subtaskId: "restored-report",
    attemptId: "restored-report-1",
    outcome: "completed",
    detail: "恢复后仍需读取的报告",
  });
  const task = baseTask("restored-report-task", scheduler.snapshot());
  task.subTasks = [{
    id: "restored-report",
    title: "恢复报告",
    prompt: longPrompt("恢复报告", []),
    status: "completed",
    requiresAcceptance: false,
    summary: "恢复后仍需读取的报告",
  }];
  env.tasks.set(task.id, task);

  const cold = env.reloadHost();
  const run = cold.tryRun({ displayPrompt: "继续处理" }, env.target, {
    resumeTaskId: task.id,
    resumeRequested: true,
  });
  await flush();
  const reportId = buildLoopPlusFinishEventId("restored-report", "restored-report-1");
  assert.equal(env.mains[0].request.kind, "continue");
  assert.deepEqual(env.mains[0].request.reportEventIds, [reportId]);
  assert.match(env.mains[0].request.prompt, /恢复后仍需读取的报告/);
  env.mains[0].resolve(completedDecision({ reportEventIds: [reportId] }));
  await flush();
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  await run.done;
  assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts[0]?.disposition, "reported");
});

test("blocked review consumes reports once while preserving the held acceptance batch", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([
    { subtaskId: "delivery", attemptId: "delivery-1" },
    { subtaskId: "report", attemptId: "report-1", requiresAcceptance: false },
  ]);
  scheduler.finish({ subtaskId: "report", attemptId: "report-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "delivery", attemptId: "delivery-1", outcome: "completed" });
  const task = baseTask("blocked-report-task", scheduler.snapshot());
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  const reportId = buildLoopPlusFinishEventId("report", "report-1");
  assert.deepEqual(env.mains[0].request.reportEventIds, [reportId]);
  env.host.submitUserMessage(task.id, "补充可继续推进的要求");
  env.mains[0].resolve(decisionJson({ status: "blocked", finalSummary: "需要更多信息", reportEventIds: [reportId] }));
  await flush();
  const continuedReview = env.mains[1];
  assert.equal(continuedReview.request.kind, "review");
  assert.deepEqual(continuedReview.request.reportEventIds, []);
  assert.equal(continuedReview.request.userMessageCount, 1);
  assert.deepEqual(continuedReview.request.reviewEventIds, [buildLoopPlusFinishEventId("delivery", "delivery-1")]);
  continuedReview.resolve(completedDecision({ reviewEventIds: continuedReview.request.reviewEventIds }));
  await flush();
  await run.done;
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts.find((attempt) => attempt.subtaskId === "report")?.disposition, "reported");
  assert.equal(env.logs.some((item) => item.event === "loop-plus-protocol-miss"), false);
});

test("simple supplemental work is handled during live work and after earlier acceptance", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("feature", ["src/feature.ts"])] }));
  await flush();
  env.host.submitUserMessage(run.taskId ?? "", "顺便处理一个不冲突的简单事项");
  await flush();
  const supplemental = env.mains[1];
  assert.equal(supplemental.request.kind, "user");
  assert.match(supplemental.request.prompt, /Direct completion available: no/);
  assert.match(supplemental.request.prompt, /directly handle eligible independent trivial work first/);
  supplemental.resolve(decisionJson({ status: "wait" }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).userMessageQueue, []);
  env.attempts[0].resolve({ outcome: "completed", detail: "功能完成" });
  await flush();
  const review = env.mains[2];
  assert.match(review.request.prompt, /Direct completion available: no/);
  review.resolve(decisionJson({ status: "accept", reviewEventIds: review.request.reviewEventIds, subtasks: [] }));
  await flush();
  const closeout = env.mains[3];
  assert.match(closeout.request.prompt, /Direct completion available: yes/);
  env.host.submitUserMessage(run.taskId ?? "", "再处理一项简单补充需求");
  closeout.resolve(directCompletionDecision());
  await flush();
  const followup = env.mains[4];
  assert.match(followup.request.prompt, /再处理一项简单补充需求/);
  assert.match(followup.request.prompt, /Direct completion available: yes/);
  followup.resolve(directCompletionDecision());
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(env.attempts.length, 1);
  assert.equal(env.acceptanceFeedback.length, 1);
});

test("a failed supplemental persistence closes launching without starting the pending successor", async () => {
  let failNextUpdate = false;
  const env = harness({
    maxConcurrency: 1,
    beforeUpdateTask: () => {
      if (failNextUpdate) {
        failNextUpdate = false;
        throw new Error("supplement persistence failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "先完成首项交付" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("first", ["src/first.ts"]),
    subtask("successor", ["src/successor.ts"]),
  ] }));
  await flush();
  assert.equal(env.attempts.length, 1);

  failNextUpdate = true;
  const requirementsBefore = env.tasks.get(run.taskId!)?.supplementalRequirements;
  assert.equal(env.host.submitSupplementalRequirement(run.taskId!, "补充需求写入失败"), "rejected");
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).userMessageQueue, []);
  assert.deepEqual(env.tasks.get(run.taskId!)?.supplementalRequirements, requirementsBefore);
  env.attempts[0].resolve({ outcome: "completed", detail: "首项交付完成" });
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).pending.map((item) => item.subtaskId), ["successor"]);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("rejects a stored supplement when its atomic task update fails", () => {
  const env = harness({ beforeUpdateTask: () => { throw new Error("supplement persistence failed"); } });
  const task = baseTask("stored-supplement-failure", createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot());
  env.tasks.set(task.id, task);
  const before = structuredClone(task);

  assert.equal(env.reloadHost().submitSupplementalRequirement(task.id, "不能落盘的补充"), "rejected");
  assert.deepEqual(env.tasks.get(task.id), before);
});

test("a stopped task with a failed resume supplement stays stopped and can retry atomically", async () => {
  let failNextUpdate = false;
  const env = harness({
    beforeUpdateTask: () => {
      if (failNextUpdate) {
        failNextUpdate = false;
        throw new Error("resume supplement persistence failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "等待继续" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.host.stopParent(run.taskId!);
  await flush();
  const mainCount = env.mains.length;
  failNextUpdate = true;
  env.host.tryRun({ displayPrompt: "继续" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
    resumeUserMessage: "原子续跑补充",
    schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.mains.length, mainCount);
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).parentStopped, true);

  const retried = env.host.tryRun({ displayPrompt: "继续" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
    resumeUserMessage: "原子续跑补充",
    schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.mains.length, mainCount + 1);
  assert.equal(env.mains[mainCount].request.userMessageCount, 1);
  assert.match(env.mains[mainCount].request.prompt, /原子续跑补充/);
  env.mains[mainCount].resolve(decisionJson({ status: "blocked", finalSummary: "等待后续" }));
  await flush();
  env.host.stopParent(run.taskId!);
  await retried.done;
});

test("stopping Loop+ persists the stop gate before aborting live requests", async () => {
  const events: string[] = [];
  const main = deferred<string | null>();
  const env = harness({
    beforeUpdateTask: (patch) => {
      if (patch.status === "stopped") events.push("persist-stopped");
    },
    adaptMain: () => ({
      promise: main.promise,
      abort: () => {
        events.push("abort-main");
        main.resolve(null);
      },
    }),
  });
  const run = env.host.tryRun({ displayPrompt: "实现并检查改动" }, env.target, { schedulingMode: "event_driven" });
  await flush();

  env.host.stopParent(run.taskId ?? "");

  assert.deepEqual(events.slice(0, 2), ["persist-stopped", "abort-main"]);
  await run.done;
});

test("Loop+ answers a queued question between consecutive acceptance batches", async () => {
  const queue = createLoopMainQuestionQueue();
  const calls: string[] = [];
  const firstReview = deferred<void>();
  const answer = deferred<void>();
  const env = harness({
    adaptMain: (request) => ({
      promise: queue.runMain(request.target.tabId, async () => {
        if (request.kind === "initial") {
          calls.push("initial");
          return decisionJson({ status: "dispatch", subtasks: [
            subtask("first", ["src/first.ts"]), subtask("second", ["src/second.ts"]),
          ] });
        }
        if (request.kind === "review") {
          const isFirst = !calls.includes("review-1");
          calls.push(isFirst ? "review-1" : "review-2");
          assert.equal(request.reviewEventIds?.length, 1);
          if (isFirst) {
            await firstReview.promise;
            return decisionJson({ status: "accept", reviewEventIds: request.reviewEventIds, subtasks: [] });
          }
          return completedDecision({ reviewEventIds: request.reviewEventIds });
        }
        throw new Error(`Unexpected main request: ${request.kind}`);
      }),
      abort: () => undefined,
    }),
  });
  const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "第一批待验收" });
  await flush();
  assert.deepEqual(calls, ["initial", "review-1"]);
  const question = queue.runQuestion(env.target.tabId, { canRun: () => true }, async () => {
    calls.push("answer");
    await answer.promise;
  });
  env.attempts[1].resolve({ outcome: "completed", detail: "下一批待验收" });
  await flush();
  assert.deepEqual(calls, ["initial", "review-1"]);
  firstReview.resolve();
  await flush();
  assert.deepEqual(calls, ["initial", "review-1", "answer"]);
  answer.resolve();
  await Promise.all([question, run.done]);
  assert.deepEqual(calls, ["initial", "review-1", "answer", "review-2"]);
  assert.equal(env.tasks.get(taskId)?.status, "completed");
});

test("direct completion cannot bypass open work, review events or selected reviews", async () => {
  for (const stage of ["running", "pending", "review", "plan"] as const) {
    const env = harness({ maxConcurrency: 1 });
    const run = env.host.tryRun({
      displayPrompt: "处理工作",
      ...(stage === "plan" ? { loopPlusAcceptancePlan: { id: "security", name: "安全审查", checks: ["security"] as const, otherText: "", systemDefault: false } } : {}),
    }, env.target, { schedulingMode: "event_driven" });
    await flush();
    if (stage !== "plan") {
      env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: stage === "pending"
        ? [subtask("first", ["first.ts"]), subtask("second", ["second.ts"])]
        : [subtask("first", ["first.ts"])] }));
      await flush();
      if (stage === "review") {
        env.attempts[0].resolve({ outcome: "completed", detail: "待验收" });
      } else {
        env.host.submitUserMessage(run.taskId ?? "", "处理一个简单补充事项");
      }
      await flush();
    }
    const current = env.mains[env.mains.length - 1];
    assert.match(current.request.prompt, /Direct completion available: no/);
    current.resolve(directCompletionDecision());
    await flush();
    assert.notEqual(env.tasks.get(run.taskId ?? "")?.status, "completed");
    assert.equal(env.acceptanceFeedback.length, 0);
    assert.equal(env.messages.includes("loop-plus-completed"), false);
    env.host.stopParent(run.taskId ?? "");
    await run.done;
  }
});

test("a proposed global block receives one bounded review and can dispatch independent work", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "blocked", finalSummary: "SDK recovery needs external evidence" }));
  await flush();
  const current = () => env.tasks.get(run.taskId ?? "");
  assert.equal(current()?.status, "running");
  assert.equal(current()?.loopPlusBlockReview?.state, "pending");
  assert.equal(await isSettled(run.done), false);
  assert.match(env.mains[1].request.prompt, /Bounded blocked review/);
  assert.match(env.mains[1].request.prompt, /SDK recovery needs external evidence/);
  assert.match(env.mains[1].request.prompt, /every unfinished root and supplemental requirement/);
  env.mains[1].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("launcher", ["start.py"])] }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0].request.subtaskId, "launcher");
  assert.equal(current()?.loopPlusBlockReview, undefined);
  assert.equal(env.messages.includes("loop-plus-blocked"), false);
  env.host.stopParent(run.taskId ?? "");
});

test("Loop+ blocked review carries an authorized local replacement into continued dispatch", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "补齐两套预览" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  const replacement = "这两套本地测试预览可以用仓库现有模板重新生成，只替换这两套预览。";
  env.host.submitUserMessage(taskId, replacement);

  env.mains[0].resolve(decisionJson({ status: "blocked", finalSummary: "两份预览缺少历史发布凭据。" }));
  await flush();

  const reviewPrompt = env.mains[1].request.prompt;
  assert.ok(reviewPrompt.includes(replacement));
  env.mains[1].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("regenerate-previews", ["previews/"])] }));
  await flush();

  assert.equal(env.attempts[0].request.subtaskId, "regenerate-previews");
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview, undefined);
  assert.equal(env.messages.includes("loop-plus-blocked"), false);
  env.host.stopParent(taskId);
});

test("the main model confirms a stalled repair and pauses once without accepting the failed attempt", async () => {
  const pauses: Array<{ task: LoopTaskRecord; message: string }> = [];
  const env = harness({ recordPause: (task, message) => { pauses.push({ task, message }); } });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  const repair = subtask("page-test", ["page.test.ts"]);
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [repair] }));
  await flush();
  const detail = "隔离环境访问被拒绝，未执行页面测试";
  env.attempts[0].resolve({ outcome: "failed", detail });
  await flush();
  const firstEventId = env.mains[1].request.reviewEventIds![0];
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: firstEventId,
    reviews: [{ reviewEventId: firstEventId, acceptance: "failed", reason: detail, repairGuidance: "权限可用后重跑页面测试并核对结果。" }],
    subtasks: [],
  }));
  await flush();
  env.attempts[1].resolve({ outcome: "failed", detail });
  await flush();
  const stalledReview = env.mains[2];
  assert.match(stalledReview.request.prompt, /隔离环境访问被拒绝/);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(pauses.length, 0);
  stalledReview.resolve(decisionJson({ status: "blocked", finalSummary: "仍缺隔离环境访问权限，两轮均未能开始验证。" }));
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview?.state, "pending");
  assert.equal(pauses.length, 0);
  assert.match(env.mains[3].request.prompt, /Bounded blocked review/);
  const summary = "页面测试未完成；平台维护方补齐隔离证据后点击继续。";
  env.mains[3].resolve(decisionJson({ status: "blocked", finalSummary: summary }));
  await flush();
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.mains.length, 4);
  assert.equal(env.tasks.get(taskId)?.status, "needs-review");
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview?.state, "reviewed");
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).reviewQueue.map((event) => event.eventId), stalledReview.request.reviewEventIds);
  assert.equal(env.acceptanceFeedback.length, 1);
  assert.equal(pauses.length, 1);
  assert.ok(pauses[0].task.finalSummary?.includes(buildLoopBlockerSummary(loopBlockerFixture(summary), "event_driven")));
  assert.equal(pauses[0].message, "loop-plus-blocked");
  env.host.tryRun({ displayPrompt: "show state" }, env.target, { resumeTaskId: taskId });
  await flush();
  assert.equal(env.mains.length, 4);
  assert.equal(pauses.length, 1);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
});

for (const optionsOnFirstDecision of [true, false]) {
  test(`Loop+ autonomously uses recovery options first seen ${optionsOnFirstDecision ? "before" : "during"} bounded review`, async () => {
    const env = harness({ waitForClarification: () => assert.fail("reversible recovery must not open a form") });
    const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId ?? "";
    await flush();
    const requirements = env.tasks.get(taskId)?.supplementalRequirements?.slice();
    const blocker = { ...loopBlockerFixture("构建环境缺少项目工具。"), recoveryOptions: [
      { label: "使用仓库工具", action: "运行仓库声明的本地构建工具。", verification: "检查版本后重新构建。" },
      { label: "使用已有容器", action: "在项目声明的容器中构建。", verification: "容器构建成功。" },
    ] };
    if (!optionsOnFirstDecision) {
      env.mains[0].resolve(decisionJson({ status: "blocked", finalSummary: "原构建方式缺少工具" }));
      await flush();
    }
    env.mains.at(-1)!.resolve(decisionJson({ status: "blocked", blocker }));
    await flush();
    const followUp = env.mains.at(-1)!;
    assert.match(followUp.request.prompt, /运行仓库声明的本地构建工具/);
    assert.match(followUp.request.prompt, /检查版本后重新构建/);
    assert.equal(env.tasks.get(taskId)?.clarificationCount ?? 0, 0);
    assert.deepEqual(env.tasks.get(taskId)?.supplementalRequirements, requirements);
    followUp.resolve(decisionJson({ status: "dispatch", subtasks: [subtask("local-build", ["build/"])] }));
    await flush();
    assert.equal(env.attempts[0].request.subtaskId, "local-build");
    assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview, undefined);
    assert.equal(env.tasks.get(taskId)?.status, "running");
    assert.equal(env.tasks.get(taskId)?.pendingClarification, undefined);
    env.host.stopParent(taskId);
    await run.done;
  });
}

for (const issue of ["missing constraint source", "repeated recovery options"]) {
  test(`Loop+ corrects ${issue} and dispatches without pausing or opening a form`, async () => {
    const env = harness({ waitForClarification: () => assert.fail("no user choice required") });
    const run = env.host.tryRun({ displayPrompt: "生成本地预览" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId!;
    await flush();
    const blocker = issue === "missing constraint source"
      ? { ...loopBlockerFixture(), constraintSource: undefined }
      : { ...loopBlockerFixture(), recoveryOptions: [{ label: "本地重建", action: "从仓库模板生成预览。", verification: "读取并校验预览。" }] };
    const proposed = decisionJson({ status: "blocked", blocker });
    env.mains[0].resolve(proposed);
    await flush();
    assert.match(env.mains[1].request.prompt, /Bounded blocked review/);
    env.mains[1].resolve(proposed);
    await flush();
    assert.match(env.mains[2].request.prompt, /validation\.blocked\.invalid_blocker/);
    assert.equal(env.tasks.get(taskId)?.status, "running");
    assert.equal(env.messages.filter((key) => key === "loop-plus-block-review").length, 1);
    env.mains[2].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("preview", ["preview/"])] }));
    await flush();
    assert.equal(env.attempts[0].request.subtaskId, "preview");
    assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview, undefined);
    env.host.stopParent(taskId);
    await run.done;
  });
}

test("incomplete blocker diagnostics are corrected before pause without confirming held events", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成构建" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("build", ["src/a.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "failed", detail: "缺少工具" });
  await flush();
  const incomplete = JSON.stringify({ status: "blocked", finalSummary: "缺少工具",
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 } });
  env.mains[1].resolve(incomplete);
  await flush();
  assert.match(env.mains[2].request.prompt, /Bounded blocked review/);
  env.mains[2].resolve(incomplete);
  await flush();
  assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  assert.match(env.mains[3].request.prompt, /Loop\+ 继续执行/);
  assert.match(env.mains[3].request.prompt, /validation\.blocked\.invalid_blocker/);
  env.mains[3].resolve(decisionJson({ status: "blocked", blocker: loopBlockerFixture("缺少 Node.js，构建未完成。") }));
  await flush();
  await run.done;
  const task = env.tasks.get(run.taskId!)!;
  assert.equal(task.status, "needs-review");
  assert.match(task.finalSummary ?? "", /Node.js/);
  assert.match(task.finalSummary ?? "", /### 继续前需要解决的事项\n[^\n]+\n\n### 恢复条件/);
  assert.doesNotMatch(task.finalSummary ?? "", /确认方式/);
  assert.equal(snapshotOf(task).reviewQueue.length, 1);
  assert.equal(task.loopPlusProgressPercent ?? 0, 0);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
});

test("管理员介入阻塞需经主任务复核，巡检不续跑，手动恢复可处理已保存的补充需求", async (context) => {
  const env = durableWakeHarness();
  const host = env.controller("admin-blocked");
  context.after(host.dispose);
  const run = host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  const blocker = { ...loopBlockerFixture("当前账号缺少发布权限。"), kind: "admin_required" as const };
  const blocked = decisionJson({ status: "blocked", blocker });
  await flush();
  env.mains[0].resolve(blocked);
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview?.state, "pending");
  env.mains[1].resolve(blocked);
  await run.done;

  const paused = env.tasks.get(taskId)!;
  assert.equal(paused.status, "needs-review");
  assert.equal(paused.loopPlusBlockerKind, "admin_required");
  assert.match(paused.finalSummary ?? "", /请 Loop\+ 管理员完成上述事项/);
  host.dispose();
  const patrol = env.controller("cold-patrol");
  context.after(patrol.dispose);
  assert.equal(patrol.submitSupplementalRequirement(taskId, "管理员授权后再检查发布结果。"), "stored");
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockerKind, "admin_required");
  assert.equal(env.tasks.get(taskId)?.supplementalRequirements?.at(-1), "管理员授权后再检查发布结果。");

  patrol.checkInterruptedMainTasks();
  patrol.checkWaitingTasks();
  patrol.checkWaitingMainTasks();
  patrol.checkDurableMainTasks();
  await flush();
  assert.equal(env.mainCalls(), 2);

  const implicit = patrol.tryRun({ displayPrompt: "继续" }, env.target, {
    resumeTaskId: taskId,
    schedulingMode: "event_driven",
  });
  await implicit.done;
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockerKind, "admin_required");

  const resumed = patrol.tryRun({ displayPrompt: "管理员已完成授权，继续检查" }, env.target, {
    resumeTaskId: taskId,
    resumeRequested: true,
    schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.mainCalls(), 3);
  assert.match(env.mains[2].request.prompt, /管理员授权后再检查发布结果/);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockerKind, undefined);
  patrol.stopParent(taskId);
  await resumed.done;
});

test("多行指令与管理员阻塞恢复同次提交，写入失败时保留标记且不发起主调用", async (context) => {
  let rejectResume = true;
  const env = harness({ beforeUpdateTask: patch => {
    if (rejectResume && patch.status === "running" && "loopPlusBlockerKind" in patch) {
      throw new Error("恢复状态写入失败");
    }
  } });
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.enqueueUserMessage("管理员已授权，正在核对结果");
  const task = baseTask("admin-multiline", scheduler.snapshot());
  task.status = "needs-review";
  task.loopPlusBlockerKind = "admin_required";
  env.tasks.set(task.id, task);
  context.after(env.host.dispose);
  const message = "授权已经完成。\n请验证并继续执行。";
  const options = { schedulingMode: "event_driven" as const, resumeTaskId: task.id, resumeRequested: true, resumeUserMessage: message };
  const rejected = env.host.tryRun({ displayPrompt: message }, env.target, options);
  assert.equal(rejected.resumeSupplementCommitted, undefined);
  env.host.checkWaitingMainTasks();
  await flush();
  assert.equal(env.mainCalls(), 0);
  assert.equal(env.tasks.get(task.id)?.loopPlusBlockerKind, "admin_required");
  assert.deepEqual(snapshotOf(env.tasks.get(task.id)!).userMessageQueue, ["管理员已授权，正在核对结果"]);

  rejectResume = false;
  const resumed = env.host.tryRun({ displayPrompt: message }, env.target, options);
  assert.equal(resumed.resumeSupplementCommitted, true);
  await flush();
  assert.equal(env.mainCalls(), 1);
  assert.deepEqual(snapshotOf(env.tasks.get(task.id)!).userMessageQueue, ["管理员已授权，正在核对结果", message]);
  assert.equal(env.tasks.get(task.id)?.loopPlusBlockerKind, undefined);
  env.host.stopParent(task.id);
  await resumed.done;
});

for (const hasReceipt of [false, true]) {
  test(`管理员阻塞期间冷巡检${hasReceipt ? "只结算匹配回执" : "保留无终态的开放子任务"}，不自动调用主任务`, async (context) => {
    const env = durableWakeHarness();
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    scheduler.dispatch([{ subtaskId: "orphan", attemptId: "attempt-orphan", writeFiles: ["src/orphan.ts"] }]);
    const task = baseTask("admin-blocked-orphan", scheduler.snapshot());
    task.status = "needs-review";
    task.loopPlusBlockerKind = "admin_required";
    task.loopPlusInterruptedAt = Date.now();
    task.subTasks = [{ id: "orphan", title: "orphan", status: "running", updatedAt: task.updatedAt }];
    if (hasReceipt) task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "orphan", attemptId: "attempt-orphan", detail: "精确交付回执" }];
    env.tasks.set(task.id, task);
    const host = env.controller("cold-orphan-patrol");
    context.after(host.dispose);

    host.checkDurableMainTasks();
    await flush();

    const reconciled = env.tasks.get(task.id)!;
    assert.equal(reconciled.status, "needs-review");
    assert.equal(reconciled.loopPlusBlockerKind, "admin_required");
    assert.deepEqual(snapshotOf(reconciled).running.map(item => item.attemptId), hasReceipt ? [] : ["attempt-orphan"]);
    assert.equal(snapshotOf(reconciled).currentReview?.outcome, hasReceipt ? "completed" : undefined);
    if (hasReceipt) assert.ok(reconciled.updatedAt > task.updatedAt);
    else assert.equal(reconciled, task, "cold absence of terminal evidence cannot mutate an administrator-blocked task");
    assert.equal(env.attempts.length, 0);
    assert.equal(env.mainCalls(), 0);
  });
}

test("diagnostic correction continues beyond the old retry ceiling without reusing a stale business reason", async (context) => {
  const env = protocolHarness(context);
  const task = baseTask("diagnostic-recovery", createLoopPlusScheduler({ maxConcurrency: 6 }).snapshot());
  task.loopPlusBlockReview = { state: "reviewed", summary: "容器缺少构建工具，具体软件尚未报告。" };
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "恢复" }, env.target, { resumeTaskId: task.id });
  await flush();
  env.mains[0].resolve(JSON.stringify({ status: "blocked", blocker: { kind: "recoverable", cause: "缺依赖" },
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 } }));
  await flush();
  assert.match(env.mains[1].request.prompt, /validation\.blocked\.invalid_blocker/);
  assert.doesNotMatch(env.mains[1].request.prompt, /容器缺少构建工具/);
  await continueProtocolRejections(env, run, 1, (main) => {
    assert.match(main.request.prompt, /validation\.blocked\.invalid_blocker/);
    assert.doesNotMatch(main.request.prompt, /容器缺少构建工具/);
    return JSON.stringify({ status: "blocked", blocker: { kind: "recoverable", cause: "缺依赖" },
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 } });
  });
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(task.id)?.status, "running");
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
  env.host.stopParent(task.id);
  await run.done;
});

test("pause communication recording continues when the chat notification fails", async () => {
  const pauses: Array<{ task: LoopTaskRecord; message: string }> = [];
  const env = harness({
    appendMessage: (_target, message) => {
      if (message === "loop-plus-blocked") {
        throw new Error("chat unavailable");
      }
    },
    recordPause: (task, message) => { pauses.push({ task, message }); },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "blocked", finalSummary: "need evidence" }));
  await flush();
  env.mains[1].resolve(decisionJson({ status: "blocked", finalSummary: "need evidence" }));
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "needs-review");
  assert.equal(pauses.length, 1);
  assert.equal(pauses[0].message, "loop-plus-blocked");
  assert.equal(env.logs.some((entry) => entry.event === "loop-plus-pause-message-failed"), true);
});

test("block review survives host reconstruction and cannot restart the same no-progress check", async () => {
  const env = harness();
  const pending = baseTask("pending-review", createLoopPlusScheduler({ maxConcurrency: 6 }).snapshot());
  pending.loopPlusBlockReview = { state: "pending", summary: "need external input" };
  env.tasks.set(pending.id, pending);
  const run = env.host.tryRun({ displayPrompt: "restore" }, env.target, { resumeTaskId: pending.id });
  await flush();
  assert.match(env.mains[0].request.prompt, /Bounded blocked review/);
  env.mains[0].resolve(decisionJson({ status: "blocked" }));
  await flush();
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.mains.length, 1);
  assert.match(env.tasks.get(pending.id)?.finalSummary ?? "", /外部接口约定待确认/);
  assert.match(env.tasks.get(pending.id)?.finalSummary ?? "", /### 恢复条件/);

  const reviewed = baseTask("reviewed", createLoopPlusScheduler({ maxConcurrency: 6 }).snapshot());
  reviewed.loopPlusBlockReview = { state: "reviewed", summary: "already checked" };
  env.tasks.set(reviewed.id, reviewed);
  env.host.tryRun({ displayPrompt: "restore" }, env.target, { resumeTaskId: reviewed.id });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "blocked", finalSummary: "still waiting" }));
  await flush();
  assert.equal(env.mains.length, 2);
  assert.equal(env.tasks.get(reviewed.id)?.status, "needs-review");
});

test("new user input rearms one review while malformed answers continue beyond the old retry ceiling", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "ship" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "blocked", finalSummary: "missing evidence" }));
  await flush();
  env.mains[1].resolve(decisionJson({ status: "blocked", finalSummary: "no independent work" }));
  await flush();
  assert.equal(env.host.submitUserMessage(run.taskId ?? "", "new platform evidence supplied"), true);
  await flush();
  assert.equal(env.mains[2].request.userMessageCount, 1);
  assert.match(env.mains[2].request.prompt, /new platform evidence supplied/u);
  env.mains[2].resolve(decisionJson({ status: "blocked", finalSummary: "evidence still incomplete" }));
  await flush();
  assert.match(env.mains[3].request.prompt, /Bounded blocked review/);
  assert.equal(env.mains[3].request.userMessageCount, 0);
  const boundedMessageSection = env.mains[3].request.prompt.split("New user messages, oldest first.")[1]?.split("Root request:")[0] ?? "";
  assert.doesNotMatch(boundedMessageSection, /new platform evidence supplied/u);
  await continueProtocolRejections(env, run, 3, decisionJson({ status: "unknown" }), false, 6, true);
  assert.equal(env.messages.filter((message) => message === "loop-plus-block-review").length, 2);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("user input received without a live host rearms the persisted block review", () => {
  const env = harness();
  const paused = baseTask("stored-blocked-review", createLoopPlusScheduler({ maxConcurrency: 6 }).snapshot());
  paused.status = "needs-review";
  paused.loopPlusBlockReview = { state: "reviewed", summary: "waiting for platform evidence" };
  env.tasks.set(paused.id, paused);
  assert.equal(env.host.submitUserMessage(paused.id, "new platform evidence supplied"), true);
  assert.equal(env.tasks.get(paused.id)?.loopPlusBlockReview, undefined);
  assert.deepEqual(snapshotOf(env.tasks.get(paused.id)).userMessageQueue, ["new platform evidence supplied"]);
  assert.equal(env.tasks.get(paused.id)?.status, "needs-review");
  assert.equal(env.mains.length, 0);
});

test("a late completion invalidates a blocked decision and preserves the frozen FIFO review", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("a", ["a.ts"]), subtask("b", ["b.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "a done" });
  await flush();
  const eventId = env.mains[1].request.reviewEventId;
  env.mains[1].resolve(decisionJson({ status: "blocked", finalSummary: "a path is blocked" }));
  await flush();
  assert.equal(env.mains[2].request.reviewEventId, eventId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).running[0]?.subtaskId, "b");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts[0]?.disposition, "finished");
  env.attempts[1].resolve({ outcome: "completed", detail: "b done during review" });
  await flush();
  const snapshot = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.deepEqual([snapshot.currentReview?.eventId, ...snapshot.reviewQueue.map((item) => item.eventId)], [
    eventId,
    buildLoopPlusFinishEventId("b", env.attempts[1].request.attemptId),
  ]);
  assert.equal(env.mains.length, 3);
  assert.deepEqual(env.mains[2].request.reviewEventIds, [eventId]);
  assert.equal(env.mains[2].request.userMessageCount, 0);
  env.mains[2].resolve(decisionJson({ status: "blocked", finalSummary: "原路径仍被阻塞" }));
  await flush();
  const fresh = env.mains[3];
  assert.deepEqual(fresh.request.reviewEventIds, [eventId]);
  assert.match(fresh.request.prompt, /Review queue count: 1/);
  assert.doesNotMatch(fresh.request.prompt, /b done during review/);
  assert.equal(env.messages.includes("loop-plus-blocked"), false);
  fresh.resolve(decisionJson({ status: "accept", reviewEventIds: fresh.request.reviewEventIds }));
  await flush();
  assert.deepEqual(env.mains[4].request.reviewEventIds, [buildLoopPlusFinishEventId("b", env.attempts[1].request.attemptId)]);
  env.mains[4].resolve(completedDecision({ reviewEventIds: env.mains[4].request.reviewEventIds }));
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
});

test("blocked frozen review exposes messages arriving after its captured prefix exactly once", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "alpha", attemptId: "alpha-1", title: "alpha", writeFiles: ["a.ts"] }]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.enqueueUserMessage("before review");
  const task = baseTask("blocked-frozen-review", scheduler.snapshot());
  task.status = "needs-review";
  env.tasks.set(task.id, task);
  const taskId = task.id;
  const run = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: taskId,
    resumeRequested: true,
  });
  await flush();
  const first = env.mains[0];
  const eventId = first.request.reviewEventId;
  assert.equal(first.request.userMessageCount, 1);
  assert.match(first.request.prompt, /before review/u);
  env.host.submitUserMessage(taskId, "arrived during review");
  assert.deepEqual(first.request.reviewEventIds, [eventId]);
  assert.equal(first.request.userMessageCount, 1);
  first.resolve(decisionJson({ status: "blocked", finalSummary: "blocked by external evidence" }));
  await flush();
  const second = env.mains[1];
  assert.deepEqual(second.request.reviewEventIds, [eventId]);
  assert.equal(second.request.userMessageCount, 1);
  assert.match(second.request.prompt, /arrived during review/u);
  const secondMessageSection = second.request.prompt.split("New user messages, oldest first.")[1]?.split("Root request:")[0] ?? "";
  assert.doesNotMatch(secondMessageSection, /before review/u);
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts[0]?.disposition, "finished");
  second.resolve(decisionJson({ status: "blocked", finalSummary: "still blocked" }));
  await flush();
  const bounded = env.mains[2];
  assert.match(bounded.request.prompt, /Bounded blocked review/u);
  assert.deepEqual(bounded.request.reviewEventIds, [eventId]);
  assert.equal(bounded.request.userMessageCount, 0);
  bounded.resolve(decisionJson({ status: "blocked", finalSummary: "still blocked" }));
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "needs-review");
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, []);
  const pausedSnapshot = snapshotOf(env.tasks.get(taskId));
  assert.deepEqual(
    [pausedSnapshot.currentReview?.eventId, ...pausedSnapshot.reviewQueue.map((item) => item.eventId)].filter(Boolean),
    [eventId],
  );
  assert.equal(env.mains.length, 3, "without a newer message the held batch receives one bounded review before pause");
  await run.done;
});

function baseTask(id: string, snapshot?: LoopPlusSchedulerSnapshot): LoopTaskRecord {
  return {
    id,
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: `/tmp/${id}/loop-tasks.json`,
    rootPrompt: "ship the feature",
    schedulingMode: "event_driven",
    loopPlus: snapshot,
    status: "running",
    createdAt: 1,
    updatedAt: 1,
    maxRounds: 20,
    currentRound: 0,
    communicationDir: `/tmp/${id}`,
    mainCommunicationFile: `/tmp/${id}/main.md`,
    sessionId: "session",
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    supplementalRequirements: ["keep the public API stable"],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
  };
}

function harness(options: {
  isAttemptActive?: (request: LoopPlusAttemptRequest) => boolean;
  readLostOutcome?: (request: LoopPlusAttemptRequest) => LoopPlusAttemptResult | undefined;
  hasActiveSubtasks?: (taskId: string) => boolean;
  hasActiveSubtask?: LoopPlusOrchestrationDeps["hasActiveSubtask"];
  hasRunningSubtaskTab?: LoopPlusOrchestrationDeps["hasRunningSubtaskTab"];
  getRunningSubtaskTabs?: LoopPlusOrchestrationDeps["getRunningSubtaskTabs"];
  deliverOrphanNotice?: LoopPlusOrchestrationDeps["deliverOrphanNotice"];
  maxConcurrency?: number;
  decisionSubtaskMax?: (taskId?: string) => number;
  launchDelayMs?: (last: number | null, now: number) => number;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
  deferMainAbort?: boolean;
  deferAttemptAbort?: boolean;
  startupFinished?: (request: LoopPlusAttemptRequest) => Promise<void>;
  throwOnStart?: boolean | ((request: LoopPlusAttemptRequest) => boolean);
  prepareCommunication?: LoopPlusOrchestrationDeps["prepareCommunication"];
  writeReviewReport?: LoopPlusOrchestrationDeps["writeReviewReport"];
  recordAttempt?: LoopPlusOrchestrationDeps["recordAttempt"];
  appendSubtaskChat?: LoopPlusOrchestrationDeps["appendSubtaskChat"];
  log?: LoopPlusOrchestrationDeps["log"];
  removeClarificationResponse?: LoopPlusOrchestrationDeps["removeClarificationResponse"];
  replaceDecisionReceipt?: LoopPlusOrchestrationDeps["replaceDecisionReceipt"];
  beforeReadTask?: () => void;
  projectReadTask?: (task: LoopTaskRecord | null, taskId: string) => LoopTaskRecord | null;
  beforeUpdateTask?: (patch: Partial<LoopTaskRecord>) => void;
  adaptMain?: (request: LoopPlusMainRequest, callIndex: number) => LoopPlusMainHandle | undefined;
  clarificationTimeoutMs?: () => number;
  waitForClarification?: LoopPlusOrchestrationDeps["waitForClarification"];
  onTaskCompleted?: LoopPlusOrchestrationDeps["onTaskCompleted"];
  appendMessage?: LoopPlusOrchestrationDeps["appendMessage"];
  loadedExtensionInstallPath?: LoopPlusOrchestrationDeps["loadedExtensionInstallPath"];
  recordPause?: LoopPlusOrchestrationDeps["recordPause"];
  closeSubtaskTabs?: LoopPlusOrchestrationDeps["closeSubtaskTabs"];
  onAttemptCompleted?: () => Promise<void>;
  canAutoResumeMain?: LoopPlusOrchestrationDeps["canAutoResumeMain"];
} = {}) {
  const tasks = new Map<string, LoopTaskRecord>();
  const mains: MainCall[] = [];
  const attempts: AttemptCall[] = [];
  const messages: string[] = [];
  const reports: AttemptReport[] = [];
  const logs: Array<{ event: string; payload?: unknown }> = [];
  const abortedAttemptIds: string[] = [];
  const closeTabAttemptIds: string[] = [];
  const acceptanceFeedback: Array<{ taskId: string; heading: string; body: string }> = [];
  const retryNotices: Array<{ taskId: string; attempt: number; reason: string }> = [];
  const createdTaskInputs: Array<Parameters<LoopPlusOrchestrationDeps["createTask"]>[0]> = [];
  let activeMains = 0;
  let maxMains = 0;
  let taskSeq = 0;
  let mainCalls = 0;
  const target: LoopPlusPromptTarget = { tabId: "tab-main", cli: "codex", sessionId: "session" };
  const deps: LoopPlusOrchestrationDeps = {
    hasActiveSubtasks: options.hasActiveSubtasks,
    hasActiveSubtask: options.hasActiveSubtask,
    hasRunningSubtaskTab: options.hasRunningSubtaskTab,
    getRunningSubtaskTabs: options.getRunningSubtaskTabs,
    deliverOrphanNotice: options.deliverOrphanNotice,
    canAutoResumeMain: options.canAutoResumeMain,
    closeSubtaskTabs: options.closeSubtaskTabs,
    loadedExtensionInstallPath: options.loadedExtensionInstallPath,
    maxConcurrency: options.maxConcurrency,
    ...(options.decisionSubtaskMax ? { decisionSubtaskMax: options.decisionSubtaskMax } : {}),
    ...(options.clarificationTimeoutMs ? { clarificationTimeoutMs: options.clarificationTimeoutMs } : {}),
    waitForClarification: options.waitForClarification,
    onTaskCompleted: options.onTaskCompleted,
    recordPause: options.recordPause,
    launchDelayMs: options.launchDelayMs ?? (() => 0),
    delay: options.delay ?? (async () => undefined),
    ...(options.now ? { now: options.now } : {}),
    prepareCommunication: options.prepareCommunication,
    writeReviewReport: options.writeReviewReport,
    appendSubtaskChat: options.appendSubtaskChat,
    appendAcceptancePlanChat: (taskId, section) => {
      acceptanceFeedback.push({ taskId, ...section });
    },
    appendMainRetryChat: (taskId, attempt, reason) => { retryNotices.push({ taskId, attempt, reason }); },
    readTask: (taskId) => {
      options.beforeReadTask?.();
      const stored = tasks.get(taskId) ?? null;
      return options.projectReadTask ? options.projectReadTask(stored, taskId) : stored;
    },
    createTask: (input) => {
      createdTaskInputs.push(input);
      taskSeq += 1;
      const task = baseTask(`task-${taskSeq}`, input.snapshot);
      task.rootPrompt = input.rootPrompt;
      task.sessionId = input.sessionId;
      if (input.prompt.loopPlusAcceptancePlan) {
        task.loopPlusAcceptancePlan = input.prompt.loopPlusAcceptancePlan;
      }
      tasks.set(task.id, task);
      return task;
    },
    updateTask: (taskId, patch) => {
      options.beforeUpdateTask?.(patch);
      const existing = tasks.get(taskId);
      if (!existing) {
        return null;
      }
      const next = { ...existing, ...patch, id: existing.id };
      tasks.set(taskId, next);
      return next;
    },
    appendMessage: options.appendMessage ?? ((_target, message) => {
      messages.push(message);
    }),
    removeClarificationResponse: options.removeClarificationResponse,
    replaceDecisionReceipt: options.replaceDecisionReceipt,
    runMain: (request) => {
      mainCalls += 1;
      if (options.adaptMain) {
        const adapted = options.adaptMain(request, mainCalls);
        if (adapted) {
          return adapted;
        }
      }
      activeMains += 1;
      maxMains = Math.max(maxMains, activeMains);
      const gate = deferred<string | null>();
      const call: MainCall = {
        request,
        invocationPrompt: request.prompt,
        invocationModelPrompt: request.modelPrompt,
        resolve: gate.resolve,
        reject: gate.reject,
        abortCount: 0,
        releaseAbort: (value) => gate.resolve(value ?? null),
      };
      if (request.canSendAutoResumedMain && !request.canSendAutoResumedMain()) {
        activeMains -= 1;
        return { promise: Promise.resolve(null), abort: () => undefined };
      }
      mains.push(call);
      return {
        hasStarted: () => true,
        promise: gate.promise.finally(() => {
          activeMains -= 1;
        }),
        abort: () => {
          call.abortCount += 1;
          if (options.deferMainAbort) {
            return;
          }
          gate.resolve(null);
        },
      };
    },
    startAttempt: (request) => {
      if (typeof options.throwOnStart === "function" ? options.throwOnStart(request) : options.throwOnStart) {
        throw new Error("sync start adapter");
      }
      const gate = deferred<LoopPlusAttemptResult>();
      attempts.push({ request, resolve: gate.resolve });
      return {
        startupFinished: options.startupFinished?.(request),
        promise: gate.promise,
        onCompleted: options.onAttemptCompleted,
        isActive: options.isAttemptActive ? () => options.isAttemptActive!(request) : undefined,
        readLostOutcome: () => options.readLostOutcome?.(request),
        abort: (abortOptions) => {
          abortedAttemptIds.push(request.attemptId);
          if (abortOptions?.closeTab === true) {
            closeTabAttemptIds.push(request.attemptId);
          }
          if (options.deferAttemptAbort) {
            return;
          }
          gate.resolve({ outcome: "stopped", detail: "aborted" });
        },
      };
    },
    recordAttempt: (input) => {
      options.recordAttempt?.(input);
      reports.push({
        subtaskId: input.subtaskId,
        attemptId: input.attemptId,
        outcome: input.outcome,
        detail: input.detail,
      });
    },
    log: (event, payload) => {
      logs.push({ event, payload });
      options.log?.(event, payload);
    },
  };
  return {
    host: createLoopPlusOrchestrationHost(deps),
    reloadHost: (overrides: Partial<LoopPlusOrchestrationDeps> = {}) => createLoopPlusOrchestrationHost({ ...deps, ...overrides }),
    tasks,
    mains,
    attempts,
    messages,
    reports,
    logs,
    abortedAttemptIds,
    closeTabAttemptIds,
    acceptanceFeedback,
    retryNotices,
    createdTaskInputs,
    target,
    maxMains: () => maxMains,
    activeMains: () => activeMains,
    mainCalls: () => mainCalls,
  };
}

test("new Loop+ parent receives the original execution snapshot when continuing as a new task", async () => {
  const env = harness();
  const executionSnapshot: NonNullable<LoopPlusRunOptions["newTaskExecutionSnapshot"]> = {
    modelRouting: {
      main: { cli: "codex", configId: "main-config", model: "main-model" },
      subtask: { cli: "grok", configId: "backend-config", model: "backend-model" },
      subtaskFrontend: { cli: "claude", configId: "frontend-config", model: "frontend-model" },
      subtaskFullstack: { cli: "codex", configId: "main-config", model: "fullstack-model" },
    },
    originProfile: {
      configId: "main-config",
      mainThinkingMode: "high",
      subtaskThinkingMode: "medium",
      subtaskFrontendThinkingMode: "xhigh",
      subtaskFullstackThinkingMode: "max",
    },
    loopSubtaskMode: "split",
  };
  const run = env.host.tryRun(
    { displayPrompt: "task-origin 请继续这个任务 (Loop+) 执行，完成任务。", loopSubtaskMode: "split" },
    env.target,
    { schedulingMode: "event_driven", newTaskExecutionSnapshot: executionSnapshot },
  );

  assert.equal(run.taskId, "task-1");
  assert.deepEqual(env.createdTaskInputs[0]?.newTaskExecutionSnapshot, executionSnapshot);
  assert.equal(env.createdTaskInputs[0]?.rootPrompt, "task-origin 请继续这个任务 (Loop+) 执行，完成任务。");
  env.host.stopParent(run.taskId!, "group-chat");
  await run.done;
});

test("Loop+ execution ownership failure settles the newly persisted task before returning", () => {
  const env = harness();
  const host = env.reloadHost({ durableWake: {
    acquire: () => false,
    release: () => undefined,
    openMainTabs: () => new Map(),
    isTabBusy: () => false,
    commit: () => null,
  } });
  assert.throws(() => host.tryRun({ displayPrompt: "启动失败不得留下运行中的 Loop+" }, env.target, { schedulingMode: "event_driven" }), /另一个扩展窗口已领取/);
  assert.equal(env.tasks.get("task-1")?.status, "error");
  assert.equal(env.tasks.get("task-1")?.runtimeInterrupted, true);
  assert.equal(env.mains.length, 0);
});

function snapshotOf(task: LoopTaskRecord | undefined): LoopPlusSchedulerSnapshot {
  return task?.loopPlus as LoopPlusSchedulerSnapshot;
}

function durableWakeHarness(options: Parameters<typeof harness>[0] = {}) {
  const env = harness(options);
  const closedTabs = new Set<string>();
  let owner: string | undefined;
  let beforeClaim: (() => void) | undefined;
  const host = (name: string, overrides: Partial<LoopPlusOrchestrationDeps> = {}) => env.reloadHost({
    activeWorkspaceKey: () => "workspace",
    commitOrdinaryRun: (expected, patch, retained) => {
      const current = env.tasks.get(expected.id);
      if (!current || current.updatedAt !== expected.updatedAt || current.taskStoreFile !== expected.taskStoreFile || current.status !== (retained ?? "running")) return null;
      const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      env.tasks.set(current.id, saved);
      return saved;
    },
    durableWake: {
      acquire: () => { owner ??= name; return owner === name; },
      release: () => { if (owner === name) owner = undefined; },
      openMainTabs: () => new Map([...env.tasks.keys()].filter(id => !closedTabs.has(id)).map(id => [id, env.target])),
      isTabBusy: () => false,
      commit: (expected, patch) => {
        beforeClaim?.();
        const current = env.tasks.get(expected.id);
        if (owner !== name || !current || current.updatedAt !== expected.updatedAt || current.taskStoreFile !== expected.taskStoreFile
          || current.status !== expected.status || current.userStopSource || current.status === "completed") return null;
        const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
        env.tasks.set(current.id, saved);
        return saved;
      },
    },
    ...overrides,
  });
  return { ...env, closedTabs, controller: host, onClaim: (action: () => void) => { beforeClaim = action; } };
}

test("重启后，关闭的 Loop+ 主标签连续两个周期都跳过，重新打开后才恢复原验收", async context => {
  let reads = 0;
  const env = durableWakeHarness({ beforeReadTask: () => { reads++; } });
  const task = { ...finishedReviewTask("closed-main", 1), status: "stopped" as const, runtimeInterrupted: true, loopPlusInterruptedAt: Date.now() };
  env.tasks.set(task.id, task);
  env.closedTabs.add(task.id);
  const host = env.controller("restarted");
  context.after(host.dispose);
  host.checkDurableMainTasks();
  host.checkDurableMainTasks();
  assert.equal(reads, 0);
  assert.equal(env.mains.length, 0);
  assert.equal(env.tasks.get(task.id), task);
  env.closedTabs.delete(task.id);
  host.checkDurableMainTasks();
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].request.kind, "review");
  env.closedTabs.add(task.id);
  const before = reads;
  host.checkWaitingTasks();
  host.checkInterruptedMainTasks();
  host.checkWaitingMainTasks();
  host.checkDurableMainTasks();
  assert.equal(reads, before);
});

test("durable wake records task-read failures without masking them with an uninitialized diagnostic", () => {
  const env = durableWakeHarness({ beforeReadTask: () => { throw new Error("fixture read failure"); } });
  const task = { ...finishedReviewTask("read-failure", 1), status: "stopped" as const, loopPlusInterruptedAt: Date.now() };
  env.tasks.set(task.id, task);
  const host = env.controller("restarted");
  assert.doesNotThrow(() => host.checkDurableMainTasks());
  const diagnostic = env.logs.find(entry => entry.event === "loop-plus-main-recovery-deferred");
  assert.ok(diagnostic);
  assert.equal((diagnostic.payload as { taskStatus?: string }).taskStatus, "unavailable");
  assert.equal((diagnostic.payload as { stage?: string }).stage, "task-read");
  assert.equal((diagnostic.payload as { errorType?: string }).errorType, "Error");
  host.dispose();
});

test("已打开主标签的冷恢复用中断时间，刚好一小时可唤醒，超期只能手动继续", async context => {
  const hour = 3_600_000;
  const now = hour * 4;
  for (const age of [hour, hour + 1, -1, NaN, undefined]) {
    const env = durableWakeHarness({ now: () => now });
    const task = { ...finishedReviewTask("cold", 1), status: "stopped" as const, runtimeInterrupted: true,
      updatedAt: now, ...(age !== undefined ? { loopPlusInterruptedAt: now - age } : {}) };
    env.tasks.set(task.id, task);
    const host = env.controller("restarted");
    context.after(host.dispose);
    host.checkDurableMainTasks();
    await flush();
    if (age === hour) {
      assert.equal(env.mains.length, 1);
      assert.equal(env.tasks.get(task.id)?.loopPlusInterruptedAt, now - hour);
    }
    else {
      assert.equal(env.mains.length, 0);
      assert.equal(env.tasks.get(task.id), task);
      if (age === hour + 1) {
        host.tryRun({ displayPrompt: "手动继续" }, env.target, { schedulingMode: "event_driven", resumeTaskId: task.id, resumeRequested: true });
        await flush();
        assert.equal(env.mains.length, 1);
      }
    }
  }
});

test("同宿主主回合意外退出后休眠超过一小时，巡检不再重发", async context => {
  let now = 123_456;
  const env = durableWakeHarness({ now: () => now, canAutoResumeMain: () => true,
    adaptMain: (_request, index) => index === 1 ? interruptedMainCall() : undefined });
  const host = env.controller("live");
  context.after(host.dispose);
  const run = host.tryRun({ displayPrompt: "意外中断" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  now += 3_600_001;
  host.checkInterruptedMainTasks();
  host.checkWaitingMainTasks();
  host.checkDurableMainTasks();
  await flush();
  assert.equal(env.mains.length, 0);
  assert.equal(env.tasks.get(run.taskId!)?.loopPlusInterruptedAt, 123_456);
  assert.equal(env.tasks.get(run.taskId!)?.status, "needs-review");
});

test("automatic recovery retries keep the first interruption deadline", async context => {
  let now = 123_456;
  const secondRecovery = deferred<string | null>();
  const env = durableWakeHarness({ now: () => now, canAutoResumeMain: () => true,
    adaptMain: (request, index) => {
      if (index === 1) return interruptedMainCall();
      if (index !== 2) return undefined;
      assert.equal(request.canSendAutoResumedMain?.(), true);
      return { ...interruptedMainCall(), promise: secondRecovery.promise };
    } });
  const host = env.controller("live");
  context.after(host.dispose);
  const run = host.tryRun({ displayPrompt: "同一次中断不得延长恢复窗口" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  host.checkInterruptedMainTasks();
  await flush();
  assert.equal(env.mainCalls(), 2);

  now += 3_600_001;
  secondRecovery.resolve(null);
  await flush();
  host.checkInterruptedMainTasks();
  await flush();

  assert.equal(env.mainCalls(), 2);
  assert.equal(env.tasks.get(run.taskId!)?.status, "needs-review");
  assert.equal(env.tasks.get(run.taskId!)?.loopPlusInterruptedAt, 123_456);
});

for (const failure of ["cli", "protocol"] as const) {
  test(`冷恢复沿用连续 ${failure} 重试的首次失败时间`, async context => {
    let now = 123_456;
    const firstFailure = now;
    const env = durableWakeHarness({ now: () => now, adaptMain: () => {
      if (failure === "cli") throw new Error("temporary failure");
      return { promise: Promise.resolve("invalid decision"), abort: () => {} };
    } });
    const host = env.controller("first");
    context.after(host.dispose);
    const run = host.tryRun({ displayPrompt: "保留重试时间" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    assert.equal(env.mainCalls(), 2);
    now += 3_599_000;
    await tickMainWatchdog(host);
    assert.equal(env.mainCalls(), 3);
    const task = env.tasks.get(run.taskId!)!;
    assert.equal(task.loopPlusInterruptedAt, firstFailure);
    const restarted = durableWakeHarness({ now: () => now });
    restarted.tasks.set(task.id, { ...task, updatedAt: now });
    now += 1001;
    const cold = restarted.controller("restarted");
    context.after(cold.dispose);
    cold.checkDurableMainTasks();
    await flush();
    assert.equal(restarted.mainCalls(), 0);
  });
}

test("durable wake replays the uncommitted frozen review, preserves a late sibling receipt and dispatches one repair", async context => {
  const env = durableWakeHarness();
  const host = env.controller("first");
  context.after(host.dispose);
  const run = host.tryRun({ displayPrompt: "完成两个子任务" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["a"]), subtask("sibling", ["b"])] }));
  await flush();
  assert.equal(env.attempts.length, 2, JSON.stringify(env.logs));
  env.attempts[0].resolve({ outcome: "completed", detail: "待返工" });
  await flush();
  const review = env.mains[1].request.reviewEventId!;
  assert.ok(review);
  const repair = decisionJson({ status: "accept", reviewEventIds: [review], progressPercent: 83,
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 1 },
    reviews: [{ reviewEventId: review, acceptance: "failed", reason: "缺少验证", repairGuidance: "补齐缺失验证并运行对应检查。" }], subtasks: [] });
  const before = env.tasks.get(taskId)!;
  const changed = createLoopPlusScheduler({ snapshot: before.loopPlus });
  changed.enqueueUserMessage("保留验收期间到达的补充要求");
  env.tasks.set(taskId, { ...before, updatedAt: before.updatedAt + 1, loopPlus: changed.snapshot() });
  env.mains[1].resolve(repair);
  await flush();
  const interrupted = env.tasks.get(taskId)!;
  assert.equal(interrupted.status, "stopped");
  assert.match(interrupted.finalSummary!, /snapshot-diverged/);
  assert.equal(interrupted.loopPlusProgressPercent, 0);
  env.attempts[1].resolve({ outcome: "completed", detail: "经过确认的同级交付" });
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusAttemptCompletionReceipts?.[0].detail, "经过确认的同级交付");
  context.mock.timers.enable({ apis: ["setInterval"] } as never);
  context.after(startLoopWaitWatchdog([host.checkDurableMainTasks], error => { throw error; }));
  context.mock.timers.tick(299_999);
  assert.equal(env.mains.length, 2);
  context.mock.timers.tick(1);
  await flush();
  host.checkDurableMainTasks();
  assert.equal(env.mains.length, 3);
  assert.equal(env.mains[2].request.reviewEventId, review);
  env.mains[2].resolve(repair);
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusProgressPercent, 0);
  assert.deepEqual(env.attempts.map(call => call.request.subtaskId), ["source", "sibling", "source"]);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview?.subtaskId, "sibling");
  assert.equal(env.maxMains(), 1);
});

test("durable wake rediscovers each unfinished status, keeps a single owner and honors stop after restart", async () => {
  for (const status of ["running", "error", "needs-review", "stopped"] as const) {
    const env = durableWakeHarness();
    const parent = { ...finishedReviewTask(`recover-${status}`, 1), status, runtimeInterrupted: status === "stopped", loopPlusInterruptedAt: Date.now() };
    env.tasks.set(parent.id, parent);
    const first = env.controller("first");
    const second = env.controller("second");
    first.checkDurableMainTasks();
    second.checkDurableMainTasks();
    assert.ok(env.logs.some(entry => entry.event === "loop-plus-main-recovery-deferred"
      && (entry.payload as { reason?: string } | undefined)?.reason === "owner-busy"), status);
    first.checkDurableMainTasks();
    await flush();
    assert.equal(env.mains.length, 1, status);
    assert.equal(env.tasks.get(parent.id)?.status, "running");
    assert.equal(env.mains[0].request.kind, "review");
    first.stopParent(parent.id, "group-chat");
    await flush();
    first.checkDurableMainTasks();
    first.dispose();
    second.checkDurableMainTasks();
    assert.equal(env.mains.length, 1, status);
    assert.equal(env.tasks.get(parent.id)?.userStopSource, "group-chat");
  }
});

test("durable wake rejects a manual stop racing the claim and ignores completed, classic and other workspace records", async () => {
  const env = durableWakeHarness();
  const host = env.controller("first");
  const parent = { ...finishedReviewTask("racing", 1), status: "stopped" as const, loopPlusInterruptedAt: Date.now() };
  for (const extra of [{ id: "completed", status: "completed" as const }, { id: "classic", schedulingMode: "classic" as const },
    { id: "elsewhere", workspaceKey: "elsewhere" }]) env.tasks.set(extra.id, { ...parent, ...extra });
  env.tasks.set(parent.id, parent);
  env.onClaim(() => env.tasks.set(parent.id, { ...parent, userStopSource: "ai-panel", updatedAt: parent.updatedAt + 1 }));
  host.checkDurableMainTasks();
  host.checkDurableMainTasks();
  await flush();
  assert.equal(env.mains.length, 0);
  assert.equal(env.tasks.get(parent.id)?.userStopSource, "ai-panel");
});

test("cold durable wake restarts open running and repairing attempts, while a user stop remains authoritative", async context => {
  for (const manuallyStopped of [true, false]) {
    const env = durableWakeHarness({
      hasActiveSubtask: (_taskId, subtaskId) => subtaskId === "live",
      isAttemptActive: () => true,
    });
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
    scheduler.dispatch([{ subtaskId: "repair", attemptId: "repair-1" }]);
    scheduler.finish({ subtaskId: "repair", attemptId: "repair-1", outcome: "completed" });
    const repairEventId = scheduler.snapshot().currentReview!.eventId;
    scheduler.submitReviewBatch([repairEventId], [loopPlusReviewVerdictFixture(repairEventId, "failed", "需要返工")]);
    scheduler.dispatch([{ subtaskId: "repair", attemptId: "repair-2" }, { subtaskId: "plain", attemptId: "plain-1" },
      { subtaskId: "live", attemptId: "live-1" }]);
    if (manuallyStopped) {
      scheduler.dispatch([{ subtaskId: "reserved", attemptId: "never-started" }]);
      scheduler.stopParent();
    }
    const task = { ...baseTask(`orphan-review-${manuallyStopped}`, scheduler.snapshot()), loopPlusInterruptedAt: Date.now() };
    task.subTasks = scheduler.snapshot().running.map(record => ({ id: record.subtaskId, title: record.subtaskId, status: "running",
      updatedAt: 1, summary: "已保留的子任务报告", communicationFile: `/tmp/${task.id}/${record.subtaskId}.md`,
      ...(record.subtaskId === "reserved"
        ? { launchReservation: { state: "waiting" as const, attemptId: record.attemptId } }
        : manuallyStopped ? { launchReservation: { state: "claimed" as const, attemptId: record.attemptId } } : {}) }));
    task.status = "stopped";
    if (!manuallyStopped) task.runtimeInterrupted = true;
    if (manuallyStopped) task.userStopSource = "group-chat";
    if (!manuallyStopped) task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "plain", attemptId: "plain-1", detail: "执行回执" }];
    env.tasks.set(task.id, task);
    const before = projectLoopPlusPanel(task);
    assert.ok(before?.ok && before.running.some(item => item.subtaskId === "repair" && item.repairing));
    const host = env.controller("first");
    context.after(host.dispose);
    host.checkDurableMainTasks();
    host.checkDurableMainTasks();
    await flush();
    const saved = env.tasks.get(task.id)!;
    const snapshot = snapshotOf(saved);
    assert.deepEqual(snapshot.running.map(item => item.attemptId), manuallyStopped
      ? ["repair-2", "plain-1", "live-1", "never-started"] : ["repair-2", "live-1"]);
    if (!manuallyStopped) assert.deepEqual(saved.activeSubtaskIds, ["repair", "live"]);
    assert.equal(saved.loopPlusAttemptCompletionReceipts, undefined);
    const events = [snapshot.currentReview, ...snapshot.reviewQueue].filter(item => item !== null);
    assert.deepEqual(events.map(item => [item.attemptId, item.outcome]), manuallyStopped
      ? []
      : [["plain-1", "completed"]]);
    const lost = env.logs.filter(item => item.event === "loop-plus-attempt-lost")
      .map(item => item.payload as Record<string, unknown>);
    assert.deepEqual(lost.map(item => [item.attemptId, item.outcome]), manuallyStopped
      ? []
      : [["plain-1", "completed"]]);
    assert.ok(lost.every(item => item.source === "persisted-reconciliation" && item.handleState === "missing"
      && item.closeRequested === false && item.stage === undefined && item.tabId === undefined && item.hostCpuMs === undefined));
    const after = projectLoopPlusPanel(saved);
    assert.ok(after?.ok);
    if (manuallyStopped) assert.equal(after.visibleReviewCount, 0);
    else {
      const repairMember = after.running.find(item => item.subtaskId === "repair");
      assert.equal(repairMember?.attemptId, "repair-2");
      assert.equal(repairMember?.state, "running");
      assert.equal(repairMember?.waitingForStorage, true);
      assert.equal(repairMember?.repairing, undefined, "storage waiting precedes the repairing display");
      assert.deepEqual(saved.subTasks.find(item => item.id === "repair")?.launchReservation,
        { attemptId: "repair-2", state: "waiting" });
    }
    assert.equal(saved.userStopSource, manuallyStopped ? "group-chat" : undefined);
    assert.equal(env.mains.length, manuallyStopped ? 0 : 1);
    if (!manuallyStopped) {
      assert.equal(env.mains[0].request.kind, "review");
      assert.match(env.mains[0].request.prompt, /plain-1/);
      assert.match(env.mains[0].request.prompt, /repair attempt=repair-2 state=running/);
    }
    assert.equal(env.attempts.filter(item => item.request.subtaskId === "repair").length, manuallyStopped ? 0 : 1);
    assert.equal(env.attempts.filter(item => item.request.attemptId === "repair-2").length, manuallyStopped ? 0 : 1);
    if (!manuallyStopped) {
      const repairStart = env.attempts.find(item => item.request.attemptId === "repair-2")!;
      assert.equal((repairStart.request as { resumeAttempt?: boolean }).resumeAttempt, true);
      assert.match(repairStart.request.modelPrompt, /修复失败的高优先级检查并运行针对性复验/);
      assert.equal(repairStart.request.communicationFile, `/tmp/${task.id}/repair.md`);
      assert.equal(snapshot.seenAttempts.find(item => item.attemptId === "repair-1")?.acceptance, "failed");
      assert.equal(snapshot.seenAttempts.filter(item => item.attemptId === "repair-2").length, 1);
      assert.equal(snapshot.seenAttempts.find(item => item.attemptId === "repair-2")?.disposition, "open");

      assert.ok(repairStart.request.claimExecution, "use the real ordinary launch claim and guarded commit");
      assert.equal(await repairStart.request.claimExecution(new AbortController().signal), true);
      await flush();
      const claimed = env.tasks.get(task.id)!;
      assert.deepEqual(claimed.subTasks.find(item => item.id === "repair")?.launchReservation,
        { attemptId: "repair-2", state: "claimed" });
      const claimedPanel = projectLoopPlusPanel(claimed);
      assert.ok(claimedPanel?.ok);
      const claimedRepair = claimedPanel.running.find(item => item.subtaskId === "repair");
      assert.equal(claimedRepair?.attemptId, "repair-2");
      assert.equal(claimedRepair?.waitingForStorage, undefined);
      assert.equal(claimedRepair?.repairing, true, "waiting -> claimed restores repairing for the same attempt");
      assert.deepEqual(claimedPanel.reviewQueue, []);
      assert.equal(claimedPanel.currentReview?.attemptId, "plain-1");
      assert.equal(env.reports.length, 0, "replayed plain receipt needs no new executor report");

      host.checkDurableMainTasks();
      host.checkWaitingTasks();
      await flush();
      assert.equal(env.attempts.filter(item => item.request.attemptId === "repair-2").length, 1);
      assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts.find(item => item.attemptId === "repair-2")?.disposition, "open",
        "an active claimed repair cannot produce an acceptance event before delivery");

      repairStart.resolve({ outcome: "completed", detail: "返修实际交付" });
      await flush();
      const delivered = env.tasks.get(task.id)!;
      const deliveredPanel = projectLoopPlusPanel(delivered);
      assert.ok(deliveredPanel?.ok);
      assert.deepEqual(deliveredPanel.running.map(item => item.attemptId), ["live-1"]);
      const deliveredSnapshot = snapshotOf(delivered);
      assert.deepEqual([deliveredSnapshot.currentReview, ...deliveredSnapshot.reviewQueue].filter(item => item !== null)
        .map(item => [item.attemptId, item.outcome]), [["plain-1", "completed"], ["repair-2", "completed"]]);
      assert.deepEqual(env.reports.map(item => [item.attemptId, item.outcome]), [["repair-2", "completed"]]);
      assert.equal(env.mains.length, 1, "delivery preserves the existing frozen plain-1 review");
      assert.equal(deliveredSnapshot.seenAttempts.find(item => item.attemptId === "repair-1")?.acceptance, "failed");
      assert.equal(deliveredSnapshot.seenAttempts.filter(item => item.attemptId === "repair-2").length, 1);
    }
  }
});

test("durable wake restores the same clarification after a temporarily unavailable read", async context => {
  let readable = false;
  const env = durableWakeHarness({ projectReadTask: task => readable ? task : null });
  const task = finishedReviewTask("clarification-cold", 1);
  task.loopPlusInterruptedAt = Date.now();
  task.pendingClarification = { interactionId: "original-question", title: "范围", instruction: "选择范围", submitLabel: "提交", cancelLabel: "取消", formFields: [
    { id: "scope", label: "范围", type: "text", required: true },
  ] };
  env.tasks.set(task.id, task);
  const host = env.controller("first");
  context.after(host.dispose);
  host.checkDurableMainTasks();
  readable = true;
  host.checkDurableMainTasks();
  host.checkDurableMainTasks();
  await flush();
  assert.equal(env.mains.length, 0);
  assert.equal(env.tasks.get(task.id)?.pendingClarification?.interactionId, "original-question");
  assert.equal(submitOrchestratorClarification(loopClarificationScope(task.id), "original-question", { scope: "核对原报告" }).ok, true);
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.tasks.get(task.id)?.pendingClarification, undefined);
});

test("waiting Loop+ parents identify only their own main tabs without a CLI turn or a task read", async () => {
  let readable = true;
  const env = harness({ projectReadTask: task => readable ? task : null });
  const run = env.host.tryRun({ displayPrompt: "目标" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("feature", ["src/feature.ts"])] }));
  await flush();
  assert.equal(env.activeMains(), 0);
  assert.equal(env.attempts.length, 1);
  const otherTarget = { ...env.target, tabId: "other-tab", sessionId: "other-session" };
  const other = env.host.tryRun({ displayPrompt: "另一项任务" }, otherTarget, { schedulingMode: "event_driven" });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("other", ["src/other.ts"])] }));
  await flush();
  readable = false;
  try {
    assert.equal(env.host.findRunningOrdinaryMainTaskId("workspace", env.target), run.taskId);
    assert.notEqual(run.taskId, other.taskId);
    assert.equal(env.host.findRunningOrdinaryMainTaskId("workspace", otherTarget), other.taskId);
    assert.equal(env.host.findRunningOrdinaryMainTaskId("workspace", { ...otherTarget, sessionId: env.target.sessionId }), null);
    assert.equal(env.host.findRunningOrdinaryMainTaskId("other-workspace", env.target), null);
    for (const target of [
      { ...env.target, tabId: "another-tab" }, { ...env.target, cli: "claude" as const },
      { ...env.target, sessionId: "another-session" }, { ...env.target, loopSubtaskId: "feature" },
    ]) assert.equal(env.host.findRunningOrdinaryMainTaskId("workspace", target), null);
  } finally {
    readable = true;
    env.host.stopParent(run.taskId!);
    env.host.stopParent(other.taskId!);
    await Promise.all([run.done, other.done]);
  }
  assert.equal(env.host.findRunningOrdinaryMainTaskId("workspace", env.target), null);
});

function protocolHarness(context: import("node:test").TestContext, options?: Parameters<typeof harness>[0]) {
  const env = harness(options);
  const hosts: Array<{ host: ReturnType<typeof createLoopPlusOrchestrationHost>; taskIds: Set<string> }> = [];
  const trackHost = (host: ReturnType<typeof createLoopPlusOrchestrationHost>) => {
    const tracked = { host, taskIds: new Set<string>() };
    hosts.push(tracked);
    return {
      ...host,
      tryRun: (...args: Parameters<typeof host.tryRun>) => {
        const result = host.tryRun(...args);
        if (result.taskId) tracked.taskIds.add(result.taskId);
        return result;
      },
    };
  };
  const initialHost = trackHost(env.host);
  context.after(async () => {
    const pausedTaskStatuses = new Map<string, LoopTaskRecord["status"]>();
    for (const { host, taskIds } of hosts) {
      for (const taskId of taskIds) {
        const status = env.tasks.get(taskId)?.status;
        if (status === "needs-review") pausedTaskStatuses.set(taskId, status);
        else if (status === "running") host.stopParent(taskId);
      }
    }
    await flush();
    assert.equal(env.activeMains(), 0, "protocol fixture must not leave a pending main response");
    for (const [taskId, status] of pausedTaskStatuses) {
      assert.equal(env.tasks.get(taskId)?.status, status, "fixture cleanup must not turn a protocol pause into a user stop");
    }
  });
  return {
    ...env,
    host: initialHost,
    reloadHost: () => {
      return trackHost(env.reloadHost());
    },
  };
}

async function continueProtocolRejections(
  env: ReturnType<typeof harness>,
  run: LoopPlusRunResult,
  firstIndex: number,
  response: string | ((main: MainCall, rejection: number) => string),
  firstRejectionAlreadySubmitted = false,
  totalRejections = 6,
  lifecycleMayHaveSettled = false,
): Promise<number> {
  const firstRejection = firstRejectionAlreadySubmitted ? 2 : 1;
  for (let rejection = firstRejection; rejection <= totalRejections; rejection += 1) {
    await tickMainWatchdog(env.host);
    const mainIndex = firstIndex + rejection - 1;
    assert.equal(env.mains.length, mainIndex + 1, `expected main request for rejection ${rejection}`);
    assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
    const main = env.mains[mainIndex];
    main.resolve(typeof response === "string" ? response : response(main, rejection));
  }
  await tickMainWatchdog(env.host);
  if (!lifecycleMayHaveSettled) {
    assert.equal(await isSettled(run.done), false, "repeated protocol rejection must not cap automatic continuation");
  }
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(env.mains.length, firstIndex + totalRejections + 1, "the next correction request remains active");
  return env.mains.length - 1;
}

test("recovers an unexpectedly interrupted main call once with its frozen request", async () => {
  let allowedChecks = 0;
  const env = harness({
    canAutoResumeMain: (task, target) => {
      allowedChecks += 1;
      return task.sessionId === target.sessionId && target.tabId === "tab-main";
    },
    adaptMain: (_request, callIndex) => callIndex === 1 ? {
      promise: Promise.resolve("partial output"),
      abort: () => undefined,
      hasStarted: () => true,
      wasUnexpectedlyInterrupted: () => true,
    } : undefined,
  });
  const run = env.host.tryRun({ displayPrompt: "resume the original step" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains.length, 0);
  env.host.checkInterruptedMainTasks();
  env.host.checkInterruptedMainTasks();
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].request.kind, "initial");
  assert.equal(allowedChecks, 3);
  assert.equal(env.mains[0].request.canSendAutoResumedMain?.(), false);
  env.mains[0].resolve(directCompletionDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
  assert.equal(env.mains.length, 1);
});

function interruptedMainCall(): LoopPlusMainHandle {
  return {
    promise: Promise.resolve(null),
    abort: () => undefined,
    hasStarted: () => true,
    wasUnexpectedlyInterrupted: () => true,
    getInterruptedNativeSessionId: () => "original-thread",
  };
}

test("each three-minute tick admits one interrupted main retry with one notice and no attempt ceiling", async (t) => {
  const frozenPrompts: string[] = [];
  const env = harness({
    canAutoResumeMain: (_task, _target, threadId) => threadId === "original-thread",
    adaptMain: (request) => {
      if (request.canSendAutoResumedMain) {
        assert.equal(request.canSendAutoResumedMain(), true);
        assert.equal(request.canSendAutoResumedMain(), false);
      }
      frozenPrompts.push(request.modelPrompt);
      return interruptedMainCall();
    },
  });
  t.mock.timers.enable({ apis: ["setInterval"] } as never);
  const dispose = startLoopWaitWatchdog([
    env.host.checkWaitingTasks, env.host.checkInterruptedMainTasks, env.host.checkWaitingMainTasks,
  ], (error) => { throw error; });
  t.after(dispose);
  const run = env.host.tryRun({ displayPrompt: "retry interrupted main turn" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.tasks.set(taskId, { ...env.tasks.get(taskId)!, loopPlusMainRecoveryFailureCount: 99 });
  assert.equal(env.mainCalls(), 1);
  assert.equal(env.retryNotices.length, 0);
  t.mock.timers.tick(299_999);
  await flush();
  assert.equal(env.mainCalls(), 1);
  for (let retry = 1; retry <= 6; retry += 1) {
    t.mock.timers.tick(retry === 1 ? 1 : 300_000);
    await flush();
    assert.equal(env.mainCalls(), retry + 1);
    assert.equal(env.retryNotices.length, retry);
    assert.equal(env.retryNotices[retry - 1].taskId, taskId);
    assert.equal(env.retryNotices[retry - 1].attempt, retry);
    assert.match(env.retryNotices[retry - 1].reason, /意外退出/);
    assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, 99);
    assert.equal(env.tasks.get(taskId)?.status, "running");
    assert.equal(await isSettled(run.done), false);
  }
  env.host.stopParent(taskId);
  await run.done;
  t.mock.timers.tick(300_000);
  await flush();
  assert.equal(env.retryNotices.length, 6);
  assert.equal(new Set(frozenPrompts).size, 1);
  assert.equal(env.messages.filter((message) => message === "loop-plus-main-recovery-exhausted").length, 0);
});

for (const sibling of ["运行中", "已中断"] as const) {
  test(`五分钟巡检补唤醒已入队但漏通知的验收，同级任务${sibling}`, async (t) => {
    const missedWake = new Error("模拟完成入队后缺少唤醒");
    const env = harness({
      maxConcurrency: 2,
      isAttemptActive: () => true,
      hasActiveSubtasks: () => sibling === "运行中",
      beforeUpdateTask: (patch) => {
        if (patch.supplementalRequirements) throw new Error("空闲补充写入失败");
      },
      appendSubtaskChat: (_target, notice) => {
        if (notice.phase === "finished" && notice.subtaskId === "ready") throw missedWake;
      },
      log: (event) => {
        if (event === "loop-plus-chat-failed") throw missedWake;
      },
    });
    t.mock.timers.enable({ apis: ["setInterval"] } as never);
    t.after(startLoopWaitWatchdog([env.host.checkWaitingTasks, env.host.checkWaitingMainTasks], (error) => { throw error; }));
    const run = env.host.tryRun({ displayPrompt: "等待两项交付" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId!;
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      subtask("ready", ["src/ready.ts"]), subtask("running", ["src/running.ts"]),
    ] }));
    await flush();
    if (sibling === "已中断") {
      env.attempts.find(({ request }) => request.subtaskId === "running")!.resolve({ outcome: "stopped", detail: "已中断" });
      await flush();
    }
    const ready = env.attempts.find(({ request }) => request.subtaskId === "ready")!.request;
    const eventId = buildLoopPlusFinishEventId(ready.subtaskId, ready.attemptId);
    assert.throws(() => env.host.reportAttempt(taskId, {
      subtaskId: ready.subtaskId, attemptId: ready.attemptId, outcome: "completed",
    }), (error) => error === missedWake);
    const parked = snapshotOf(env.tasks.get(taskId));
    assert.equal(parked.currentReview?.eventId, eventId);
    assert.deepEqual(parked.running.map(({ subtaskId }) => subtaskId), ["running"]);
    env.host.checkWaitingTasks();
    t.mock.timers.tick(299_999);
    assert.equal(env.mainCalls(), 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(env.mainCalls(), 2);
    assert.deepEqual(env.mains[1].request.reviewEventIds, [eventId]);
    t.mock.timers.tick(300_000);
    await flush();
    assert.equal(env.mainCalls(), 2);
    assert.equal(env.maxMains(), 1);
    env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: eventId,
      reviews: [{ reviewEventId: eventId, acceptance: "passed" }], subtasks: [] }));
    await flush();
    assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.find(item => item.attemptId === ready.attemptId)?.acceptance, "passed");
    const callsAfterReview = env.mainCalls();
    if (sibling === "运行中") {
      t.mock.timers.tick(300_000);
      await flush();
      assert.equal(env.mainCalls(), callsAfterReview);
    }
    env.host.stopParent(taskId);
    await run.done;
    t.mock.timers.tick(300_000);
    assert.equal(env.mainCalls(), callsAfterReview);
  });
}

test("五分钟巡检将三项为零作为补充需求提交，主任务按原 ID 续派并验收", async (context) => {
  const env = harness();
  context.mock.timers.enable({ apis: ["setInterval"] } as never);
  context.after(startLoopWaitWatchdog([
    env.host.checkWaitingTasks, env.host.checkInterruptedMainTasks, env.host.checkWaitingMainTasks,
  ], (error) => { throw error; }));
  const run = env.host.tryRun({ displayPrompt: "完成交付报告" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("report", ["report.md"])] }));
  await flush();
  const original = env.attempts[0];
  original.resolve({ outcome: "stopped", detail: "已中断，准备续跑" });
  await flush();
  const parent = env.tasks.get(taskId)!;
  env.tasks.set(taskId, { ...parent, runtimeInterrupted: true, supplementalRequirements: ["保留历史报告"] });
  context.mock.timers.tick(299_999);
  assert.equal(env.mainCalls(), 1);
  context.mock.timers.tick(1);
  await flush();
  assert.equal(env.mainCalls(), 2);
  const saved = env.tasks.get(taskId)!;
  const [requirement] = snapshotOf(saved).userMessageQueue;
  assert.match(requirement, /运行中 0、修复中 0、验收中 0/u);
  assert.match(requirement, /report/u);
  assert.match(requirement, /reprompt/u);
  assert.deepEqual(saved.supplementalRequirements, ["保留历史报告", requirement]);
  assert.equal(saved.runtimeInterrupted, undefined);
  assert.equal(env.mains[1].request.kind, "user");
  assert.ok(env.mains[1].invocationModelPrompt.includes(requirement));
  context.mock.timers.tick(300_000);
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.attempts.length, 1);
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [
    { id: "report", action: "reprompt", title: "续写交付报告", prompt: longPrompt("续写报告", ["report.md"]) },
  ] }));
  await flush();
  const resumed = env.attempts[1];
  assert.equal(resumed.request.subtaskId, "report");
  assert.notEqual(resumed.request.attemptId, original.request.attemptId);
  assert.equal(resumed.request.continueFromSubtaskId, "report");
  context.mock.timers.tick(300_000);
  assert.equal(env.mainCalls(), 2);
  resumed.resolve({ outcome: "completed", detail: "已生成报告" });
  await flush();
  const review = env.mains[2];
  assert.deepEqual(review.request.reviewEventIds, [buildLoopPlusFinishEventId("report", resumed.request.attemptId)]);
  context.mock.timers.tick(300_000);
  assert.equal(env.mainCalls(), 3);
  review.resolve(completedDecision({ reviewEventIds: review.request.reviewEventIds }));
  await run.done;
  context.mock.timers.tick(300_000);
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.supplementalRequirements?.length, 2);
  assert.equal(env.maxMains(), 1);
});

test("分钟补充也能唤醒没有开放子任务的主任务完成收尾", async () => {
  const env = harness();
  const parent = baseTask("idle-after-review", reviewedRoundsScheduler(1).snapshot());
  env.tasks.set(parent.id, parent);
  const run = env.host.tryRun({ displayPrompt: "收尾" }, env.target, { resumeTaskId: parent.id });
  await flush();
  assert.equal(env.mainCalls(), 0);
  env.host.checkWaitingMainTasks();
  await flush();
  assert.equal(env.mains[0].request.kind, "user");
  const [message] = snapshotOf(env.tasks.get(parent.id)).userMessageQueue;
  assert.match(message, /验收中 0/u);
  assert.ok(env.mains[0].invocationModelPrompt.includes(message));
  assert.doesNotMatch(message, /reprompt/u);
  env.mains[0].resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(parent.id)?.status, "completed");
});

test("满槽中断可派新 ID 接替，接替被拒或写入失败时原 attempt 仍开放", async () => {
  for (const failure of ["invalid", "write"] as const) {
    let failSave = failure === "write";
    const env = harness({ maxConcurrency: 1, beforeUpdateTask(patch) {
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (!snapshot?.seenAttempts.some(item => item.subtaskId === "old" && item.disposition === "closed")) return;
      assert.ok(snapshot.seenAttempts.some(item => item.subtaskId === "new"));
      if (failSave) { failSave = false; throw new Error("接替写入失败"); }
    } });
    const run = env.host.tryRun({ displayPrompt: "补齐交付" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId!;
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("old", ["report.md"])] }));
    await flush();
    const original = env.attempts[0];
    original.resolve({ outcome: "stopped", detail: "已中断" });
    await flush();
    env.host.checkWaitingMainTasks();
    await flush();
    const replacement = subtask("new", ["report.md"]);
    const controls = [{ id: "old", action: "close", reason: "接替剩余报告" }];
    env.mains[1].resolve(decisionJson({ status: "dispatch", controls, subtasks: [failure === "invalid"
      ? { ...replacement, dependsOn: ["unknown"] } : replacement] }));
    await flush();
    const preserved = snapshotOf(env.tasks.get(taskId));
    assert.deepEqual(preserved.seenAttempts.map(item => [item.attemptId, item.disposition]), [[original.request.attemptId, "open"]]);
    assert.deepEqual(env.closeTabAttemptIds, []);
    if (failure === "write") { await run.done; continue; }
    env.mains[2].resolve(decisionJson({ status: "dispatch", controls, subtasks: [replacement] }));
    await flush();
    assert.deepEqual(env.attempts.map(item => item.request.subtaskId), ["old", "new"]);
    env.host.reportAttempt(taskId, { subtaskId: "old", attemptId: original.request.attemptId, outcome: "completed" });
    env.attempts[1].resolve({ outcome: "completed", detail: "接替交付已验证" });
    await flush();
    const review = env.mains[3];
    assert.deepEqual(review.request.reviewEventIds, [buildLoopPlusFinishEventId("new", env.attempts[1].request.attemptId)]);
    review.resolve(completedDecision({ reviewEventIds: review.request.reviewEventIds }));
    await run.done;
    assert.equal(env.tasks.get(taskId)?.status, "completed");
  }
});

test("冻结验收后主任务处置中断前置，原 ID 推进后继，活动同级保持原 attempt", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "补齐有依赖的交付" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["a"]), subtask("live", ["b"]),
    subtask("review", ["c"]), { ...subtask("dependent", ["d"]), dependsOn: ["source"] }] }));
  await flush();
  const [source, live, independent] = env.attempts;
  source.resolve({ outcome: "stopped", detail: "等待续跑" });
  await flush();
  env.host.checkWaitingMainTasks();
  assert.equal(env.mains.length, 1);
  independent.resolve({ outcome: "completed", detail: "独立交付" });
  await flush();
  const review = env.mains[1];
  const reviewEventId = buildLoopPlusFinishEventId("review", independent.request.attemptId);
  assert.deepEqual(review.request.reviewEventIds, [reviewEventId]);
  assert.match(review.request.modelPrompt, /主任务须主动处置的异常/);
  review.resolve(decisionJson({ status: "accept", reviewEventId, reviews: [{ reviewEventId, acceptance: "passed" }],
    controls: [{ id: "source", action: "close", reason: "新任务接替" }], independentSubtaskIds: ["replacement"], subtasks: [subtask("replacement", ["a"])] }));
  await flush();
  const snapshot = snapshotOf(env.tasks.get(taskId));
  assert.equal(snapshot.seenAttempts.find(item => item.subtaskId === "review")?.acceptance, "passed");
  assert.equal(snapshot.seenAttempts.some(item => item.subtaskId === "replacement"), false);
  assert.deepEqual(snapshot.running.map(item => item.attemptId), [source.request.attemptId, live.request.attemptId]);
  env.mains[2].resolve(decisionJson({ status: "wait" }));
  await tickMainWatchdog(env.host);
  env.mains[3].resolve(decisionJson({ status: "steer", controls: [{ id: "source", action: "reprompt", title: "续接前置", prompt: longPrompt("source", ["a"]) }] }));
  await flush();
  const resumed = env.attempts[3];
  assert.equal(resumed.request.continueFromSubtaskId, "source");
  resumed.resolve({ outcome: "completed", detail: "前置交付完成" });
  await flush();
  assert.equal(env.attempts[4].request.subtaskId, "dependent");
  assert.ok(snapshotOf(env.tasks.get(taskId)).running.some(item => item.attemptId === live.request.attemptId));
  assert.deepEqual(env.closeTabAttemptIds, [source.request.attemptId]);
  env.host.stopParent(taskId);
  await run.done;
});

test("主任务收到中断提示后成员已手动续跑，迟到的接替指令不能关闭它", async () => {
  let manual = false;
  const env = harness({ hasActiveSubtasks: () => manual });
  const run = env.host.tryRun({ displayPrompt: "继续交付" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["a"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "stopped", detail: "等待续跑" });
  await flush();
  env.host.checkWaitingMainTasks();
  await flush();
  manual = true;
  env.mains[1].resolve(decisionJson({ status: "dispatch", controls: [{ id: "source", action: "close", reason: "接替" }], subtasks: [subtask("new", ["a"])] }));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).seenAttempts.map(item => item.disposition), ["open"]);
  assert.equal(env.attempts.length, 1);
  assert.deepEqual(env.closeTabAttemptIds, []);
  env.host.stopParent(taskId);
  await run.done;
});

test("主任务可在同级验收中派新 ID 接替中断任务，两次交付分别验收", async () => {
  const env = harness({ maxConcurrency: 2 });
  const run = env.host.tryRun({ displayPrompt: "分别完成两项交付" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("old", ["a"]), subtask("ready", ["b"])] }));
  await flush();
  const [old, ready] = env.attempts;
  old.resolve({ outcome: "stopped", detail: "等待续跑" });
  await flush();
  ready.resolve({ outcome: "completed", detail: "独立交付完成" });
  await flush();
  const reviewEventId = buildLoopPlusFinishEventId("ready", ready.request.attemptId);
  assert.deepEqual(env.mains[1].request.reviewEventIds, [reviewEventId]);
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId, reviews: [{ reviewEventId, acceptance: "passed" }],
    controls: [{ id: "old", action: "close", reason: "新成员接替剩余交付" }], independentSubtaskIds: ["replacement"],
    subtasks: [subtask("replacement", ["a"])] }));
  await flush();
  const replacement = env.attempts[2];
  assert.equal(replacement.request.subtaskId, "replacement");
  replacement.resolve({ outcome: "completed", detail: "接替交付完成" });
  await flush();
  const replacementEvent = buildLoopPlusFinishEventId("replacement", replacement.request.attemptId);
  assert.deepEqual(env.mains[2].request.reviewEventIds, [replacementEvent]);
  env.mains[2].resolve(completedDecision({ reviewEventId: replacementEvent }));
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).seenAttempts.map(item => [item.subtaskId, item.disposition]),
    [["old", "closed"], ["ready", "reviewed"], ["replacement", "reviewed"]]);
});

test("验收等待的前置返工中断后，五分钟巡检唤醒处置并保留后继验收", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "先完成前置，再验证后继" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["a"]), subtask("live", ["b"]),
    { ...subtask("dependent", ["c"]), dependsOn: ["source"] }] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "初版" });
  await flush();
  const reviewEventId = env.mains[1].request.reviewEventId!;
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId,
    reviews: [{ reviewEventId, acceptance: "failed", reason: "遗漏边界", repairGuidance: "补齐遗漏边界并重跑针对性验证。" }], subtasks: [] }));
  await flush();
  const dependent = env.attempts.find(item => item.request.subtaskId === "dependent")!;
  const repair = env.attempts.filter(item => item.request.subtaskId === "source")[1];
  const requirements = env.tasks.get(taskId)?.supplementalRequirements;
  dependent.resolve({ outcome: "completed", detail: "后继已交付" });
  await flush();
  env.host.checkWaitingMainTasks();
  assert.equal(env.mains.length, 2);
  repair.resolve({ outcome: "stopped", detail: "返工中断" });
  await flush();
  env.host.checkWaitingMainTasks();
  await flush();
  const recovery = env.mains[2];
  assert.equal(recovery.request.kind, "continue");
  assert.deepEqual(recovery.request.reviewEventIds, []);
  assert.ok(recovery.request.modelPrompt.includes(repair.request.attemptId));
  assert.deepEqual(env.tasks.get(taskId)?.supplementalRequirements, requirements);
  recovery.resolve(decisionJson({ status: "steer", controls: [{ id: "source", action: "reprompt", title: "继续修复前置", prompt: longPrompt("repair", ["a"]) }] }));
  await flush();
  const resumed = env.attempts.at(-1)!;
  assert.notEqual(resumed.request.attemptId, repair.request.attemptId);
  resumed.resolve({ outcome: "completed", detail: "返工已验证" });
  await flush();
  assert.deepEqual(env.mains[3].request.reviewEventIds, [buildLoopPlusFinishEventId("source", resumed.request.attemptId),
    buildLoopPlusFinishEventId("dependent", dependent.request.attemptId)]);
  env.host.stopParent(taskId);
  await run.done;
});

test("分钟补充核对主任务归属、停止状态和活动子任务，失去进展后继续纠正", async () => {
  let manualRun = false;
  const env = harness({ hasActiveSubtasks: () => manualRun });
  const run = env.host.tryRun({ displayPrompt: "检查交付" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("first", ["a"]), subtask("second", ["b"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "stopped", detail: "已中断" });
  await flush();
  env.host.checkWaitingMainTasks();
  assert.equal(env.mainCalls(), 1);
  env.attempts[1].resolve({ outcome: "stopped", detail: "已中断" });
  await flush();
  const parent = env.tasks.get(taskId)!;
  manualRun = true;
  env.host.checkWaitingMainTasks();
  manualRun = false;
  env.reloadHost().checkWaitingMainTasks();
  await flush();
  const changed = createLoopPlusScheduler({ snapshot: parent.loopPlus });
  changed.enqueueUserMessage("另一宿主已写入补充");
  const protections: Partial<LoopTaskRecord>[] = [
    { status: "stopped", runtimeInterrupted: true }, { status: "needs-review" }, { status: "error" }, { status: "completed" },
    { userStopSource: "group-chat" }, { userStopSource: "ai-panel" },
    { pendingClarification: { interactionId: "user" } as never }, { loopPlusBlockReview: { state: "pending" } },
    { taskStoreFile: `${parent.taskStoreFile}.other` }, { loopPlus: changed.snapshot() },
  ];
  for (const protection of protections) {
    const protectedParent = { ...parent, ...protection };
    env.tasks.set(taskId, protectedParent);
    env.host.checkWaitingMainTasks();
    assert.equal(env.tasks.get(taskId), protectedParent);
    assert.equal(env.mainCalls(), 1);
  }
  env.tasks.set(taskId, parent);
  env.host.checkWaitingMainTasks();
  await flush();
  const supplementalCountBeforeRejections = env.tasks.get(taskId)?.supplementalRequirements?.length ?? 0;
  const callsBeforeRepeatedRejection = env.mainCalls();
  await continueProtocolRejections(env, run, 1, decisionJson({ status: "wait" }));
  env.host.checkWaitingMainTasks();
  await flush();
  assert.equal(env.mainCalls(), callsBeforeRepeatedRejection + 6);
  assert.equal(env.tasks.get(taskId)?.supplementalRequirements?.length, supplementalCountBeforeRejections);
  assert.equal(env.attempts.length, 2);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  env.host.stopParent(taskId);
  await run.done;
});

test("a rebuilt host ignores the legacy recovery count and continues beyond the old retry ceiling", async () => {
  const env = harness({
    canAutoResumeMain: () => true,
    adaptMain: (request) => {
      if (request.canSendAutoResumedMain) assert.equal(request.canSendAutoResumedMain(), true);
      return interruptedMainCall();
    },
  });
  const run = env.host.tryRun({ displayPrompt: "retain the retry count" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.tasks.set(taskId, { ...env.tasks.get(taskId)!, loopPlusMainRecoveryFailureCount: 99 });
  env.host.checkInterruptedMainTasks();
  await flush();
  env.host.checkInterruptedMainTasks();
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, 99);

  const rebuilt = env.reloadHost();
  rebuilt.checkInterruptedMainTasks();
  rebuilt.checkWaitingTasks();
  await flush();
  assert.equal(rebuilt.hasController(taskId), false);
  assert.equal(env.mainCalls(), 3);
  assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, 99);

  const continued = rebuilt.tryRun({ displayPrompt: "explicit continue" }, env.target, { resumeTaskId: taskId, resumeRequested: true });
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, 99);
  for (let retry = 0; retry < 6; retry += 1) {
    rebuilt.checkInterruptedMainTasks();
    await flush();
    assert.equal(env.mainCalls(), 5 + retry);
    assert.equal(env.tasks.get(taskId)?.status, "running");
    assert.equal(await isSettled(continued.done), false);
  }
  assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, 99);
  rebuilt.stopParent(taskId);
  await continued.done;
});

for (const evidence of ["passed", "failed", "reported"] as const) {
  test(`legacy recovery count after ${evidence} subtask evidence`, async () => {
    const env = harness({
      canAutoResumeMain: () => true,
      adaptMain: (request, callIndex) => {
        if (callIndex > 2) return undefined;
        if (request.canSendAutoResumedMain) assert.equal(request.canSendAutoResumedMain(), true);
        return interruptedMainCall();
      },
    });
    const run = env.host.tryRun({ displayPrompt: "reset only on confirmed progress" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId!;
    await flush();
    const legacyRecoveryCount = 9;
    env.tasks.set(taskId, { ...env.tasks.get(taskId)!, loopPlusMainRecoveryFailureCount: legacyRecoveryCount });
    env.host.checkInterruptedMainTasks();
    await flush();
    env.host.checkInterruptedMainTasks();
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      { ...subtask("evidence", []), requiresAcceptance: evidence !== "reported" },
    ] }));
    await flush();
    assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, legacyRecoveryCount);
    const attempt = env.attempts[0];
    attempt.resolve({ outcome: "completed", detail: "已交付执行结果" });
    await flush();
    assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, legacyRecoveryCount, "execution alone does not clear legacy data");
    const eventId = buildLoopPlusFinishEventId("evidence", attempt.request.attemptId);
    env.mains[1].resolve(evidence === "reported"
      ? decisionJson({ status: "wait", reportEventIds: [eventId] })
      : decisionJson({ status: "accept", reviewEventId: eventId, subtasks: [], reviews: [
        { reviewEventId: eventId, acceptance: evidence, reason: "已检查执行结果", subtaskIds: [],
          ...(evidence === "failed" ? { repairGuidance: "修复验收失败项并运行针对性复验。" } : {}) },
      ] }));
    await flush();
    const committed = snapshotOf(env.tasks.get(taskId)).seenAttempts[0];
    assert.equal(committed.disposition, evidence === "reported" ? "reported" : "reviewed");
    assert.equal(committed.acceptance, evidence === "reported" ? undefined : evidence);
    assert.equal(env.tasks.get(taskId)?.loopPlusMainRecoveryFailureCount, evidence === "failed" ? legacyRecoveryCount : 0);
    env.host.stopParent(taskId);
    await run.done;
  });
}

test("an admitted recovery with an unknown exit cannot retry or mutate the legacy recovery count", async () => {
  const env = harness({
    canAutoResumeMain: () => true,
    adaptMain: (request, callIndex) => {
      if (request.canSendAutoResumedMain) assert.equal(request.canSendAutoResumedMain(), true);
      return callIndex < 3 ? interruptedMainCall() : { promise: Promise.resolve(null), abort: () => undefined };
    },
  });
  const run = env.host.tryRun({ displayPrompt: "unknown recovery exit" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const legacyRecoveryCount = 7;
  env.tasks.set(run.taskId!, { ...env.tasks.get(run.taskId!)!, loopPlusMainRecoveryFailureCount: legacyRecoveryCount });
  env.host.checkInterruptedMainTasks();
  await flush();
  env.host.checkInterruptedMainTasks();
  await run.done;
  env.host.checkInterruptedMainTasks();
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mainCalls(), 3);
  assert.equal(env.tasks.get(run.taskId!)?.loopPlusMainRecoveryFailureCount, legacyRecoveryCount);
  assert.equal(env.tasks.get(run.taskId!)?.status, "needs-review");
});

test("main watchdog denies recovery when the ownership approval callback is absent", async () => {
  const env = harness({
    adaptMain: (_request, callIndex) => callIndex === 1 ? {
      promise: Promise.resolve(null), abort: () => undefined, hasStarted: () => true,
      wasUnexpectedlyInterrupted: () => true,
    } : undefined,
  });
  const run = env.host.tryRun({ displayPrompt: "approval is required" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.host.checkInterruptedMainTasks();
  await flush();
  assert.equal(env.mains.length, 0);
  assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  assert.equal(env.logs.some(({ event }) => event === "loop-plus-main-recovery-denied"), true);
  await run.done;
});

test("main watchdog discards a recovery result that never passed the send gate", async () => {
  const env = harness({
    canAutoResumeMain: () => true,
    adaptMain: (_request, callIndex) => callIndex === 1 ? {
      ...interruptedMainCall(),
    } : { promise: Promise.resolve(directCompletionDecision()), abort: () => undefined },
  });
  const run = env.host.tryRun({ displayPrompt: "do not accept an unsent recovery" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.host.checkInterruptedMainTasks();
  await run.done;
  env.host.checkInterruptedMainTasks();
  assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  assert.deepEqual(env.retryNotices, []);
  assert.equal(env.logs.filter(({ event }) => event === "loop-plus-main-recovery-denied").length, 1);
});

test("main watchdog resumes the original frozen review batch without selecting newer events", async () => {
  const env = harness({
    canAutoResumeMain: () => true,
    adaptMain: (_request, callIndex) => callIndex === 2 ? {
      promise: Promise.resolve(null), abort: () => undefined, hasStarted: () => true,
      wasUnexpectedlyInterrupted: () => true,
    } : undefined,
  });
  const run = env.host.tryRun({ displayPrompt: "keep the review batch frozen" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("frozen", ["src/frozen.ts"])] }));
  await flush();
  const attempt = env.attempts[0];
  attempt.resolve({ outcome: "completed", detail: "已完成" });
  await flush();
  const eventId = buildLoopPlusFinishEventId("frozen", attempt.request.attemptId);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).currentReview?.eventId, eventId);
  env.host.checkInterruptedMainTasks();
  await flush();
  assert.deepEqual(env.mains[1].request.reviewEventIds, [eventId]);
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventIds: [eventId], subtasks: [] }));
  await flush();
  assert.equal(env.mains[2].request.kind, "closeout");
  env.mains[2].resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
});

test("a changed acceptance plan keeps the original review and send gate across automatic recovery", async (context) => {
  for (const timing of ["waiting", "before-send", "after-send"]) {
    await context.test(timing, async () => {
      const gate = deferred<string | null>();
      let cancelled = false;
      const env = harness({
        canAutoResumeMain: () => true,
        adaptMain: (request, callIndex) => {
          if (callIndex === 2) return interruptedMainCall();
          if (callIndex !== 3 || timing === "waiting") return undefined;
          if (timing === "after-send") assert.equal(request.canSendAutoResumedMain?.(), true);
          return { promise: gate.promise, wasCancelled: () => cancelled, abort: () => { cancelled = true; gate.resolve(null); } };
        },
      });
      const run = env.host.tryRun({ displayPrompt: "验收交付" }, env.target, { schedulingMode: "event_driven" });
      await flush();
      env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
      await flush();
      const attempt = env.attempts[0];
      attempt.resolve({ outcome: "completed", detail: "alpha done" });
      await flush();
      if (timing !== "waiting") {
        env.host.checkInterruptedMainTasks();
        await flush();
      }
      assert.equal(env.host.applyAcceptancePlan(run.taskId!, {
        id: "perf", name: "性能", checks: ["performance"], otherText: "", systemDefault: false,
      }).ok, true);
      if (timing === "waiting") env.host.checkInterruptedMainTasks();
      await flush();
      assert.equal(cancelled, timing !== "waiting");
      const review = env.mains[1].request;
      assert.deepEqual(review.reviewEventIds, [buildLoopPlusFinishEventId("alpha", attempt.request.attemptId)]);
      assert.equal(review.interruptedNativeSessionId, "original-thread");
      assert.equal(typeof review.canSendAutoResumedMain, "function");
      assert.match(review.modelPrompt, /Performance review:/);
      assert.equal(env.tasks.get(run.taskId!)?.status, "running");
      assert.deepEqual(env.abortedAttemptIds, []);
      env.host.stopParent(run.taskId!);
      await run.done;
    });
  }
});

test("a stopped-looking ordinary response does not qualify as an unexpected main interruption", async () => {
  const env = harness({
    adaptMain: (_request, callIndex) => callIndex === 1 ? {
      promise: Promise.resolve("stopped"), abort: () => undefined, hasStarted: () => true,
    } : undefined,
  });
  const run = env.host.tryRun({ displayPrompt: "stopped text is not a signal" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.host.checkInterruptedMainTasks();
  await flush();
  assert.equal(env.logs.some(({ event }) => event === "loop-plus-main-interrupted"), false);
  assert.equal(env.mains.length, 1);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("main watchdog revalidates blocked, stopped and interrupted records after claiming recovery", async () => {
  const blocks: Array<Partial<LoopTaskRecord>> = [
    { status: "needs-review" }, { status: "completed" }, { runtimeInterrupted: true },
    { userStopSource: "ai-panel" }, { userStopSource: "group-chat" },
    { pendingClarification: {} as NonNullable<LoopTaskRecord["pendingClarification"]> },
    { loopPlusBlockReview: {} as NonNullable<LoopTaskRecord["loopPlusBlockReview"]> },
  ];
  for (const block of blocks) {
    const env = harness({
      canAutoResumeMain: () => true,
      adaptMain: (_request, index) => index === 1 ? {
        promise: Promise.resolve(null), abort: () => undefined, hasStarted: () => true,
        wasUnexpectedlyInterrupted: () => true,
      } : undefined,
    });
    const run = env.host.tryRun({ displayPrompt: "check persisted stop gates" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.host.checkInterruptedMainTasks();
    Object.assign(env.tasks.get(run.taskId!)!, block);
    await run.done;
    assert.equal(env.mains.length, 0, JSON.stringify(block));
  }
});

test("main watchdog denies queued and preparing recovery after a user stop even when persistence throws", async () => {
  for (const stopDuringPreparation of [false, true]) {
    const prepared = deferred<LoopPlusMainRequest>();
    const release = deferred<void>();
    let aborted = false;
    let sends = 0;
    const env = harness({
      canAutoResumeMain: () => true,
      beforeUpdateTask: (patch) => { if (patch.status === "stopped") throw new Error("stop write failed"); },
      adaptMain: (request, index) => {
        if (index === 1) return {
          promise: Promise.resolve(null), abort: () => undefined, hasStarted: () => true,
          wasUnexpectedlyInterrupted: () => true,
        };
        prepared.resolve(request);
        return {
          promise: release.promise.then(() => {
            if (request.canSendAutoResumedMain?.()) sends += 1;
            return null;
          }),
          abort: () => {
            aborted = true;
            assert.equal(request.canSendAutoResumedMain?.(), false);
          },
        };
      },
    });
    const run = env.host.tryRun({ displayPrompt: "stop while recovery races" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.host.checkInterruptedMainTasks();
    if (stopDuringPreparation) await prepared.promise;
    env.host.stopParent(run.taskId!);
    release.resolve();
    await run.done;
    env.host.checkInterruptedMainTasks();
    await flush();
    assert.equal(sends, 0);
    assert.equal(aborted, stopDuringPreparation);
    assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  }
});

test("retired Loop+ startup callback is refused without creating or mutating a task", async () => {
  let callbackCalls = 0;
  const env = harness({ beforeUpdateTask: () => assert.fail("must not write a task") });
  const staleOptions = {
    schedulingMode: "event_driven" as const,
    beforeInitialPump: async () => { callbackCalls += 1; },
  };
  const run = env.host.tryRun({ displayPrompt: "refuse stale caller" }, env.target, staleOptions);
  await run.done;
  assert.equal(run.handled, true);
  assert.equal(run.taskId, null);
  assert.equal(callbackCalls, 0);
  assert.equal(env.tasks.size, 0);
  assert.equal(env.mains.length, 0);
  assert.equal(env.attempts.length, 0);
});

test("historically owned Loop+ identity is refused before task lookup can migrate it", async (context) => {
  const catalogFile = path.join(os.homedir(), ".sinitek_cli", "loop-task-identities", "catalog.json");
  const lockFile = path.join(path.dirname(catalogFile), "transaction.lock");
  const root = path.join(os.tmpdir(), "retired-loop-plus-test-root");
  const taskId = "historically-owned-loop-plus";
  const readFileSync = fs.readFileSync;
  const existsSync = fs.existsSync;
  let catalogReads = 0;
  context.mock.method(fs, "existsSync", (file: Parameters<typeof fs.existsSync>[0]) => file !== lockFile && existsSync(file));
  context.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] !== catalogFile) return readFileSync(...args);
    catalogReads += 1;
    return JSON.stringify({ version: 1, ready: true, roots: [root], owned: { [taskId]: path.join(root, "tasks.json") }, files: {} });
  });
  const env = harness({
    beforeReadTask: () => assert.fail("must not enter the store lookup/migration path"),
    beforeUpdateTask: () => assert.fail("must not write a task"),
  });
  const run = env.host.tryRun({ displayPrompt: "refuse historical identity" }, env.target, {
    schedulingMode: "event_driven", resumeRequested: true, resumeTaskId: taskId,
  });
  await run.done;
  assert.equal(run.handled, true);
  assert.equal(run.taskId, taskId);
  assert.equal(catalogReads, 1);
  assert.equal(env.tasks.size, 0);
  assert.equal(env.mains.length, 0);
  assert.equal(env.attempts.length, 0);
});

test("ordinary Loop+ entry creates and resumes one task with one pre-lookup identity check on resume", async (context) => {
  const identityCheck = context.mock.method(identityCatalog, "inspectLoopTaskIdentityOwnership", () => "ordinary" as const);
  const env = harness();
  const input = { displayPrompt: "start ordinary work" };
  const clone = env.host.tryRun(input, env.target, {
    schedulingMode: "event_driven", resumeRequested: true, preserveLoopOrigin: true,
  });
  assert.equal(clone.handled, false);
  assert.equal(env.tasks.size, 0);
  const run = env.host.tryRun(input, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.ok(run.taskId);
  assert.equal(env.tasks.size, 1);
  assert.equal(env.mains.length, 1);
  assert.equal(identityCheck.mock.callCount(), 0);
  env.host.stopParent(run.taskId);
  await run.done;
  const resumed = env.host.tryRun(input, env.target, { resumeTaskId: run.taskId, resumeRequested: true });
  await flush();
  assert.equal(resumed.taskId, run.taskId);
  assert.equal(env.tasks.size, 1);
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1].request.kind, "continue");
  assert.equal(env.attempts.length, 0);
  assert.deepEqual(identityCheck.mock.calls.map(({ arguments: args }) => args), [[run.taskId]]);
  env.host.stopParent(run.taskId);
  await resumed.done;
});

function helperArgvFromPrompt(prompt: string, label: string): string[] {
  const line = prompt.split("\n").find((item) => item.startsWith(label));
  assert.ok(line, label);
  const argv = JSON.parse(line.slice(label.length)) as unknown;
  assert.ok(Array.isArray(argv) && argv.length === 5 && argv.every((item) => typeof item === "string"));
  return argv as string[];
}

function directoryIfNamePreserved(parent: string, name: string): string | null {
  const target = path.join(parent, name);
  try {
    fs.mkdirSync(target);
  } catch {
    return null;
  }
  try {
    return fs.readdirSync(parent).includes(name) ? target : null;
  } catch {
    return null;
  }
}

function writeInstallMarker(installDir: string, marker: string): string {
  const script = path.join(installDir, "dist", "loopPlusDecisionHelper.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, marker);
  return script;
}

function distinctDirectories(left: string, right: string): boolean {
  try {
    return fs.realpathSync(left) !== fs.realpathSync(right);
  } catch {
    return false;
  }
}

test("resolveLoopPlusEntry keeps the saved scheduling mode ahead of the current dropdown", () => {
  assert.equal(resolveLoopPlusEntry(null, "event_driven"), "event_driven");
  assert.equal(resolveLoopPlusEntry(null, "classic"), "classic");
  assert.equal(resolveLoopPlusEntry(null, undefined), "classic");
  assert.equal(resolveLoopPlusEntry({ schedulingMode: "event_driven" }, "classic"), "event_driven");
  assert.equal(resolveLoopPlusEntry({ schedulingMode: "classic" }, "event_driven"), "classic");
  assert.equal(resolveLoopPlusEntry({}, "event_driven"), "classic");
});

test("Loop+ records completion and starts main review without waiting for subtask compaction", { timeout: 3000 }, async () => {
  for (const viaContinuation of [false, true]) {
    const closeGate = deferred<void>();
    let closed = false;
    const close = async (): Promise<void> => {
      assert.ok(env.reports.some((report) => report.subtaskId === attempt.subtaskId
        && report.attemptId === attempt.attemptId && report.outcome === "completed"));
      const snapshot = snapshotOf(env.tasks.get(attempt.taskId));
      const reviewEventId = buildLoopPlusFinishEventId(attempt.subtaskId, attempt.attemptId);
      assert.ok(snapshot.currentReview?.eventId === reviewEventId
        || snapshot.reviewQueue.some((review) => review.eventId === reviewEventId));
      await closeGate.promise;
      closed = true;
    };
    const env = harness({ onAttemptCompleted: close });
    const run = env.host.tryRun({ displayPrompt: "完成任务" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
    await flush();
    const attempt = env.attempts[0].request;
    if (viaContinuation) {
      env.attempts[0].resolve({ outcome: "stopped", detail: "等待人工续接" });
      await flush();
    }
    const gate = deferred<void>();
    let compactStarted = false;
    const sessionId = viaContinuation ? "continued-session" : "attempt-session";
    await scheduleAutoCompactAfterPrompt({ displayPrompt: "完成子任务", modelPrompt: "完成子任务", contextTags: [], taskRole: "subtask", loopTaskId: attempt.taskId, loopSubtaskId: attempt.subtaskId, loopAttemptId: attempt.attemptId }, { cli: "codex", tabId: "child-tab", sessionId }, async () => {
      assert.equal(closed, true, "the subtask tab must be closed before compaction starts");
      compactStarted = true;
      await gate.promise;
    });
    assert.equal(compactStarted, false);
    let rejectedCloseCalled = false;
    const rejectedClose = async () => { rejectedCloseCalled = true; };
    assert.equal(env.host.notifySubtaskContinuation(attempt.taskId, "unknown-subtask", "completed", "不应关页", undefined, rejectedClose), false);
    assert.equal(env.host.notifySubtaskContinuation(attempt.taskId, attempt.subtaskId, "completed", "过期续接", undefined, rejectedClose, "stale-attempt"), false);
    env.host.reportAttempt(attempt.taskId, { subtaskId: attempt.subtaskId, attemptId: "stale-attempt", outcome: "completed", detail: "过期结果" });
    await flush();
    assert.equal(rejectedCloseCalled, false);
    assert.equal(compactStarted, false);
    if (viaContinuation) {
      assert.equal(env.host.notifySubtaskContinuation(attempt.taskId, attempt.subtaskId, "completed", "已完成续接", undefined, close, attempt.attemptId), true);
    } else {
      env.attempts[0].resolve({ outcome: "completed", detail: "已完成" });
    }
    await flush();
    assert.equal(closed, false);
    assert.equal(compactStarted, false);
    closeGate.resolve();
    await flush();
    assert.equal(compactStarted, true);
    assert.equal(loopSubtaskAutoCompactions.has("codex", sessionId), true);
    assert.equal(env.mains.length, 2);
    assert.equal(env.mains[1].request.kind, "review");
    gate.resolve();
    await loopSubtaskAutoCompactions.wait("codex", sessionId);
    env.host.stopParent(run.taskId ?? "");
    await run.done;
  }
});

test("Loop+ late Codex compaction handoff failure preserves the completed report and active review", { timeout: 5000 }, async (t) => {
  await verifyCompletedCompaction(t);
});

for (const visibility of ["active", "background"] as const) {
  test(`Loop+ completed subtask routes compaction failure through the ${visibility} Webview tab`, { timeout: 5000 }, async (t) => {
    const view = createRunStatusHarness();
    view.activate(visibility === "active" ? "child-tab" : "tab-main");
    await verifyCompletedCompaction(t, view);
  });
}

async function verifyCompletedCompaction(t: import("node:test").TestContext, view?: ReturnType<typeof createRunStatusHarness>): Promise<void> {
  require("../vscodeMock").installVscodeMock();
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "loop-compaction-attribution-"));
  const reportFile = path.join(root, "attempt.json");
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { createIsolatedContextCompactionDeps } = require("../../extensionHost/isolatedContextCompaction") as typeof import("../../extensionHost/isolatedContextCompaction");
  const { withLoopSubtaskSession } = require("../../loopSubtaskSession") as typeof import("../../loopSubtaskSession");
  const { createCodexHandoffError } = require("../../interactive/codexThreadErrors") as typeof import("../../interactive/codexThreadErrors");
  const logger = require("../../logger") as typeof import("../../logger");
  const errors: Array<{ event: string; data: unknown }> = [];
  t.mock.method(logger, "logError", async (event: string, data: unknown) => { errors.push({ event, data }); });
  const env = harness({
    recordAttempt: (report) => {
      fs.writeFileSync(reportFile, JSON.stringify(report));
      if (view) {
        assert.equal(report.outcome, "completed");
        view.run("child-tab", "end");
      }
    },
    adaptMain: (request) => { view?.run(request.target.tabId, "start"); return undefined; },
  });
  const run = env.host.tryRun({ displayPrompt: "review completed work" }, env.target, { schedulingMode: "event_driven" });
  const gate = deferred<{ compacted: boolean; threadId: string }>();
  const started = deferred<void>();
  const statuses: Array<{ tabId: string | null; status: string }> = [];
  const published: unknown[] = [];
  const sessionId = "late-handoff-child-session";
  let attemptId: string | undefined;
  t.after(async () => {
    gate.resolve({ compacted: true, threadId: "thread-child" });
    loopSubtaskAutoCompactions.notify(run.taskId!, "alpha", false, undefined, attemptId);
    await loopSubtaskAutoCompactions.wait("codex", sessionId);
    env.host.stopParent(run.taskId!);
    await run.done;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const unexpected = (): never => { throw new Error("unexpected primary mutation or CLI runner"); };
  const base: import("../../contextCompactionRunner").ContextCompactionRunDeps = {
    getCurrentCli: () => "codex", getActiveConversationTabId: () => "main-tab",
    isInteractiveSupported: () => true, appendSystemMessageForCli: unexpected,
    getCurrentSessionId: () => sessionId, hasActiveProcessOrInteractiveStop: () => true,
    resolveInteractiveSessionForResume: async (_cli, session) => session,
    resolveWorkspaceCwd: () => root, getActiveConfigIdForCli: () => "child-config",
    getSelectedCliModel: () => "child-model", getEffectiveThinkingMode: () => "high",
    getWorkspaceInteractiveMode: () => "coding", applyThinkingWorkspaceFiles: () => {},
    getEffectiveCliArgs: () => [], getCliCommand: () => "controlled-codex",
    resolveClaudeInteractiveEntrypoint: () => undefined, logCliStartup: () => {},
    loadSessionMessages: () => [], createMessageId: () => "background-compact-run",
    beginActiveRunState: unexpected, getActiveRunId: () => "main-review-run",
    setActiveInteractiveStop: unexpected, isActiveInteractiveStop: () => false,
    appendStopMessageToStore: unexpected, killActiveProcess: unexpected, sendRunStatus: unexpected,
    appendCompletionMessage: unexpected, persistActiveMessages: unexpected, clearActiveRun: unexpected,
    interactiveRunnerManager: {
      beginActiveRun: () => {}, endActiveRun: () => {},
      getOrCreateCodexRunner: () => ({ compactThread: () => { started.resolve(); return gate.promise; } }) as never,
      getOrCreateClaudeRunner: unexpected, getOrCreateGrokRunner: unexpected,
      getOrCreateKimiCodeRunner: unexpected, hasKimiCodeRunner: () => false,
      hasZcodeRunner: () => false, waitForPendingDisposal: async () => {},
      getOrCreateZcodeRunner: unexpected, setRunner: unexpected,
    },
    resolveInteractiveMappedId: () => "thread-child", appendSystemMessage: unexpected,
    upsertInteractiveMapping: unexpected, sendRawStreamDelta: unexpected, sendPanelMessage: unexpected,
    updateProcessTitle: unexpected, appendTraceMessage: unexpected, setActiveProcess: unexpected,
    appendAssistantChunk: unexpected, adoptSessionId: unexpected,
  };
  const isolated = createIsolatedContextCompactionDeps(base, {
    saveMessages: () => {}, publishMessage: (message, tabId) => {
      published.push(message);
      view?.send({ type: "appendMessage", message, tabId: tabId ?? undefined });
    },
    publishPanelMessage: (message) => { published.push(message); view?.send(message); },
    sendRunStatus: (tabId, status, message, runOptions) => {
      statuses.push({ tabId, status });
      // Same envelope as the isolated ports in extension.ts; keep the real activity.
      view?.send({ type: "runStatus", tabId: tabId ?? undefined, status, message,
        activity: status === "start" ? runOptions?.activity : undefined });
    },
  });
  await flush();
  view?.run(env.target.tabId, "end");
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const attempt = env.attempts[0].request;
  attemptId = attempt.attemptId;
  let compacted: boolean | undefined;
  await scheduleAutoCompactAfterPrompt({ displayPrompt: "done", modelPrompt: "done", contextTags: [],
    taskRole: "subtask", loopTaskId: attempt.taskId, loopSubtaskId: attempt.subtaskId, loopAttemptId: attempt.attemptId,
  }, { cli: "codex", tabId: "child-tab", sessionId }, async () => {
    assert.equal(env.reports[0]?.outcome, "completed");
    compacted = await runContextCompactionWithDeps(isolated, { silent: true, cli: "codex", tabId: "child-tab", sessionId });
  });
  view?.run("child-tab", "start");
  env.attempts[0].resolve({ outcome: "completed", detail: "finished, pending acceptance" });
  await started.promise;
  await flush();
  assert.equal(env.mains[1]?.request.kind, "review");
  assert.ok(env.mains[1].request.reviewEventIds?.length);
  const mainViewBeforeFailure = view ? JSON.stringify(view.tabState(env.target.tabId)) : null;
  if (view) {
    assert.deepEqual(view.tabState(env.target.tabId), { running: true, errored: false, activity: "", lastRunStatus: "start" });
    assert.deepEqual(view.tabState("child-tab"), {
      running: true, errored: false, activity: "contextCompaction", lastRunStatus: "start",
    });
    if (view.context.getActiveConversationTabId() === "child-tab") {
      assert.equal(view.elements.runStatusText.textContent, "runStatusCompacting");
      assert.equal(view.elements.runStatusText.classes.has("compacting"), true);
    } else {
      assert.equal(view.context.state.isRunning, true, "the main review remains the active run");
      assert.equal(view.elements.runStatusText.classes.has("compacting"), false);
    }
  }
  const report = fs.readFileSync(reportFile, "utf8");
  const task = JSON.stringify(env.tasks.get(run.taskId!));
  const reports = JSON.stringify(env.reports);
  let continued = false;
  const continuation = withLoopSubtaskSession("codex", sessionId, async () => { continued = true; });
  await withLoopSubtaskSession("codex", "other-session", async () => {});
  assert.equal(continued, false);
  const failure = createCodexHandoffError({ connectionId: 7, threadId: "thread-child", stage: "waiting_close",
    reason: "timeout", rpcMethod: "thread/unsubscribe" });
  gate.reject(failure);
  await continuation;
  assert.equal(compacted, false);
  assert.equal(continued, true);
  assert.equal(base.getActiveRunId(), "main-review-run");
  assert.equal(fs.readFileSync(reportFile, "utf8"), report);
  assert.equal(JSON.stringify(env.tasks.get(run.taskId!)), task);
  assert.equal(JSON.stringify(env.reports), reports);
  assert.equal(env.mains.length, 2);
  assert.deepEqual(statuses, [{ tabId: "child-tab", status: "start" }, { tabId: "child-tab", status: "end" }]);
  assert.deepEqual(published, []);
  assert.deepEqual(errors, [{ event: "context-compact-command-failed", data: {
    cli: "codex", tabId: "child-tab", sessionId, runId: "background-compact-run", activity: "contextCompaction",
    error: failure.message, errorCode: failure.code, silent: true,
  } }]);
  if (view) {
    assert.deepEqual(view.tabState("child-tab"), { running: false, errored: false, activity: "", lastRunStatus: "end" });
    assert.equal(view.elements.runStatusText.classes.has("compacting"), false);
    assert.equal(JSON.stringify(view.tabState(env.target.tabId)), mainViewBeforeFailure);
    // Only a genuinely new prompt produces this execution error; do not turn the compact failure into one.
    view.message("child-tab", "appendMessage", "user", "a new execution");
    view.run("child-tab", "start");
    view.run("child-tab", "error");
    assert.equal(view.tabState("child-tab").errored, true);
    assert.equal(JSON.stringify(view.tabState(env.target.tabId)), mainViewBeforeFailure);
  }
}

test("accept feedback requires evidence but commits long and unordered selected review results", async () => {
  const feedbackTime = "2026-12-01T08:03:05.000Z";
  for (const passed of [true, false]) {
    const env = harness({ now: () => Date.parse(feedbackTime) });
    const run = env.host.tryRun({
      displayPrompt: "ship the feature",
      loopPlusAcceptancePlan: { id: "plan-a", name: "加严", checks: ["security", "performance"], otherText: "", systemDefault: false },
    }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
    await flush();
    env.attempts[0].resolve({ outcome: "completed", detail: "用例命令及结果已写入报告" });
    await flush();
    const eventId = env.mains[1].request.reviewEventId;
    const checks = loopPlusAcceptanceChecksFixture({ tests: {
      passed, detail: passed ? "报告中的回归用例全部通过" : "报告中的回归断言失败",
    } });
    const performanceReason = "对照变更前后调用链，确认没有新增请求、写入和重复扫描。".repeat(4);
    const decision = {
      status: "accept", reviewEventId: eventId,
      progressPercent: 23,
      progressEstimate: passed
        ? { delivered: 23, implementation: 77, verification: 0, rework: 0 }
        : { delivered: 0, implementation: 1, verification: 0, rework: 1 },
      reviews: [{ reviewEventId: eventId, acceptance: passed ? "passed" : "failed",
        reason: passed ? "回归通过且实现符合需求" : "回归断言失败，尚未满足需求",
        ...(!passed ? { repairGuidance: "修复回归失败项并重新运行该用例。" } : {}),
        checks,
        acceptancePlanResults: [
          { key: "performance", passed: true, reason: performanceReason },
          { key: "security", passed: true, reason: "输入已校验，日志无敏感信息" },
        ] }],
      acceptance: { passed, checks },
      remainingGoalAssessment: { requirements: [], noRemainingReason: "除当前冻结批次外没有其它未完成需求。" },
    };
    env.mains[1].resolve(JSON.stringify({ ...decision, reviews: [{ reviewEventId: eventId, acceptance: passed ? "passed" : "failed" }] }));
    await flush();
    assert.equal(env.acceptanceFeedback.length, 0);
    assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.eventId, eventId);
    env.mains[env.mains.length - 1].resolve(decisionJson(decision));
    await flush();
    assert.equal(env.acceptanceFeedback.length, 1);
    assert.equal(env.tasks.get(run.taskId ?? "")?.loopPlusProgressPercent, passed ? 23 : 0);
    const feedback = env.acceptanceFeedback[0];
    assert.equal(feedback.taskId, run.taskId);
    assert.equal(feedback.heading, "验收结果");
    assert.equal(readLoopGroupChatAcceptanceTime(feedback.body), feedbackTime);
    assert.match(feedback.body, passed
      ? /\| 测试验证 \| ✅ 报告中的回归用例全部通过/u
      : /\| 测试验证 \| ❌ 报告中的回归断言失败/u);
    assert.match(feedback.body, passed
      ? /\n\n✅ 回归通过且实现符合需求\n\n/
      : /\n\n❌ 回归断言失败，尚未满足需求\n\n/);
    assert.match(feedback.body, /^\*\*子任务：子任务 1：alpha\*\*\n\n/u);
    assert.ok(feedback.body.includes(`**整体验收结果：${passed ? "✅ 通过" : "❌ 未通过"}**`));
    assert.doesNotMatch(feedback.body, /验收事件|\| 整体验收结果/u);
    assert.match(feedback.body, /\| 附加审查：安全审查 \| ✅ 输入已校验，日志无敏感信息 \|/);
    assert.ok(feedback.body.includes(`| 附加审查：性能审查 | ✅ ${performanceReason} |`));
    assert.doesNotMatch(feedback.body, /不属于验收方案/u);
    assert.match(feedback.body, /\| 审查内容 \| 审查结果 \|/);
    const feedbackRows = feedback.body.match(/^\| [^\n]+ \| [✅❌💡]/gmu) ?? [];
    assert.equal(feedbackRows.length, LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.length
      + decision.reviews[0].acceptancePlanResults.length);
    assert.ok(feedbackRows.every(row => !row.includes("建议（不阻断）")));
    assert.ok(feedbackRows.some((row) => row.startsWith("| 附加审查：安全审查 |")));
    assert.ok(feedbackRows.some((row) => row.startsWith("| 附加审查：性能审查 |")));
    const metadata = feedback.body.match(/<!-- loop-plus-acceptance:([^\n]*?) -->/u);
    assert.ok(metadata);
    assert.deepEqual(JSON.parse(decodeURIComponent(metadata[1])), [eventId]);
  }
});

test("Loop+ persists assessed acceptance progress, retains it after pause, and completes at 100 percent", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成全部任务" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const taskId = run.taskId ?? "";
  assert.equal(env.tasks.get(taskId)?.loopPlusProgressPercent, 0);
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "第一阶段已完成" });
  await flush();
  const accept = env.mains[1];
  accept.resolve(decisionJson({
    status: "accept",
    reviewEventId: accept.request.reviewEventId,
    reviews: [{ reviewEventId: accept.request.reviewEventId, acceptance: "passed", reason: "阶段验收通过" }],
    progressPercent: 23,
    subtasks: [],
  }));
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusProgressPercent, 23);
  assert.match(env.mains[2].request.prompt, /Last overall progress: 23%/);

  env.host.stopParent(taskId);
  await run.done;
  assert.equal(env.tasks.get(taskId)?.loopPlusProgressPercent, 23);
  const resumed = env.host.tryRun(
    { displayPrompt: "完成全部任务" }, env.target,
    { resumeTaskId: taskId, schedulingMode: "event_driven", resumeRequested: true },
  );
  await flush();
  const continuation = env.mains.at(-1);
  assert.ok(continuation);
  assert.match(continuation.request.prompt, /Last overall progress: 23%/);
  continuation.resolve(directCompletionDecision());
  await flush();
  await resumed.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.loopPlusProgressPercent, 100);
});

test("parent context keeps verified progress, route, reviews, and frozen order when a continuation cannot read", async () => {
  await assertParentContextContinuation("missing");
});

test("parent context ignores an identity mismatch and withholds acceptance until the same task is readable", async () => {
  await assertParentContextContinuation("mismatch");
});

async function assertParentContextContinuation(fault: "missing" | "mismatch"): Promise<void> {
  const mode: { fault: "none" | "missing" | "mismatch" } = { fault: "none" };
  const env = harness({
    projectReadTask: (task) => {
      if (mode.fault === "none" || !task) return task;
      if (mode.fault === "missing") return null;
      return {
        ...task,
        id: "foreign-task",
        rootPrompt: "FOREIGN_ROOT",
        supplementalRequirements: [],
        loopPlusProgressPercent: 0,
        taskStoreFile: "",
        mainCommunicationFile: "",
        loopSubtaskMode: undefined,
        modelRouting: undefined,
        loopPlusAcceptancePlan: undefined,
      };
    },
  });
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([
    { subtaskId: "alpha", attemptId: "alpha-1", title: "alpha", writeFiles: ["a.ts"] },
    { subtaskId: "beta", attemptId: "beta-1", title: "beta", writeFiles: ["b.ts"] },
  ]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  const task = baseTask(`parent-context-${fault}`, scheduler.snapshot());
  task.status = "running";
  task.rootPrompt = "root requirement: preserve the public contract";
  task.supplementalRequirements = ["supplemental requirement: keep four reviews"];
  task.loopPlusProgressPercent = 78;
  task.taskStoreFile = "/synthetic/parent/loop-tasks.json";
  task.communicationDir = "/synthetic/parent";
  task.mainCommunicationFile = "/synthetic/parent/main.md";
  task.loopSubtaskMode = "fullstack";
  task.modelRouting = {
    main: { cli: "codex", model: "main-model" },
    subtask: { cli: "grok", model: "legacy-model" },
    subtaskFullstack: { cli: "grok", model: "full-model" },
  };
  task.loopPlusAcceptancePlan = {
    id: "plan-four",
    name: "加强方案",
    checks: ["maintainability", "security", "performance", "ui_aesthetics"],
    otherText: "",
    systemDefault: false,
  };
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, { resumeTaskId: task.id });
  await flush();
  const review = env.mains[0];
  const frozenIds = review.request.reviewEventIds?.slice() ?? [];
  assert.equal(frozenIds.length, 2);
  assertParentContextPrompt(review.request.prompt, frozenIds);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-parent-context"), false);

  mode.fault = fault;
  review.resolve("{");
  await flush();
  const correction = env.mains[1];
  assert.match(correction.request.prompt, /Loop\+ 继续执行/);
  assert.deepEqual(correction.request.reviewEventIds, frozenIds);
  assertParentContextPrompt(correction.request.prompt, frozenIds);
  assert.doesNotMatch(correction.request.prompt, /FOREIGN_ROOT|legacyAtomic|Last overall progress: 0%/);

  correction.resolve(frozenAccept(frozenIds));
  await flush();
  assert.equal(env.tasks.get(task.id)?.loopPlusProgressPercent, 78);
  assert.equal(env.acceptanceFeedback.length, 0);
  assert.deepEqual(snapshotOf(env.tasks.get(task.id)).currentReview?.eventId, frozenIds[0]);
  mode.fault = "none";
  await tickMainWatchdog(env.host);
  const retried = env.mains[2];
  assert.ok(retried, "the held batch resumes after the authoritative task record becomes readable");
  assert.deepEqual(retried.request.reviewEventIds, frozenIds);
  assertParentContextPrompt(retried.request.prompt, frozenIds);
  assert.equal(env.tasks.get(task.id)?.loopPlusProgressPercent, 78);
  assert.equal(env.acceptanceFeedback.length, 0);
  assert.equal(snapshotOf(env.tasks.get(task.id)).currentReview?.eventId, frozenIds[0]);
  const contextLogs = env.logs.filter((item) => item.event === "loop-plus-parent-context");
  assert.ok(contextLogs.length > 0);
  const expectedCode = fault === "missing" ? "record-unreadable" : "identity-mismatch";
  assert.ok(contextLogs.some((item) => (item.payload as { stage?: string; code?: string }).stage === "parent-context"
    && (item.payload as { code?: string }).code === expectedCode));
  assert.ok(contextLogs.some((item) => (item.payload as { stage?: string }).stage === "decision-validation"));
  const withheld = contextLogs.find((item) => (item.payload as { stage?: string }).stage === "acceptance-submit");
  assert.ok(withheld);
  const payload = withheld.payload as {
    code?: string;
    taskPresent?: boolean;
    identityMatched?: boolean;
    frozenContextPresent?: boolean;
    frozenPrefixIntact?: boolean;
    acceptancePlanPresent?: boolean;
    routePresent?: boolean;
    progressPresent?: boolean;
    rootPresent?: boolean;
    authoritative?: boolean;
    acceptanceSubmitted?: boolean;
    fieldKnown?: boolean;
  };
  assert.equal(payload.code, expectedCode);
  assert.equal((withheld.payload as { taskId?: string }).taskId, task.id);
  assert.equal(payload.taskPresent, fault === "mismatch");
  assert.equal(payload.identityMatched, false);
  assert.equal(payload.frozenContextPresent, true);
  assert.equal(payload.frozenPrefixIntact, true);
  assert.equal(payload.acceptancePlanPresent, true);
  assert.equal(payload.routePresent, true);
  assert.equal(payload.progressPresent, true);
  assert.equal(payload.rootPresent, true);
  assert.equal(payload.authoritative, false);
  assert.equal(payload.acceptanceSubmitted, false);
  assert.equal(payload.fieldKnown, false);
  for (const item of contextLogs) {
    const text = JSON.stringify(item.payload);
    assert.equal(text.includes("/synthetic"), false);
    assert.equal(text.includes("FOREIGN_ROOT"), false);
    assert.equal(text.includes("full-model"), false);
    assert.equal(text.includes("root requirement"), false);
    assert.equal(text.includes("78"), false);
  }

  retried.resolve(frozenAccept(frozenIds));
  await flush();
  assert.equal(env.tasks.get(task.id)?.loopPlusProgressPercent, 81);
  assert.equal(env.acceptanceFeedback.length, 2);
  assert.deepEqual(env.acceptanceFeedback.map((item) => {
    const metadata = item.body.match(/<!-- loop-plus-acceptance:([^\n]*?) -->/u);
    assert.ok(metadata);
    return JSON.parse(decodeURIComponent(metadata[1]));
  }), frozenIds.map((eventId) => [eventId]));
  assert.equal(snapshotOf(env.tasks.get(task.id)).currentReview, null);
  env.host.stopParent(task.id);
  await run.done;
}

function assertParentContextPrompt(prompt: string, frozenIds: readonly string[]): void {
  assert.match(prompt, /root requirement: preserve the public contract/);
  assert.match(prompt, /supplemental requirement: keep four reviews/);
  assert.match(prompt, /\/synthetic\/parent\/main\.md/);
  assert.match(prompt, /\/synthetic\/parent\/loop-tasks\.json/);
  assert.match(prompt, /Last overall progress: 78%/);
  assert.match(prompt, /mode=fullstack coding=grok \/ full-model analysis=codex \/ main-model/);
  assert.doesNotMatch(prompt, /legacyAtomic/);
  assert.match(prompt, /maintainability, security, performance, ui_aesthetics/);
  assert.match(prompt, /Maintainability review:/);
  assert.match(prompt, /Performance review:/);
  assert.match(prompt, /Security review:/);
  assert.match(prompt, /User experience review:/);
  const batch = prompt.split("Acceptance batch, frozen host-selected order")[1]?.split("Review queue count")[0] ?? "";
  const positions = frozenIds.map((id) => batch.indexOf(id));
  assert.ok(positions[0] >= 0 && positions[1] > positions[0]);
}

function frozenAccept(reviewEventIds: readonly string[]): string {
  return decisionJson({
    status: "accept",
    reviewEventIds,
    progressPercent: 81,
    reviews: reviewEventIds.map((reviewEventId) => ({
      reviewEventId,
      acceptance: "passed",
      reason: "实现与证据均符合要求",
      acceptancePlanResults: [
        { key: "maintainability", passed: true, reason: "结构保持可读" },
        { key: "security", passed: true, reason: "没有新增敏感日志" },
        { key: "performance", passed: true, reason: "没有新增热路径扫描" },
        { key: "ui_aesthetics", passed: true, reason: "本次无界面变更" },
      ],
    })),
    subtasks: [],
  });
}

test("completed without subtask events only summarizes and never writes an acceptance table", async () => {
  for (const withPlan of [false, true]) {
    const env = harness();
    const run = env.host.tryRun({
      displayPrompt: "ship the feature",
      ...(withPlan ? {
        loopPlusAcceptancePlan: { id: "security", name: "安全审查", checks: ["security"] as const, otherText: "", systemDefault: false },
      } : {}),
    }, env.target, { schedulingMode: "event_driven" });
    await flush();
    const finalSummary = withPlan ? "输入安全边界已核对，整体回归通过。" : "整体回归通过。";
    env.mains[0].resolve(decisionJson({ status: "completed", answerConclusion: "finished", finalSummary }));
    await flush();
    assert.equal(env.acceptanceFeedback.length, 0);
    assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
    assert.equal(env.tasks.get(run.taskId ?? "")?.answerConclusion, "finished");
    assert.equal(env.tasks.get(run.taskId ?? "")?.finalSummary, finalSummary);
  }
});

test("parent completion attention fires only after persisted closeout, not after subtask execution", async () => {
  const completed: string[] = [];
  const env = harness({ onTaskCompleted: (taskId) => {
    assert.equal(env.tasks.get(taskId)?.status, "completed");
    completed.push(taskId);
  } });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  assert.deepEqual(completed, []);
  const review = env.mains[env.mains.length - 1];
  review.resolve(completedDecision({ reviewEventIds: review.request.reviewEventIds }));
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  await run.done;
  assert.deepEqual(completed, [run.taskId]);
  await env.host.tryRun({ displayPrompt: "already done" }, env.target, { resumeTaskId: run.taskId }).done;
  assert.deepEqual(completed, [run.taskId]);
});

test("completion attention waits for a failed final persistence to be retried", async () => {
  const completed: string[] = [];
  let failFinalWrite = true;
  const env = harness({
    onTaskCompleted: (taskId) => { completed.push(taskId); },
    beforeUpdateTask: (patch) => {
      if (patch.status === "completed" && failFinalWrite) {
        failFinalWrite = false;
        throw new Error("final write failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(completedDecision());
  await run.done;
  assert.deepEqual(completed, []);
  assert.notEqual(env.tasks.get(run.taskId ?? "")?.status, "completed");
  await env.host.tryRun({ displayPrompt: "retry final write" }, env.target, { resumeTaskId: run.taskId }).done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.deepEqual(completed, [run.taskId]);
});

test("a completion attention failure cannot fail the completed parent task", async () => {
  const env = harness({ onTaskCompleted: () => { throw new Error("native failure"); } });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(env.logs.some((entry) => entry.event === "loop-plus-completion-notification-failed"), true);
});

test("accept followed by completed closeout writes only one subtask acceptance table", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch", subtasks: [{ ...subtask("alpha", ["src/alpha.ts"]), title: "重构规则表" }],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "实现与回归通过" });
  await flush();
  env.mains.at(-1)!.resolve(decisionJson({ status: "accept", reviewEventIds: env.mains.at(-1)!.request.reviewEventIds }));
  await flush();
  assert.equal(env.acceptanceFeedback.length, 1);
  assert.match(env.acceptanceFeedback[0].body, /^\*\*子任务：子任务 1：重构规则表\*\*/u);
  assert.equal(env.mains.at(-1)?.request.kind, "closeout");
  env.mains.at(-1)!.resolve(decisionJson({ status: "completed", answerConclusion: "已交付", finalSummary: "整体回归已通过。" }));
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(env.acceptanceFeedback.length, 1);
});

test("accept confirms every event before one closeout and writes one feedback section per subtask", async () => {
  const env = harness();
  const task = baseTask("complete-batch", twoFinishedReviews());
  task.subTasks = [
    { id: "beta", title: "后端接口", status: "completed", updatedAt: 1 },
    { id: "alpha", title: "前端表单", status: "completed", updatedAt: 1 },
  ];
  env.tasks.set(task.id, task);
  env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, { resumeTaskId: task.id, schedulingMode: "event_driven" });
  await flush();
  const main = env.mains.at(-1)!;
  assert.equal(main.request.reviewEventIds?.length, 2);
  main.resolve(acceptWithIndependentWork(main.request.reviewEventIds ?? [], []));
  await flush();
  assert.equal(env.tasks.get(task.id)?.status, "running");
  const closeout = env.mains.at(-1)!;
  assert.equal(closeout.request.kind, "closeout");
  closeout.resolve(completedDecision());
  await flush();
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  assert.equal(env.acceptanceFeedback.length, 2);
  assert.match(env.acceptanceFeedback[0].body, /^\*\*子任务：子任务 2：前端表单\*\*/u);
  assert.match(env.acceptanceFeedback[1].body, /^\*\*子任务：子任务 1：后端接口\*\*/u);
  for (const feedback of env.acceptanceFeedback) {
    assert.match(feedback.body, /\*\*整体验收结果：✅ 通过\*\*/u);
    assert.doesNotMatch(feedback.body, /验收事件/u);
  }
});

test("restored reviewed attempts suppress only closeout feedback, not a new attempt", async () => {
  for (const newAttempt of [false, true]) {
    const env = harness();
    const scheduler = createLoopPlusScheduler({ snapshot: twoFinishedReviews() });
    const ids = [scheduler.snapshot().currentReview!.eventId, ...scheduler.snapshot().reviewQueue.map((item) => item.eventId)];
    assert.equal(scheduler.submitReviewBatch(ids, [
      loopPlusReviewVerdictFixture(ids[0], "passed", "原批次验收通过"),
      loopPlusReviewVerdictFixture(ids[1], "passed", "原批次验收通过"),
    ]).ok, true);
    if (newAttempt) {
      scheduler.dispatch([{ subtaskId: "alpha", attemptId: "a2", writeFiles: ["src/alpha.ts"] }]);
      scheduler.finish({ subtaskId: "alpha", attemptId: "a2", outcome: "completed" });
    }
    const task = baseTask(`restored-${newAttempt}`, scheduler.snapshot());
    task.subTasks = [{ id: "alpha", title: "规则表修复", status: "completed", updatedAt: 1 }];
    env.tasks.set(task.id, task);
    env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
      resumeTaskId: task.id, resumeRequested: true, schedulingMode: "event_driven",
    });
    await flush();
    const main = env.mains.at(-1)!;
    main.resolve(newAttempt
      ? acceptWithIndependentWork(main.request.reviewEventIds ?? [], [])
      : completedDecision());
    await flush();
    if (newAttempt) {
      assert.equal(env.tasks.get(task.id)?.status, "running");
      const closeout = env.mains.at(-1)!;
      assert.equal(closeout.request.kind, "closeout");
      closeout.resolve(completedDecision());
      await flush();
    }
    assert.equal(env.tasks.get(task.id)?.status, "completed", JSON.stringify({
      newAttempt,
      mainKinds: env.mains.map((item) => item.request.kind),
      protocolMisses: env.logs.filter((item) => item.event === "loop-plus-protocol-miss").map((item) => item.payload),
      snapshot: snapshotOf(env.tasks.get(task.id)),
      taskStatus: env.tasks.get(task.id)?.status,
    }));
    assert.equal(env.acceptanceFeedback.length, newAttempt ? 1 : 0);
    if (newAttempt) {
      assert.match(env.acceptanceFeedback[0].body, /^\*\*子任务：子任务 1：规则表修复\*\*/u);
    }
  }
});

test("refreshes concurrency from the configured dispatch limit when continuing live or restored parents", async () => {
  for (const reload of [false, true]) {
    let maximum = 6;
    const env = harness({ decisionSubtaskMax: () => maximum });
    const initial = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    assert.match(env.mains[0].request.modelPrompt, /Scheduler concurrency limit: 6/);
    env.host.stopParent(initial.taskId ?? "");
    await initial.done;
    maximum = 10;
    const host = reload ? env.reloadHost() : env.host;
    const resumed = host.tryRun({ displayPrompt: "continue" }, env.target, {
      resumeTaskId: initial.taskId,
      resumeRequested: true,
    });
    await flush();
    assert.match(env.mains.at(-1)?.request.modelPrompt ?? "", /Scheduler concurrency limit: 10/);
    env.mains.at(-1)?.resolve(decisionJson({
      status: "dispatch",
      subtasks: Array.from({ length: 10 }, (_, index) => subtask(`item-${index}`, [`src/item-${index}.ts`])),
    }));
    await flush();
    assert.equal(env.attempts.length, 10);
    assert.equal(snapshotOf(env.tasks.get(initial.taskId ?? "")).maxConcurrency, 10);
    host.stopParent(initial.taskId ?? "");
    await resumed.done;
  }
});

test("Loop+ main prompt receives the identity of a sibling subtask Tab that is still running", async () => {
  let runningTabs: Array<{ tabId: string; subtaskId: string; attemptId: string }> = [];
  const env = harness({ maxConcurrency: 2, getRunningSubtaskTabs: () => runningTabs });
  const run = env.host.tryRun({ displayPrompt: "并行执行子任务" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("alpha", ["src/alpha.ts"]),
    subtask("beta", ["src/beta.ts"]),
  ] }));
  await flush();
  assert.equal(env.attempts.length, 2);
  runningTabs = [{ tabId: "beta-tab", subtaskId: "beta", attemptId: env.attempts[1].request.attemptId }];
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha 完成" });
  await flush();

  assert.match(env.mains[1].request.modelPrompt, /实际执行中的子任务 Tab[\s\S]*beta-tab[\s\S]*beta[\s\S]*attemptId/u);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("refreshes capacity when the dispatch limit changes during an active main call", async () => {
  let maximum = 6;
  const env = harness({ decisionSubtaskMax: () => maximum });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  maximum = 10;
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: Array.from({ length: 10 }, (_, index) => subtask(`item-${index}`, [`src/item-${index}.ts`])),
  }));
  await flush();
  try {
    assert.equal(env.attempts.length, 10);
    assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).maxConcurrency, 10);
    env.attempts[0].resolve({ outcome: "completed", detail: "done" });
    await flush();
    assert.match(env.mains.at(-1)!.request.modelPrompt, /Scheduler concurrency limit: 10/);
    assert.match(env.mains.at(-1)!.request.modelPrompt, /Decision subtask limit: 10/);
  } finally {
    env.host.stopParent(run.taskId ?? "");
    await run.done;
  }
});

test("refreshes pending admission on a finish notification while honoring explicit host limits", async () => {
  for (const hostLimit of [undefined, 3]) {
    let maximum = 2;
    const env = harness({ decisionSubtaskMax: () => maximum, maxConcurrency: hostLimit });
    const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({
      status: "dispatch", subtasks: [subtask("a", ["src/a.ts"]), subtask("b", ["src/b.ts"])],
    }));
    await flush();
    env.attempts[0].resolve({ outcome: "completed", detail: "done" });
    await flush();
    const review = env.mains.at(-1)!;
    review.resolve(acceptWithIndependentWork(review.request.reviewEventIds!, [subtask("c", ["src/c.ts"]), subtask("d", ["src/d.ts"])]));
    await flush();
    const snapshotBefore = snapshotOf(env.tasks.get(run.taskId ?? ""));
    maximum = 10;
    env.attempts[1].resolve({ outcome: "completed", detail: "done" });
    await flush();
    try {
      const snapshot = snapshotOf(env.tasks.get(run.taskId ?? ""));
      assert.equal(snapshot.maxConcurrency, hostLimit ?? 10);
      assert.equal(snapshot.pending.length, 0);
      assert.equal(env.attempts.length, 4);
      assert.deepEqual(snapshot.seenAttempts.map((item) => item.attemptId), snapshotBefore.seenAttempts.map((item) => item.attemptId));
      assert.match(env.mains.at(-1)!.request.modelPrompt, new RegExp(`Scheduler concurrency limit: ${hostLimit ?? 10}`));
      assert.match(env.mains.at(-1)!.request.modelPrompt, /Decision subtask limit: 10/);
    } finally {
      env.host.stopParent(run.taskId ?? "");
      await run.done;
    }
  }
});

test("lowering the active dispatch limit preserves running work and drains to the new capacity", async () => {
  let maximum = 6;
  const env = harness({ decisionSubtaskMax: () => maximum });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: Array.from({ length: 6 }, (_, index) => subtask(`item-${index}`, [`src/item-${index}.ts`])),
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "done" });
  await flush();
  maximum = 2;
  const review = env.mains.at(-1)!;
  review.resolve(acceptWithIndependentWork(review.request.reviewEventIds!, [subtask("next-a", ["src/next-a.ts"]), subtask("next-b", ["src/next-b.ts"])]));
  await flush();
  try {
    assert.equal(env.attempts.length, 6, "do not backfill while already above the new limit");
    assert.equal(env.abortedAttemptIds.length, 0);
    assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).pending.length, 2);
    for (let index = 1; index <= 4; index += 1) {
      env.attempts[index].resolve({ outcome: "completed", detail: "done" });
      await flush();
      assert.equal(env.attempts.length, index < 4 ? 6 : 7);
      assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: snapshotOf(env.tasks.get(run.taskId ?? "")) }));
    }
    const snapshot = snapshotOf(env.tasks.get(run.taskId ?? ""));
    assert.equal(snapshot.maxConcurrency, 2);
    assert.equal(snapshot.running.length, 2);
    assert.equal(snapshot.pending.length, 1);
  } finally {
    env.host.stopParent(run.taskId ?? "");
    await run.done;
  }
});

test("uses the configured Loop+ dispatch subtask maximum", async () => {
  const limited = harness({ decisionSubtaskMax: () => 1 });
  limited.host.tryRun({ displayPrompt: "ship the feature" }, limited.target, { schedulingMode: "event_driven" });
  await flush();
  assert.match(limited.mains[0].request.modelPrompt, /1 to 1 new self-contained subtasks/);
  limited.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(limited.attempts.length, 0);
  assert.equal(limited.logs.some((item) => item.event === "loop-plus-protocol-miss"), true);

  const raised = harness({ decisionSubtaskMax: () => 10 });
  raised.host.tryRun({ displayPrompt: "ship the feature" }, raised.target, { schedulingMode: "event_driven" });
  await flush();
  assert.match(raised.mains[0].request.modelPrompt, /1 to 10 new self-contained subtasks/);
  assert.match(raised.mains[0].request.modelPrompt, /Scheduler concurrency limit: 10/);
  raised.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: Array.from({ length: 10 }, (_, index) => subtask(`item-${index}`, [`src/item-${index}.ts`])),
  }));
  await flush();
  assert.equal(raised.attempts.length, 10);
});

test("keeps the main task decomposing until the initial Loop+ decision is accepted", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains[0]?.request.kind, "initial");
  assert.equal(env.tasks.get(run.taskId ?? "")?.loopPlusMainPhase, "decomposing");
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.tasks.get(run.taskId ?? "")?.loopPlusMainPhase, undefined);
  assert.notEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).phase, "idle");
});

test("starts one main review when A finishes while B is still running", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].request.kind, "initial");
  assert.match(env.mains[0].request.modelPrompt, /Review queue count: 0/);
  assert.match(env.mains[0].request.modelPrompt, /keep the public API stable/);
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  alpha.resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const reviews = env.mains.filter((item) => item.request.kind === "review");
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].request.reviewEventId, buildLoopPlusFinishEventId("alpha", alpha.request.attemptId));
  assert.equal(env.maxMains(), 1);
  const task = env.tasks.get(run.taskId ?? "");
  assert.deepEqual(task?.activeSubtaskIds, ["beta"]);
  assert.equal(snapshotOf(task).currentReview?.subtaskId, "alpha");
  assert.deepEqual(snapshotOf(task).running.map((item) => item.subtaskId), ["beta"]);
  assert.equal(beta.request.attemptId.length > 0, true);
});

test("freezes the active acceptance batch and reviews later completions in the next FIFO batch", async () => {
  const env = harness({ maxConcurrency: 3 });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [
      subtask("alpha", ["src/alpha.ts"]),
      subtask("beta", ["src/beta.ts"]),
      subtask("gamma", ["src/gamma.ts"]),
    ],
  }));
  await flush();
  assert.equal(env.attempts.length, 3);
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const reviews = () => env.mains.filter((item) => item.request.kind === "review");
  assert.equal(reviews().length, 1);
  env.attempts[1].resolve({ outcome: "completed", detail: "beta" });
  env.attempts[2].resolve({ outcome: "failed", detail: "gamma" });
  assert.equal(env.host.submitUserMessage(run.taskId ?? "", "cover the new failure"), true);
  await flush();
  assert.equal(reviews().length, 1);
  assert.equal(env.activeMains(), 1);
  const alphaEventId = buildLoopPlusFinishEventId("alpha", env.attempts[0].request.attemptId);
  const betaEventId = buildLoopPlusFinishEventId("beta", env.attempts[1].request.attemptId);
  const gammaEventId = buildLoopPlusFinishEventId("gamma", env.attempts[2].request.attemptId);
  const first = reviews()[0];
  assert.deepEqual(first.request.reviewEventIds, [alphaEventId]);
  assert.equal(first.request.userMessageCount, 0);
  assert.deepEqual(env.host.getActiveReviewEventIds(run.taskId ?? ""), [alphaEventId]);
  first.resolve(decisionJson({ status: "accept", reviewEventId: alphaEventId }));
  await flush();
  assert.equal(reviews().length, 2);
  const second = reviews()[1];
  assert.deepEqual(second.request.reviewEventIds, [betaEventId, gammaEventId]);
  assert.deepEqual(env.host.getActiveReviewEventIds(run.taskId ?? ""), [betaEventId, gammaEventId]);
  assert.match(second.request.prompt, /cover the new failure/);
  second.resolve(decisionJson({
    status: "accept",
    reviewEventIds: [betaEventId, gammaEventId],
    reviews: [
      { reviewEventId: betaEventId, acceptance: "passed", reason: "beta completed" },
      { reviewEventId: gammaEventId, acceptance: "failed", reason: "gamma execution failed", repairGuidance: "修复 gamma 失败并运行对应验证。" },
    ],
    subtasks: [],
  }));
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.equal(snapshotOf(task).currentReview, null);
  assert.equal(snapshotOf(task).reviewQueue.length, 0);
  assert.deepEqual(snapshotOf(task).userMessageQueue, []);
  assert.equal(snapshotOf(task).seenAttempts.filter((item) => item.disposition === "reviewed").length, 3);
  assert.equal(env.maxMains(), 1);
});

function finishedReviewTask(id: string, count: number, previousRounds = 0): LoopTaskRecord {
  const scheduler = reviewedRoundsScheduler(previousRounds, count);
  const specs = Array.from({ length: count }, (_, index) => ({
    subtaskId: `finished-${index}`, attemptId: `attempt-${index}`, writeFiles: [`src/finished-${index}.ts`],
  }));
  scheduler.dispatch(specs);
  for (const spec of specs) scheduler.finish({ ...spec, outcome: "completed" });
  const task = baseTask(id, scheduler.snapshot());
  task.subTasks = specs.map((spec) => ({ id: spec.subtaskId, title: spec.subtaskId, status: "completed", updatedAt: 1 }));
  return task;
}

test("a scoped helper receipt commits three failed reviews, three repairs and two independent tasks once", async (t) => {
  const replacements: Array<{ reply: string; json: string }> = [];
  const env = harness({
    loadedExtensionInstallPath: () => path.resolve(__dirname, "../../.."),
    replaceDecisionReceipt: (_target, _taskId, reply, json) => { replacements.push({ reply, json }); },
  });
  const task = finishedReviewTask("receipt-review-batch", 3);
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, { resumeTaskId: task.id, schedulingMode: "event_driven" });
  t.after(async () => { env.host.stopParent(task.id); await run.done; });
  await flush();
  const main = env.mains[0];
  const directory = main.request.decisionReceiptDirectory!;
  const context = helperContextFromPrompt(main.invocationModelPrompt);
  const deliveries = ["independent-a", "independent-b"].map(id => ({ ...subtask(id, [id + ".ts"]), taskType: "backend" }));
  const fields = JSON.parse(decisionJson({
    status: "accept", reviewEventIds: context.reviews.map(row => row.eventId),
    reviews: context.reviews.map(({ eventId }) => ({
      reviewEventId: eventId, acceptance: "failed", reason: eventId + "缺少约定交付。".repeat(900),
      repairGuidance: "补齐交付并逐项复验。",
    })),
    subtasks: deliveries, independentSubtaskIds: deliveries.map(row => row.id),
  }));
  const argv = JSON.parse(main.invocationModelPrompt.split("\nbuild --status argv: ")[1].split("\n")[0]) as string[];
  assert.deepEqual(argv.slice(2), ["build", "--status", "STATUS", "--receipt-dir", directory]);
  const receipt = withDecisionHelperHome(home => {
    const output = invokeDecisionHelper(home, argv.slice(2).map(arg => arg === "STATUS" ? "accept" : arg), { context, fields });
    assert.equal(output.status, 0, output.stderr);
    return output.stdout;
  });
  assert.ok(receipt.length < 60);
  assert.equal(env.attempts.length, 0);
  main.resolve(receipt);
  await flush();
  assert.equal(fs.existsSync(directory), false);
  assert.equal(replacements.length, 1);
  assert.equal(replacements[0].reply, receipt);
  assert.deepEqual(JSON.parse(replacements[0].json).reviews.map((review: { reason: string }) => review.reason),
    fields.reviews.map((review: { reason: string }) => review.reason));
  const failed = snapshotOf(env.tasks.get(task.id)).seenAttempts.filter(row => row.acceptance === "failed");
  assert.deepEqual(failed.map(row => row.subtaskId), context.reviews.map(row => row.subtaskId));
  assert.deepEqual(env.attempts.map(({ request }) => request.subtaskId).sort(),
    [...context.reviews.map(row => row.subtaskId), ...deliveries.map(row => row.id!)].sort());
});

test("a receipt from a rejected invocation cannot commit on retry, and cancellation discards a staged decision", async (t) => {
  const env = harness({ loadedExtensionInstallPath: () => path.resolve(__dirname, "../../..") });
  const run = env.host.tryRun({ displayPrompt: "处理当前任务" }, env.target, { schedulingMode: "event_driven" });
  t.after(async () => { env.host.stopParent(run.taskId!); await run.done; });
  await flush();
  const build = (main: MainCall) => withDecisionHelperHome(home => {
    const context = helperContextFromPrompt(main.invocationModelPrompt);
    const output = invokeDecisionHelper(home, ["build", "--status", "completed", "--receipt-dir", main.request.decisionReceiptDirectory!],
      { context, fields: JSON.parse(directCompletionDecision()) });
    assert.equal(output.status, 0, output.stderr);
    return output.stdout;
  });
  const first = env.mains[0];
  const oldReceipt = build(first);
  first.resolve("需要重新生成");
  await flush();
  const retry = env.mains[1];
  assert.notEqual(first.request.decisionReceiptDirectory, retry.request.decisionReceiptDirectory);
  assert.equal(fs.existsSync(first.request.decisionReceiptDirectory!), false);
  retry.resolve(oldReceipt);
  await tickMainWatchdog(env.host);
  assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  const last = env.mains[2];
  assert.match(last.request.prompt, /format\.DecisionReceiptMissing/);
  build(last);
  env.host.stopParent(run.taskId!);
  await run.done;
  await flush();
  assert.equal(fs.existsSync(last.request.decisionReceiptDirectory!), false);
  assert.equal(env.tasks.get(run.taskId!)?.status, "stopped");
});

test("Loop+ adopts a mixed decision only when it matches the current invocation receipt", async (t) => {
  const env = harness({ loadedExtensionInstallPath: () => path.resolve(__dirname, "../../..") });
  const run = env.host.tryRun({ displayPrompt: "处理当前任务" }, env.target, { schedulingMode: "event_driven" });
  t.after(async () => { env.host.stopParent(run.taskId!); await run.done; });
  await flush();
  const first = env.mains[0];
  const directory = first.request.decisionReceiptDirectory!;
  const decision = directCompletionDecision();
  const shortReceipt = writeLoopPlusDecisionReceipt(directory, decision);
  const ref = JSON.parse(shortReceipt).loopPlusDecisionRef as string;
  first.resolve(JSON.stringify({ ...JSON.parse(decision), loopPlusDecisionRef: ref }));
  await flush();
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");

  const mismatchEnv = harness({ loadedExtensionInstallPath: () => path.resolve(__dirname, "../../..") });
  const mismatchRun = mismatchEnv.host.tryRun({ displayPrompt: "处理另一项任务" }, mismatchEnv.target, { schedulingMode: "event_driven" });
  t.after(async () => { mismatchEnv.host.stopParent(mismatchRun.taskId!); await mismatchRun.done; });
  await flush();
  const mismatchMain = mismatchEnv.mains[0];
  const mismatchDecision = directCompletionDecision();
  const mismatchRef = writeLoopPlusDecisionReceipt(mismatchMain.request.decisionReceiptDirectory!, mismatchDecision);
  const mismatchToken = JSON.parse(mismatchRef).loopPlusDecisionRef as string;
  mismatchMain.resolve(JSON.stringify({ ...JSON.parse(mismatchDecision), answerConclusion: "不同的结论", loopPlusDecisionRef: mismatchToken }));
  await flush();
  assert.equal(mismatchEnv.tasks.get(mismatchRun.taskId!)?.status, "running");
  const correction = mismatchEnv.mains[1];
  assert.match(correction.request.prompt, /format\.DecisionReceiptDecisionMismatch/);
  assert.doesNotMatch(correction.request.prompt, /不同的结论/);
  mismatchEnv.host.stopParent(mismatchRun.taskId!);
  await mismatchRun.done;

  const gatedEnv = harness({ loadedExtensionInstallPath: () => path.resolve(__dirname, "../../..") });
  const gatedRun = gatedEnv.host.tryRun({ displayPrompt: "处理有状态门禁的任务" }, gatedEnv.target, { schedulingMode: "event_driven" });
  t.after(async () => { gatedEnv.host.stopParent(gatedRun.taskId!); await gatedRun.done; });
  await flush();
  const gatedMain = gatedEnv.mains[0];
  const gatedDecision = directCompletionDecision();
  const gatedRef = writeLoopPlusDecisionReceipt(gatedMain.request.decisionReceiptDirectory!, gatedDecision);
  const gatedToken = JSON.parse(gatedRef).loopPlusDecisionRef as string;
  const gatedTask = gatedEnv.tasks.get(gatedRun.taskId!)!;
  gatedEnv.tasks.set(gatedTask.id, { ...gatedTask, status: "stopped", updatedAt: gatedTask.updatedAt + 1 });
  gatedMain.resolve(JSON.stringify({ ...JSON.parse(gatedDecision), loopPlusDecisionRef: gatedToken }));
  await flush();
  assert.notEqual(gatedEnv.tasks.get(gatedRun.taskId!)?.status, "completed");
  gatedEnv.host.stopParent(gatedRun.taskId!);
  await gatedRun.done;
});

test("Loop+ commits the latest whole-task estimate with the frozen review result", async () => {
  const cases = [
    { before: 53, estimate: 45, verdicts: ["failed"], expected: 45 },
    { before: 48, estimate: 42, verdicts: ["failed", "failed", "failed", "failed"], expected: 42 },
    { before: 53, estimate: 85, verdicts: ["failed"], expected: 85 },
    { before: 53, estimate: 85, verdicts: ["cancelled"], expected: 85 },
    { before: 53, estimate: 70, verdicts: ["passed", "failed"], expected: 70 },
    { before: 53, estimate: 45, verdicts: ["passed", "failed"], expanded: true, expected: 45 },
    { before: 53, estimate: 45, verdicts: ["passed"], expected: 45 },
    { before: 53, estimate: 45, verdicts: ["passed"], expanded: true, expected: 45 },
    { before: 53, estimate: 45, verdicts: ["passed"], lateRequirement: true, expected: 45 },
    { before: 53, estimate: 45, verdicts: ["passed"], expanded: true, legacy: true, expected: 45 },
  ];
  for (const [index, scenario] of cases.entries()) {
    const env = harness();
    const task = finishedReviewTask(`review-progress-${index}`, scenario.verdicts.length, 1);
    task.loopPlusProgressPercent = scenario.before;
    task.loopProgressRequirementCount = scenario.legacy ? undefined : 0;
    task.supplementalRequirements = scenario.expanded ? ["追加交付"] : [];
    env.tasks.set(task.id, task);
    const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
    try {
      await flush();
      const review = env.mains[0];
      const ids = review.request.reviewEventIds!;
      assert.equal(ids.length, scenario.verdicts.length);
      if (scenario.lateRequirement) {
        assert.equal(env.host.submitSupplementalRequirement(task.id, "追加联调要求"), "live");
      }
      review.resolve(decisionJson({
        status: "accept", reviewEventIds: ids,
        acceptance: undefined,
        progressEstimate: { delivered: scenario.estimate, implementation: 0, verification: 0, rework: 100 - scenario.estimate },
        reviews: ids.map((reviewEventId, i) => ({
          reviewEventId, acceptance: scenario.verdicts[i], reason: "根据本次交付独立核验",
          ...(scenario.verdicts[i] === "failed" ? { repairGuidance: "修复未通过的用例并复验。" } : {}),
        })),
      }));
      await flush();
      const saved = env.tasks.get(task.id)!;
      const reviewed = snapshotOf(saved).seenAttempts.filter(item => ids.includes(buildLoopPlusFinishEventId(item.subtaskId, item.attemptId)));
      assert.deepEqual(reviewed.map(item => item.acceptance), scenario.verdicts, JSON.stringify(scenario));
      assert.equal(saved.loopPlusProgressPercent, scenario.expected, JSON.stringify(scenario));
      assert.equal(saved.loopProgressRequirementCount, scenario.expanded ? 1 : 0);
    } finally {
      env.host.stopParent(task.id);
      await run.done;
    }
  }
});

test("after the first failed acceptance the next review requires diagnosis and sends it only with that repair report", { timeout: 5000 }, async () => {
  const reports = new Map<string, string>();
  const env = harness({ writeReviewReport: (_taskId, eventId, body) => {
    reports.set(eventId, body);
    return `/reviews/${eventId}.md`;
  } });
  const task = finishedReviewTask("second-acceptance-diagnosis", 1);
  const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
  const subtaskId = "finished-0";
  scheduler.claimNextReview();
  const event = scheduler.snapshot().currentReview!;
  assert.equal(event.subtaskId, subtaskId);
  assert.equal(scheduler.submitReviewBatch([event.eventId], [
    loopPlusReviewVerdictFixture(event.eventId, "failed", "首次未满足空输入要求"),
  ]).ok, true);
  const attemptId = "repair-1";
  scheduler.dispatch([{ subtaskId, attemptId, writeFiles: ["src/empty-input.ts"] }]);
  scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail: "首轮返工仍遗漏空输入" });
  task.loopPlus = scheduler.snapshot();
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "继续验收" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  try {
    await flush();
    const review = env.mains[0];
    assert.match(review.request.prompt, /priorAcceptanceFailures":1/u);
    assert.match(review.request.prompt, /需求理解与证据/u);
    assert.match(review.request.prompt, /首次未满足空输入要求/u);
    const eventId = review.request.reviewEventIds![0];
    review.resolve(decisionJson({
      status: "accept",
      reviewEventId: eventId,
      progressEstimate: { delivered: 0, implementation: 1, verification: 1, rework: 1 },
      remainingGoalAssessment: { requirements: [], noRemainingReason: "返工之外没有其它未完成需求。" },
      reviews: [{
        reviewEventId: eventId,
        acceptance: "failed",
        reason: "空输入分支仍未按需求返回空集合",
        repairGuidance: "在结果转换入口先将 null 归一化为空数组，保留非空输入的现有转换顺序，再运行空输入和普通输入回归。",
        repairAnalysis: {
          requirementGap: "派发要求 null 和空列表均返回空集合；当前 null 输入在转换调用处抛 TypeError，工作区产物已复现。",
          failedApproach: "上轮只在调用侧增加局部判空，却漏改共享转换入口。该调用链存在两个入口，逐个加判空无法覆盖内部复用路径。",
          verification: "运行 npm test -- empty-input；分别传 null、[] 和 [1]，预期为 []、[] 和 [1]，三项均通过。",
        },
        checks: loopPlusAcceptanceChecksFixture({
          "dispatched work": { passed: false, detail: "null 输入仍在转换入口抛 TypeError" },
        }),
        acceptancePlanResults: [],
      }],
    }));
    await flush();
    assert.equal(env.attempts.length, 1);
    const latest = env.attempts[0].request;
    assert.equal(latest.subtaskId, subtaskId);
    const report = reports.get(eventId)!;
    for (const detail of ["需求理解与证据", "此前修复方向与根因", "具体修复步骤", "复验方法与预期结果"]) {
      assert.ok(report.includes(detail), detail);
      assert.ok(latest.modelPrompt.includes(`/reviews/${eventId}.md`));
    }
    assert.match(report, /两个入口/u);
    assert.match(report, /npm test -- empty-input/u);
  } finally {
    env.host.stopParent(task.id);
    await run.done;
  }
});

function asLegacyLoopPlusAcceptanceSnapshot(snapshot: LoopPlusSchedulerSnapshot): LoopPlusSchedulerSnapshot {
  const stripPolicyVersion = <T extends { acceptancePolicyVersion?: number; acceptanceEvidenceVersion?: number }>(item: T): T => {
    const { acceptancePolicyVersion: _policyVersion, acceptanceEvidenceVersion: _evidenceVersion, ...legacy } = item;
    return legacy as T;
  };
  return {
    ...snapshot,
    currentReview: snapshot.currentReview ? stripPolicyVersion(snapshot.currentReview) : null,
    reviewQueue: snapshot.reviewQueue.map(stripPolicyVersion),
    seenAttempts: snapshot.seenAttempts.map(stripPolicyVersion),
  };
}

test("旧版 Loop+ 同批待验收，自动返工只发个人报告且再次失败使用新报告", { timeout: 5000 }, async () => {
  const reports = new Map<string, string>();
  const env = harness({ writeReviewReport: (_taskId, eventId, body) => {
    reports.set(eventId, body);
    return `/reviews/${eventId}.md`;
  } });
  const task = finishedReviewTask("legacy-scoped-review", 2);
  task.loopPlusAcceptancePlan = { id: "performance", name: "性能", checks: ["performance"], otherText: "", systemDefault: false };
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  try {
    await flush();
    const reviewEventIds = env.mains[0].request.reviewEventIds!;
    assert.equal(reviewEventIds.length, 2);
    const verdict = (eventId: string, label: string) => ({ reviewEventId: eventId, acceptance: "failed",
      reason: `${label}失败原因`, repairGuidance: `${label}修法和复验`,
      checks: loopPlusAcceptanceChecksFixture({ tests: { passed: false, detail: `${label}基础证据` } }),
      acceptancePlanResults: [{ key: "performance", passed: false, reason: `${label}附加证据` }],
    });
    env.mains[0].resolve(decisionJson({ status: "accept", reviewEventIds,
      reviews: reviewEventIds.map((eventId, index) => verdict(eventId, `证据${index}`)) }));
    await flush();
    assert.equal(env.attempts.length, 2);
    for (const [index, eventId] of reviewEventIds.entries()) {
      const report = reports.get(eventId)!;
      assert.equal(report.split("| 审查内容 | 审查结果 |").length - 1, 1);
      assert.match(report, new RegExp(`证据${index}附加证据`));
      assert.match(report, new RegExp(`证据${index}修法和复验`));
      assert.doesNotMatch(report, new RegExp(`证据${1 - index}`));
      const request = env.attempts.find(call => call.request.subtaskId === `finished-${index}`)!.request;
      assert.equal(request.continueFromSubtaskId, request.subtaskId);
      assert.ok(request.modelPrompt.includes(`/reviews/${eventId}.md`));
      assert.ok(!request.modelPrompt.includes(`/reviews/${reviewEventIds[1 - index]}.md`));
    }
    const first = env.attempts.find(call => call.request.subtaskId === "finished-0")!;
    first.resolve({ outcome: "completed", detail: "第一次修改" });
    await flush();
    const latestId = buildLoopPlusFinishEventId(first.request.subtaskId, first.request.attemptId);
    env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: latestId, reviews: [{
      ...verdict(latestId, "再次失败"), repairAnalysis: { requirementGap: "性能检查仍未达标",
        failedApproach: "首次修改未覆盖慢路径", verification: "用同一输入复测慢路径耗时并核对性能要求" },
    }] }));
    await flush();
    assert.equal(env.attempts.length, 3);
    assert.ok(env.attempts[2].request.modelPrompt.includes(`/reviews/${latestId}.md`));
    assert.ok(!env.attempts[2].request.modelPrompt.includes(`/reviews/${reviewEventIds[0]}.md`));
  } finally {
    env.host.stopParent(task.id);
    await run.done;
  }
});

test("连续改派交付最新指令与本子任务最近的个人报告，复验失败后切换报告", async () => {
  const env = harness({ writeReviewReport: (_taskId, eventId) => `/reviews/${eventId}.md` });
  const task = finishedReviewTask("reprompt-latest-review", 1);
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  try {
    await flush();
    const rejectDelivery = async (repairAnalysis?: LoopPlusRepairAnalysis) => {
      const main = env.mains.at(-1)!;
      const [eventId] = main.request.reviewEventIds!;
      main.resolve(decisionJson({ status: "accept", reviewEventId: eventId, reviews: [{
        reviewEventId: eventId, acceptance: "failed", reason: "入口用例失败", repairGuidance: "修复入口并复验。", repairAnalysis,
      }] }));
      await flush();
      return `/reviews/${eventId}.md`;
    };
    const redirect = async (instruction: string) => {
      env.host.submitUserMessage(task.id, instruction);
      await flush();
      env.mains.at(-1)!.resolve(decisionJson({ status: "steer", controls: [{
        id: "finished-0", action: "reprompt", title: "补充验证范围", prompt: instruction,
      }] }));
      await flush();
      return env.attempts.at(-1)!.request;
    };
    const firstReport = await rejectDelivery();
    for (const instruction of ["验证普通主入口", "增加真实运行验证"]) {
      const request = await redirect(instruction);
      for (const prompt of [request.prompt, request.modelPrompt, request.freshSessionModelPrompt ?? request.modelPrompt]) {
        assert.ok(prompt.includes(instruction), `子任务应收到改派指令 ${instruction}`);
        assert.ok(prompt.includes(firstReport));
      }
    }
    env.attempts.at(-1)!.resolve({ outcome: "completed", detail: "已按新范围交付" });
    await flush();
    const latestReport = await rejectDelivery({ requirementGap: "主入口验证仍失败",
      failedApproach: "此前修改只覆盖备用入口", verification: "运行主入口用例，核对正常返回" });
    assert.notEqual(latestReport, firstReport);
    const latest = await redirect("复验最新一次交付");
    for (const prompt of [latest.prompt, latest.modelPrompt, latest.freshSessionModelPrompt ?? latest.modelPrompt]) {
      assert.ok(prompt.includes(latestReport));
      assert.ok(!prompt.includes(firstReport));
    }
  } finally {
    env.host.stopParent(task.id);
    await run.done;
  }
});

for (const preserveRepair of [true, false]) test(`恢复改派时按来源交接个人报告：${preserveRepair ? "返工" : "关闭后独立派发"}`, async () => {
  const env = harness({ writeReviewReport: () => { throw new Error("报告目录只读"); } });
  const task = finishedReviewTask(`restored-reprompt-${preserveRepair}`, 1);
  const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
  const subtaskId = "finished-0";
  const eventId = buildLoopPlusFinishEventId(subtaskId, "attempt-0");
  assert.ok(scheduler.submitReviewBatch([eventId], [{
    ...loopPlusReviewVerdictFixture(eventId, "failed", "需要专属返工"),
    repairGuidance: "该次验收专属复验步骤",
  }]).ok);
  scheduler.dispatch([{ subtaskId, attemptId: "repair", writeFiles: [] }]);
  if (!preserveRepair) {
    assert.ok(scheduler.applyControls([{ subtaskId, action: "close" }]).ok);
    scheduler.dispatch([{ subtaskId, attemptId: "independent", writeFiles: [] }]);
  }
  assert.ok(scheduler.applyControls([{ subtaskId, action: "reprompt", replacement: {
    subtaskId, attemptId: "redirected", writeFiles: [],
  } }], { deferPromotion: true }).ok);
  task.loopPlus = scheduler.snapshot();
  task.subTasks[0] = { ...task.subTasks[0], prompt: "恢复本轮最新要求", continueFromSubtaskId: subtaskId, status: "pending" };
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  try {
    await flush();
    const [call] = env.attempts;
    assert.equal(call.request.attemptId, "redirected");
    assert.match(call.request.modelPrompt, /恢复本轮最新要求/);
    assert.equal(call.request.modelPrompt.includes("该次验收专属复验步骤"), preserveRepair);
  } finally {
    env.host.stopParent(task.id);
    await run.done;
  }
});

for (const mode of ["obligation-only", "partial-evidence", "already-queued", "no-repair"] as const) {
  test(`旧版 Loop+ 无个人文件继续执行：${mode}`, { timeout: 5000 }, async () => {
    const env = harness({ writeReviewReport: () => { throw new Error("只读目录"); } });
    const task = finishedReviewTask(`legacy-${mode}`, 2);
    task.loopPlus = asLegacyLoopPlusAcceptanceSnapshot(task.loopPlus as LoopPlusSchedulerSnapshot);
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2, snapshot: task.loopPlus });
    const firstEvent = buildLoopPlusFinishEventId("finished-0", "attempt-0");
    const secondEvent = buildLoopPlusFinishEventId("finished-1", "attempt-1");
    assert.ok(scheduler.submitReviewBatch([firstEvent, secondEvent], [
      { eventId: firstEvent, acceptance: "failed" },
      { eventId: secondEvent, acceptance: "failed" },
    ]).ok);
    if (mode === "already-queued") scheduler.dispatch([{ subtaskId: "finished-0", attemptId: "old-repair", writeFiles: [] }], { deferPromotion: true });
    const snapshot = scheduler.snapshot();
    const [first, second, queued] = snapshot.seenAttempts;
    if (queued) {
      delete queued.repairOfAttemptId;
      delete queued.repairRequired;
    }
    delete second.repairRequired;
    second.noRepairReason = "旧版已记录免返工";
    second.acceptanceReason = "不得泄露的同批证据";
    if (mode === "no-repair") {
      delete first.repairRequired;
      first.noRepairReason = "旧版已明确免返工";
    }
    if (mode === "partial-evidence") {
      first.acceptanceReason = "本任务漏掉空输入";
      first.checks = [{ name: "tests", passed: false, detail: "空输入检查失败" }];
      first.acceptancePlanResults = [{ key: "performance", passed: false, reason: "重复加载" }];
      first.repairGuidance = "补充空输入处理并复跑用例";
    }
    task.loopPlus = snapshot;
    task.subTasks[0] = { ...task.subTasks[0], prompt: mode === "already-queued" ? "旧版已排队的修复指令" : "原子任务要求",
      ...(mode === "already-queued" ? { continueFromSubtaskId: "finished-0", status: "pending" as const } : {}) };
    env.tasks.set(task.id, task);
    const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
    try {
      await flush();
      assert.equal(env.attempts.length, mode === "no-repair" ? 0 : 1);
      if (mode === "no-repair") return;
      const { request } = env.attempts[0];
      assert.equal(request.subtaskId, "finished-0");
      assert.equal(request.continueFromSubtaskId, "finished-0");
      assert.doesNotMatch(request.modelPrompt, /不得泄露的同批证据/);
      if (mode === "already-queued") {
        assert.equal(request.attemptId, "old-repair");
        assert.match(request.freshSessionModelPrompt!, /旧版已排队的修复指令/);
        assert.match(request.modelPrompt, /旧记录补建/);
      } else {
        assert.doesNotMatch(request.modelPrompt, /原子任务要求/);
        assert.match(request.freshSessionModelPrompt!, /原子任务要求/);
        assert.match(request.modelPrompt, /旧记录补建/);
        if (mode === "partial-evidence") assert.match(request.modelPrompt, /本任务漏掉空输入[\s\S]*空输入检查失败[\s\S]*重复加载[\s\S]*补充空输入处理并复跑用例/);
        else assert.match(request.modelPrompt, /没有保存可归属本事件的失败详情/);
        assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts[0].repairRequired, undefined);
      }
    } finally {
      env.host.stopParent(task.id);
      await run.done;
    }
  });
}

test("reviews a restored backlog in FIFO batches of at most four and completes without filler dispatches", async () => {
  for (const reload of [false, true]) {
    const env = harness();
    const task = finishedReviewTask(`bounded-reviews-${reload}`, 8);
    env.tasks.set(task.id, task);
    let host = env.host;
    let run = host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
      resumeTaskId: task.id, schedulingMode: "event_driven",
    });
    await flush();
    assert.doesNotMatch(env.mains[0].request.prompt, /One-time dispatch-first check/);
    const allIds = Array.from({ length: 8 }, (_, index) => buildLoopPlusFinishEventId(`finished-${index}`, `attempt-${index}`));
    let confirmed = 0;
    for (const count of [4, 4]) {
      if (reload && confirmed === 4) {
        host.stopParent(task.id);
        await run.done;
        host = env.reloadHost();
        run = host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
          resumeTaskId: task.id, resumeRequested: true,
        });
        await flush();
      }
      const main = env.mains.at(-1)!;
      const expected = allIds.slice(confirmed, confirmed + count);
      assert.equal(main.request.kind, "review");
      assert.doesNotMatch(main.request.prompt, /One-time dispatch-first check/);
      assert.deepEqual(main.request.reviewEventIds, expected);
      assert.deepEqual(host.getActiveReviewEventIds(task.id), expected);
      assert.equal(snapshotOf(env.tasks.get(task.id)).reviewQueue.length, 8 - confirmed - 1,
        "items beyond this batch remain in the scheduler FIFO");
      main.resolve(acceptWithIndependentWork(expected, []));
      await flush();
      confirmed += count;
      assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts.filter((item) => item.disposition === "reviewed").length, confirmed);
      assert.equal(env.tasks.get(task.id)?.status, "running");
      assert.equal(env.attempts.length, 0, "finishing the goal does not require filling configured slots");
    }
    const closeout = env.mains.at(-1)!;
    assert.equal(closeout.request.kind, "closeout");
    closeout.resolve(completedDecision());
    await flush();
    assert.equal(env.acceptanceFeedback.length, 8);
    const feedbackEventIds = env.acceptanceFeedback.map((item) => {
      const metadata = item.body.match(/<!-- loop-plus-acceptance:([^\n]*?) -->/u);
      assert.ok(metadata);
      const eventIds = JSON.parse(decodeURIComponent(metadata[1])) as string[];
      assert.equal(eventIds.length, 1);
      return eventIds[0];
    });
    assert.deepEqual(feedbackEventIds, allIds);
    assert.equal(env.maxMains(), 1);
    await run.done;
  }
});

test("rejects confirmation beyond four, starts repairs first and releases independent tasks after the remaining FIFO", async () => {
  const env = harness();
  const task = finishedReviewTask("bounded-refill", 5);
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
    resumeTaskId: task.id, schedulingMode: "event_driven",
  });
  await flush();
  const allIds = Array.from({ length: 5 }, (_, index) => buildLoopPlusFinishEventId(`finished-${index}`, `attempt-${index}`));
  env.mains[0].resolve(decisionJson({ status: "accept", reviewEventIds: allIds.slice(0, 5) }));
  await flush();
  const retry = env.mains.at(-1)!;
  assert.deepEqual(retry.request.reviewEventIds, allIds.slice(0, 4));
  assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts.some((item) => item.disposition === "reviewed"), false);
  const deliveries = Array.from({ length: 5 }, (_, index) => subtask(`new-${index}`, [`src/new-${index}.ts`]));
  retry.resolve(decisionJson({
    status: "accept", reviewEventIds: allIds.slice(0, 4),
    reviews: allIds.slice(0, 4).map((reviewEventId, index) => ({
      reviewEventId, acceptance: index === 0 ? "failed" : "passed", reason: index === 0 ? "边界分支遗漏" : "实现与验证符合要求",
      ...(index === 0 ? { subtaskIds: ["finished-0"] } : {}),
    })),
    acceptance: { passed: false, checks: loopPlusAcceptanceChecksFixture().map((check) => ({ ...check, passed: false })) },
    subtasks: [subtask("finished-0", ["src/finished-0.ts"]), ...deliveries],
    independentSubtaskIds: deliveries.map((item) => item.id),
  }));
  await flush();
  const snapshot = snapshotOf(env.tasks.get(task.id));
  assert.deepEqual(snapshot.running.map(item => item.subtaskId), ["finished-0"]);
  assert.deepEqual(snapshot.pending.map(item => item.subtaskId), deliveries.map(item => item.id));
  assert.equal(env.attempts[0].request.continueFromSubtaskId, "finished-0");
  assert.deepEqual(env.host.getActiveReviewEventIds(task.id), allIds.slice(4));
  env.mains.at(-1)!.resolve(acceptWithIndependentWork(allIds.slice(4), []));
  await flush();
  assert.deepEqual(env.attempts.map(item => item.request.subtaskId), ["finished-0", ...deliveries.map(item => item.id)]);
  assert.equal(env.attempts.slice(1).every(item => item.request.continueFromSubtaskId === undefined), true);
  assert.equal(env.tasks.get(task.id)?.status, "running");
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 1);
  env.host.stopParent(task.id);
  await run.done;
});

test("reviews the entire backlog regardless of historical dispatch count", async () => {
  const env = harness();
  const task = finishedReviewTask("unlimited-history", 5, 46);
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
    resumeTaskId: task.id, schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.mains[0].request.reviewEventIds?.length, 4);
  env.mains[0].resolve(decisionJson({ status: "accept", reviewEventIds: env.mains[0].request.reviewEventIds }));
  await flush();
  assert.equal(env.mains[1].request.reviewEventIds?.length, 1);
  env.mains[1].resolve(completedDecision({ reviewEventIds: env.mains[1].request.reviewEventIds }));
  await run.done;
  assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts.filter((item) => item.disposition === "reviewed").length, 51);
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  assert.equal(env.messages.includes("loop-plus-subtask-round-limit"), false);
});

test("waits without a new dispatch or another main prompt while work is still running", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const review = env.mains[1];
  const before = env.mains.length;
  review.resolve(decisionJson({ status: "accept", reviewEventId: review.request.reviewEventId }));
  await flush();
  assert.equal(env.mains.length, before);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.deepEqual(env.tasks.get(run.taskId ?? "")?.activeSubtaskIds, ["beta"]);
  assert.equal(env.messages.includes("loop-plus-waiting") || env.tasks.get(run.taskId ?? "")?.status === "running", true);
  assert.equal(env.tasks.get(run.taskId ?? "")?.mainAiFailureCount ?? 0, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.currentRound ?? 0, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.rounds.length ?? 0, 0);
});

test("keeps conflict and concurrency limits when new work is added beside a running attempt", async () => {
  const env = harness({ maxConcurrency: 2 });
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src\\shared.ts"]), subtask("beta", ["src/shared.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0].request.subtaskId, "alpha");
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const review = env.mains[1];
  review.resolve(acceptWithIndependentWork(review.request.reviewEventIds!, [
    subtask("gamma", ["src/gamma.ts"]), subtask("delta", ["src/delta.ts"]), subtask("epsilon", ["src/epsilon.ts"]),
  ]));
  await flush();
  const started = env.attempts.map((item) => item.request.subtaskId);
  assert.deepEqual(started, ["alpha", "beta", "gamma"]);
  assert.equal(env.attempts.length, 3);
  const task = Array.from(env.tasks.values())[0];
  assert.equal(snapshotOf(task).running.length <= 2, true);
  assert.equal(snapshotOf(task).pending.length >= 1, true);
});

test("fills six production slots while serializing only a conflicting follow-up", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship independent deliverables" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.match(env.mains[0].request.modelPrompt, /Scheduler concurrency limit: 6/);
  assert.match(env.mains[0].request.modelPrompt, /Available concurrency slots in this snapshot: 6/);
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: Array.from({ length: 6 }, (_, index) => subtask(`delivery-${index}`, [`src/delivery-${index}.ts`])),
  }));
  await flush();
  assert.equal(env.attempts.length, 6);
  const task = () => env.tasks.get(run.taskId ?? "")!;
  assert.equal(snapshotOf(task()).running.length, 6);
  env.attempts[0].resolve({ outcome: "completed", detail: "delivery-0 ready" });
  await flush();
  const review = env.mains[1];
  assert.match(review.request.modelPrompt, /Available concurrency slots in this snapshot: 1/);
  review.resolve(acceptWithIndependentWork(review.request.reviewEventIds!, [
    subtask("shared-follow-up", ["src\\delivery-1.ts"]),
    subtask("independent-follow-up", ["src/independent-follow-up.ts"]),
  ]));
  await flush();
  assert.equal(env.attempts.length, 7);
  assert.equal(env.attempts[6].request.subtaskId, "independent-follow-up");
  assert.equal(snapshotOf(task()).running.length, 6);
  assert.deepEqual(snapshotOf(task()).pending.map((item) => item.subtaskId), ["shared-follow-up"]);
  env.attempts[1].resolve({ outcome: "completed", detail: "delivery-1 ready" });
  await flush();
  assert.equal(env.attempts.length, 8);
  assert.equal(env.attempts[7].request.subtaskId, "shared-follow-up");
  assert.equal(snapshotOf(task()).running.length, 6);
  assert.equal(snapshotOf(task()).pending.length, 0);
});

test("accept repairs the original member beside independent remaining-goal deliveries", async () => {
  const env = harness({ maxConcurrency: 3 });
  const run = env.host.tryRun({ displayPrompt: "修复验收缺口并完成其余独立交付" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("original", ["src/original.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "验收发现校验遗漏" });
  await flush();
  const review = env.mains[1];
  review.resolve(decisionJson({
    status: "accept", reviewEventId: review.request.reviewEventId,
    reviews: [{ reviewEventId: review.request.reviewEventId, acceptance: "failed", reason: "校验分支遗漏", repairGuidance: "补齐输入校验分支并重跑相关回归。" }],
    subtasks: [subtask("feature", ["src/feature.ts"]), subtask("docs", ["docs/usage.md"])],
    independentSubtaskIds: ["feature", "docs"],
    acceptance: { passed: false, checks: loopPlusAcceptanceChecksFixture().map((check) => ({ ...check, passed: false })) },
  }));
  await flush();
  assert.deepEqual(env.attempts.slice(1).map((item) => item.request.subtaskId), ["original", "feature", "docs"]);
  assert.equal(env.attempts[1].request.continueFromSubtaskId, "original");
  assert.equal(env.attempts[2].request.continueFromSubtaskId, undefined);
  assert.equal(env.attempts[3].request.continueFromSubtaskId, undefined);
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.length, 3);
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts[0].acceptance, "failed");
  assert.equal(env.tasks.get(taskId)?.status, "running");

  env.attempts[2].resolve({ outcome: "completed", detail: "独立功能完成并通过针对性验证" });
  await flush();
  const featureReview = env.mains[2];
  assert.equal(featureReview.request.kind, "review");
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).running.map((item) => item.subtaskId), ["original", "docs"]);
  featureReview.resolve(completedDecision({ reviewEventId: featureReview.request.reviewEventId }));
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "running", "live repair and independent work still prevent parent completion");

  env.attempts[1].resolve({ outcome: "completed", detail: "遗漏已修复，针对性验证通过" });
  env.attempts[3].resolve({ outcome: "completed", detail: "使用说明已交付" });
  await flush();
  for (let index = 0; index < 3 && env.tasks.get(taskId)?.status !== "completed"; index += 1) {
    const next = env.mains.at(-1)!;
    const ids = next.request.reviewEventIds ?? [];
    const confirmation = ids.length === 1 ? { reviewEventId: ids[0] } : ids.length > 1 ? { reviewEventIds: ids } : {};
    next.resolve(completedDecision(confirmation));
    await flush();
  }
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  await run.done;
});

test("a ten-slot scheduler starts the repair and runnable independent work without waiting below capacity", async () => {
  const env = harness({ maxConcurrency: 10 });
  const run = env.host.tryRun({ displayPrompt: "修复验收缺口并完成其余独立交付" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: Array.from({ length: 6 }, (_, index) =>
    subtask(index === 0 ? "original" : `in-flight-${index}`, [`src/in-flight-${index}.ts`])) }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.length, 6);

  env.attempts[0].resolve({ outcome: "completed", detail: "验收发现校验遗漏" });
  await flush();
  const review = env.mains[1];
  review.resolve(decisionJson({
    status: "accept", reviewEventId: review.request.reviewEventId,
    reviews: [{ reviewEventId: review.request.reviewEventId, acceptance: "failed", reason: "校验分支遗漏",
      repairGuidance: "补齐输入校验分支并重跑相关回归。" }],
    subtasks: [subtask("feature-a", ["src/feature-a.ts"]), subtask("feature-b", ["src/feature-b.ts"])],
    independentSubtaskIds: ["feature-a", "feature-b"],
    acceptance: { passed: false, checks: loopPlusAcceptanceChecksFixture().map((check) => ({ ...check, passed: false })) },
  }));
  await flush();

  const snapshot = snapshotOf(env.tasks.get(taskId));
  assert.deepEqual(env.attempts.slice(6).map((item) => item.request.subtaskId), ["original", "feature-a", "feature-b"]);
  assert.equal(snapshot.running.length, 8, "the repair and two runnable deliveries start while two of ten slots remain free");
  assert.deepEqual(snapshot.pending, [], "all work accepted in this decision starts without waiting for a later review batch");
  assert.equal(snapshot.seenAttempts[0].acceptance, "failed");
  assert.equal(env.tasks.get(taskId)?.status, "running");

  env.host.stopParent(taskId);
  await run.done;
});

test("failed main acceptance starts its repair while write-conflict-blocked work remains pending", async () => {
  const env = harness({ maxConcurrency: 10, decisionSubtaskMax: () => 11 });
  const run = env.host.tryRun({ displayPrompt: "修复校验缺口" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("source", ["src/source.ts"]),
    ...Array.from({ length: 7 }, (_, index) => subtask(`active-${index}`,
      [index === 0 ? "src/shared.ts" : `src/active-${index}.ts`])),
    subtask("blocked", ["src/shared.ts"]),
    subtask("active-7", ["src/active-7.ts"]),
    subtask("active-8", ["src/active-8.ts"]),
  ] }));
  await flush();
  const taskId = run.taskId!;
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.length, 10);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).pending.map(item => item.subtaskId), ["blocked"]);
  const original = env.attempts.find(item => item.request.subtaskId === "source")!;
  original.resolve({ outcome: "completed", detail: "原交付" });
  await flush();
  const review = env.mains[1];
  const eventId = review.request.reviewEventIds![0];
  review.resolve(decisionJson({ status: "accept", reviewEventIds: [eventId], reviews: [
    { reviewEventId: eventId, acceptance: "failed", reason: "校验缺口", repairGuidance: "修复校验缺口并执行针对性复验。" },
  ], subtasks: [subtask("blocked", ["src/shared.ts"])], independentSubtaskIds: ["blocked"] }));
  await flush();

  const persisted = snapshotOf(env.tasks.get(taskId));
  assert.equal(persisted.running.length, 10, "the repair takes the slot freed by the original completion");
  assert.deepEqual(persisted.pending.map(item => item.subtaskId), ["blocked"]);
  const repairs = env.attempts.filter(item => item.request.subtaskId === "source");
  assert.equal(repairs.length, 2, "the same-ID repair starts once beside existing work");
  assert.equal(persisted.seenAttempts.filter(item => item.repairOfAttemptId === original.request.attemptId).length, 1);

  env.host.stopParent(taskId);
  await run.done;
});

for (const conflict of ["writeFiles", "conflictGroup", "capacity"] as const) {
  test(`independent accept delivery preserves ${conflict} reservations while safe work backfills`, async () => {
    const env = harness({ maxConcurrency: conflict === "capacity" ? 2 : 4 });
    const run = env.host.tryRun({ displayPrompt: "有边界地并行交付" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId ?? "";
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      subtask("original", ["src/original.ts"]), subtask("owner", ["src/shared.ts"], "shared-resource"),
    ] }));
    await flush();
    env.attempts[0].resolve({ outcome: "completed", detail: "发现可修复遗漏" });
    await flush();
    const review = env.mains[1];
    review.resolve(decisionJson({
      status: "accept", reviewEventId: review.request.reviewEventId,
      reviews: [{ reviewEventId: review.request.reviewEventId, acceptance: "failed", repairGuidance: "修复原任务失败检查并运行针对性复验。" }],
      subtasks: [
        subtask("reserved", conflict === "writeFiles" ? ["src\\shared.ts"] : ["src/reserved.ts"], conflict === "conflictGroup" ? "shared-resource" : undefined),
        subtask("independent", ["docs/independent.md"]),
      ],
      independentSubtaskIds: ["reserved", "independent"],
    }));
    await flush();
    const snapshot = () => snapshotOf(env.tasks.get(taskId));
    assert.equal(env.attempts[2].request.subtaskId, "original");
    if (conflict === "capacity") {
      assert.deepEqual(snapshot().pending.map((item) => item.subtaskId), ["reserved", "independent"]);
      assert.equal(snapshot().running.length, 2);
    } else {
      assert.equal(env.attempts[3].request.subtaskId, "independent", "safe work bypasses the blocked independent delivery");
      assert.deepEqual(snapshot().pending.map((item) => item.subtaskId), ["reserved"]);
      assert.equal(snapshot().running.length, 3);
    }
    env.attempts[1].resolve({ outcome: "completed", detail: "共享资源释放" });
    await flush();
    assert.equal(env.attempts.at(-1)?.request.subtaskId, "reserved");
    assert.ok(snapshot().running.some((item) => item.subtaskId === "original"));
    assert.equal(env.tasks.get(taskId)?.status, "running");
    env.host.stopParent(taskId);
    await run.done;
  });
}

test("records each accept review without failing a successful sibling", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const alphaAttempt = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const betaAttempt = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alphaAttempt && betaAttempt);
  alphaAttempt.resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  betaAttempt.resolve({ outcome: "completed", detail: "beta" });
  await flush();
  const reviews = () => env.mains.filter((item) => item.request.kind === "review");
  const alphaEventId = buildLoopPlusFinishEventId("alpha", alphaAttempt.request.attemptId);
  const betaEventId = buildLoopPlusFinishEventId("beta", betaAttempt.request.attemptId);
  const batch = reviews().at(-1);
  assert.ok(batch);
  assert.deepEqual(batch.request.reviewEventIds, [alphaEventId]);
  assert.equal(batch.abortCount, 0, "later finishes stay queued without aborting the active review");
  batch.resolve(decisionJson({
    status: "accept",
    reviewEventId: alphaEventId,
    reviews: [{ reviewEventId: alphaEventId, acceptance: "passed", subtaskIds: ["follow-up"] }],
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    subtasks: [subtask("follow-up", ["src/follow-up.ts"])],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  const seen = (subtaskId: string) => snapshotOf(env.tasks.get(taskId)).seenAttempts.find((item) => item.subtaskId === subtaskId);
  assert.equal(seen("alpha")?.outcome, "completed");
  assert.equal(seen("alpha")?.acceptance, "passed");
  assert.equal(seen("beta")?.outcome, "completed");
  assert.equal(seen("beta")?.acceptance, undefined);
  assert.equal(seen("follow-up")?.acceptance, undefined);
  assert.equal(env.tasks.get(taskId)!.subTasks.some((item) => item.id === "repair"), false, "later queued review cannot authorize a repair early");
  assert.equal(env.tasks.get(taskId)!.subTasks.find((item) => item.id === "follow-up")!.repairSource, undefined);

  assert.equal(reviews().filter((item) => item.request.reviewEventIds?.includes(alphaEventId) === true).length, 1);
  const betaReview = reviews().at(-1);
  assert.ok(betaReview);
  assert.deepEqual(betaReview.request.reviewEventIds, [betaEventId]);
  assert.equal(reviews().filter((item) => item.request.reviewEventIds?.includes(betaEventId) === true).length, 1);
  betaReview.resolve(decisionJson({
    status: "accept",
    reviewEventId: betaEventId,
    reviews: [{ reviewEventId: betaEventId, acceptance: "failed", repairGuidance: "修复 beta 的失败检查并重跑回归。" }],
    acceptance: {
      passed: false,
      checks: loopPlusAcceptanceChecksFixture().map((check) => ({ ...check, passed: false })),
    },
    subtasks: [],
  }));
  await flush();

  assert.equal(env.tasks.get(taskId)!.subTasks.some((item) => item.id === "repair"), false);
  assert.ok(env.tasks.get(taskId)!.subTasks.some((item) => item.id === "beta"));

  const repairAttempt = env.attempts.find((item) => item.request.subtaskId === "beta" && item.request.attemptId !== betaAttempt.request.attemptId);
  assert.ok(repairAttempt);
  repairAttempt.resolve({ outcome: "completed", detail: "repair" });
  await flush();
  const repairReview = reviews().at(-1);
  assert.ok(repairReview);
  assert.notEqual(repairReview, betaReview);
  assert.deepEqual(repairReview.request.reviewEventIds, [buildLoopPlusFinishEventId("beta", repairAttempt.request.attemptId)]);
  repairReview.resolve(decisionJson({
    status: "accept",
    reviewEventId: repairReview.request.reviewEventId,
    reviews: [{ reviewEventId: repairReview.request.reviewEventId, acceptance: "passed" }],
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    subtasks: [],
  }));
  await flush();
  assert.equal(seen("alpha")?.acceptance, "passed");
  assert.equal(seen("beta")?.acceptance, "failed");
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.filter((item) => item.subtaskId === "beta").at(-1)?.acceptance, "passed");
  assert.equal(seen("beta")?.acceptance, "failed");
  assert.equal(reviews().filter((item) => item.request.reviewEventIds?.includes(alphaEventId) === true).length, 1);
  env.host.stopParent(taskId);
  await run.done;
});

test("does not complete from a stale review after another finish joins the batch", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const stale = env.mains[1];
  env.attempts[1].resolve({ outcome: "completed", detail: "beta" });
  await flush();
  const reviews = () => env.mains.filter((item) => item.request.kind === "review");
  assert.equal(reviews().length, 1);
  const alphaEventId = buildLoopPlusFinishEventId("alpha", env.attempts[0].request.attemptId);
  const betaEventId = buildLoopPlusFinishEventId("beta", env.attempts[1].request.attemptId);
  assert.deepEqual(reviews()[0].request.reviewEventIds, [alphaEventId]);
  stale.resolve(decisionJson({
    status: "completed",
    reviewEventId: alphaEventId,
    answerConclusion: "finished",
    finalSummary: "everything passed",
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    requirementCoverage: [{ name: "scope", passed: true }],
  }));
  await flush();
  assert.notEqual(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(reviews().length, 2);
  assert.deepEqual(reviews()[1].request.reviewEventIds, [betaEventId]);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.eventId, betaEventId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.find((item) => item.subtaskId === "alpha")?.disposition, "reviewed");
  reviews()[1].resolve(decisionJson({ status: "accept", reviewEventId: betaEventId }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.filter((item) => item.disposition === "reviewed").length, 2);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("ignores duplicate and stale attempt callbacks", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const first = env.attempts[0];
  first.resolve({ outcome: "completed", detail: "first" });
  await flush();
  const reviewCount = env.mains.filter((item) => item.request.kind === "review").length;
  env.host.reportAttempt(run.taskId ?? "", {
    subtaskId: "alpha",
    attemptId: first.request.attemptId,
    outcome: "failed",
    detail: "duplicate",
  });
  await flush();
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, reviewCount);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.attemptId, first.request.attemptId);
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: env.mains[1].request.reviewEventId }));
  await flush();
  const closeout = env.mains.find((item) => item.request.kind === "closeout");
  assert.ok(closeout);
  closeout.resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha-next.ts"])],
  }));
  await flush();
  const second = env.attempts[1];
  assert.notEqual(second.request.attemptId, first.request.attemptId);
  second.resolve({ outcome: "stopped", detail: "等待无身份迟到通知" });
  await flush();
  const runningBefore = snapshotOf(env.tasks.get(run.taskId ?? "")).running.map((item) => item.attemptId);
  assert.deepEqual(runningBefore, [second.request.attemptId]);
  const beforeMissingIdentity = snapshotOf(env.tasks.get(run.taskId ?? ""));
  const reviewCountBeforeMissingIdentity = env.mains.filter((item) => item.request.kind === "review").length;
  const cold = env.reloadHost();
  assert.equal(cold.notifySubtaskContinuation(run.taskId ?? "", "alpha", "completed", "冷恢复的旧无身份通知", {
    target: env.target,
    input: { displayPrompt: "continue" },
  }), false);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seq, beforeMissingIdentity.seq);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).running.map((item) => item.attemptId), runningBefore);
  assert.equal(env.reports.length, 1);
  assert.equal(cold.hasController(run.taskId ?? ""), false);
  let closedAfterMissingIdentity = false;
  assert.equal(env.host.notifySubtaskContinuation(run.taskId ?? "", "alpha", "completed", "旧的无身份通知",
    undefined, async () => { closedAfterMissingIdentity = true; }), false);
  const afterMissingIdentity = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.equal(afterMissingIdentity.seq, beforeMissingIdentity.seq);
  assert.deepEqual(afterMissingIdentity.reviewQueue, beforeMissingIdentity.reviewQueue);
  assert.deepEqual(afterMissingIdentity.currentReview, beforeMissingIdentity.currentReview);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).running.map((item) => item.attemptId), runningBefore);
  assert.equal(env.reports.length, 1);
  assert.equal(env.closeTabAttemptIds.length, 0);
  assert.equal(closedAfterMissingIdentity, false);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, reviewCountBeforeMissingIdentity);
  let closedAfterMatchingIdentity = false;
  assert.equal(env.host.notifySubtaskContinuation(run.taskId ?? "", "alpha", "completed", "当前 attempt 的有效续接",
    undefined, async () => { closedAfterMatchingIdentity = true; }, second.request.attemptId), true);
  await flush();
  assert.equal(closedAfterMatchingIdentity, true);
  assert.equal(env.reports.length, 2);
  const afterMatchingIdentity = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.ok([afterMatchingIdentity.currentReview, ...afterMatchingIdentity.reviewQueue]
    .some(item => item?.attemptId === second.request.attemptId));
  const duplicateBefore = {
    seq: afterMatchingIdentity.seq,
    currentReview: afterMatchingIdentity.currentReview,
    reviewQueue: afterMatchingIdentity.reviewQueue,
    reports: env.reports.length,
    mainCalls: env.mains.length,
  };
  let closedAfterDuplicate = false;
  assert.equal(env.host.notifySubtaskContinuation(run.taskId ?? "", "alpha", "completed", "重复续接",
    undefined, async () => { closedAfterDuplicate = true; }, second.request.attemptId), false);
  await flush();
  const duplicateAfter = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.equal(duplicateAfter.seq, duplicateBefore.seq);
  assert.deepEqual(duplicateAfter.currentReview, duplicateBefore.currentReview);
  assert.deepEqual(duplicateAfter.reviewQueue, duplicateBefore.reviewQueue);
  assert.equal(env.reports.length, duplicateBefore.reports);
  assert.equal(env.mains.length, duplicateBefore.mainCalls);
  assert.equal(closedAfterDuplicate, false);
  env.host.reportAttempt(run.taskId ?? "", {
    subtaskId: "alpha",
    attemptId: first.request.attemptId,
    outcome: "stopped",
    detail: "stale",
  });
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).running, []);
  assert.equal(env.reports.length, 2);
});

test("stops the parent gate before cancelling attempts and resumes the originals", async () => {
  const env = harness({ maxConcurrency: 2 });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  const beforeStop = env.attempts.map((item) => item.request.attemptId);
  env.host.stopParent(run.taskId ?? "");
  await flush();
  assert.deepEqual(env.closeTabAttemptIds, []);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).parentStopped, true);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "stopped");
  assert.equal(env.tasks.get(run.taskId ?? "")?.schedulingMode, "event_driven");
  env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    schedulingMode: "classic",
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).parentStopped, false);
  const revived = env.attempts.filter((item) => !beforeStop.includes(item.request.attemptId));
  assert.deepEqual(revived, []);
  assert.deepEqual(env.attempts.slice(2).map(item => item.request.attemptId), beforeStop);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 0);
});

test("does not block an immediate review behind the launch throttle", async () => {
  let releaseDelay: (() => void) | null = null;
  const env = harness({
    maxConcurrency: 1,
    launchDelayMs: (last) => last === null ? 0 : 60_000,
    delay: () => new Promise((resolve) => {
      releaseDelay = resolve;
    }),
  });
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  assert.equal(env.attempts.length, 1);
  assert.equal(typeof releaseDelay, "function");
});

test("rejects a damaged event_driven snapshot without downgrading or clearing it", async () => {
  const env = harness();
  const damaged = baseTask("damaged");
  damaged.loopPlus = { version: 1, broken: true };
  env.tasks.set(damaged.id, damaged);
  const run = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    schedulingMode: "classic",
    resumeTaskId: damaged.id,
    resumeRequested: true,
  });
  await flush();
  assert.equal(run.handled, true);
  assert.equal(env.tasks.get(damaged.id)?.status, "error");
  assert.equal(env.tasks.get(damaged.id)?.schedulingMode, "event_driven");
  assert.deepEqual(env.tasks.get(damaged.id)?.loopPlus, damaged.loopPlus);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.mains.length, 0);
  const missing = baseTask("missing");
  delete missing.loopPlus;
  env.tasks.set(missing.id, missing);
  env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: missing.id,
    resumeRequested: true,
    schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.tasks.get(missing.id)?.status, "error");
  assert.equal(Object.prototype.hasOwnProperty.call(env.tasks.get(missing.id), "loopPlus"), false);
  assert.equal(env.tasks.get(missing.id)?.schedulingMode, "event_driven");
});

test("model switch resumes an interrupted attempt once while preserving running siblings", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])] }));
  await flush();
  const taskId = run.taskId ?? "";
  const attemptId = env.attempts[0].request.attemptId;
  env.host.resumeInterruptedSubtasks(taskId);
  assert.equal(env.attempts.length, 2);
  env.attempts[0].resolve({ outcome: "stopped", detail: "stopped" });
  await flush();
  env.host.resumeInterruptedSubtasks(taskId);
  env.host.resumeInterruptedSubtasks(taskId);
  await flush();
  assert.equal(env.attempts.length, 3);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).running.map(item => item.subtaskId), ["alpha", "beta"]);
  assert.equal(env.reports.length, 0);
  assert.equal(env.attempts[2].request.attemptId, attemptId);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview, null);
  assert.equal(env.mains.length, 1);
  env.host.stopParent(taskId);
  await run.done;
});

test("model switch reconstructs a cold controller and resumes its original interrupted reservation", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const taskId = run.taskId ?? "";
  const attemptId = env.attempts[0].request.attemptId;
  env.attempts[0].resolve({ outcome: "stopped", detail: "stopped" });
  await flush();
  const cold = env.reloadHost();
  assert.equal(cold.resumeInterruptedSubtasks(taskId), false);
  cold.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: taskId, resumeRequested: true });
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.equal(env.attempts[1].request.attemptId, attemptId);
  assert.equal(env.attempts[1].request.resumeAttempt, true);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview, null);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).reviewQueue, []);
  assert.equal(env.tasks.get(taskId)?.subTasks[0].status, "running");
  assert.equal(cold.resumeInterruptedSubtasks(taskId), false);
  await flush();
  assert.equal(env.attempts.length, 2);
  cold.stopParent(taskId);
});

test("cold split frontend resumes the original attempt and reviews its actual delivery before frontend rework", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([{ subtaskId: "front", attemptId: "front-1", title: "前端", writeFiles: ["src/ui.ts"], taskType: "frontend" }]);
  const task = baseTask("split-cold", scheduler.snapshot());
  task.loopSubtaskMode = "split";
  task.modelRouting = {
    main: { model: "new-main" }, subtask: { cli: "codex", configId: "backend-config", model: "new-backend" },
    subtaskFrontend: { cli: "opencode", configId: "frontend-config", model: "new-frontend" },
  };
  task.subTasks = [{ id: "front", title: "前端", prompt: longPrompt("前端", ["src/ui.ts"]), taskType: "frontend", writeFiles: ["src/ui.ts"], status: "blocked" }];
  env.tasks.set(task.id, task);
  assert.equal(env.host.resumeInterruptedSubtasks(task.id), false);
  env.host.tryRun({ displayPrompt: "继续", loopSubtaskFrontendModel: "cached-frontend" }, env.target, {
    resumeTaskId: task.id, resumeRequested: true,
  });
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0].request.attemptId, "front-1");
  assert.equal(env.attempts[0].request.resumeAttempt, true);
  assert.equal(env.attempts[0].request.targetCli, "opencode");
  assert.equal(env.attempts[0].request.execution?.role, "frontend");
  assert.equal(env.attempts[0].request.execution?.model, "new-frontend");
  assert.equal(env.mains.length, 0);
  assert.equal(snapshotOf(env.tasks.get(task.id)).currentReview, null);
  env.attempts[0].resolve({ outcome: "completed", detail: "原 front-1 实际交付" });
  await flush();
  assert.equal(env.mains[0].request.kind, "review");
  env.mains[0].resolve(decisionJson({ status: "accept", reviewEventId: buildLoopPlusFinishEventId("front", "front-1"),
    subtasks: [{ ...task.subTasks[0], id: "front", prompt: longPrompt("前端", ["src/ui.ts"]) }], reason: "补齐验收发现的问题" }));
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.notEqual(env.attempts[1].request.attemptId, "front-1");
  assert.equal(env.attempts[1].request.targetCli, "opencode");
  assert.equal(env.attempts[1].request.execution?.role, "frontend");
  assert.equal(env.attempts[1].request.execution?.model, "new-frontend");
  assert.equal(env.tasks.get(task.id)?.subTasks[0].taskType, "frontend");
  env.host.stopParent(task.id);
});

test("manual interruption keeps an open reservation until a successful continuation notification", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/shared.ts"]), subtask("beta", ["src/shared.ts"])],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  const attemptId = env.attempts[0].request.attemptId;
  env.attempts[0].resolve({ outcome: "stopped", detail: "stopped" });
  await flush();
  const interrupted = env.tasks.get(taskId);
  assert.equal(interrupted?.subTasks.find((item) => item.id === "alpha")?.status, "blocked");
  assert.equal(snapshotOf(interrupted).running[0]?.attemptId, attemptId);
  assert.equal(snapshotOf(interrupted).seenAttempts[0]?.disposition, "open");
  assert.equal(snapshotOf(interrupted).currentReview, null);
  assert.equal(snapshotOf(interrupted).reviewQueue.length, 0);
  assert.equal(env.mains.length, 1);
  assert.equal(env.reports.length, 0);
  assert.equal(env.attempts.length, 1);
  assert.equal(await isSettled(run.done), false);

  env.host.reportAttempt(taskId, { subtaskId: "alpha", attemptId, outcome: "stopped" });
  await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview, null);
  assert.equal(env.mains.length, 1);
  assert.equal(env.attempts.length, 1);

  assert.equal(env.host.notifySubtaskContinuation(taskId, "alpha", "completed", "stale continuation", undefined, undefined, "older-attempt"), false);
  env.host.notifySubtaskContinuation(taskId, "alpha", "completed", "resumed successfully", undefined, undefined, attemptId);
  env.host.notifySubtaskContinuation(taskId, "alpha", "completed", "duplicate", undefined, undefined, attemptId);
  await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview?.attemptId, attemptId);
  assert.equal(env.mains.length, 2);
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0].outcome, "completed");
  assert.equal(env.attempts.length, 2);
});

test("restored interrupted reservations resume while matching completion receipts remain in FIFO review", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  scheduler.dispatch([
    { subtaskId: "alpha", attemptId: "alpha-1", writeFiles: ["src/alpha.ts"] },
    { subtaskId: "beta", attemptId: "beta-1", writeFiles: ["src/beta.ts"] },
  ]);
  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  const task = baseTask("restored-interruption", scheduler.snapshot());
  task.subTasks = [
    { id: "alpha", title: "alpha", status: "blocked", updatedAt: 1 },
    { id: "beta", title: "beta", status: "completed", updatedAt: 1 },
  ];
  env.tasks.set(task.id, task);
  const restored = env.reloadHost();
  const run = restored.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].request.reviewEventId, buildLoopPlusFinishEventId("beta", "beta-1"));
  assert.deepEqual(env.mains[0].request.reviewEventIds, [buildLoopPlusFinishEventId("beta", "beta-1")]);
  assert.deepEqual(snapshotOf(env.tasks.get(task.id)).running.map(item => [item.subtaskId, item.attemptId]), [["alpha", "alpha-1"]]);
  assert.deepEqual(env.attempts.map(item => [item.request.subtaskId, item.request.attemptId]), [["alpha", "alpha-1"]]);
  assert.match(env.mains[0].request.modelPrompt, /alpha attempt=alpha-1 state=running/);
  assert.equal(snapshotOf(env.tasks.get(task.id)).seenAttempts.find(item => item.attemptId === "alpha-1")?.disposition, "open");
  assert.equal(snapshotOf(env.tasks.get(task.id)).currentReview?.outcome, "completed");
  assert.equal(snapshotOf(env.tasks.get(task.id)).reviewQueue.some(item => item.attemptId === "alpha-1"), false);
  assert.equal(env.tasks.get(task.id)?.subTasks.find(item => item.id === "alpha")?.status, "running");
  restored.stopParent(task.id);
  await run.done;
});

for (const resumeUserMessage of [undefined, "继续验收"]) {
  test(`冷恢复运行及返修 attempt，匹配回执单独进入验收${resumeUserMessage ? "并保留补充要求" : ""}`, async () => {
    const env = harness();
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
    scheduler.dispatch(["blocked", "running", "receipt"].map(subtaskId => ({ subtaskId, attemptId: `${subtaskId}-1`, writeFiles: [`${subtaskId}.ts`] })));
    const task = baseTask("cold-review", scheduler.snapshot());
    task.subTasks = ["blocked", "running", "receipt"].map(id => ({ id, title: id,
      status: id === "blocked" ? "blocked" : "running", communicationFile: `/tmp/original-${id}.md`, summary: `${id} 原始交付报告` }));
    task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "receipt", attemptId: "receipt-1", detail: "精确完成回执" }];
    env.tasks.set(task.id, task);
    const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true, resumeUserMessage });
    await flush();
    const current = env.tasks.get(task.id)!;
    const snapshot = snapshotOf(current);
    assert.deepEqual(snapshot.running.map(item => [item.subtaskId, item.attemptId]), [["blocked", "blocked-1"], ["running", "running-1"]]);
    assert.deepEqual(current.activeSubtaskIds, ["blocked", "running"]);
    assert.equal(current.activeSubtaskId, "blocked");
    assert.deepEqual(env.attempts.map(item => [item.request.subtaskId, item.request.attemptId]), [["blocked", "blocked-1"], ["running", "running-1"]]);
    assert.equal(env.mains.length, 1);
    assert.equal(env.mains[0].request.kind, "review");
    const events = [snapshot.currentReview!, ...snapshot.reviewQueue];
    assert.deepEqual(events.map(item => [item.subtaskId, item.outcome]), [["receipt", "completed"]]);
    for (const child of current.subTasks) assert.equal(child.communicationFile, `/tmp/original-${child.id}.md`);
    assert.equal(current.subTasks.find(item => item.id === "running")?.summary, "running 原始交付报告");
    assert.equal(projectLoopPlusPanel(current)?.ok, true);
    assert.equal(snapshot.seenAttempts.filter(item => item.disposition === "open").length, 2);
    env.host.resumeInterruptedSubtasks(task.id);
    env.host.checkWaitingTasks();
    await flush();
    assert.equal(env.mains.length, 1);
    assert.equal(env.attempts.length, 2, "patrol and duplicate resume cannot start the same reservations again");
    env.host.stopParent(task.id);
    await run.done;
  });
}

test("冷恢复发布持久状态之前登记控制器，失败后允许重新恢复", async () => {
  let checkOwnership = false;
  let failPublication = true;
  const env = harness({ beforeUpdateTask: () => {
    if (!checkOwnership) return;
    assert.deepEqual(env.host.collectRunningTaskIds(), ["ownership-recovery"]);
    if (failPublication) throw new Error("publication unavailable");
  } });
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  scheduler.dispatch([{ subtaskId: "done", attemptId: "done-1", writeFiles: ["done.ts"] }]);
  const task = baseTask("ownership-recovery", scheduler.snapshot());
  task.subTasks = [{ id: "done", title: "done", status: "running", communicationFile: "/tmp/original.md" }];
  env.tasks.set(task.id, task);
  checkOwnership = true;
  assert.throws(() => env.host.tryRun({ displayPrompt: "恢复" }, env.target, { resumeTaskId: task.id }), /publication unavailable/);
  assert.equal(env.host.hasController(task.id), false);
  assert.equal(env.mains.length, 0);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(task.id), task, "publication failure preserves the open snapshot");
  failPublication = false;
  const run = env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  assert.equal(env.mains.length, 0, "the original open attempt needs an actual delivery before review");
  assert.deepEqual(env.attempts.map(item => item.request.attemptId), ["done-1"]);
  assert.equal(env.attempts[0].request.resumeAttempt, true);
  env.attempts[0].resolve({ outcome: "completed", detail: "恢复后实际交付" });
  await flush();
  assert.equal(env.mains[0].request.kind, "review");
  checkOwnership = false;
  env.host.stopParent(task.id);
  await run.done;
});

test("冷恢复写入失败后仍按原回执验收，活动及未确认同级仅在实际交付后进入验收", async () => {
  let failCommit = true;
  const env = harness({
    hasActiveSubtask: (_taskId, subtaskId, attemptId) => subtaskId === "live" && attemptId === "live-1",
    beforeUpdateTask: patch => {
      if (!patch.loopPlus || !failCommit) return;
      const snapshot = createLoopPlusScheduler({ snapshot: patch.loopPlus }).snapshot();
      assert.deepEqual(snapshot.running.map(record => record.subtaskId), ["missing", "live"]);
      failCommit = false;
      throw new Error("验收队列写盘失败");
    },
  });
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch(["delivered", "missing", "live"].map(subtaskId => ({ subtaskId, attemptId: `${subtaskId}-1` })));
  const task = baseTask("cold-review-retry", scheduler.snapshot());
  task.subTasks = ["delivered", "missing", "live"].map(id => ({ id, title: id, status: "blocked" }));
  task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "delivered", attemptId: "delivered-1", detail: "交付回执" }];
  env.tasks.set(task.id, task);
  const resume = () => env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  assert.throws(resume, /验收队列写盘失败/);
  assert.equal(env.tasks.get(task.id), task);
  assert.deepEqual(env.host.collectRunningTaskIds(), []);
  const run = resume();
  await flush();
  env.host.checkWaitingTasks();
  const snapshot = snapshotOf(env.tasks.get(task.id));
  assert.deepEqual(snapshot.running.map(record => record.subtaskId), ["missing", "live"]);
  assert.deepEqual([snapshot.currentReview!, ...snapshot.reviewQueue].map(event => [event.subtaskId, event.outcome]),
    [["delivered", "completed"]]);
  assert.equal(env.tasks.get(task.id)?.subTasks.find(member => member.id === "live")?.status, "running");
  assert.deepEqual(env.attempts.map(item => [item.request.subtaskId, item.request.attemptId]), [["missing", "missing-1"]]);
  assert.equal(env.attempts[0].request.resumeAttempt, true);
  assert.equal(env.tasks.get(task.id)?.loopPlusAttemptCompletionReceipts, undefined);
  assert.equal(env.host.notifySubtaskContinuation(task.id, "live", "completed", "活动同级已交付"), true);
  assert.equal(snapshotOf(env.tasks.get(task.id)).reviewQueue.at(-1)?.subtaskId, "live");
  env.attempts[0].resolve({ outcome: "completed", detail: "恢复的 missing-1 已交付" });
  await flush();
  const delivered = snapshotOf(env.tasks.get(task.id));
  assert.deepEqual([delivered.currentReview!, ...delivered.reviewQueue].map(event => [event.subtaskId, event.outcome]),
    [["delivered", "completed"], ["live", "completed"], ["missing", "completed"]]);
  env.host.stopParent(task.id);
  await run.done;
});

test("执行预留未确认的回调持久化为待验收，清除虚假运行状态", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "实现" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("unclaimed", ["a.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "stopped", detail: "启动预留待核对", reservationUnconfirmed: true });
  await flush();
  const task = env.tasks.get(run.taskId!)!;
  assert.deepEqual(snapshotOf(task).running, []);
  assert.deepEqual(task.activeSubtaskIds, []);
  assert.equal(task.subTasks[0].status, "blocked");
  assert.equal(snapshotOf(task).currentReview?.outcome, "unconfirmed");
  assert.equal(env.mains[1].request.kind, "review");
  assert.equal(env.reports.length, 1);
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains.length, 2);
  env.mains[1].resolve(completedDecision({ reviewEventId: env.mains[1].request.reviewEventId }));
  await run.done;
});

for (const requiresAcceptance of [true, false]) {
  const stopTiming = requiresAcceptance ? "cold stop after checkpoint" : "warm stop before checkpoint";
  test(`cold stop completion receipt: ${stopTiming} preserves ${requiresAcceptance ? "acceptance" : "report FIFO"}`, async () => {
    let refuseSettlement = false;
    let cleanupCount = 0;
    const env = harness({
      maxConcurrency: 1,
      deferAttemptAbort: true,
      onAttemptCompleted: async () => { cleanupCount += 1; },
      beforeUpdateTask: (patch) => {
        const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
        if (refuseSettlement && snapshot?.seenAttempts.some((item) => item.outcome === "completed")) {
          throw new Error("settlement unavailable");
        }
      },
    });
    const run = env.host.tryRun({ displayPrompt: "implement" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId!;
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      { ...subtask("done", ["src/done.ts"]), requiresAcceptance },
      subtask("pending", ["src/pending.ts"]),
    ] }));
    await flush();
    assert.deepEqual(env.attempts.map(({ request }) => request.subtaskId), ["done"]);
    const attemptId = env.attempts[0].request.attemptId;
    const eventId = buildLoopPlusFinishEventId("done", attemptId);
    const detail = "result committed by the runner";
    if (!requiresAcceptance) env.host.stopParent(taskId);
    refuseSettlement = true;
    env.attempts[0].resolve({ outcome: "completed", detail });
    await flush();
    await run.done;
    const before = env.tasks.get(taskId)!;
    assert.deepEqual(before.loopPlusAttemptCompletionReceipts, [{ subtaskId: "done", attemptId, detail }]);
    assert.equal(snapshotOf(before).parentStopped, !requiresAcceptance);
    assert.deepEqual(snapshotOf(before).running.map((item) => item.attemptId), [attemptId]);
    assert.deepEqual(snapshotOf(before).pending.map((item) => item.subtaskId), ["pending"]);
    assert.equal(env.reports.length, 1);

    const cold = env.reloadHost();
    assert.throws(() => cold.stopParent(taskId), /settlement unavailable/);
    assert.equal(env.tasks.get(taskId), before);
    refuseSettlement = false;
    cold.stopParent(taskId);
    const stopped = env.tasks.get(taskId)!;
    const snapshot = snapshotOf(stopped);
    assert.equal(stopped.status, "stopped");
    assert.equal(snapshot.parentStopped, true);
    assert.equal(snapshot.currentReview, null);
    assert.deepEqual(snapshot.running, []);
    assert.deepEqual(stopped.activeSubtaskIds, []);
    assert.equal(stopped.activeSubtaskId, null);
    assert.deepEqual(snapshot.pending, snapshotOf(before).pending);
    assert.equal(stopped.loopPlusAttemptCompletionReceipts, undefined);
    assert.equal(stopped.subTasks.find((item) => item.id === "done")?.status, "completed");
    assert.equal(stopped.subTasks.find((item) => item.id === "done")?.summary, detail);
    const finishEvent = { eventId, subtaskId: "done", attemptId, outcome: "completed", detail,
      acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
      ...(requiresAcceptance ? { acceptanceEvidenceVersion: 1 } : {}) };
    assert.deepEqual(snapshot.reviewQueue ?? [], requiresAcceptance ? [finishEvent] : []);
    assert.deepEqual(snapshot.reportQueue ?? [], requiresAcceptance ? [] : [finishEvent]);

    const observer = env.reloadHost();
    observer.stopParent(taskId);
    observer.stopParent(taskId);
    assert.deepEqual(snapshotOf(env.tasks.get(taskId)), snapshot);
    assert.equal(env.mainCalls(), 1);
    assert.equal(env.attempts.length, 1);
    assert.equal(env.reports.length, 1);
    assert.equal(cleanupCount, 0);

    const resumed = observer.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: taskId, resumeRequested: true });
    await flush();
    assert.equal(env.mainCalls(), 2);
    assert.deepEqual(env.mains[1].request.reviewEventIds, requiresAcceptance ? [eventId] : []);
    assert.deepEqual(env.mains[1].request.reportEventIds, requiresAcceptance ? [] : [eventId]);
    assert.deepEqual(env.attempts.map(({ request }) => request.subtaskId), ["done", "pending"]);
    observer.stopParent(taskId);
    env.attempts[1].resolve({ outcome: "stopped", detail: "test cleanup" });
    await flush();
    await resumed.done;
  });
}

test("cold stop completion receipt rejects ambiguous and stale evidence and preserves receipt FIFO", () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 12 });
  const ids = ["prior", "failed", "stopped", "first", "second", "duplicate", "ambiguous", "mismatch", "foreign"];
  scheduler.dispatch(ids.map((id) => ({ subtaskId: id, attemptId: `${id}-1`, requiresAcceptance: false })));
  scheduler.finish({ subtaskId: "prior", attemptId: "prior-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "failed", attemptId: "failed-1", outcome: "failed", detail: "original failure" });
  scheduler.finish({ subtaskId: "stopped", attemptId: "stopped-1", outcome: "stopped", detail: "original stop" });
  const task = baseTask("cold-stop-invalid-receipts", scheduler.snapshot());
  task.loopPlusAttemptCompletionReceipts = [
    ["second", "second-1"], ["duplicate", "duplicate-1"], ["first", "first-1"], ["duplicate", "duplicate-1"],
    ["ambiguous", "ambiguous-1"], ["other", "ambiguous-1"], ["other", "mismatch-1"],
    ["failed", "failed-1"], ["stopped", "stopped-1"], ["unknown", "unknown-1"],
  ].map(([subtaskId, attemptId]) => ({ subtaskId, attemptId, detail: "receipt" }));
  const other = baseTask("other-task");
  other.loopPlusAttemptCompletionReceipts = [{ subtaskId: "foreign", attemptId: "foreign-1", detail: "different task" }];
  env.tasks.set(other.id, other);
  env.tasks.set(task.id, task);
  env.reloadHost().stopParent(task.id);
  const stopped = env.tasks.get(task.id)!;
  const snapshot = snapshotOf(stopped);
  assert.equal(snapshot.parentStopped, true);
  assert.deepEqual(snapshot.running.map(item => item.subtaskId), ["duplicate", "ambiguous", "mismatch", "foreign"]);
  assert.deepEqual(snapshot.reportQueue?.map((item) => item.subtaskId), ["prior", "second", "first"]);
  assert.deepEqual([snapshot.currentReview, ...snapshot.reviewQueue].map((item) => [item?.subtaskId, item?.outcome, item?.detail]), [
    ["failed", "failed", "original failure"], ["stopped", "stopped", "original stop"],
  ]);
  assert.equal(stopped.loopPlusAttemptCompletionReceipts?.some(receipt => receipt.attemptId === "second-1"), false);
  assert.equal(env.tasks.get(other.id), other);
  assert.equal(env.mainCalls(), 0);
  assert.deepEqual(env.attempts, []);
});

test("原成员记录缺失时保留开放预约和已有验收", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([
    { subtaskId: "reviewed-later", attemptId: "prior-1", writeFiles: ["src/old.ts"] },
    { subtaskId: "missing-a", attemptId: "lost-2", writeFiles: ["src/a.ts"] },
    { subtaskId: "missing-b", attemptId: "lost-3", writeFiles: ["src/b.ts"] },
  ]);
  scheduler.finish({ subtaskId: "reviewed-later", attemptId: "prior-1", outcome: "completed", detail: "原验收证据" });
  scheduler.stopParent();
  const task = baseTask("missing-stopped-children", scheduler.snapshot());
  task.status = "stopped";
  assert.deepEqual(task.subTasks, []);
  env.tasks.set(task.id, task);
  env.host.tryRun({ displayPrompt: "继续" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  const snapshot = snapshotOf(env.tasks.get(task.id));
  assert.deepEqual(snapshot.running.map(item => item.attemptId), ["lost-2", "lost-3"]);
  assert.equal(snapshot.parentStopped, true);
  assert.equal(env.messages.includes("loop-plus-resume-blocked"), true);
  assert.equal(snapshot.currentReview?.detail, "原验收证据");
  assert.deepEqual(snapshot.reviewQueue, []);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.mains.length, 0);
});

test("does not let a subtask continuation revive a finished attempt", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  env.host.notifySubtaskContinuation(run.taskId ?? "", "alpha", "completed", "from subtab");
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview, null);
  assert.equal(env.attempts.length, 1);
  env.attempts[0].resolve({ outcome: "completed", detail: "runner" });
  await flush();
  const attemptId = env.attempts[0].request.attemptId;
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.attemptId, attemptId);
  env.host.notifySubtaskContinuation(run.taskId ?? "", "alpha", "completed", "again");
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).running.length, 0);
});

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  }, () => {
    settled = true;
  });
  await flush();
  return settled;
}

test("resume after stopping the unanswered initial main issues exactly one executable main", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains.length, 1);
  env.host.stopParent(run.taskId ?? "");
  await flush();
  assert.equal(await isSettled(run.done), true);
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    schedulingMode: "classic",
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1].request.kind, "continue");
  assert.equal(task?.status, "running");
  assert.equal(snapshotOf(task).phase, "idle");
  assert.equal(snapshotOf(task).parentStopped, false);
  assert.equal(env.attempts.length, 0);
  assert.equal(await isSettled(continued.done), false);
  await flush();
  assert.equal(env.mains.length, 2);
  env.mains[1].resolve(decisionJson({ status: "blocked", subtasks: [], finalSummary: "hold" }));
  await flush();
  env.mains[2].resolve(decisionJson({ status: "blocked", finalSummary: "hold" }));
  await flush();
  assert.equal(await isSettled(continued.done), true);
  assert.equal(env.attempts.length, 0);
});

test("ignores a late initial decision that returns after stop and explicit resume", async () => {
  const env = harness({ deferMainAbort: true });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.host.stopParent(run.taskId ?? "");
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  env.mains[0].releaseAbort(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 0);
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1].request.kind, "continue");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).running.length, 0);
  assert.equal(await isSettled(continued.done), false);
  await flush();
  assert.equal(env.mains.length, 2);
});

test("does not confirm a review when its old main result arrives after resume", async () => {
  const env = harness({ deferMainAbort: true });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "real result" });
  await flush();
  const review = env.mains[1];
  const eventId = review.request.reviewEventId;
  env.host.stopParent(run.taskId ?? "");
  env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  review.releaseAbort(decisionJson({ status: "accept", reviewEventId: eventId, subtasks: [] }));
  await flush();
  assert.equal(env.mains.filter((item) => item.request.kind === "closeout").length, 0);
  assert.equal(env.attempts.length, 1);
  const task = env.tasks.get(run.taskId ?? "");
  assert.equal(snapshotOf(task).currentReview?.eventId, eventId);
  assert.equal(snapshotOf(task).currentReview?.outcome, "completed");
  assert.notEqual(task?.status, "completed");
});

test("settles an already completed snapshot without occupying the controller", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  assert.equal(scheduler.complete().ok, true);
  const task = baseTask("completed-task", scheduler.snapshot());
  task.status = "completed";
  task.finalSummary = "already done";
  env.tasks.set(task.id, task);
  const first = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    schedulingMode: "classic",
    resumeTaskId: task.id,
    resumeRequested: true,
  });
  const second = env.host.tryRun({ displayPrompt: "continue again" }, env.target, {
    resumeTaskId: task.id,
    resumeRequested: true,
  });
  assert.equal(await isSettled(first.done), true);
  assert.equal(await isSettled(second.done), true);
  assert.equal(env.host.hasController(task.id), false);
  assert.equal(env.mains.length, 0);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  assert.equal(env.tasks.get(task.id)?.finalSummary, "already done");
  assert.equal(snapshotOf(env.tasks.get(task.id)).phase, "completed");
  env.host.stopParent(task.id);
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  assert.equal(snapshotOf(env.tasks.get(task.id)).completed, true);
});

test("does not let a rejected duplicate or stale finish rewrite records or reports", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "real result" });
  await flush();
  const taskId = run.taskId ?? "";
  const stored = () => env.tasks.get(taskId);
  const alpha = () => stored()?.subTasks.find((item) => item.id === "alpha");
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0].detail, "real result");
  assert.equal(alpha()?.summary, "real result");
  assert.equal(alpha()?.status, "completed");
  assert.equal(snapshotOf(stored()).currentReview?.outcome, "completed");
  assert.equal(snapshotOf(stored()).currentReview?.detail, "real result");
  const updatedAt = stored()?.updatedAt;
  env.host.reportAttempt(taskId, {
    subtaskId: "alpha",
    attemptId: env.attempts[0].request.attemptId,
    outcome: "failed",
    detail: "stale overwrite",
  });
  await flush();
  assert.equal(env.reports.length, 1);
  assert.equal(alpha()?.summary, "real result");
  assert.equal(alpha()?.status, "completed");
  assert.notEqual(stored()?.status, "blocked");
  assert.equal(snapshotOf(stored()).currentReview?.outcome, "completed");
  assert.equal(snapshotOf(stored()).currentReview?.detail, "real result");
  assert.equal(stored()?.updatedAt, updatedAt);
  env.host.reportAttempt(taskId, {
    subtaskId: "missing",
    attemptId: "unknown-attempt",
    outcome: "failed",
    detail: "unknown",
  });
  await flush();
  assert.equal(env.reports.length, 1);
  assert.equal(stored()?.subTasks.some((item) => item.id === "missing"), false);
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: env.mains[1].request.reviewEventId, subtasks: [] }));
  await flush();
  const closeout = env.mains.find((item) => item.request.kind === "closeout");
  assert.ok(closeout);
  closeout.resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha-next.ts"])],
  }));
  await flush();
  const retry = env.attempts[1];
  assert.notEqual(retry.request.attemptId, env.attempts[0].request.attemptId);
  const runningBefore = snapshotOf(stored()).running.map((item) => item.attemptId);
  const reportsBefore = env.reports.length;
  const summaryBefore = alpha()?.summary;
  env.host.reportAttempt(taskId, {
    subtaskId: "alpha",
    attemptId: env.attempts[0].request.attemptId,
    outcome: "failed",
    detail: "stale overwrite",
  });
  await flush();
  assert.deepEqual(snapshotOf(stored()).running.map((item) => item.attemptId), runningBefore);
  assert.equal(env.reports.length, reportsBefore);
  assert.equal(alpha()?.summary, summaryBefore);
  assert.notEqual(alpha()?.status, "blocked");
  assert.equal(alpha()?.summary === "stale overwrite", false);
});

test("keeps the running task meta when a same-id dispatch is rejected", async () => {
  const env = harness({
    prepareCommunication: (_task, subtask) => `/reports/${subtask.id}.md`,
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"], "beta-group")],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatched").length, 1);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected").length, 0);
  const stored = () => env.tasks.get(taskId);
  const beta = stored()?.subTasks.find((item) => item.id === "beta");
  assert.ok(beta);
  beta.summary = "beta summary";
  env.attempts.find((item) => item.request.subtaskId === "alpha")?.resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const review = env.mains.find((item) => item.request.kind === "review");
  assert.ok(review);
  review.resolve(decisionJson({
    status: "accept",
    reviewEventId: review.request.reviewEventId,
    reviews: [{ reviewEventId: review.request.reviewEventId, acceptance: "passed", subtaskIds: ["beta"] }],
    subtasks: [{
      id: "beta",
      title: "REJECTED replacement B",
      progressWeightPercent: 10,
      prompt: longPrompt("REJECTED replacement B", ["src/evil.ts"]),
      writeFiles: ["src/evil.ts"],
      conflictGroup: "evil-group",
    }],
  }));
  await flush();
  const nextBeta = stored()?.subTasks.find((item) => item.id === "beta");
  assert.equal(nextBeta?.title, "beta");
  assert.equal(nextBeta?.prompt, longPrompt("beta", ["src/beta.ts"]));
  assert.deepEqual(nextBeta?.writeFiles, ["src/beta.ts"]);
  assert.equal(nextBeta?.conflictGroup, "beta-group");
  assert.equal(nextBeta?.communicationFile, "/reports/beta.md");
  assert.equal(nextBeta?.summary, "beta summary");
  assert.equal(nextBeta?.status, "running");
  assert.equal(snapshotOf(stored()).running.find((item) => item.subtaskId === "beta")?.title, "beta");
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "beta").length, 1);
  assert.equal(env.logs.some((item) => {
    const rejected = (item.payload as { rejected?: Array<{ subtaskId?: string; reason?: string }> } | undefined)?.rejected;
    return item.event === "loop-plus-dispatched" && rejected?.some((entry) => entry.subtaskId === "beta" && entry.reason === "active_subtask");
  }), true);
  const dispatchRejections = env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected");
  assert.equal(dispatchRejections.length, 1);
  assert.deepEqual(dispatchRejections[0]?.payload, {
    rejectedCount: 1,
    reasonCounts: { active_subtask: 1 },
  });
  const rejectionText = JSON.stringify(dispatchRejections[0]?.payload);
  assert.equal(rejectionText.includes("beta"), false);
  assert.equal(rejectionText.includes(taskId), false);
  assert.equal(rejectionText.includes("src/evil.ts"), false);
  assert.equal(rejectionText.includes("REJECTED replacement"), false);
  const correction = env.mains.at(-1)!;
  assert.notEqual(correction, review);
  assert.equal(correction.request.kind, "continue");
  assert.match(correction.request.prompt, /state\.dispatch\.rejected/);
  assert.match(correction.request.prompt, /不得重复 accept/);
  assert.match(correction.request.prompt, /受控来源：accept/);
  assert.match(correction.request.prompt, /active_subtask=1/);
  assert.match(correction.request.prompt, /duplicate_subtask=0/);
  const protocolRejections = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
  assert.equal(protocolRejections.length, 1);
  const protocolPayload = protocolRejections[0]?.payload as Record<string, unknown>;
  const {
    phase, batchKey, batchEvidence, invocationKey, requestPhase, responseShape, charCount, elapsedMs, attempt,
    ...protocolContract
  } = protocolPayload;
  assert.deepEqual(protocolContract, {
    rejectionKind: "state",
    reasonCode: "state.dispatch.rejected",
    fieldPath: "subtasks",
    protocolFailureCount: 1,
    recoveryStage: "continuation_requested",
    dispatchWindow: "closed",
    decisionStatus: "accept",
    collisionCounts: { active_subtask: 1, duplicate_subtask: 0 },
  });
  assert.equal(phase, "protocol_recovery");
  assert.equal(batchEvidence, "frozen_id_sequence");
  assert.match(String(invocationKey), /^[a-f0-9]{12}$/);
  assert.equal(requestPhase, "review");
  assert.equal(responseShape, "json_object");
  assert.equal(typeof charCount, "number");
  assert.equal((charCount as number) > 0, true);
  assert.equal(typeof elapsedMs, "number");
  assert.equal((elapsedMs as number) >= 0, true);
  assert.equal(typeof attempt, "number");
  assert.equal((attempt as number) > 0, true);
  assert.equal(typeof batchKey, "string");
  assert.match(batchKey as string, /^[a-f0-9]{12}$/);
  const protocolText = JSON.stringify(protocolRejections[0]?.payload);
  assert.equal(protocolText.includes("beta"), false);
  assert.equal(protocolText.includes(taskId), false);
  assert.equal(protocolText.includes("src/evil.ts"), false);
});

test("normal dispatch stays silent and a partial collision only starts the unaccepted correction", async () => {
  const env = harness({ maxConcurrency: 8 });
  const run = env.host.tryRun({ displayPrompt: "ship independent slices" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected").length, 0);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-rejection").length, 0);
  assert.equal(env.attempts.map((item) => item.request.subtaskId).join(","), "alpha");

  env.host.submitUserMessage(taskId, "补充一项不冲突的后续工作");
  await flush();
  const followUp = env.mains.at(-1)!;
  assert.notEqual(followUp, env.mains[0]);
  followUp.resolve(decisionJson({
    status: "dispatch",
    subtasks: [
      subtask("beta", ["src/beta.ts"]),
      subtask("alpha", ["src/alpha-replay.ts"]),
      subtask("gamma", ["src/gamma.ts"]),
    ],
  }));
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta", "gamma"]);
  const dispatchRejections = env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected");
  assert.deepEqual(dispatchRejections.map((item) => item.payload), [{
    rejectedCount: 1,
    reasonCounts: { active_subtask: 1 },
  }]);
  const protocolRejections = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
  assert.equal(protocolRejections.length, 1);
  const protocolPayload = protocolRejections[0]?.payload as {
    decisionStatus?: string;
    collisionCounts?: { active_subtask: number; duplicate_subtask: number };
    reasonCode?: string;
  };
  assert.equal(protocolPayload.reasonCode, "state.dispatch.rejected");
  assert.equal(protocolPayload.decisionStatus, "dispatch");
  assert.deepEqual(protocolPayload.collisionCounts, { active_subtask: 1, duplicate_subtask: 0 });
  const rejectionText = JSON.stringify(dispatchRejections[0]?.payload) + JSON.stringify(protocolPayload);
  assert.equal(rejectionText.includes(taskId), false);
  assert.equal(rejectionText.includes("alpha"), false);
  assert.equal(rejectionText.includes("beta"), false);
  assert.equal(rejectionText.includes("src/"), false);
  const correction = env.mains.at(-1)!;
  assert.notEqual(correction, followUp);
  assert.match(correction.request.prompt, /受控来源：dispatch/);
  assert.match(correction.request.prompt, /active_subtask=1，duplicate_subtask=0/);
  const beforeAttempts = env.attempts.map((item) => item.request.attemptId);
  correction.resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("epsilon", ["src/epsilon.ts"])],
  }));
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta", "gamma", "epsilon"]);
  assert.deepEqual(env.attempts.slice(0, 3).map((item) => item.request.attemptId), beforeAttempts);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected").length, 1);
  env.host.stopParent(taskId);
  await run.done;
});

test("counts one active collision and one same-batch duplicate without replaying the running attempt", async () => {
  const decisionModule = require("../../loopPlusDecision") as typeof import("../../loopPlusDecision");
  const originalParse = decisionModule.parseLoopPlusDecisionForFrozenInput;
  const marker = "BATCH_ACTIVE_DUPLICATE";
  decisionModule.parseLoopPlusDecisionForFrozenInput = (content, input) => {
    const parsed = originalParse(content, input);
    const decision = parsed.decision;
    if (!content?.includes(marker) || decision?.status !== "dispatch" || !decision.subtasks) return parsed;
    const subtasks = decision.subtasks;
    const active = subtasks.find((item) => item.id === "alpha");
    const alreadyDuplicated = subtasks.some((item, index) => subtasks.findIndex((other) => other.id === item.id) !== index);
    if (!active || alreadyDuplicated) return parsed;
    return {
      ...parsed,
      decision: {
        ...decision,
        subtasks: [active, { ...active }, ...subtasks.filter((item) => item.id !== "alpha")],
      },
    };
  };
  const env = harness({ maxConcurrency: 8 });
  try {
    const run = env.host.tryRun({ displayPrompt: "ship independent slices" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({
      status: "dispatch",
      subtasks: [subtask("alpha", ["src/alpha.ts"])],
    }));
    await flush();
    const taskId = run.taskId ?? "";
    const originalAttemptId = env.attempts[0]?.request.attemptId;
    assert.equal(originalAttemptId, "lp1-alpha");
    assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected").length, 0);

    env.host.submitUserMessage(taskId, "补充一项不冲突的后续工作");
    await flush();
    const followUp = env.mains.at(-1)!;
    assert.notEqual(followUp, env.mains[0]);
    const active = subtask("alpha", ["src/alpha-replay.ts"]);
    followUp.resolve(decisionJson({
      status: "dispatch",
      subtasks: [
        { ...active, prompt: `${active.prompt} ${marker}` },
        subtask("beta", ["src/beta.ts"]),
      ],
    }));
    await flush();
    const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
    assert.ok(beta);
    assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
    assert.equal(env.attempts.filter((item) => item.request.subtaskId === "alpha").length, 1);
    assert.equal(env.attempts[0]?.request.attemptId, originalAttemptId);
    const seenAttemptIds = snapshotOf(env.tasks.get(taskId)).seenAttempts.map((item) => item.attemptId);
    assert.deepEqual(seenAttemptIds.filter((item) => item.includes("alpha")), [originalAttemptId]);
    assert.equal(seenAttemptIds.includes(beta.request.attemptId), true);
    assert.equal(seenAttemptIds.some((item) => item.includes("alpha-replay") || item.endsWith("-alpha") && item !== originalAttemptId), false);

    const dispatchRejections = env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected");
    assert.deepEqual(dispatchRejections.map((item) => item.payload), [{
      rejectedCount: 2,
      reasonCounts: { active_subtask: 1, duplicate_subtask: 1 },
    }]);
    const protocolRejections = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
    assert.equal(protocolRejections.length, 1);
    const protocolPayload = protocolRejections[0]?.payload as {
      decisionStatus?: string;
      collisionCounts?: { active_subtask: number; duplicate_subtask: number };
      reasonCode?: string;
    };
    assert.equal(protocolPayload.reasonCode, "state.dispatch.rejected");
    assert.equal(protocolPayload.decisionStatus, "dispatch");
    assert.deepEqual(protocolPayload.collisionCounts, { active_subtask: 1, duplicate_subtask: 1 });
    const rejectionText = JSON.stringify(dispatchRejections[0]?.payload) + JSON.stringify(protocolPayload);
    assert.equal(rejectionText.includes(taskId), false);
    assert.equal(rejectionText.includes("alpha"), false);
    assert.equal(rejectionText.includes("beta"), false);
    assert.equal(rejectionText.includes(originalAttemptId ?? ""), false);
    assert.equal(rejectionText.includes(beta.request.attemptId), false);
    assert.equal(rejectionText.includes(marker), false);
    assert.equal(rejectionText.includes("src/"), false);
    const correction = env.mains.at(-1)!;
    assert.notEqual(correction, followUp);
    assert.match(correction.request.prompt, /受控来源：dispatch/);
    assert.match(correction.request.prompt, /active_subtask=1，duplicate_subtask=1/);
    const beforeAttempts = env.attempts.map((item) => item.request.attemptId);
    correction.resolve(decisionJson({
      status: "dispatch",
      subtasks: [subtask("epsilon", ["src/epsilon.ts"])],
    }));
    await flush();
    assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta", "epsilon"]);
    assert.deepEqual(env.attempts.slice(0, 2).map((item) => item.request.attemptId), beforeAttempts);
    assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected").length, 1);
    env.host.stopParent(taskId);
    await run.done;
  } finally {
    decisionModule.parseLoopPlusDecisionForFrozenInput = originalParse;
  }
});

async function openFrozenReview(env: ReturnType<typeof harness>, subtasks: LoopSubtaskDecision[]) {
  const run = env.host.tryRun({ displayPrompt: "先派发再验收" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks }));
  await flush();
  const finished = env.attempts.find((item) => item.request.subtaskId === subtasks[0]?.id);
  assert.ok(finished);
  finished.resolve({ outcome: "completed", detail: "首项完成" });
  await flush();
  const review = env.mains.at(-1)!;
  assert.equal(review.request.kind, "review");
  assert.doesNotMatch(review.request.prompt, /One-time dispatch-first check/);
  return { run, taskId, review };
}

function rejectionPayloadText(env: ReturnType<typeof harness>): string {
  return JSON.stringify(env.logs.filter((item) => item.event === "loop-plus-dispatch-rejected").map((item) => item.payload));
}

test("premature continuations, over-capacity and conflicting dispatches never enter the scheduler", async () => {
  const cases = [
    {
      name: "continuation",
      maxConcurrency: 1,
      initial: [subtask("first", ["src/first.ts"])],
      proposed: [{
        ...subtask("continued-secret", ["src/continued-secret.ts"]),
        continueFromSubtaskId: "first",
        prompt: `${longPrompt("continued-secret", ["src/continued-secret.ts"])} PROMPT_CONTINUE_SECRET`,
      }],
    },
    {
      name: "capacity",
      maxConcurrency: 1,
      initial: [subtask("first", ["src/first.ts"])],
      proposed: [subtask("slot-secret-a", ["src/slot-secret-a.ts"]), subtask("slot-secret-b", ["src/slot-secret-b.ts"])],
    },
    {
      name: "write-conflict",
      maxConcurrency: 2,
      initial: [subtask("first", ["src/first.ts"]), subtask("owner", ["src/shared-secret.ts"])],
      proposed: [subtask("conflict-secret", ["src/shared-secret.ts"])],
    },
  ] as const;
  for (const item of cases) {
    const env = harness({ maxConcurrency: item.maxConcurrency });
    const { run, taskId, review } = await openFrozenReview(env, [...item.initial]);
    const before = JSON.stringify(snapshotOf(env.tasks.get(taskId)));
    const attemptsBefore = env.attempts.length;
    review.resolve(decisionJson({
      status: "dispatch",
      subtasks: item.proposed,
      nextStepPlan: { objective: "只因预检条件退出" },
    }));
    await flush();
    assert.equal(env.logs.filter((entry) => entry.event === "loop-plus-dispatch-rejected").length, 0, item.name);
    assert.equal(rejectionPayloadText(env).includes("secret"), false, item.name);
    assert.equal(JSON.stringify(snapshotOf(env.tasks.get(taskId))), before, item.name);
    assert.equal(env.attempts.length, attemptsBefore, item.name);
    assert.equal(env.tasks.get(taskId)?.status, "running", item.name);
    assert.equal(env.tasks.get(taskId)?.loopPlusNextStepPlan, undefined, item.name);
    const miss = env.logs.filter((entry) => entry.event === "loop-plus-protocol-miss");
    assert.equal(miss.length, 1, item.name);
    assert.equal((miss[0]?.payload as { reasonCode?: string }).reasonCode, "state.review_batch_open.dispatch_forbidden", item.name);
    env.host.stopParent(taskId);
    await run.done;
  }
});

test("does not treat a delayed launch as a lost process", async () => {
  const delayed: { release: (() => void) | null } = { release: null };
  const env = harness({
    maxConcurrency: 2,
    launchDelayMs: (last) => last === null ? 0 : 60_000,
    delay: () => new Promise((resolve) => {
      delayed.release = () => resolve();
    }),
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(typeof delayed.release, "function");
  env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.deepEqual(snapshotOf(task).running.map((item) => item.subtaskId).sort(), ["alpha", "beta"]);
  assert.equal(snapshotOf(task).currentReview, null);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 0);
  assert.equal(env.attempts.length, 1);
  delayed.release?.();
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId).sort(), ["alpha", "beta"]);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview, null);
});

test("Loop+ continues a progressing repair of the same subtask past the former main decision limit", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "修复所有复现点", modelPrompt: "修复所有复现点" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  const repair = subtask("repair", ["src/repair.ts"]);
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [repair] }));
  await flush();
  // Exercise the decision budget without crossing the per-subtask repair split threshold.
  for (let round = 1; round <= 2; round += 1) {
    for (let evidence = 1; evidence <= 100; evidence++) {
      const previousCount = env.mains.length;
      env.host.submitUserMessage(taskId, `第 ${round} 个复现点的${evidence}已补充。`);
      await flush();
      assert.equal(env.tasks.get(taskId)?.status, "running");
      assert.equal(env.mains.length, previousCount + 1);
      env.mains.at(-1)!.resolve(decisionJson({ status: "wait" }));
      await flush();
    }
    const attempt = env.attempts.at(-1)!;
    const detail = `第 ${round} 个复现点已修复并验证，下一个复现点仍失败。`;
    attempt.resolve({ outcome: "failed", detail });
    await flush();
    const review = env.mains.at(-1)!;
    const reviewEventId = attemptEvent(attempt);
    assert.deepEqual(review.request.reviewEventIds, [reviewEventId]);
    assert.ok(review.request.prompt.includes(detail));
    assert.match(review.request.prompt, /You decide whether the remaining goal is blocked from evidence/);
    if (round > 1) {
      assert.match(review.request.prompt, new RegExp(`priorAcceptanceFailures\\":${round - 1}`));
      assert.match(review.request.prompt, /此前修复方向与根因/u);
    }
    const repairAnalysis = round > 1 ? {
      requirementGap: `第 ${round} 轮仍有新的复现点未满足，证据为本轮执行结果：${detail}`,
      failedApproach: `此前仅修复前一复现点，本轮新失败说明还需定位当前复现条件及其对应实现路径。`,
      verification: `针对第 ${round} 个复现点运行对应验证，预期当前失败消失且前序复现点仍通过。`,
    } : undefined;
    review.resolve(decisionJson({ status: "accept", reviewEventId,
    reviews: [{ reviewEventId, acceptance: "failed", reason: detail, repairGuidance: "修复当前复现点并运行对应验证。",
      ...(repairAnalysis ? { repairAnalysis } : {}) }],
    subtasks: [],
    }));
    await flush();
    assert.equal(env.attempts.length, round + 1);
  }
  assert.ok(env.mains.length > 200);
  const finalAttempt = env.attempts.at(-1)!;
  finalAttempt.resolve({ outcome: "completed", detail: "全部复现点验证通过" });
  await flush();
  const finalReview = env.mains.at(-1)!;
  const finalReviewEventId = attemptEvent(finalAttempt);
  assert.deepEqual(finalReview.request.reviewEventIds, [finalReviewEventId]);
  finalReview.resolve(completedDecision({ reviewEventId: finalReviewEventId }));
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  const attempts = snapshotOf(env.tasks.get(taskId)).seenAttempts;
  assert.equal(attempts.filter((attempt) => attempt.subtaskId === repair.id && attempt.acceptance === "failed").length, 2);
  assert.equal(attempts.at(-1)?.acceptance, "passed");
  assert.equal(env.messages.includes("loop-plus-blocked"), false);
});

test("resumes a blocked review without reviving attempts", async () => {
  const blocked = harness();
  const blockedRun = blocked.host.tryRun({ displayPrompt: "ship the feature" }, blocked.target, { schedulingMode: "event_driven" });
  await flush();
  blocked.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  blocked.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const review = blocked.mains[1];
  review.resolve(decisionJson({ status: "blocked", subtasks: [], finalSummary: "need a person" }));
  await flush();
  blocked.mains[2].resolve(decisionJson({ status: "blocked", finalSummary: "need a person" }));
  await flush();
  assert.equal(blocked.tasks.get(blockedRun.taskId ?? "")?.status, "needs-review");
  assert.equal(snapshotOf(blocked.tasks.get(blockedRun.taskId ?? "")).currentReview, null);
  assert.equal(snapshotOf(blocked.tasks.get(blockedRun.taskId ?? "")).reviewQueue.length, 1);
  blocked.host.tryRun({ displayPrompt: "continue" }, blocked.target, {
    resumeTaskId: blockedRun.taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(blocked.mains.filter((item) => item.request.kind === "review").length, 3);
  assert.equal(blocked.attempts.length, 1);
  assert.equal(blocked.tasks.get(blockedRun.taskId ?? "")?.status, "running");
  assert.equal(blocked.tasks.get(blockedRun.taskId ?? "")?.mainAiFailureCount ?? 0, 0);
  blocked.host.stopParent(blockedRun.taskId!);
});

test("retryable synchronous main errors emit one safe reason per retry beyond the old ceiling", async () => {
  let mainCalls = 0;
  const failed = harness({
    adaptMain: () => {
      mainCalls += 1;
      if (mainCalls <= 6) {
        throw Object.assign(new Error(`private diagnostic ${mainCalls}`), { code: mainCalls % 2 ? "ETIMEDOUT" : "ECONNRESET" });
      }
      return undefined;
    },
  });
  const failedRun = failed.host.tryRun({ displayPrompt: "ship the feature" }, failed.target, { schedulingMode: "event_driven" });
  await flush();
  for (let expected = 2; expected < 7; expected += 1) {
    assert.equal(mainCalls, expected);
    assert.equal(failed.retryNotices.length, expected - 1);
    await tickMainWatchdog(failed.host);
  }
  assert.equal(mainCalls, 7);
  assert.equal(failed.mains.length, 1);
  assert.equal(failed.tasks.get(failedRun.taskId ?? "")?.mainAiFailureLimitReached, false);
  assert.equal(failed.tasks.get(failedRun.taskId ?? "")?.status, "running");
  assert.deepEqual(failed.retryNotices.map(({ attempt }) => attempt), [1, 2, 3, 4, 5, 6]);
  failed.retryNotices.forEach(({ attempt, reason }) => {
    assert.match(reason, attempt % 2 ? /超时/ : /连接被重置/);
    assert.doesNotMatch(reason, /private diagnostic/);
  });
  failed.host.stopParent(failedRun.taskId!);
  await failedRun.done;
});

test("停止等待巡检的主任务后，后续巡检不再重试或追加气泡", async () => {
  const env = harness({ adaptMain: () => { throw new Error("temporary failure"); } });
  const run = env.host.tryRun({ displayPrompt: "继续执行" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.retryNotices.length, 1);
  env.host.stopParent(run.taskId!);
  await run.done;
  await tickMainWatchdog(env.host);
  assert.equal(env.tasks.get(run.taskId!)?.status, "stopped");
  assert.equal(env.retryNotices.length, 1);
});

for (const code of ["CODEX_THREAD_HANDOFF_FAILED", "CODEX_THREAD_BUSY", "CODEX_THREAD_WRITER_CONFLICT", "SESSION_RUN_ACTIVE"]) {
  test(`pauses once for ${code} without retrying or consuming review work`, async () => {
    let fail = false;
    const env = harness({ adaptMain: () => {
      if (fail) throw Object.assign(new Error("原会话仍未释放，不能写入"), { code });
      return undefined;
    } });
    const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
    await flush();
    fail = true;
    env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
    await flush();
    const paused = env.tasks.get(run.taskId ?? "")!;
    assert.equal(env.mainCalls(), 2);
    assert.equal(paused.status, "needs-review");
    assert.equal(paused.mainAiFailureCount, 1);
    assert.equal(paused.mainAiFailureLimitReached, false);
    assert.match(paused.finalSummary ?? "", /禁止自动重试/);
    assert.ok(paused.finalSummary?.includes(code));
    assert.match(paused.finalSummary ?? "", /原会话仍未释放/);
    const before = snapshotOf(paused);
    assert.equal(before.reviewQueue.length + Number(Boolean(before.currentReview)), 1);
    assert.equal(await isSettled(run.done), true);
    fail = false;
    env.host.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: run.taskId, resumeRequested: true });
    await flush();
    assert.equal(env.mainCalls(), 3);
    assert.equal(env.attempts.length, 1);
    assert.equal(env.tasks.get(paused.id)?.mainAiFailureCount, 0);
    assert.equal(env.tasks.get(paused.id)?.finalSummary, undefined);
    assert.equal(env.tasks.get(paused.id)?.status, "running");
  });
}

test("finishes a synchronously thrown attempt without hanging the controller", async () => {
  const env = harness({ throwOnStart: true });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 0);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0].outcome, "failed");
  assert.equal(await isSettled(run.done), false);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
});

test("a synchronous attempt startup failure releases the first-reply gate for the next queued attempt", async () => {
  const env = harness({
    maxConcurrency: 2,
    throwOnStart: (request) => request.subtaskId === "alpha",
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.deepEqual(env.reports.map((report) => [report.subtaskId, report.outcome]), [["alpha", "failed"]]);
  assert.deepEqual(env.attempts.map((attempt) => attempt.request.subtaskId), ["beta"]);
  env.host.dispose();
  await run.done;
});

test("rejects continue while a cancelled attempt is still aborting, then restarts it and preserves the existing review", async () => {
  const env = harness({ deferMainAbort: true, deferAttemptAbort: true, maxConcurrency: 2 });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  alpha.resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.find((item) => item.request.kind === "review");
  assert.ok(review);
  const alphaEventId = review.request.reviewEventId;
  assert.equal(env.mainCalls(), 2);
  env.host.stopParent(run.taskId ?? "");
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "stopped");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).parentStopped, true);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).running.some((item) => item.subtaskId === "beta"), true);
  assert.equal(await isSettled(run.done), true);
  assert.equal(await isSettled(continued.done), true);
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.messages.filter((item) => item === "loop-plus-resume-blocked").length, 1);
  assert.equal(env.messages.filter((item) => item === "loop-plus-resumed").length, 0);
  review.releaseAbort(decisionJson({
    status: "accept",
    reviewEventId: alphaEventId,
    subtasks: [subtask("gamma", ["src/gamma.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.some((item) => item.request.subtaskId === "gamma"), false);
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "stopped");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.eventId, alphaEventId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.outcome, "completed");
  beta.resolve({ outcome: "stopped", detail: "aborted late" });
  await flush();
  const queued = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.deepEqual(queued.running.map(item => item.attemptId), [beta.request.attemptId]);
  assert.equal(queued.parentStopped, true);
  assert.equal(queued.currentReview?.eventId, alphaEventId);
  assert.equal(queued.reviewQueue.length, 0);
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.attempts.length, 2);
  assert.equal(await isSettled(continued.done), true);
  assert.equal(env.tasks.get(run.taskId ?? "")?.mainAiFailureCount ?? 0, 0);
  const again = env.host.tryRun({ displayPrompt: "continue again" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  await flush();
  const resumed = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.equal(resumed.parentStopped, false);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(env.mainCalls(), 3);
  assert.equal(env.mains[2]?.request.kind, "review");
  assert.equal(env.mains[2]?.request.reviewEventId, alphaEventId);
  assert.equal(env.attempts.length, 3);
  assert.equal(env.attempts.some((item) => item.request.subtaskId === "gamma"), false);
  assert.deepEqual(env.attempts.filter((item) => item.request.subtaskId === "beta").map(item => item.request.attemptId),
    [beta.request.attemptId, beta.request.attemptId]);
  assert.equal(await isSettled(again.done), false);
  assert.equal(env.tasks.get(run.taskId ?? "")?.currentRound ?? 0, 0);
  assert.equal(env.host.hasController(run.taskId ?? ""), true);
});

test("retains a finished attempt when report writing fails and reviews the queue on explicit continue", async () => {
  let alphaReports = 0;
  const env = harness({
    maxConcurrency: 2,
    recordAttempt: (input) => {
      if (input.subtaskId === "alpha") {
        alphaReports += 1;
        throw new Error("report disk full");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  alpha.resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const taskId = run.taskId ?? "";
  const stored = () => env.tasks.get(taskId);
  env.mains.at(-1)?.resolve(decisionJson({ status: "blocked", finalSummary: "need a person" }));
  await flush();
  assert.equal(alphaReports, 1);
  assert.equal(env.reports.length, 0);
  assert.equal(stored()?.status, "error");
  assert.match(stored()?.finalSummary ?? "", /report disk full/);
  assert.equal(env.messages.filter((item) => item === "loop-plus-report-failed").length, 1);
  assert.equal(env.messages.filter((item) => item === "loop-plus-completed").length, 0);
  assert.equal(env.mainCalls(), 1);
  assert.deepEqual(snapshotOf(stored()).running.map((item) => item.subtaskId), ["beta"]);
  assert.equal(snapshotOf(stored()).currentReview?.subtaskId, "alpha");
  assert.equal(snapshotOf(stored()).currentReview?.outcome, "completed");
  assert.equal(snapshotOf(stored()).currentReview?.detail, "alpha done");
  assert.equal(snapshotOf(stored()).reviewQueue.length, 0);
  assert.equal(stored()?.subTasks.find((item) => item.id === "alpha")?.summary, "alpha done");
  assert.equal(await isSettled(run.done), true);
  assert.equal(stored()?.mainAiFailureCount ?? 0, 0);
  const updatedAt = stored()?.updatedAt;
  env.host.reportAttempt(taskId, {
    subtaskId: "alpha",
    attemptId: alpha.request.attemptId,
    outcome: "failed",
    detail: "duplicate report",
  });
  await flush();
  assert.equal(alphaReports, 1);
  assert.equal(env.reports.length, 0);
  assert.equal(env.mainCalls(), 1);
  assert.equal(snapshotOf(stored()).currentReview?.detail, "alpha done");
  assert.equal(snapshotOf(stored()).reviewQueue.length, 0);
  assert.equal(stored()?.updatedAt, updatedAt);
  assert.equal(stored()?.status, "error");
  beta.resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0]?.subtaskId, "beta");
  assert.equal(snapshotOf(stored()).running.length, 0);
  assert.deepEqual(snapshotOf(stored()).reviewQueue.map((item) => item.subtaskId), ["beta"]);
  assert.equal(snapshotOf(stored()).currentReview?.subtaskId, "alpha");
  assert.equal(stored()?.status, "error");
  assert.equal(env.mainCalls(), 1);
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(stored()?.status, "running");
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.mains[1]?.request.kind, "review");
  assert.deepEqual(env.mains[1]?.request.reviewEventIds, [
    buildLoopPlusFinishEventId("alpha", alpha.request.attemptId),
    buildLoopPlusFinishEventId("beta", beta.request.attemptId),
  ]);
  assert.equal(env.attempts.length, 2);
  assert.equal(await isSettled(continued.done), false);
  env.mains[1]?.resolve(decisionJson({
    status: "accept",
    reviewEventIds: env.mains[1]?.request.reviewEventIds,
    subtasks: [],
  }));
  await flush();
  assert.equal(snapshotOf(stored()).currentReview, null);
  assert.equal(snapshotOf(stored()).reviewQueue.length, 0);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  assert.equal(env.attempts.length, 2);
  assert.equal(stored()?.mainAiFailureCount ?? 0, 0);
  assert.equal(stored()?.currentRound ?? 0, 0);
});

test("turns a communication preparation failure into one visible failed finish", async () => {
  const env = harness({
    prepareCommunication: () => {
      throw new Error("prepare failed");
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.equal(env.attempts.length, 0);
  assert.equal(snapshotOf(task).running.length, 0);
  assert.equal(snapshotOf(task).currentReview?.outcome, "failed");
  assert.equal(snapshotOf(task).currentReview?.detail, "prepare failed");
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0]?.outcome, "failed");
  assert.equal(env.reports[0]?.detail, "prepare failed");
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  assert.equal(task?.status, "running");
  assert.equal(task?.mainAiFailureCount ?? 0, 0);
  assert.equal(await isSettled(run.done), false);
  const attemptId = snapshotOf(task).currentReview?.attemptId ?? "";
  env.host.reportAttempt(run.taskId ?? "", {
    subtaskId: "alpha",
    attemptId,
    outcome: "completed",
    detail: "duplicate prepare",
  });
  await flush();
  assert.equal(env.reports.length, 1);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.detail, "prepare failed");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).reviewQueue.length, 0);
});

test("pauses recoverably when persisting a finish fails and keeps the completion queue", async () => {
  let persistFailures = 0;
  const env = harness({
    beforeUpdateTask: (patch) => {
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (persistFailures === 0 && snapshot?.currentReview?.subtaskId === "alpha") {
        persistFailures += 1;
        throw new Error("persist failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.equal(persistFailures, 1);
  assert.equal(task?.status, "error");
  assert.equal(task?.loopPlusInterruption?.reason, "persistence-failure");
  assert.equal(typeof task?.loopPlusInterruption?.phase, "string");
  assert.match(task?.finalSummary ?? "", /persist failed/);
  assert.equal(snapshotOf(task).running.length, 0);
  assert.equal(snapshotOf(task).currentReview?.subtaskId, "alpha");
  assert.equal(snapshotOf(task).currentReview?.detail, "alpha done");
  const retainedEventId = buildLoopPlusFinishEventId("alpha", env.attempts[0].request.attemptId);
  assert.deepEqual([snapshotOf(task).currentReview, ...snapshotOf(task).reviewQueue]
    .filter((item) => item?.eventId === retainedEventId).map((item) => item?.eventId), [retainedEventId]);
  assert.equal(env.mainCalls(), 1);
  assert.equal(env.closeTabAttemptIds.length, 0, "a failed finish commit retains the subtask tab");
  assert.equal(env.messages.filter((item) => item === "loop-plus-persist-failed").length, 1);
  assert.equal(env.messages.filter((item) => item === "loop-plus-completed").length, 0);
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-persist-failed"), true);
  const diagnostic = env.logs.find((item) => item.event === "loop-plus-persist-failed")?.payload as Record<string, unknown>;
  assert.equal(diagnostic.stage, "finish-commit");
  assert.equal(diagnostic.reason, "exception");
  assert.equal(diagnostic.runningCount, 0);
  assert.equal(diagnostic.reviewCount, 1);
  env.host.reportAttempt(run.taskId ?? "", {
    subtaskId: "alpha",
    attemptId: env.attempts[0].request.attemptId,
    outcome: "failed",
    detail: "second event",
  });
  await flush();
  assert.equal(env.reports.length, 1);
  assert.deepEqual([snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview,
    ...snapshotOf(env.tasks.get(run.taskId ?? "")).reviewQueue]
    .filter((item) => item?.eventId === retainedEventId).map((item) => item?.eventId), [retainedEventId]);
  assert.equal(env.attempts.length, 1, "replaying a completed report does not relaunch the attempt");
  assert.equal(env.closeTabAttemptIds.length, 0);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.detail, "alpha done");
  assert.equal(env.mainCalls(), 1);
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(env.tasks.get(run.taskId ?? "")?.loopPlusInterruption, undefined);
  assert.equal(env.mains[1]?.request.kind, "review");
  assert.equal(env.mains[1]?.request.reviewEventId, buildLoopPlusFinishEventId("alpha", env.attempts[0].request.attemptId));
  assert.deepEqual([snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview,
    ...snapshotOf(env.tasks.get(run.taskId ?? "")).reviewQueue]
    .filter((item) => item?.eventId === retainedEventId).map((item) => item?.eventId), [retainedEventId]);
  assert.equal(env.reports.length, 1);
  assert.equal(env.closeTabAttemptIds.length, 0);
  assert.equal(env.attempts.length, 1);
  assert.equal(await isSettled(continued.done), false);
  assert.equal(env.tasks.get(run.taskId ?? "")?.mainAiFailureCount ?? 0, 0);
});

test("keeps the persisted finish queue when refreshing an in-flight main prompt fails", async () => {
  let failRefresh = false;
  let armedRefreshFailure = false;
  const env = harness({
    maxConcurrency: 2,
    beforeUpdateTask: (patch) => {
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (!armedRefreshFailure && snapshot?.reviewQueue.some((item) => item.subtaskId === "beta")) {
        armedRefreshFailure = true;
        failRefresh = true;
      }
    },
    beforeReadTask: () => {
      if (failRefresh) {
        failRefresh = false;
        throw new Error("refresh failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  alpha.resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  beta.resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  const alphaEventId = buildLoopPlusFinishEventId("alpha", alpha.request.attemptId);
  const betaEventId = buildLoopPlusFinishEventId("beta", beta.request.attemptId);
  assert.equal(task?.status, "running");
  assert.equal(snapshotOf(task).currentReview?.subtaskId, "alpha");
  assert.deepEqual(snapshotOf(task).reviewQueue.map((item) => item.subtaskId), ["beta"]);
  const reviews = env.mains.filter((item) => item.request.kind === "review");
  assert.deepEqual(reviews.at(-1)?.request.reviewEventIds, [alphaEventId],
    "a later finish must remain queued while the in-flight review keeps its captured batch");
  assert.equal(env.logs.some((item) => item.event === "loop-plus-refresh-failed"), true);
  assert.equal(await isSettled(run.done), false);
  assert.equal(task?.mainAiFailureCount ?? 0, 0);
  assert.equal(env.messages.filter((item) => item === "loop-plus-completed").length, 0);
});

test("releases the controller when loop plus completes and ignores late callbacks", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  env.mains[1].resolve(decisionJson({
    status: "accept",
    reviewEventId: env.mains[1].request.reviewEventId,
    subtasks: [],
  }));
  await flush();
  const closeout = env.mains.find((item) => item.request.kind === "closeout");
  assert.ok(closeout);
  closeout.resolve(decisionJson({
    status: "completed",
    answerConclusion: "finished",
    finalSummary: "everything passed",
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    requirementCoverage: [{ name: "scope", passed: true }],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  const stored = () => env.tasks.get(taskId);
  assert.equal(stored()?.status, "completed");
  assert.equal(stored()?.finalSummary, "everything passed");
  assert.equal(snapshotOf(stored()).completed, true);
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.host.hasController(taskId), false);
  assert.equal(env.mainCalls(), 3);
  const updatedAt = stored()?.updatedAt;
  const reportsBefore = env.reports.length;
  env.host.reportAttempt(taskId, {
    subtaskId: "alpha",
    attemptId: env.attempts[0].request.attemptId,
    outcome: "failed",
    detail: "late callback",
  });
  await flush();
  assert.equal(env.host.hasController(taskId), false);
  assert.equal(stored()?.status, "completed");
  assert.equal(stored()?.finalSummary, "everything passed");
  assert.equal(stored()?.updatedAt, updatedAt);
  assert.equal(env.reports.length, reportsBefore);
  assert.equal(snapshotOf(stored()).completed, true);
  assert.equal(snapshotOf(stored()).reviewQueue.length, 0);
  assert.equal(snapshotOf(stored()).currentReview, null);
  const again = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(await isSettled(again.done), true);
  assert.equal(env.host.hasController(taskId), false);
  assert.equal(stored()?.status, "completed");
  assert.equal(stored()?.finalSummary, "everything passed");
  assert.equal(stored()?.updatedAt, updatedAt);
  assert.equal(env.mainCalls(), 3);
  assert.equal(env.attempts.length, 1);
  env.host.stopParent(taskId);
  assert.equal(stored()?.status, "completed");
  assert.equal(snapshotOf(stored()).completed, true);
});

test("parks a pending successor when report writing fails and starts it once after reload", async () => {
  const env = harness({
    maxConcurrency: 1,
    recordAttempt: (input) => {
      if (input.subtaskId === "alpha") {
        throw new Error("report failure");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha"]);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).running.map((item) => item.subtaskId), ["alpha"]);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).pending.map((item) => item.subtaskId), ["beta"]);
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const taskId = run.taskId ?? "";
  const stored = () => env.tasks.get(taskId);
  const parkedId = snapshotOf(stored()).pending[0]?.attemptId ?? "";
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.mainCalls(), 1);
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha"]);
  assert.equal(stored()?.status, "error");
  assert.match(stored()?.finalSummary ?? "", /report failure/);
  assert.equal(stored()?.mainAiFailureCount ?? 0, 0);
  assert.equal(stored()?.currentRound ?? 0, 0);
  assert.deepEqual(stored()?.activeSubtaskIds, []);
  assert.equal(stored()?.subTasks.find((item) => item.id === "beta")?.status, "pending");
  assert.equal(snapshotOf(stored()).currentReview?.subtaskId, "alpha");
  assert.equal(snapshotOf(stored()).currentReview?.detail, "alpha done");
  assert.deepEqual(snapshotOf(stored()).running.map((item) => item.subtaskId), []);
  assert.deepEqual(snapshotOf(stored()).pending.map((item) => item.attemptId), [parkedId]);
  assert.equal(env.messages.filter((item) => item === "loop-plus-report-failed").length, 1);
  assert.equal(env.messages.filter((item) => item === "loop-plus-completed").length, 0);
  assert.equal(env.reports.length, 0);

  const reloaded = env.reloadHost();
  const observed = reloaded.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: taskId });
  await flush();
  assert.equal(await isSettled(observed.done), true);
  assert.equal(reloaded.hasController(taskId), true);
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha"]);
  assert.equal(stored()?.status, "error");
  assert.deepEqual(snapshotOf(stored()).pending.map((item) => item.attemptId), [parkedId]);
  assert.deepEqual(snapshotOf(stored()).running, []);

  const continued = reloaded.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(stored()?.status, "running");
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.mains[1]?.request.kind, "review");
  const alphaEventId = buildLoopPlusFinishEventId("alpha", env.attempts[0].request.attemptId);
  assert.equal(env.mains[1]?.request.reviewEventId, alphaEventId);
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
  assert.equal(env.attempts[1]?.request.attemptId, parkedId);
  assert.equal(await isSettled(continued.done), false);
  env.mains[1]?.resolve(decisionJson({
    status: "accept",
    reviewEventId: alphaEventId,
    subtasks: [],
  }));
  await flush();
  assert.equal(env.mainCalls(), 2);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "beta").length, 1);
  env.attempts[1]?.resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  assert.equal(env.mainCalls(), 3);
  assert.equal(env.mains[2]?.request.kind, "review");
  assert.equal(env.mains[2]?.request.reviewEventId, buildLoopPlusFinishEventId("beta", parkedId));
  assert.equal(env.reports.filter((item) => item.subtaskId === "beta").length, 1);
  assert.equal(env.reports.filter((item) => item.subtaskId === "alpha").length, 0);
  assert.equal(env.attempts.length, 2);
  assert.equal(stored()?.mainAiFailureCount ?? 0, 0);
  assert.equal(stored()?.currentRound ?? 0, 0);
});

test("parks a pending successor when persisting a finish fails", async () => {
  let persistFailures = 0;
  const env = harness({
    maxConcurrency: 1,
    beforeUpdateTask: (patch) => {
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (
        persistFailures === 0
        && snapshot?.currentReview?.subtaskId === "alpha"
        && snapshot.running.some((item) => item.subtaskId === "beta")
      ) {
        persistFailures += 1;
        throw new Error("persist failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.equal(persistFailures, 1);
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.mainCalls(), 1);
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha"]);
  assert.equal(task?.status, "error");
  assert.match(task?.finalSummary ?? "", /persist failed/);
  assert.equal(task?.mainAiFailureCount ?? 0, 0);
  assert.deepEqual(task?.activeSubtaskIds, []);
  assert.equal(task?.subTasks.find((item) => item.id === "beta")?.status, "pending");
  assert.equal(snapshotOf(task).currentReview?.subtaskId, "alpha");
  assert.deepEqual(snapshotOf(task).running, []);
  assert.deepEqual(snapshotOf(task).pending.map((item) => item.subtaskId), ["beta"]);
  assert.equal(env.messages.filter((item) => item === "loop-plus-completed").length, 0);
});

test("五分钟巡检在阻塞复核转为等待后重提可验收批次，保留同级执行", async (context) => {
  const gates: Array<() => void> = [];
  const env = harness({
    maxConcurrency: 2,
    launchDelayMs: (last) => last === null ? 0 : 1,
    delay: () => new Promise((resolve) => {
      gates.push(resolve);
    }),
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  context.mock.timers.enable({ apis: ["setInterval"] } as never);
  context.after(startLoopWaitWatchdog([env.host.checkWaitingTasks, env.host.checkWaitingMainTasks], (error) => { throw error; }));
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(gates.length, 1);
  const parkedId = snapshotOf(env.tasks.get(run.taskId ?? "")).running.find((item) => item.subtaskId === "beta")?.attemptId ?? "";
  assert.notEqual(parkedId, "");
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.find((item) => item.request.kind === "review");
  assert.ok(review);
  review.resolve(decisionJson({ status: "blocked", subtasks: [], finalSummary: "need a person" }));
  await flush();
  const blockReview = env.mains[2];
  assert.match(blockReview.request.prompt, /Bounded blocked review/);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  blockReview.resolve(decisionJson({ status: "blocked", subtasks: [], finalSummary: "need a person" }));
  await flush();
  const taskId = run.taskId ?? "";
  const stored = () => env.tasks.get(taskId);
  assert.equal(await isSettled(run.done), false);
  assert.equal(stored()?.status, "running");
  assert.equal(stored()?.loopPlusBlockReview, undefined);
  assert.deepEqual(snapshotOf(stored()).running.map((item) => item.attemptId), [parkedId]);
  assert.equal(snapshotOf(stored()).currentReview?.eventId, review.request.reviewEventId);
  context.mock.timers.tick(299_999);
  await flush();
  assert.equal(env.mains.length, 3);
  context.mock.timers.tick(1);
  await flush();
  assert.equal(env.mains.length, 4);
  assert.deepEqual(env.mains[3].request.reviewEventIds, review.request.reviewEventIds);
  gates.shift()?.();
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
  assert.equal(env.attempts[1]?.request.attemptId, parkedId);
  env.attempts[1].resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  assert.deepEqual(env.mains[3].request.reviewEventIds, review.request.reviewEventIds);
  env.mains[3].resolve(decisionJson({ status: "accept", reviewEventId: review.request.reviewEventId, subtasks: [] }));
  await flush();
  assert.deepEqual(env.mains[4].request.reviewEventIds, [attemptEvent(env.attempts[1])]);
  env.mains[4].resolve(completedDecision({ reviewEventId: attemptEvent(env.attempts[1]) }));
  await run.done;
  assert.equal(stored()?.status, "completed");
});

test("does not start a paused reservation when continue races its launch delay", async () => {
  const gates: Array<() => void> = [];
  const env = harness({
    maxConcurrency: 2,
    launchDelayMs: (last) => last === null ? 0 : 1,
    delay: () => new Promise((resolve) => {
      gates.push(resolve);
    }),
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const parkedId = snapshotOf(env.tasks.get(run.taskId ?? "")).running.find((item) => item.subtaskId === "beta")?.attemptId ?? "";
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.find((item) => item.request.kind === "review");
  assert.ok(review);
  review.resolve(decisionJson({ status: "blocked", subtasks: [], finalSummary: "need a person" }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(gates.length, 1);
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: run.taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(env.attempts.length, 1);
  for (let guard = 0; guard < 5 && gates.length > 0; guard += 1) {
    gates.shift()?.();
    await flush();
  }
  assert.equal(gates.length, 0);
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
  assert.equal(env.attempts[1]?.request.attemptId, parkedId);
  assert.equal(env.mains.filter((item) => item.request.reviewEventId === review.request.reviewEventId).length, 2);
  assert.equal(await isSettled(continued.done), false);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
});

test("keeps an in-flight completion queued while paused without starting the successor", async () => {
  const env = harness({
    maxConcurrency: 2,
    recordAttempt: (input) => {
      if (input.subtaskId === "alpha") {
        throw new Error("report failure");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [
      subtask("alpha", ["src/alpha.ts"]),
      subtask("beta", ["src/beta.ts"]),
      subtask("gamma", ["src/gamma.ts"]),
    ],
  }));
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  alpha.resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const taskId = run.taskId ?? "";
  const stored = () => env.tasks.get(taskId);
  const parkedId = snapshotOf(stored()).pending[0]?.attemptId ?? "";
  assert.equal(await isSettled(run.done), true);
  assert.equal(env.mainCalls(), 1);
  assert.equal(stored()?.status, "error");
  assert.deepEqual(snapshotOf(stored()).running.map((item) => item.subtaskId), ["beta"]);
  assert.deepEqual(snapshotOf(stored()).pending.map((item) => item.attemptId), [parkedId]);
  assert.equal(snapshotOf(stored()).currentReview?.subtaskId, "alpha");
  assert.equal(env.attempts.length, 2);
  beta.resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.equal(env.mainCalls(), 1);
  assert.equal(stored()?.status, "error");
  assert.deepEqual(stored()?.activeSubtaskIds, []);
  assert.equal(stored()?.subTasks.find((item) => item.id === "gamma")?.status, "pending");
  assert.deepEqual(snapshotOf(stored()).running, []);
  assert.deepEqual(snapshotOf(stored()).pending.map((item) => item.attemptId), [parkedId]);
  assert.equal(snapshotOf(stored()).currentReview?.subtaskId, "alpha");
  assert.deepEqual(snapshotOf(stored()).reviewQueue.map((item) => item.subtaskId), ["beta"]);
  assert.equal(env.reports.filter((item) => item.subtaskId === "beta").length, 1);
  const continued = env.host.tryRun({ displayPrompt: "continue" }, env.target, {
    resumeTaskId: taskId,
    resumeRequested: true,
  });
  await flush();
  assert.equal(env.attempts.filter((item) => item.request.attemptId === parkedId).length, 1);
  assert.equal(env.attempts.length, 3);
  const alphaEventId = buildLoopPlusFinishEventId("alpha", alpha.request.attemptId);
  const betaEventId = buildLoopPlusFinishEventId("beta", beta.request.attemptId);
  assert.deepEqual(env.mains[1]?.request.reviewEventIds, [alphaEventId, betaEventId]);
  env.mains[1]?.resolve(decisionJson({
    status: "accept",
    reviewEventIds: [alphaEventId, betaEventId],
    subtasks: [],
  }));
  await flush();
  assert.equal(snapshotOf(stored()).currentReview, null);
  assert.equal(snapshotOf(stored()).reviewQueue.length, 0);
  assert.equal(env.mains.filter((item) => item.request.kind === "review").length, 1);
  const gamma = env.attempts.find((item) => item.request.attemptId === parkedId);
  assert.ok(gamma);
  gamma.resolve({ outcome: "completed", detail: "gamma done" });
  await flush();
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "gamma").length, 1);
  assert.equal(env.reports.filter((item) => item.subtaskId === "gamma").length, 1);
  assert.equal(env.mains.filter((item) => item.request.reviewEventId === buildLoopPlusFinishEventId("gamma", parkedId)).length, 1);
  assert.equal(await isSettled(continued.done), false);
  assert.equal(stored()?.mainAiFailureCount ?? 0, 0);
  assert.equal(stored()?.status, "running");
});

for (const status of ["wait", "dispatch"] as const) {
  test(`applies an allowed ${status} once when a review arrives during the main request`, async () => {
    const env = harness({ maxConcurrency: 2 });
    const run = env.host.tryRun({ displayPrompt: "晚到的验收优先" }, env.target, { schedulingMode: "event_driven" });
    const taskId = run.taskId!;
    await flush();
    env.host.submitUserMessage(taskId, "核对新需求");
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("first", ["src/first.ts"])] }));
    await flush();
    const planning = env.mains[1];
    assert.equal(planning.request.kind, "user");
    const attempt = env.attempts[0];
    attempt.resolve({ outcome: "completed", detail: "交付待验收" });
    await flush();
    env.host.submitUserMessage(taskId, "第二条");
    env.host.submitUserMessage(taskId, "第三条");
    planning.resolve(decisionJson(status === "wait" ? { status } : { status, subtasks: [subtask("stale", ["src/stale.ts"])] }));
    await flush();
    assert.deepEqual(env.mains[2]?.request.reviewEventIds, [buildLoopPlusFinishEventId("first", attempt.request.attemptId)]);
    assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, ["第二条", "第三条"]);
    assert.deepEqual(env.attempts.map(item => item.request.subtaskId), ["first"]);
    assert.deepEqual(snapshotOf(env.tasks.get(taskId)).pending.map(item => item.subtaskId), status === "wait" ? [] : ["stale"]);
    assert.equal(env.logs.some(item => item.event === "loop-plus-protocol-miss"), false);
    assert.equal(env.logs.some(item => item.event === "loop-plus-main-decision-superseded"), false);
    env.host.stopParent(taskId);
    await run.done;
  });
}

for (const status of ["wait", "dispatch"] as const) {
  test(`commits frozen report receipts with ${status} before reviewing a late delivery`, async () => {
    const env = harness({ maxConcurrency: 3 });
    const run = env.host.tryRun({ displayPrompt: "确认报告并处理晚到验收" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      dependentSubtask("report", [], false), dependentSubtask("delivery", []), dependentSubtask("later-report", [], false),
    ] }));
    await flush();
    const [report, delivery, laterReport] = env.attempts;
    report.resolve({ outcome: "completed", detail: "本轮可见报告" });
    await flush();
    const frozen = env.mains[1];
    assert.deepEqual(frozen.request.reportEventIds, [attemptEvent(report)]);
    delivery.resolve({ outcome: "completed", detail: "晚到验收" });
    laterReport.resolve({ outcome: "completed", detail: "未见报告" });
    await flush();
    frozen.resolve(decisionJson({ status, reportEventIds: [attemptEvent(report)],
      ...(status === "dispatch" ? { subtasks: [dependentSubtask("extra", [])] } : {}),
    }));
    await flush();
    const snapshot = snapshotOf(env.tasks.get(run.taskId!));
    assert.deepEqual(snapshot.reportQueue?.map(item => item.eventId), [attemptEvent(laterReport)]);
    assert.deepEqual(env.mains[2]?.request.reviewEventIds, [attemptEvent(delivery)]);
    assert.equal(env.attempts.filter(item => item.request.subtaskId === "extra").length, 0);
    assert.deepEqual(snapshot.pending.map(item => item.subtaskId), status === "dispatch" ? ["extra"] : []);
    assert.equal(env.logs.some(item => item.event === "loop-plus-protocol-miss"), false);
    env.host.stopParent(run.taskId!);
    await run.done;
  });
}

test("native supplements cover duplicate FIFO occurrences only when the same valid main decision applies", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  const received: string[] = [];
  const task = env.tasks.get(id)!;
  const nativeRun: InteractiveTabRun = { runId: "native-main", tabId: env.target.tabId, cli: task.cli,
    sessionId: task.sessionId ?? null, prompt: task.rootPrompt, startedAt: 1, stopped: false,
    taskRole: "main", loopTaskId: id, loopRound: 1, messageTarget: [],
    stop: () => assert.fail("supplement must not stop"), appendPromptReady: true,
    appendPrompt: async input => { received.push(input.displayPrompt); assert.match(input.modelPrompt, /冻结/); } };
  const nativeAppend = createLoopSupplementAppender({ runs: new Map([[env.target.tabId, nativeRun]]),
    getTab: () => ({ id: env.target.tabId, cli: task.cli, sessionId: env.target.sessionId,
      loopTaskId: id, sessionIdByCli: {}, createdAt: 1 }),
    readTask: taskId => env.tasks.get(taskId) ?? null, workspaceKey: () => task.workspaceKey });
  for (let index = 0; index < 2; index++) {
    assert.equal(env.host.submitSupplementalRequirement(id, "相同正文"), "live");
    assert.equal(await env.host.appendSupplementToCurrentMain(id, "相同正文", nativeAppend), true);
  }
  assert.deepEqual(received, ["相同正文", "相同正文"]);
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, received, "native receipts do not delete durable messages");
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].abortCount, 0);
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, []);
  assert.deepEqual(env.tasks.get(id)?.supplementalRequirements, ["keep the public API stable", ...received], "original requirements remain recoverable");
  assert.equal(env.mains.length, 1, "accepted supplements do not start a new user turn");
  assert.equal(env.attempts.length, 1);
  env.host.stopParent(id);
  await run.done;
});

test("native append never acknowledges an earlier uncovered queue item", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  env.host.submitUserMessage(id, "更早待处理");
  env.host.submitSupplementalRequirement(id, "后到补充");
  assert.equal(await env.host.appendSupplementToCurrentMain(id, "后到补充", async () => true), true);
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["更早待处理", "后到补充"]);
  assert.equal(env.mains[1].request.kind, "user");
  assert.match(env.mains[1].request.prompt, /1\. 更早待处理[\s\S]*2\. 后到补充/);
  env.host.stopParent(id);
  await run.done;
});

test("out-of-order confirmations with identical text cannot acknowledge a different occurrence", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  const first = deferred<boolean>();
  const second = deferred<boolean>();
  env.host.submitSupplementalRequirement(id, "重复");
  const a = env.host.appendSupplementToCurrentMain(id, "重复", async () => first.promise);
  env.host.submitSupplementalRequirement(id, "重复");
  const b = env.host.appendSupplementToCurrentMain(id, "重复", async () => second.promise);
  second.resolve(true);
  await b;
  first.resolve(true);
  await a;
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["重复"], "only the first covered occurrence is consumed");
  assert.equal(env.mains[1].request.kind, "user");
  env.host.stopParent(id);
  await run.done;
});

for (const failure of ["unavailable", "rejected"] as const) {
  test(`native ${failure} preserves durable fallback and a host reload`, async () => {
    const env = harness();
    const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
    const id = run.taskId!;
    await flush();
    env.host.submitSupplementalRequirement(id, "可恢复补充");
    assert.equal(await env.host.appendSupplementToCurrentMain(id, "可恢复补充", async () => {
      if (failure === "rejected") throw new Error("native rejection");
      return false;
    }), false);
    const persisted = JSON.parse(JSON.stringify(env.tasks.get(id))) as LoopTaskRecord;
    assert.deepEqual(snapshotOf(persisted).userMessageQueue, ["可恢复补充"]);
    assert.deepEqual(persisted.supplementalRequirements, ["keep the public API stable", "可恢复补充"]);
    assert.equal(await env.reloadHost().appendSupplementToCurrentMain(id, "可恢复补充", async () => assert.fail("no active invocation after reload")), false);
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
    await flush();
    assert.match(env.mains[1].request.prompt, /可恢复补充/);
    assert.equal(env.mains[0].abortCount, 0);
    env.host.stopParent(id);
    await run.done;
  });
}

test("a late native confirmation cannot acknowledge a replacement main invocation", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  env.host.submitSupplementalRequirement(id, "晚到回执");
  const receipt = deferred<boolean>();
  const append = env.host.appendSupplementToCurrentMain(id, "晚到回执", async () => receipt.promise);
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  assert.equal(env.mains[1].request.kind, "user");
  receipt.resolve(true);
  assert.equal(await append, false);
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["晚到回执"]);
  env.host.stopParent(id);
  await run.done;
});

test("a failed main retains a natively accepted supplement until a later valid decision", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  env.host.submitSupplementalRequirement(id, "失败后保留");
  assert.equal(await env.host.appendSupplementToCurrentMain(id, "失败后保留", async () => true), true);
  env.mains[0].reject(new Error("transport disconnected"));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["失败后保留"]);
  assert.match(env.mains[1].request.prompt, /失败后保留/);
  env.host.stopParent(id);
  await run.done;
});

test("native supplements preserve frozen review IDs, report scope and late-event ordering", async () => {
  const env = harness({ maxConcurrency: 2 });
  const run = env.host.tryRun({ displayPrompt: "冻结验收" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/a.ts"]), subtask("beta", ["src/b.ts"])] }));
  await flush();
  const [first, later] = env.attempts;
  first.resolve({ outcome: "completed", detail: "第一项完成" });
  await flush();
  const review = env.mains[1];
  assert.equal(review.request.kind, "review");
  const frozenIds = [...(review.request.reviewEventIds ?? [])];
  const frozenReports = [...(review.request.reportEventIds ?? [])];
  env.host.submitSupplementalRequirement(id, "保留冻结边界");
  assert.equal(await env.host.appendSupplementToCurrentMain(id, "保留冻结边界", async () => true), true);
  later.resolve({ outcome: "completed", detail: "后到交付" });
  await flush();
  assert.deepEqual(review.request.reviewEventIds, frozenIds);
  assert.deepEqual(review.request.reportEventIds ?? [], frozenReports);
  assert.equal(review.abortCount, 0);
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["保留冻结边界"]);
  review.resolve(decisionJson({ status: "accept", reviewEventIds: frozenIds }));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, []);
  assert.deepEqual(env.mains[2].request.reviewEventIds, [attemptEvent(later)], "late event remains the next acceptance batch");
  assert.equal(env.tasks.get(id)?.status, "running");
  env.host.stopParent(id);
  await run.done;
});

test("closeout cannot finish while a native supplement receipt is still pending", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成门禁" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/a.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "交付" });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventIds: env.mains[1].request.reviewEventIds }));
  await flush();
  const closeout = env.mains[2];
  assert.equal(closeout.request.kind, "closeout");
  env.host.submitSupplementalRequirement(id, "收口时新增需求");
  const receipt = deferred<boolean>();
  const append = env.host.appendSupplementToCurrentMain(id, "收口时新增需求", async () => receipt.promise);
  closeout.resolve(completedDecision());
  await flush();
  assert.notEqual(env.tasks.get(id)?.status, "completed");
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["收口时新增需求"]);
  receipt.resolve(true);
  assert.equal(await append, false);
  assert.equal(closeout.abortCount, 0);
  env.host.stopParent(id);
  await run.done;
});

test("stopping during native append preserves the message and prevents confirmation", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "原任务" }, env.target, { schedulingMode: "event_driven" });
  const id = run.taskId!;
  await flush();
  env.host.submitSupplementalRequirement(id, "停止竞态");
  const receipt = deferred<boolean>();
  const append = env.host.appendSupplementToCurrentMain(id, "停止竞态", async () => receipt.promise);
  env.host.stopParent(id);
  receipt.resolve(true);
  assert.equal(await append, false);
  await run.done;
  assert.deepEqual(snapshotOf(env.tasks.get(id)).userMessageQueue, ["停止竞态"]);
  assert.equal(env.mains.length, 1);
});

test("reads user messages that arrived during the main task together, then waits or dispatches", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].request.kind, "initial");
  assert.equal(env.host.submitUserMessage(run.taskId ?? "", "while planning"), true);
  assert.equal(env.host.submitUserMessage(run.taskId ?? "", "also while planning"), true);
  assert.equal(env.mains.length, 1);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).userMessageQueue, [
    "while planning",
    "also while planning",
  ]);

  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const firstUser = env.mains.filter((item) => item.request.kind === "user");
  assert.equal(firstUser.length, 1);
  assert.match(firstUser[0].request.prompt, /1\. while planning/);
  assert.match(firstUser[0].request.prompt, /2\. also while planning/);
  assert.equal(env.messages.includes("loop-plus-user-messages"), true);
  firstUser[0].resolve(decisionJson({ status: "wait" }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0].request.subtaskId, "alpha");
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).userMessageQueue, []);
  assert.equal(env.mains.filter((item) => item.request.kind === "user").length, 1);

  assert.equal(env.host.hasController(run.taskId ?? ""), true);
  assert.equal(env.host.submitSupplementalRequirement(run.taskId ?? "", "start the follow-up"), "live");
  assert.equal(env.host.hasController(run.taskId ?? ""), true, "live supplement remains owned by the existing controller");
  await flush();
  const followUp = env.mains.filter((item) => item.request.kind === "user");
  assert.equal(followUp.length, 2, "the existing controller consumes exactly one additional user turn");
  assert.equal(followUp.length, 2);
  assert.match(followUp[1].request.prompt, /start the follow-up/);
  assert.equal(followUp[1].request.prompt.includes("while planning"), false);
  assert.deepEqual(env.tasks.get(run.taskId ?? "")?.supplementalRequirements, ["keep the public API stable", "start the follow-up"]);
  followUp[1].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
});

test("ignores a legacy failure-limit marker, retains queued user speech, and keeps stopped tasks asleep", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  assert.ok(task);
  task.mainAiFailureLimitReached = true;
  assert.equal(env.host.submitUserMessage(run.taskId ?? "", "continue despite legacy failure marker"), true);
  await flush();
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1].request.prompt.includes("continue despite legacy failure marker"), true);
  task.mainAiFailureLimitReached = false;
  env.host.stopParent(run.taskId ?? "");
  await flush();
  const mainsBefore = env.mains.length;
  assert.equal(env.host.submitSupplementalRequirement(run.taskId ?? "", "after stop"), "rejected");
  await flush();
  assert.equal(env.mains.length, mainsBefore);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).userMessageQueue.includes("after stop"), false);

  const reloaded = env.reloadHost();
  assert.equal(reloaded.submitSupplementalRequirement(run.taskId ?? "", "without a live controller"), "rejected");
  const running = env.tasks.get(run.taskId ?? "");
  assert.ok(running);
  running.status = "running";
  const snapshot = snapshotOf(running);
  snapshot.parentStopped = false;
  snapshot.completed = false;
  running.loopPlus = snapshot;
  assert.equal(reloaded.submitSupplementalRequirement(run.taskId ?? "", "stored while the controller is gone"), "stored");
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId ?? "")).userMessageQueue, [
    "continue despite legacy failure marker",
    "stored while the controller is gone",
  ]);
  assert.deepEqual(env.tasks.get(run.taskId ?? "")?.supplementalRequirements, ["keep the public API stable", "stored while the controller is gone"]);
  assert.equal(env.mains.length, mainsBefore);
});


test("posts the communication file when a Loop+ subtask starts and finishes", async () => {
  const notices: LoopPlusSubtaskChatNotice[] = [];
  const env = harness({
    prepareCommunication: (_task, subtask) => `/tmp/loop-plus/${subtask.id}.md`,
    appendSubtaskChat: (_target, notice) => {
      notices.push(notice);
    },
  });
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.phase, "started");
  assert.equal(notices[0]?.subtaskId, "alpha");
  assert.equal(notices[0]?.communicationFile, "/tmp/loop-plus/alpha.md");
  assert.equal(env.attempts[0]?.request.communicationFile, "/tmp/loop-plus/alpha.md");
  env.attempts[0]?.resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  assert.equal(notices.length, 2);
  assert.equal(notices[1]?.phase, "finished");
  assert.equal(notices[1]?.runStatus, "end");
  assert.equal(notices[1]?.assistantContent, "alpha done");
  assert.equal(notices[1]?.communicationFile, "/tmp/loop-plus/alpha.md");
  assert.equal(env.mains.some((item) => item.request.kind === "review"), true);
});

test("still accepts a finished Loop+ subtask when the chat notice fails", async () => {
  const env = harness({
    prepareCommunication: () => "/tmp/loop-plus/alpha.md",
    appendSubtaskChat: () => {
      throw new Error("chat down");
    },
  });
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  env.attempts[0]?.resolve({ outcome: "failed", detail: "boom" });
  await flush();
  assert.equal(env.logs.some((item) => item.event === "loop-plus-chat-failed"), true);
  assert.equal(env.mains.some((item) => item.request.kind === "review"), true);
});

test("keeps correcting structured Loop+ validation failures without dispatching invalid decisions", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains[0]?.request.kind, "initial");

  env.mains[0].resolve(decisionJson({ status: "unknown", subtasks: [] }));
  await flush();
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 1);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(env.mains[1]?.request.kind, "continue");
  assert.match(env.mains[1].request.prompt, /validation\.status\.invalid/);

  const nextMainIndex = await continueProtocolRejections(env, run, 0, decisionJson({ status: "unknown", subtasks: [] }), true);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 6);
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  env.mains[nextMainIndex].resolve(directCompletionDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(env.messages.includes("loop-plus-completed"), true);
});

test("continues past the old retry ceiling for format, field or state failures", async (context) => {
  for (const [response, reason, discarded] of [
    ["Codex context summary without a decision object", /format\.ObjectNotFound/, /Codex context summary/],
    ['{"status":"unknown"}', /validation\.status\.invalid/, /"status":"unknown"/],
    [decisionJson({ status: "wait", reportEventIds: ["stale-report"] }), /state\.report_batch\.mismatch/, /stale-report/],
    [decisionJson({ status: "dispatch", controls: [{ id: "new-audit" }] }), /InvalidSubtaskCount/, /new-audit/],
  ] as const) {
    const env = protocolHarness(context);
    const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(response);
    await flush();
    assert.equal(env.mains.length, 2);
    assert.match(env.mains[1].request.prompt, /Loop\+ 继续执行/);
    assert.match(env.mains[1].request.prompt, reason);
    assert.doesNotMatch(env.mains[1].request.prompt, discarded);
    assert.equal(env.mains[1].request.taskId, run.taskId);
    assert.equal(env.mains[1].request.target, env.target);
    assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
    assert.equal(await isSettled(run.done), false);
    assert.equal(env.messages.includes("loop-plus-resumed"), false);
    const nextMainIndex = await continueProtocolRejections(env, run, 0, response, true);
    assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
    assert.match(env.mains[nextMainIndex].request.prompt, reason);
    assert.doesNotMatch(env.mains[nextMainIndex].request.prompt, discarded);
    const resumed = env.mains[nextMainIndex];
    assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
    resumed.resolve(directCompletionDecision());
    await run.done;
    assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
    assert.equal(env.attempts.length, 0);
  }
});

test("stops the automatic continuation without launching another main request", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve('回复前言 {"status":');
  await flush();
  assert.equal(env.mains.length, 2);
  assert.match(env.mains[1].request.prompt, /format\./);
  assert.doesNotMatch(env.mains[1].request.prompt, /回复前言|\{"status":$/);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "stopped");
  assert.equal(env.mains[1].abortCount, 1);
  assert.equal(env.mains.length, 2);
});

test("persistent malformed output keeps requesting corrected decisions past the old retry ceiling", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve('{\n  "status" "synthetic-first-secret"\n}');
  await flush();
  assert.match(env.mains[1].request.prompt, /format\.ColonExpected/);
  assert.match(env.mains[1].request.prompt, /第 2 行第 12 列/);
  assert.match(env.mains[1].request.prompt, /检查属性名后是否缺少冒号/);
  assert.doesNotMatch(env.mains[1].request.prompt, /synthetic-first-secret/);
  const nextMainIndex = await continueProtocolRejections(env, run, 0, (main, rejection) => {
    assert.match(main.request.prompt, /format\./);
    return rejection === 2 ? '{"status":"synthetic-second-secret", /* unclosed' : "synthetic-invalid-secret";
  }, true);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.match(env.mains[nextMainIndex].request.prompt, /format\.ObjectNotFound/);
  assert.doesNotMatch(env.mains[nextMainIndex].request.prompt, /synthetic-(first|second)-secret|synthetic-invalid-secret/);
  const rejections = env.logs.filter((item) => item.event === "loop-plus-protocol-miss").map((item) => item.payload);
  assert.deepEqual(rejections.slice(0, 2), [
    {
      taskId: run.taskId, held: false, protocolFailureCount: 1, rejectionKind: "format",
      reasonCode: "format.ColonExpected", dispatchWindow: "closed", attemptState: "first",
    },
    {
      taskId: run.taskId, held: false, protocolFailureCount: 2, rejectionKind: "format",
      reasonCode: "format.UnexpectedEndOfComment", dispatchWindow: "closed", attemptState: "retry",
    },
  ]);
  assert.equal(rejections.length, 6);
  assert.deepEqual(rejections.slice(2).map((item) => (item as { protocolFailureCount: number }).protocolFailureCount), [3, 4, 5, 6]);
  assert.deepEqual(env.logs.filter((item) => item.event === "loop-plus-protocol-recovery")
    .map((item) => (item.payload as { result: string }).result),
  Array(6).fill("continuation_requested"));
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  assert.doesNotMatch(JSON.stringify(env.logs), /synthetic-(first|second)-secret|synthetic-invalid-secret/);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("subtask validation logs controlled field metadata and continues without private decision text", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(JSON.stringify({
    status: "dispatch",
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 },
    subtasks: [{ id: "private-id", title: "private title", prompt: "private prompt", progressWeightPercent: 10, dependsOn: "private path" }],
  }));
  await flush();
  assert.equal(env.mains.length, 2);
  assert.match(env.mains[1].request.prompt, /InvalidSubtaskDependencies[\s\S]*dispatch\.subtasks\[0\]\.dependsOn/);
  assert.doesNotMatch(env.mains[1].request.prompt, /private-id|private title|private prompt|private path/);
  assert.deepEqual(env.logs.filter((item) => item.event === "loop-plus-protocol-miss")[0]?.payload, {
    taskId: run.taskId, held: false, protocolFailureCount: 1, rejectionKind: "validation",
    reasonCode: "validation.subtasks.InvalidSubtaskDependencies", fieldPath: "dispatch.subtasks[0].dependsOn",
    dispatchWindow: "closed", attemptState: "first",
  });
  assert.doesNotMatch(JSON.stringify(env.logs), /private-id|private title|private prompt|private path/);
  env.mains[1].resolve(directCompletionDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
});

test("automatically corrects unlinked supplemental work and dispatches it without consuming review early", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "实现并交付报告" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("feature", ["src/feature.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "实现和针对性测试通过" });
  await flush();
  const review = env.mains[1];
  const eventId = review.request.reviewEventId;
  const rejected = decisionJson({
    status: "accept", reviewEventId: eventId,
    reviews: [{ reviewEventId: eventId, acceptance: "passed", reason: "实现及测试符合要求" }],
    subtasks: [subtask("independent-research", ["reports/research.md"])],
  });
  review.resolve(rejected);
  await flush();
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(env.attempts.length, 1);
  assert.equal(env.acceptanceFeedback.length, 0);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).currentReview?.eventId, eventId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts[0].disposition, "finished");
  const retry = env.mains[2];
  assert.equal(retry.request.kind, "review");
  assert.match(retry.request.prompt, /validation\.accept\.unlinked_subtasks/);
  assert.match(retry.request.prompt, /independentSubtaskIds/);
  assert.doesNotMatch(retry.request.prompt, /independent-research/);
  assert.deepEqual(env.logs.find((item) => item.event === "loop-plus-protocol-miss")?.payload, {
    taskId: run.taskId, held: true, protocolFailureCount: 1, rejectionKind: "validation",
    reasonCode: "validation.accept.unlinked_subtasks", fieldPath: "subtasks", dispatchWindow: "closed", attemptState: "first",
  });
  assert.match(retry.request.modelPrompt, /依据上方当前调度快照继续同一任务/);
  const corrected = JSON.parse(rejected);
  corrected.independentSubtaskIds = ["independent-research"];
  retry.resolve(JSON.stringify(corrected));
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.equal(env.attempts[1].request.subtaskId, "independent-research");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts[0].acceptance, "passed");
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-protocol-recovery"
    && (item.payload as { result?: string }).result === "recovered"), true);
  env.attempts[1].resolve({ outcome: "completed", detail: "报告和来源检查通过" });
  await flush();
  const finalReview = env.mains[3];
  assert.doesNotMatch(finalReview.request.prompt, /Loop\+ 继续执行/);
  finalReview.resolve(completedDecision({ reviewEventId: finalReview.request.reviewEventId }));
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
});

test("dispatches follow-ups from a mixed acceptance batch without a remaining-goal inventory", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  const specs = ["alpha", "beta", "gamma", "delta"].map(subtaskId => ({ subtaskId, attemptId: subtaskId + "-1" }));
  scheduler.dispatch(specs);
  for (const spec of specs) scheduler.finish({ ...spec, outcome: "completed" });
  const task = baseTask("coverage-batch", scheduler.snapshot());
  task.subTasks = specs.map(({ subtaskId }) => ({
    id: subtaskId, title: subtaskId, status: "completed" as const, updatedAt: 1,
  }));
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, { resumeTaskId: task.id });
  await flush();
  const eventIds = specs.map(spec => buildLoopPlusFinishEventId(spec.subtaskId, spec.attemptId));
  assert.deepEqual(env.mains[0].request.reviewEventIds, eventIds);
  const links = [["follow-a", "follow-b", "follow-c"], [], ["follow-d"], ["follow-e"]];
  const ids = links.flat();
  const reply = decisionJson({
    status: "accept", reviewEventIds: eventIds,
    reviews: eventIds.map((reviewEventId, index) => ({ reviewEventId, acceptance: "passed", subtaskIds: links[index] })),
    subtasks: ids.map(id => subtask(id, [id + ".ts"])),
  });
  env.mains[0].resolve(reply);
  await flush();
  const saved = snapshotOf(env.tasks.get(task.id));
  assert.deepEqual(saved.seenAttempts.filter(item => item.acceptance === "passed").map(item => item.subtaskId), specs.map(spec => spec.subtaskId));
  assert.deepEqual(env.attempts.map(attempt => attempt.request.subtaskId), ids);
  assert.equal(env.acceptanceFeedback.length, 4);
  env.host.stopParent(task.id);
  await run.done;
});

test("legacy advisory references do not overwrite the explicit next step after review", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成交付" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("feature", ["src/feature.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "交付已完成" });
  await flush();
  const eventId = env.mains[1].request.reviewEventId;
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: eventId,
    reviews: [{ reviewEventId: eventId, acceptance: "passed" }],
    nextStepPlan: { objective: "保留已有计划" },
    remainingGoalAssessment: { requirements: [{ requirement: "核对兼容性", disposition: "covered",
      reason: "之前有相关工作", subtaskIds: ["no-longer-active"] }] },
  }));
  await flush();
  const task = env.tasks.get(run.taskId!)!;
  assert.equal(snapshotOf(task).seenAttempts[0].acceptance, "passed");
  assert.equal(env.acceptanceFeedback.length, 1);
  assert.deepEqual(task.loopPlusNextStepPlan, { objective: "保留已有计划" });
  assert.equal(env.logs.some(entry => entry.event === "loop-plus-protocol-miss"), false);
  env.host.stopParent(task.id);
  await run.done;
});

test("continues the frozen review when a reprompt target finishes during the main turn", async () => {
  const env = harness({ maxConcurrency: 2 });
  const run = env.host.tryRun({ displayPrompt: "完成两个交付" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch", subtasks: [subtask("metadata", ["src/metadata.ts"]), subtask("card-ui", ["src/card.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "元数据已完成" });
  await flush();
  const original = env.mains[1];
  const eventId = original.request.reviewEventId;
  assert.ok(eventId);
  env.attempts[1].resolve({ outcome: "completed", detail: "卡片已完成" });
  await flush();
  const accepted = { status: "accept", reviewEventId: eventId };
  original.resolve(decisionJson({
    ...accepted,
    controls: [{ id: "card-ui", action: "reprompt", title: "检查卡片", prompt: "核对最新展示结果" }],
  }));
  await flush();
  const resumed = env.mains[2];
  assert.equal(resumed.request.taskId, run.taskId);
  assert.deepEqual(resumed.request.reviewEventIds, original.request.reviewEventIds);
  assert.match(resumed.request.prompt, /Loop\+ 继续执行/);
  assert.match(resumed.request.prompt, /state\.controls\.unavailable/);
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).reviewQueue[0].subtaskId, "card-ui");
  assert.equal(env.acceptanceFeedback.length, 0);
  assert.equal(env.attempts.length, 2);
  assert.deepEqual(env.abortedAttemptIds, []);
  resumed.resolve(decisionJson(accepted));
  await flush();
  const nextReview = env.mains[3];
  assert.equal(nextReview.request.reviewEventId, buildLoopPlusFinishEventId("card-ui", env.attempts[1].request.attemptId));
  assert.doesNotMatch(nextReview.request.prompt, /Loop\+ 继续执行/);
  nextReview.resolve(completedDecision({ reviewEventId: nextReview.request.reviewEventId }));
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
  assert.equal(env.attempts.length, 2);
});

test("corrects contradictory completion ids and completes from the preserved acceptance batch", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "完成实现" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("feature", ["src/feature.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "全部要求及验证完成" });
  await flush();
  const eventId = env.mains[1].request.reviewEventId;
  env.mains[1].resolve(completedDecision({ reviewEventId: "stale-event" }));
  await flush();
  const retry = env.mains[2];
  assert.match(retry.request.prompt, /state\.review_batch\.mismatch/);
  assert.ok(retry.request.prompt.includes(eventId ?? ""));
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(env.attempts.length, 1);
  retry.resolve(completedDecision({ reviewEventId: eventId }));
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
});

test("accepted block review clears prior protocol diagnostics without a retry ceiling", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "完成实现" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("feature", ["src/feature.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "实现完成，外部验收环境尚不可用" });
  await flush();
  const taskId = run.taskId ?? "";
  const eventId = env.mains[1].request.reviewEventId;
  env.mains[1].resolve(completedDecision({ reviewEventId: "stale-event" }));
  await flush();
  assert.match(env.mains[2].request.prompt, /Loop\+ 继续执行/);
  env.mains[2].resolve(decisionJson({ status: "blocked", finalSummary: "外部验收环境不可用，需要恢复环境后继续核验。" }));
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview?.state, "pending");
  assert.equal(env.mains[3].request.reviewEventId, eventId);
  assert.doesNotMatch(env.mains[3].request.prompt, /Loop\+ 继续执行|stale-event/);
  assert.equal(env.attempts.length, 1);
  assert.equal(env.acceptanceFeedback.length, 0);

  for (let index = 0; index < 6; index += 1) {
    env.mains[3 + index].resolve(completedDecision({ reviewEventId: "another-stale-event" }));
    await tickMainWatchdog(env.host);
    const snapshot = snapshotOf(env.tasks.get(taskId));
    assert.equal(snapshot.currentReview?.eventId, eventId);
    assert.equal(snapshot.seenAttempts[0].disposition, "finished");
    assert.equal(env.attempts.length, 1);
    assert.equal(env.acceptanceFeedback.length, 0);
    assert.equal(env.tasks.get(taskId)?.status, "running");
  }
  assert.equal(env.mains.length, 10);
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  assert.ok((env.logs.filter((item) => item.event === "loop-plus-protocol-miss")
    .map((item) => (item.payload as { protocolFailureCount: number }).protocolFailureCount).at(-1) ?? 0) > 3);
  env.host.stopParent(taskId);
  await run.done;
});

for (const [previousStatus, resumeUserMessage] of [
  ["stopped", undefined], ["stopped", "继续处理待办"], ["running", undefined], ["running", "继续处理待办"],
] as const) {
  test(`历史熔断任务从 ${previousStatus} ${resumeUserMessage ? "带补充要求" : "显式"}续跑后清除旧中断说明`, async () => {
    const env = harness();
    const task = baseTask("legacy-business-pause", createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot());
    task.status = previousStatus;
    task.finalSummary = "上次派发因读取父任务记录失败而熔断。";
    env.tasks.set(task.id, task);
    const host = env.reloadHost();
    const resumed = host.tryRun({ displayPrompt: "继续" }, env.target, {
      schedulingMode: "event_driven", resumeTaskId: task.id, resumeRequested: true, resumeUserMessage,
    });
    try {
      await flush();
      assert.equal(env.tasks.get(task.id)?.status, "running");
      assert.equal(env.tasks.get(task.id)?.finalSummary, undefined);
      assert.equal(env.mains.length, 1);
    } finally {
      host.stopParent(task.id);
      await resumed.done;
    }
  });
}

test("legacy protocol pauses retain their repair context across explicit reload", async () => {
  const env = harness();
  const task = baseTask("legacy-protocol-pause", createLoopPlusScheduler({ maxConcurrency: 6 }).snapshot());
  task.status = "needs-review";
  task.finalSummary = buildLoopPlusProtocolPauseSummary("上次回复遗漏 reviewEventId。", undefined,
    loopPlusProtocolBranchDiagnostic("state.review_batch.mismatch"));
  env.tasks.set(task.id, task);
  const reloaded = env.reloadHost();
  const resumed = reloaded.tryRun({ displayPrompt: "继续" }, env.target, {
    schedulingMode: "event_driven", resumeTaskId: task.id, resumeRequested: true,
  });
  await flush();
  assert.match(env.mains[0].request.prompt, /Loop\+ 继续执行/);
  assert.match(env.mains[0].request.prompt, /state\.review_batch\.mismatch/);
  const repairPrompt = env.mains[0].request.prompt.split("Loop+ 继续执行")[1];
  assert.doesNotMatch(repairPrompt, /### 恢复条件/);
  assert.equal(env.tasks.get(task.id)?.finalSummary, undefined);
  env.mains[0].resolve(directCompletionDecision());
  await resumed.done;
  assert.equal(env.tasks.get(task.id)?.status, "completed");
});

test("explicit resume with a supplement restores the prior rejection after host reload", async (context) => {
  const env = protocolHarness(context);
  const task = baseTask("legacy-report-rejection", createLoopPlusScheduler({ maxConcurrency: 6 }).snapshot());
  task.status = "needs-review";
  task.finalSummary = buildLoopPlusProtocolPauseSummary("上次报告回执与当前批次不匹配。", undefined,
    loopPlusProtocolBranchDiagnostic("state.report_batch.mismatch"));
  env.tasks.set(task.id, task);
  const resumedHost = env.reloadHost();
  const resumed = resumedHost.tryRun({ displayPrompt: "继续" }, env.target, {
    resumeTaskId: task.id, resumeRequested: true, resumeUserMessage: "不要确认旧报告",
  });
  await flush();
  assert.match(env.mains[0].request.prompt, /不要确认旧报告/);
  assert.match(env.mains[0].request.prompt, /state\.report_batch\.mismatch/);
  resumedHost.stopParent(task.id);
  await resumed.done;
});

test("persistent idle wait decisions keep requesting correction until explicitly stopped", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "完成剩余要求" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const nextMainIndex = await continueProtocolRejections(env, run, 0, decisionJson({ status: "wait" }));
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.match(env.mains[nextMainIndex].request.prompt, /wait 无法推进/);
  assert.equal(env.messages.includes("loop-plus-protocol-paused"), false);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("routes wait, dispatch, and blocked decisions while protocol retries remain unbounded", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "wait", estimatedRemainingRounds: 9 }));
  await flush();
  const taskId = run.taskId ?? "";
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.tasks.get(taskId)?.estimatedRemainingRounds, undefined);
  assert.equal(env.tasks.get(taskId)?.finalSummary, undefined);
  assert.equal(env.messages.filter((item) => item === "loop-plus-idle-wait").length, 0);
  assert.equal(env.messages.includes("loop-plus-waiting"), false);
  assert.equal(env.attempts.length, 0);

  assert.equal(env.mains[1]?.request.kind, "continue");
  assert.match(env.mains[1].request.prompt, /wait 无法推进/);
  env.mains[1].resolve(decisionJson({
    status: "dispatch",
    estimatedRemainingRounds: 3,
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0]?.request.subtaskId, "alpha");
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.tasks.get(taskId)?.estimatedRemainingRounds, 3);
  assert.equal(env.messages.includes("loop-plus-waiting"), false);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-dispatched").length, 1);

  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const reviews = () => env.mains.filter((item) => item.request.kind === "review");
  const held = reviews()[0];
  assert.ok(held);
  const eventId = held.request.reviewEventId;
  held.resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview?.eventId, eventId);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 2);
  assert.equal(reviews()[1]?.request.reviewEventId, eventId);

  reviews()[1].resolve(decisionJson({ status: "wait" }));
  await tickMainWatchdog(env.host);
  assert.equal(env.attempts.length, 1, "wait during an open review does not dispatch");
  assert.equal(reviews()[2]?.request.reviewEventId, eventId);
  reviews()[2].resolve(decisionJson({ status: "wait" }));
  await tickMainWatchdog(env.host);
  assert.equal(reviews()[3]?.request.reviewEventId, eventId);
  reviews()[3].resolve(decisionJson({ status: "wait" }));
  await tickMainWatchdog(env.host);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.messages.filter((item) => item === "loop-plus-idle-wait").length, 0);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview?.eventId, eventId);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 5);
  assert.equal(reviews().length, 5);
  reviews()[4].resolve(decisionJson({ status: "blocked", subtasks: [], finalSummary: "need a person" }));
  await flush();
  reviews()[5].resolve(decisionJson({ status: "blocked", finalSummary: "need a person" }));
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "needs-review");
  assert.equal(env.tasks.get(taskId)?.finalSummary, buildLoopBlockerSummary(loopBlockerFixture("need a person"), "event_driven"));
  assert.equal(env.tasks.get(taskId)?.estimatedRemainingRounds, 3);
  assert.equal(env.messages.includes("loop-plus-blocked"), true);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview, null);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).reviewQueue.map((item) => item.eventId), [eventId]);
  assert.equal(env.attempts.length, 1);
});

test("freezes in-flight review, then confirms the next FIFO batch in its original order", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"]),
    subtask("gamma", ["src/gamma.ts"]), subtask("delta", ["src/delta.ts"]),
  ] }));
  await flush();
  assert.equal(env.attempts.length, 4);
  const [alpha, beta, gamma, delta] = env.attempts;
  const id = (attempt: AttemptCall) => buildLoopPlusFinishEventId(attempt.request.subtaskId, attempt.request.attemptId);
  const reviews = () => env.mains.filter((item) => item.request.kind === "review");
  const reviewed = () => snapshotOf(env.tasks.get(taskId)).seenAttempts.filter((item) => item.disposition === "reviewed");
  alpha.resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const first = reviews()[0];
  assert.deepEqual(first.request.reviewEventIds, [id(alpha)]);
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.length, 3, "first finish starts review without a barrier");
  beta.resolve({ outcome: "completed", detail: "beta" });
  gamma.resolve({ outcome: "completed", detail: "gamma" });
  await flush();
  assert.equal(first.abortCount, 0);
  assert.equal(reviews().length, 1);
  assert.deepEqual(first.request.reviewEventIds, [id(alpha)]);
  assert.match(first.request.prompt, /Acceptance batch count: 1/);
  assert.ok(first.request.prompt.includes("1. " + id(alpha) + "\nReview queue count: 2"));
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).reviewQueue.map((item) => item.eventId), [id(beta), id(gamma)]);
  first.resolve(decisionJson({ status: "accept", reviewEventId: id(alpha), subtasks: [] }));
  await flush();
  assert.equal(reviewed().length, 1);
  const second = reviews()[1];
  assert.deepEqual(second.request.reviewEventIds, [id(beta), id(gamma)]);
  delta.resolve({ outcome: "failed", detail: "delta" });
  await flush();
  assert.equal(second.abortCount, 0);
  assert.deepEqual(second.request.reviewEventIds, [id(beta), id(gamma)]);
  second.resolve(decisionJson({ status: "accept", reviewEventIds: [id(gamma), id(beta)], subtasks: [] }));
  await flush();
  assert.equal(reviewed().length, 1, "reordering confirms no events");
  assert.deepEqual(reviews()[2].request.reviewEventIds, [id(beta), id(gamma)], "protocol repair keeps the original batch");
  reviews()[2].resolve(decisionJson({ status: "accept", reviewEventIds: [id(beta), id(gamma)], subtasks: [] }));
  await flush();
  assert.deepEqual(reviewed().map((item) => item.subtaskId), ["alpha", "beta", "gamma"]);
  assert.deepEqual(reviews()[3].request.reviewEventIds, [id(delta)]);
  reviews()[3].resolve(decisionJson({ status: "accept", reviewEventId: id(delta), subtasks: [], reviews: [
    { reviewEventId: id(delta), acceptance: "failed", reason: "execution failed", repairGuidance: "修复执行失败并重跑目标验证。" },
  ] }));
  await flush();
  assert.equal(reviewed().length, 4);
  assert.equal(reviewed().find((item) => item.subtaskId === "delta")?.acceptance, "failed");
  assert.equal(env.acceptanceFeedback.length, 4);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 1);
  assert.equal(env.tasks.get(taskId)?.mainAiFailureCount ?? 0, 0);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
  env.host.stopParent(taskId);
  await run.done;
});

test("completed submits a frozen batch once while late events and messages block global completion", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["a.ts"]), subtask("beta", ["b.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const first = env.mains[1];
  assert.equal(first.request.userMessageCount, 0);
  env.host.submitUserMessage(taskId, "late requirement");
  env.attempts[1].resolve({ outcome: "completed", detail: "beta" });
  await flush();
  first.resolve(acceptWithIndependentWork(first.request.reviewEventIds ?? [], []));
  await flush();
  const second = env.mains[2];
  const snapshot = snapshotOf(env.tasks.get(taskId));
  assert.equal(snapshot.seenAttempts.filter((item) => item.disposition === "reviewed").length, 1);
  assert.deepEqual(second.request.reviewEventIds, [buildLoopPlusFinishEventId("beta", env.attempts[1].request.attemptId)]);
  assert.deepEqual(snapshot.userMessageQueue, ["late requirement"]);
  assert.equal(second.request.userMessageCount, 1);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.tasks.get(taskId)?.answerConclusion, undefined);
  assert.equal(env.messages.includes("loop-plus-completed"), false);
  env.host.submitUserMessage(taskId, "newer requirement");
  second.resolve(acceptWithIndependentWork(second.request.reviewEventIds ?? [], []));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, ["newer requirement"]);
  assert.equal(env.mains[3].request.kind, "user");
  assert.equal(env.mains[3].request.userMessageCount, 1);
  env.mains[3].resolve(completedDecision());
  await run.done;
  assert.equal(snapshotOf(env.tasks.get(taskId)).completed, true);
  assert.equal(env.acceptanceFeedback.length, 2);
});

test("main failure, unbounded protocol correction and explicit resume retain the unconfirmed batch and message prefix", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["a.ts"]), subtask("beta", ["b.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const first = env.mains[1];
  env.attempts[1].resolve({ outcome: "completed", detail: "beta" });
  env.host.submitUserMessage(taskId, "after frozen prefix");
  await flush();
  first.reject(new Error("temporary main failure"));
  await flush();
  assert.equal(env.tasks.get(taskId)?.mainAiFailureCount, 1);
  for (let retry = 2; retry <= 5; retry += 1) {
    assert.deepEqual(env.mains[retry].request.reviewEventIds, first.request.reviewEventIds);
    assert.equal(env.mains[retry].request.userMessageCount, 0);
    env.mains[retry].resolve(retry % 2 ? '{"status":' : decisionJson({ status: "unknown" }));
    await tickMainWatchdog(env.host);
  }
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 4);
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.filter((item) => item.disposition === "reviewed").length, 0);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, ["after frozen prefix"]);
  assert.equal(await isSettled(run.done), false);
  env.host.stopParent(taskId);
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "stopped");
  const resumed = env.host.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: taskId, resumeRequested: true });
  await flush();
  const retry = env.mains.at(-1)!;
  assert.notEqual(retry, env.mains[6]);
  assert.deepEqual(retry.request.reviewEventIds, first.request.reviewEventIds);
  assert.equal(retry.request.userMessageCount, 0);
  retry.resolve(decisionJson({ status: "accept", reviewEventId: retry.request.reviewEventId, subtasks: [] }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.filter((item) => item.disposition === "reviewed").length, 1);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, ["after frozen prefix"]);
  const last = env.mains.at(-1)!;
  assert.deepEqual(last.request.reviewEventIds, [buildLoopPlusFinishEventId("beta", env.attempts[1].request.attemptId)]);
  assert.equal(last.request.userMessageCount, 1);
  last.resolve(completedDecision({ reviewEventId: last.request.reviewEventId }));
  await resumed.done;
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.filter((item) => item.disposition === "reviewed").length, 2);
  assert.equal(env.tasks.get(taskId)?.status, "completed");
});

test("does not let completed bypass running work or user messages the request did not capture", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  alpha.resolve({ outcome: "completed", detail: "alpha" });
  await flush();
  const reviews = () => env.mains.filter((item) => item.request.kind === "review");
  const alphaEventId = buildLoopPlusFinishEventId("alpha", alpha.request.attemptId);
  reviews()[0].resolve(completedDecision({ reviewEventId: alphaEventId }));
  await flush();
  const taskId = run.taskId ?? "";
  assert.notEqual(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.messages.includes("loop-plus-completed"), false);
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.some((item) => item.subtaskId === "beta"), true);
  assert.equal(reviews().length, 1);

  beta.resolve({ outcome: "completed", detail: "beta" });
  await flush();
  const betaEventId = buildLoopPlusFinishEventId("beta", beta.request.attemptId);
  assert.equal(reviews()[1]?.request.reviewEventId, betaEventId);
  reviews()[1].resolve(decisionJson({
    status: "accept",
    reviewEventId: betaEventId,
    subtasks: [],
    estimatedRemainingRounds: 2,
  }));
  await flush();
  const closeout = env.mains.find((item) => item.request.kind === "closeout");
  assert.ok(closeout);
  assert.equal(env.tasks.get(taskId)?.estimatedRemainingRounds, 2);
  assert.equal(env.host.submitUserMessage(taskId, "before closeout finishes"), true);
  closeout.resolve(completedDecision());
  await flush();
  assert.notEqual(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.answerConclusion, undefined);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, ["before closeout finishes"]);
  const users = () => env.mains.filter((item) => item.request.kind === "user");
  assert.equal(users()[0]?.request.userMessageCount, 1);
  assert.match(users()[0].request.prompt, /before closeout finishes/);

  assert.equal(env.host.submitUserMessage(taskId, "arrived during the user decision"), true);
  users()[0].resolve(completedDecision());
  await flush();
  assert.notEqual(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.estimatedRemainingRounds, 2);
  assert.equal(users().length, 2);
  assert.equal(users()[1]?.request.userMessageCount, 1);
  assert.match(users()[1].request.prompt, /arrived during the user decision/);
  assert.equal(users()[1].request.prompt.includes("before closeout finishes"), false);

  users()[1].resolve(completedDecision());
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.answerConclusion, "finished");
  assert.equal(env.tasks.get(taskId)?.finalSummary, "everything passed");
  assert.equal(env.tasks.get(taskId)?.estimatedRemainingRounds, 0);
  assert.equal(snapshotOf(env.tasks.get(taskId)).completed, true);
  assert.deepEqual(snapshotOf(env.tasks.get(taskId)).userMessageQueue, []);
  assert.equal(env.messages.includes("loop-plus-completed"), true);
});

function reviewedRoundsScheduler(rounds = 0, maxConcurrency = 2) {
  const scheduler = createLoopPlusScheduler({ maxConcurrency });
  for (let index = 0; index < rounds; index += 1) {
    const subtaskId = `previous-${index}`;
    const attemptId = `previous-attempt-${index}`;
    scheduler.dispatch([{ subtaskId, attemptId, title: subtaskId, writeFiles: [`previous-${index}.ts`] }]);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed" });
    assert.equal(scheduler.submitReview(buildLoopPlusFinishEventId(subtaskId, attemptId)).ok, true);
  }
  return scheduler;
}

function twoFinishedReviews(previousRounds = 0): LoopPlusSchedulerSnapshot {
  const scheduler = reviewedRoundsScheduler(previousRounds);
  scheduler.dispatch([
    { subtaskId: "alpha", attemptId: "a1", title: "alpha", writeFiles: ["src/alpha.ts"] },
    { subtaskId: "beta", attemptId: "b1", title: "beta", writeFiles: ["src/beta.ts"] },
  ]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "a1", outcome: "completed", detail: "alpha" });
  scheduler.finish({ subtaskId: "beta", attemptId: "b1", outcome: "completed", detail: "beta" });
  return scheduler.snapshot();
}

test("accepts an existing batch after many dispatches before closeout", async () => {
  const env = harness();
  const task = baseTask("limited-batch", twoFinishedReviews(49));
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
    resumeTaskId: task.id, schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.mains[0].request.reviewEventIds?.length, 2);
  env.mains[0].resolve(acceptWithIndependentWork(env.mains[0].request.reviewEventIds ?? [], []));
  await flush();
  const closeout = env.mains.at(-1)!;
  assert.equal(closeout.request.kind, "closeout");
  closeout.resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(task.id)?.status, "completed");
  assert.equal(env.messages.includes("loop-plus-subtask-round-limit"), false);
});

test("dispatches new Loop+ subtasks after many completed historical attempts", async () => {
  const env = harness();
  const task = baseTask("unlimited-dispatch", twoFinishedReviews(200));
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
    resumeTaskId: task.id,
    schedulingMode: "event_driven",
  });
  await flush();
  const review = env.mains[0];
  review.resolve(acceptWithIndependentWork(review.request.reviewEventIds!, [subtask("gamma", ["src/gamma.ts"])]));
  await flush();
  const snapshot = snapshotOf(env.tasks.get(task.id));
  assert.equal(snapshot.seenAttempts.length, 203);
  assert.ok(snapshot.seenAttempts.length > 200);
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0].request.subtaskId, "gamma");
  assert.equal(env.tasks.get(task.id)?.status, "running");
  assert.equal(env.messages.includes("loop-plus-subtask-round-limit"), false);
  env.host.stopParent(task.id);
  await run.done;
});

test("dispatches new Loop+ subtasks when the historical attempt count exceeds the former minimum limit", async () => {
  const scheduler = reviewedRoundsScheduler(49, 1);
  scheduler.dispatch([{ subtaskId: "alpha", attemptId: "a1", title: "alpha", writeFiles: ["src/alpha.ts"] }]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "a1", outcome: "completed", detail: "alpha" });
  assert.equal(scheduler.submitReview(buildLoopPlusFinishEventId("alpha", "a1")).ok, true);
  const env = harness();
  const task = baseTask("dispatch-above-former-minimum", scheduler.snapshot());
  env.tasks.set(task.id, task);
  env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
    resumeTaskId: task.id,
    resumeRequested: true,
    schedulingMode: "event_driven",
  });
  await flush();
  assert.equal(env.mains[0]?.request.kind, "continue");
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.equal(env.attempts[0].request.subtaskId, "beta");
  assert.equal(env.messages.includes("loop-plus-subtask-round-limit"), false);
  assert.equal(env.tasks.get(task.id)?.status, "running");
  env.host.stopParent(task.id);
});

test("records each Loop+ subtask's own execution start time", async () => {
  let clock = 1_000;
  const env = harness({
    maxConcurrency: 2,
    now: () => clock,
    launchDelayMs: (last, now) => last === null ? 0 : Math.max(0, 3_000 - (now - last)),
    delay: async (ms) => {
      clock += ms;
    },
  });
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  const task = Array.from(env.tasks.values())[0];
  const alpha = task?.subTasks.find((item) => item.id === "alpha");
  const beta = task?.subTasks.find((item) => item.id === "beta");
  assert.equal(alpha?.lastStartedAt, 1_000);
  assert.equal(beta?.lastStartedAt, 4_000);
  assert.notEqual(alpha?.lastStartedAt, beta?.lastStartedAt);
  assert.equal(alpha?.updatedAt, beta?.updatedAt);
});

test("steer closes one running subtask and reprompts another without an acceptance event", async () => {
  const notices: LoopPlusSubtaskChatNotice[] = [];
  const env = harness({
    appendSubtaskChat: (_target, notice) => {
      notices.push(notice);
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const alpha = env.attempts.find((item) => item.request.subtaskId === "alpha");
  const beta = env.attempts.find((item) => item.request.subtaskId === "beta");
  assert.ok(alpha && beta);
  assert.equal(env.host.submitUserMessage(run.taskId ?? "", "close alpha and redirect beta"), true);
  await flush();
  const steer = env.mains[1];
  assert.equal(steer.request.kind, "user");
  const nextPrompt = longPrompt("beta-next", ["src/beta-next.ts"]);
  const nextTitle = "按补充需求修正 beta";
  for (const attempt of [alpha, beta]) {
    await scheduleAutoCompactAfterPrompt({ displayPrompt: "完成", modelPrompt: "完成", contextTags: [], taskRole: "subtask", loopTaskId: attempt.request.taskId, loopSubtaskId: attempt.request.subtaskId, loopAttemptId: attempt.request.attemptId }, { cli: "codex", tabId: "controlled-tab", sessionId: `controlled-${attempt.request.subtaskId}` }, async () => assert.fail("retired attempts must not compact"));
  }
  steer.resolve(decisionJson({
    status: "steer",
    controls: [
      { id: "alpha", action: "close", reason: "用户取消该需求" },
      { id: "beta", action: "reprompt", title: nextTitle, prompt: nextPrompt, writeFiles: ["src/beta-next.ts"] },
    ],
  }));
  await flush();

  await loopSubtaskAutoCompactions.wait("codex", "controlled-alpha");
  await loopSubtaskAutoCompactions.wait("codex", "controlled-beta");
  const task = env.tasks.get(run.taskId ?? "");
  const snapshot = snapshotOf(task);
  assert.equal(snapshot.reviewQueue.length, 0);
  assert.equal(snapshot.currentReview, null);
  assert.equal(snapshot.seenAttempts.find((item) => item.attemptId === alpha.request.attemptId)?.disposition, "closed");
  assert.equal(snapshot.seenAttempts.find((item) => item.attemptId === beta.request.attemptId)?.disposition, "closed");
  assert.equal(snapshot.seenAttempts.some((item) => item.disposition === "reviewed"), false);
  assert.equal(snapshot.running.some((item) => item.subtaskId === "alpha"), false);
  const restarted = env.attempts.filter((item) => item.request.subtaskId === "beta");
  assert.equal(restarted.length, 2);
  assert.equal(restarted[1].request.prompt, nextPrompt);
  assert.equal(restarted[1].request.title, nextTitle);
  assert.equal(restarted[1].request.continueFromSubtaskId, "beta");
  assert.deepEqual(restarted[1].request.writeFiles, ["src/beta-next.ts"]);
  assert.equal(snapshot.running.some((item) => item.attemptId === restarted[1].request.attemptId), true);
  assert.equal(snapshot.running.find((item) => item.subtaskId === "beta")?.title, nextTitle);
  assert.equal(env.reports.some((item) => item.attemptId === alpha.request.attemptId), false);
  assert.equal(env.reports.some((item) => item.attemptId === beta.request.attemptId), false);
  assert.deepEqual(env.abortedAttemptIds, [alpha.request.attemptId, beta.request.attemptId]);
  assert.deepEqual(env.closeTabAttemptIds, [alpha.request.attemptId, beta.request.attemptId]);
  assert.equal(task?.subTasks.find((item) => item.id === "alpha")?.status, "blocked");
  assert.match(task?.subTasks.find((item) => item.id === "alpha")?.summary ?? "", /用户取消该需求/u);
  alpha.resolve({ outcome: "completed", detail: "迟到结果" });
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).currentReview, null);
  assert.equal(task?.subTasks.find((item) => item.id === "beta")?.prompt, nextPrompt);
  assert.equal(task?.subTasks.find((item) => item.id === "beta")?.title, nextTitle);
  assert.equal(task?.subTasks.find((item) => item.id === "beta")?.status, "running");
  assert.equal(notices.some((notice) => (
    notice.subtaskId === "alpha" && notice.phase === "finished" && notice.runStatus === "stopped"
  )), true);
  assert.equal(notices.some((notice) => (
    notice.subtaskId === "beta" && notice.phase === "started" && notice.title === nextTitle
  )), true);
  assert.equal(notices.some((notice) => (
    notice.subtaskId === "beta"
    && notice.phase === "finished"
    && notice.assistantContent === "主任务已中断该子任务，并改用新的提示词继续执行。"
  )), true);
});

test("does not interrupt an existing attempt until reprompt includes the corrected title", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  const original = env.attempts[0];
  assert.equal(env.host.submitUserMessage(taskId, "根据补充要求纠正 alpha，并更新标题"), true);
  await flush();
  const nextPrompt = longPrompt("alpha-corrected", ["src/alpha.ts"]);
  env.mains[1].resolve(decisionJson({
    status: "steer",
    controls: [{ id: "alpha", action: "reprompt", prompt: nextPrompt }],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  assert.deepEqual(env.abortedAttemptIds, []);
  assert.equal(env.tasks.get(taskId)?.subTasks[0]?.title, "alpha");
  assert.equal(snapshotOf(env.tasks.get(taskId)).running[0]?.attemptId, original.request.attemptId);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-protocol-miss"), true);

  const nextTitle = "按补充要求修正 alpha";
  env.mains[2].resolve(decisionJson({
    status: "steer",
    controls: [{ id: "alpha", action: "reprompt", title: nextTitle, prompt: nextPrompt }],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.deepEqual(env.abortedAttemptIds, [original.request.attemptId]);
  assert.equal(env.attempts[1].request.title, nextTitle);
  assert.equal(env.tasks.get(taskId)?.subTasks[0]?.title, nextTitle);
});

test("main controls can close or reprompt interrupted open subtasks", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"]),
  ] }));
  await flush();
  env.attempts.forEach((attempt) => attempt.resolve({ outcome: "stopped", detail: "stopped" }));
  await flush();
  assert.equal(env.mains.length, 1);
  env.host.submitUserMessage(run.taskId ?? "", "close alpha and reprompt beta");
  await flush();
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [
    { id: "alpha", action: "close" },
    { id: "beta", action: "reprompt", title: "继续修正 beta", prompt: longPrompt("beta", ["src/beta.ts"]) },
  ] }));
  await flush();
  assert.deepEqual(env.closeTabAttemptIds, env.attempts.slice(0, 2).map((item) => item.request.attemptId));
  assert.equal(env.attempts.length, 3);
  const snapshot = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.equal(snapshot.currentReview, null);
  assert.equal(snapshot.running.length, 1);
  assert.equal(snapshot.running[0]?.attemptId, env.attempts[2].request.attemptId);
  assert.equal(env.tasks.get(run.taskId ?? "")?.subTasks.find((item) => item.id === "beta")?.status, "running");
});

test("does not steer while an acceptance batch is open", async () => {
  const env = harness();
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.find((item) => item.request.kind === "review");
  assert.ok(review);
  const before = env.attempts.length;
  review.resolve(decisionJson({
    status: "steer",
    controls: [{ id: "beta", action: "close" }],
  }));
  await flush();
  assert.equal(env.logs.some((item) => item.event === "loop-plus-protocol-miss"), true);
  assert.equal(env.abortedAttemptIds.length, 0);
  assert.equal(env.attempts.length, before);
  const task = Array.from(env.tasks.values())[0];
  assert.equal(snapshotOf(task).currentReview?.subtaskId, "alpha");
  assert.equal(snapshotOf(task).running.some((item) => item.subtaskId === "beta"), true);
});

test("restored Loop+ runtime reprompts the later subtask with a fresh attempt id", async () => {
  const closedSubtasks: string[] = [];
  const env = harness({ closeSubtaskTabs: async (taskId, subtaskId) => { closedSubtasks.push(`${taskId}:${subtaskId}`); } });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const taskId = run.taskId ?? "";
  const reloaded = env.reloadHost();
  assert.equal(reloaded.tryRun(
    { displayPrompt: "ship the feature" },
    env.target,
    { resumeTaskId: taskId, schedulingMode: "event_driven" },
  ).handled, true);
  await flush();
  assert.equal(reloaded.submitUserMessage(taskId, "redirect beta after reload"), true);
  await flush();
  const steer = env.mains.filter((item) => item.request.kind === "user").at(-1);
  assert.ok(steer);
  const nextPrompt = longPrompt("beta-reloaded", ["src/beta.ts"]);
  steer.resolve(decisionJson({
    status: "steer",
    controls: [{ id: "beta", action: "reprompt", title: "恢复后修正 beta", prompt: nextPrompt }],
  }));
  await flush();
  const betaAttempts = snapshotOf(env.tasks.get(taskId)).seenAttempts.filter((item) => item.subtaskId === "beta");
  assert.deepEqual(betaAttempts.map((item) => item.disposition), ["closed", "open"]);
  assert.notEqual(betaAttempts[1]?.attemptId, betaAttempts[0]?.attemptId);
  const restarted = env.attempts.filter((item) => item.request.subtaskId === "beta");
  assert.equal(restarted.at(-1)?.request.prompt, nextPrompt);
  assert.equal(restarted.at(-1)?.request.title, "恢复后修正 beta");
  assert.equal(env.tasks.get(taskId)?.subTasks.find((item) => item.id === "beta")?.title, "恢复后修正 beta");
  assert.equal(env.logs.some((item) => item.event === "loop-plus-protocol-miss"), false);
  assert.deepEqual(closedSubtasks, [`${taskId}:beta`]);
});

function clarificationDecision(): string {
  return decisionJson({
    status: "clarify",
    finalSummary: "需要确认范围",
    clarification: {
      title: "需要确认需求",
      instruction: "请选择范围",
      formFields: [{
        id: "scope",
        label: "范围",
        type: "radio",
        required: true,
        options: [
          { label: "只改接口", value: "api" },
          { label: "接口和调用方", value: "all" },
        ],
      }],
    },
  });
}

test("continues Loop+ after the user submits the main-task clarification form", async () => {
  const removedResponses: Array<{ target: LoopPlusPromptTarget; taskId: string; response: string }> = [];
  const env = harness({
    removeClarificationResponse: (target, taskId, response) => removedResponses.push({ target, taskId, response }),
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const taskId = run.taskId ?? "";
  env.mains[0].resolve(clarificationDecision());
  await flush();
  const waiting = env.tasks.get(taskId);
  assert.equal(waiting?.status, "running");
  assert.equal(waiting?.clarificationCount, 1);
  assert.equal(waiting?.pendingClarification?.formFields[0]?.id, "scope");
  assert.deepEqual(removedResponses, [{ target: env.target, taskId, response: clarificationDecision() }]);
  assert.equal(env.mains.length, 1);
  const delivered = submitOrchestratorClarification(
    loopClarificationScope(taskId),
    waiting?.pendingClarification?.interactionId ?? "",
    { scope: "api" },
  );
  assert.equal(delivered.ok, true);
  await flush();
  const continued = env.tasks.get(taskId);
  assert.equal(continued?.pendingClarification, undefined);
  assert.equal(continued?.status, "running");
  assert.match(continued?.supplementalRequirements?.join("\n") ?? "", /用户已提交主任务澄清表单/);
  assert.match(continued?.supplementalRequirements?.join("\n") ?? "", /只改接口/);
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1]?.request.kind, "continue");
  assert.match(env.mains[1]?.request.prompt ?? "", /用户已提交主任务澄清表单/);
});

test("Loop+ routes main-task clarification through the injected desktop-attention adapter", async () => {
  let waitingScope: string | undefined;
  const env = harness({
    waitForClarification: async (scopeId, clarification) => {
      waitingScope = scopeId;
      return { interactionId: clarification.interactionId, status: "completed", values: { scope: "api" } };
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(clarificationDecision());
  await flush();
  assert.equal(waitingScope, loopClarificationScope(run.taskId ?? ""));
  assert.equal(env.mains.length, 2);
  assert.equal(env.tasks.get(run.taskId ?? "")?.pendingClarification, undefined);
  env.host.stopParent(run.taskId ?? "");
});

test("an unanswered form and missing historical receipts can lead to verified local preview delivery", async () => {
  const env = harness({ clarificationTimeoutMs: () => 20 });
  const run = env.host.tryRun({ displayPrompt: "交付和核验两套本地预览" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const taskId = run.taskId ?? "";
  env.mains[0].resolve(decisionJson({ status: "clarify", clarification: {
    title: "确认预览来源", instruction: "选择原计划的来源", formFields: [{
      id: "loop_recovery_plan", label: "来源", type: "radio", required: true,
      options: [{ label: "等待旧发布回执", value: "old" }, { label: "使用其他来源", value: "other" }],
    }],
  } }));
  await new Promise((resolve) => setTimeout(resolve, 40));
  await flush();
  const continued = env.tasks.get(taskId);
  assert.equal(continued?.pendingClarification, undefined);
  assert.equal(continued?.status, "running");
  const notices = continued?.supplementalRequirements?.join("\n") ?? "";
  assert.match(notices, /未在时限内回答/);
  assert.doesNotMatch(notices, /用户已提交|等待旧发布回执|已选择推荐恢复方案/);
  assert.equal(env.messages.includes("loop-plus-clarification-rejected"), false);
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1]?.request.kind, "continue");
  assert.match(env.mains[1]?.request.prompt ?? "", /未在时限内回答/);
  env.mains[1].resolve(JSON.stringify({ status: "blocked", finalSummary: "找不到两套预览的旧发布回执。",
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 } }));
  await flush();
  assert.match(env.mains[2].request.prompt, /regenerate scoped test outputs from repository templates/);
  env.mains[2].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("local-previews", ["previews/one/", "previews/two/"])] }));
  await flush();
  assert.equal(env.attempts[0].request.subtaskId, "local-previews");
  env.attempts[0].resolve({ outcome: "completed", detail: "两套本地预览已按仓库模板重建，读回校验通过。" });
  await flush();
  const reviewEventIds = env.mains[3].request.reviewEventIds;
  assert.deepEqual(reviewEventIds, [buildLoopPlusFinishEventId("local-previews", env.attempts[0].request.attemptId)]);
  env.mains[3].resolve(completedDecision({ reviewEventIds, requirementCoverage: [{ name: "两套本地预览", passed: true }] }));
  await run.done;
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  assert.equal(env.tasks.get(taskId)?.clarificationCount, 1);
  assert.equal(env.messages.includes("loop-plus-blocked"), false);
});

test("pauses Loop+ when the user rejects main-task clarification", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const taskId = run.taskId ?? "";
  env.mains[0].resolve(clarificationDecision());
  await flush();
  const waiting = env.tasks.get(taskId);
  assert.equal(rejectOrchestratorClarification(
    loopClarificationScope(taskId),
    waiting?.pendingClarification?.interactionId ?? "",
  ), true);
  await flush();
  const paused = env.tasks.get(taskId);
  assert.equal(paused?.status, "needs-review");
  assert.equal(paused?.pendingClarification, undefined);
  assert.equal(env.mains.length, 1);
  assert.equal(env.messages.includes("loop-plus-clarification-rejected"), true);
});

test("rechecks new user input before opening a stale clarification form", async () => {
  const env = harness({ waitForClarification: () => assert.fail("reread the new answer first") });
  const run = env.host.tryRun({ displayPrompt: "生成预览" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.host.submitUserMessage(taskId, "只需本地预览");
  env.mains[0].resolve(clarificationDecision());
  await flush();
  assert.match(env.mains[1].request.prompt, /只需本地预览/);
  assert.equal(env.tasks.get(taskId)?.clarificationCount ?? 0, 0);
  env.mains[1].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("preview", ["preview/"])] }));
  await flush();
  assert.equal(env.attempts[0].request.subtaskId, "preview");
  env.host.stopParent(taskId);
  await run.done;
});

test("reuses existing requirements after the clarification limit and continues without another form", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const taskId = run.taskId ?? "";
  const task = env.tasks.get(taskId);
  assert.ok(task);
  task.clarificationCount = 8;
  env.mains[0].resolve(clarificationDecision());
  await flush();
  const current = env.tasks.get(taskId);
  assert.equal(current?.status, "running");
  assert.equal(current?.pendingClarification, undefined);
  assert.equal(current?.clarificationCount, 8);
  assert.match(env.mains[1].request.prompt, /state\.clarification\.limit_reached/);
  env.mains[1].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("local", ["local/"])] }));
  await flush();
  assert.equal(env.attempts[0].request.subtaskId, "local");
  env.host.stopParent(taskId);
  await run.done;
});

test("clears a pending Loop+ clarification form when the parent stops", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const taskId = run.taskId ?? "";
  env.mains[0].resolve(clarificationDecision());
  await flush();
  const interactionId = env.tasks.get(taskId)?.pendingClarification?.interactionId ?? "";
  env.host.stopParent(taskId);
  await flush();
  const stopped = env.tasks.get(taskId);
  assert.equal(stopped?.status, "stopped");
  assert.equal(stopped?.pendingClarification, undefined);
  assert.equal(submitOrchestratorClarification(loopClarificationScope(taskId), interactionId, { scope: "api" }).ok, false);
  assert.equal(env.mains.length, 1);
});

test("passes the confirmed acceptance plan into the created task and every main prompt", async () => {
  const env = harness();
  const run = env.host.tryRun({
    displayPrompt: "ship the feature",
    loopPlusAcceptancePlan: {
      id: "plan-hardening",
      name: "上线前加严",
      checks: ["security", "other"],
      otherText: "确认审计日志不写入密钥",
      systemDefault: false,
    },
  }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains[0].request.kind, "initial");
  assert.match(env.mains[0].request.modelPrompt, /Additional acceptance reviews from the acceptance plan "上线前加严"/);
  assert.match(env.mains[0].request.modelPrompt, /Security review: defensive code review only/);
  assert.match(env.mains[0].request.modelPrompt, /确认审计日志不写入密钥/);

  const stored = env.tasks.get(run.taskId ?? "");
  assert.deepEqual(stored?.loopPlusAcceptancePlan, {
    id: "plan-hardening",
    name: "上线前加严",
    checks: ["security", "other"],
    otherText: "确认审计日志不写入密钥",
    systemDefault: false,
  });

  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 1);
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.find((call) => call.request.kind === "review");
  assert.ok(review, "a review prompt should follow");
  assert.match(review.request.modelPrompt, /Additional acceptance reviews from the acceptance plan/);
  assert.match(review.request.modelPrompt, /确认审计日志不写入密钥/);
});

test("a group-chat acceptance plan change restarts the in-flight review with the new snapshot", async () => {
  const env = harness({ deferMainAbort: true });
  const run = env.host.tryRun({
    displayPrompt: "ship the feature",
    loopPlusAcceptancePlan: {
      id: "plan-security",
      name: "安全",
      checks: ["security"],
      otherText: "",
      systemDefault: false,
    },
  }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const firstReview = env.mains.find((call) => call.request.kind === "review");
  assert.ok(firstReview);
  assert.match(firstReview.request.modelPrompt, /Security review: defensive code review only/);

  const applied = env.host.applyAcceptancePlan(run.taskId ?? "", {
    id: "plan-performance",
    name: "性能",
    checks: ["performance"],
    otherText: "",
    systemDefault: false,
  });
  assert.equal(applied.ok, true);
  assert.equal(firstReview.abortCount, 1);
  assert.deepEqual(env.abortedAttemptIds, []);
  env.attempts[1].resolve({ outcome: "completed", detail: "beta arrived after the frozen batch" });
  firstReview.releaseAbort(completedDecision({ reviewEventId: firstReview.request.reviewEventId }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.filter((item) => item.disposition === "reviewed").length, 0);
  assert.equal(env.acceptanceFeedback.length, 0);
  assert.equal(env.messages.includes("loop-plus-completed"), false);

  const reviews = env.mains.filter((call) => call.request.kind === "review");
  assert.equal(reviews.length, 2);
  assert.deepEqual(reviews[1].request.reviewEventIds, firstReview.request.reviewEventIds);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).reviewQueue.length, 1);
  assert.match(reviews[1].request.modelPrompt, /Performance review:/);
  assert.doesNotMatch(reviews[1].request.modelPrompt, /Security review: defensive code review only/);
  assert.deepEqual(env.tasks.get(run.taskId ?? "")?.loopPlusAcceptancePlan, {
    id: "plan-performance",
    name: "性能",
    checks: ["performance"],
    otherText: "",
    systemDefault: false,
  });
});

test("explicit parent stop wins while an obsolete acceptance review is settling", async () => {
  const env = harness({ deferMainAbort: true });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains[1];
  assert.equal(review.request.kind, "review");
  const applied = env.host.applyAcceptancePlan(taskId, {
    id: "perf", name: "性能", checks: ["performance"], otherText: "", systemDefault: false,
  });
  assert.equal(applied.ok, true);
  assert.equal(review.abortCount, 1);
  env.host.stopParent(taskId);
  review.releaseAbort(completedDecision({ reviewEventId: review.request.reviewEventId }));
  await run.done;
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "stopped");
  assert.equal(snapshotOf(env.tasks.get(taskId)).parentStopped, true);
  assert.equal(env.mains.length, 2);
  assert.equal(env.acceptanceFeedback.length, 0);
});

test("a task started without an acceptance plan falls back to the fixed baseline", async () => {
  const env = harness();
  env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  assert.doesNotMatch(env.mains[0].request.modelPrompt, /Additional acceptance reviews/);
});

test("failed acceptance automatically repairs the original member without a repair subtask", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "repair the failed delivery" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["src/source.ts"])] }));
  await flush();
  const sourceAttempt = env.attempts[0];
  sourceAttempt.resolve({ outcome: "completed", detail: "requires a focused repair" });
  await flush();
  const failedReview = env.mains.at(-1)!;
  const failedEventId = failedReview.request.reviewEventId!;
  failedReview.resolve(decisionJson({ status: "accept", reviewEventId: failedEventId,
    reviews: [{ reviewEventId: failedEventId, acceptance: "failed", repairGuidance: "修复失败检查并运行针对性复验。" }],
    subtasks: [],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.equal(env.acceptanceFeedback.length, 1);
  const task = env.tasks.get(run.taskId!)!;
  assert.deepEqual(task.subTasks.map((item) => item.id), ["source"]);
  assert.equal(env.attempts[1].request.subtaskId, "source");
  assert.notEqual(env.attempts[1].request.attemptId, sourceAttempt.request.attemptId);
  assert.equal(env.attempts[1].request.continueFromSubtaskId, "source");
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("Loop+ 在子任务失联后唤醒原主任务，且只提交一次结果", async () => {
  let now = 1_000;
  let active = true;
  const env = harness({ now: () => now, isAttemptActive: () => active, deferAttemptAbort: true });
  const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [{ ...subtask("lost", ["src/lost.ts"]), requiresAcceptance: false }] }));
  await flush();
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains.length, 1);
  active = false;
  now += 300_000;
  env.host.checkWaitingTasks();
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains.length, 2);
  const snapshot = snapshotOf(env.tasks.get(run.taskId!));
  assert.equal(snapshot.running.length, 0);
  assert.equal(snapshot.currentReview?.outcome, "unconfirmed");
  assert.equal(snapshot.seenAttempts[0].requiresAcceptance, true, "未知结果强制沿 orphan 待验收路径，不沿免验收成功路径");
  assert.match(env.mains[1].request.prompt, /检查已有报告和产物/);
  assert.equal(env.mains[1].request.kind, "review");
  assert.equal(env.reports.length, 1);
  env.attempts[0].resolve({ outcome: "completed", detail: "迟到的旧结果" });
  await flush();
  assert.equal(env.reports.length, 1);
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).currentReview?.outcome, "unconfirmed");
  assert.equal(env.maxMains(), 1);
  env.mains[1].resolve(completedDecision({ reviewEventId: attemptEvent(env.attempts[0]) }));
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
  assert.equal(env.tasks.get(run.taskId!)?.subTasks[0].status, "completed");
});

test("Loop+ 巡检保留有明确停止记录的 attempt，显式继续沿原 ID 启动", async () => {
  let active = true;
  const env = harness({ isAttemptActive: () => active, readLostOutcome: () => ({ outcome: "stopped", detail: "stopped" }) });
  const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("stopped", ["src/a.ts"])] }));
  await flush();
  active = false;
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains.length, 1);
  const interruptedSnapshot = snapshotOf(env.tasks.get(run.taskId!));
  assert.equal(interruptedSnapshot.running[0]?.attemptId, env.attempts[0].request.attemptId);
  assert.equal(interruptedSnapshot.currentReview, null);
  assert.equal(env.tasks.get(run.taskId!)?.subTasks[0]?.status, "blocked");
  assert.equal(env.host.resumeInterruptedSubtasks(run.taskId!), true);
  await flush();
  active = true;
  assert.equal(env.attempts.length, 2);
  assert.equal(env.attempts[1].request.attemptId, env.attempts[0].request.attemptId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).currentReview, null);
  env.host.stopParent(run.taskId!);
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains.length, 1);
  assert.equal(env.tasks.get(run.taskId!)?.status, "stopped");
  await run.done;
});

test("Loop+ 巡检保留终态门禁，但不按累计失败次数跳过恢复", async () => {
  let now = 1_000;
  for (const state of ["needs-review", "error", "stopped", "completed", "clarification", "failure-limit"] as const) {
    const env = harness({ now: () => now, isAttemptActive: () => false });
    const run = env.host.tryRun({ displayPrompt: "实现功能" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("work", ["src/a.ts"])] }));
    await flush();
    const task = env.tasks.get(run.taskId!)!;
    if (state === "clarification") task.pendingClarification = { interactionId: "pending" } as never;
    else if (state === "failure-limit") task.mainAiFailureLimitReached = true;
    else task.status = state;
    now += 300_000;
    env.host.checkWaitingTasks();
    await flush();
    if (state === "failure-limit") {
      assert.equal(env.mains.length, 2, state);
      assert.equal(env.mains[1]?.request.kind, "review", state);
    } else {
      assert.equal(env.mains.length, 1, state);
    }
    assert.equal(env.reports.length, state === "failure-limit" ? 1 : 0, state);
    env.host.stopParent(run.taskId!);
    await run.done;
  }
});

test("Loop+ 巡检合并已完成证据和失联结果，保留活动同级", async () => {
  let now = 1_000;
  const env = harness({ now: () => now, isAttemptActive: (request) => request.subtaskId === "C", deferAttemptAbort: true,
    readLostOutcome: (request) => request.subtaskId === "A" ? { outcome: "completed", detail: "已有最终报告" } : undefined });
  const run = env.host.tryRun({ displayPrompt: "并行实现功能" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("A", ["src/a.ts"]), subtask("B", ["src/b.ts"]), subtask("C", ["src/c.ts"])] }));
  await flush();
  now += 300_000;
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains[1].request.kind, "review");
  const finished = snapshotOf(env.tasks.get(run.taskId!));
  assert.deepEqual(finished.running.map(item => item.subtaskId), ["C"]);
  const events = [finished.currentReview, ...finished.reviewQueue].filter(Boolean);
  assert.equal(events.length, 2);
  assert.equal(events.find(event => event?.subtaskId === "A")?.outcome, "completed");
  assert.equal(events.find(event => event?.subtaskId === "B")?.outcome, "unconfirmed");
  assert.equal(env.reports.length, 2);
  assert.equal(env.maxMains(), 1);
  env.host.stopParent(run.taskId!);
  await run.done;

});


// Explicit dependencies use the same controlled host runner as the lifecycle regressions above.
function dependentSubtask(id: string, dependsOn: string[], requiresAcceptance = true): LoopSubtaskDecision {
  return { ...subtask(id, [`src/${id}.ts`]), dependsOn, requiresAcceptance };
}

function attemptEvent(call: AttemptCall): string {
  return buildLoopPlusFinishEventId(call.request.subtaskId, call.request.attemptId);
}

test("successor starts before acceptance while independent work and frozen reviews keep moving", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "显式依赖与独立任务" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    dependentSubtask("successor", ["prerequisite"]), dependentSubtask("prerequisite", []), dependentSubtask("independent", []),
  ] }));
  await flush();
  assert.deepEqual(env.attempts.map((a) => a.request.subtaskId), ["prerequisite", "independent"]);
  assert.deepEqual(env.tasks.get(run.taskId!)?.subTasks.find((s) => s.id === "successor")?.dependsOn, ["prerequisite"]);
  env.attempts[0].resolve({ outcome: "completed", detail: "prerequisite done" });
  await flush();
  const frozen = env.mains[1];
  assert.deepEqual(frozen.request.reviewEventIds, [attemptEvent(env.attempts[0])]);
  assert.doesNotMatch(frozen.request.prompt, /One-time dispatch-first check/);
  assert.deepEqual(env.attempts.map((a) => a.request.subtaskId), ["prerequisite", "independent", "successor"]);
  assert.doesNotMatch(frozen.request.prompt, /reason=review_pending/);
  env.attempts[1].resolve({ outcome: "completed", detail: "later independent completion" });
  await flush();
  assert.deepEqual(frozen.request.reviewEventIds, [attemptEvent(env.attempts[0])]);
  frozen.resolve(decisionJson({ status: "accept", reviewEventId: attemptEvent(env.attempts[0]), subtasks: [] }));
  await flush();
  assert.deepEqual(env.attempts.map((a) => a.request.subtaskId), ["prerequisite", "independent", "successor"]);
  assert.deepEqual(env.attempts[2].request.dependsOn, ["prerequisite"]);
  assert.deepEqual(env.mains[2].request.reviewEventIds, [attemptEvent(env.attempts[1])]);
  env.mains[2].resolve(completedDecision({ reviewEventId: attemptEvent(env.attempts[1]) }));
  await flush();
  assert.equal(env.tasks.get(run.taskId!)?.status, "running", "completed cannot bypass a live successor");
  env.attempts[2].resolve({ outcome: "completed", detail: "successor done" });
  await flush();
  env.mains[3].resolve(completedDecision({ reviewEventId: attemptEvent(env.attempts[2]) }));
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
});

for (const status of ["wait", "dispatch", "completed"] as const) {
  test(`a successor starts before the prerequisite report is acknowledged through ${status}`, async () => {
    const env = harness();
    const run = env.host.tryRun({ displayPrompt: "报告确认释放依赖" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
      dependentSubtask("report-source", [], false), dependentSubtask("report-child", ["report-source"]),
    ] }));
    await flush();
    env.attempts[0].resolve({ outcome: "completed", detail: "report evidence" });
    await flush();
    assert.deepEqual(env.attempts.map((a) => a.request.subtaskId), ["report-source", "report-child"]);
    assert.equal(snapshotOf(env.tasks.get(run.taskId!)).reportQueue?.length, 1);
    const confirmation = { reportEventIds: [attemptEvent(env.attempts[0])] };
    env.mains[1].resolve(status === "completed" ? completedDecision(confirmation) : decisionJson({
      status, ...confirmation, ...(status === "dispatch" ? { subtasks: [dependentSubtask("extra", [])] } : {}),
    }));
    await flush();
    assert.equal(env.attempts.filter((a) => a.request.subtaskId === "report-child").length, 1);
    assert.equal(env.tasks.get(run.taskId!)?.status, "running");
    assert.equal(snapshotOf(env.tasks.get(run.taskId!)).seenAttempts.find((a) => a.subtaskId === "report-source")?.disposition, "reported");
    env.host.stopParent(run.taskId!);
    await run.done;
  });
}

test("a conflict-blocked successor considers the latest prerequisite after the whole review decision", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "整份决策后再准入" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    dependentSubtask("source", []), dependentSubtask("child", ["source"]),
    { ...dependentSubtask("other", []), writeFiles: ["src/child.ts"] },
  ] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "first source" });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: attemptEvent(env.attempts[0]),
    reviews: [{ reviewEventId: attemptEvent(env.attempts[0]), acceptance: "passed", reason: "first attempt passed" }],
    independentSubtaskIds: ["source"], subtasks: [dependentSubtask("source", [])],
    controls: [{ id: "other", action: "close" }],
  }));
  await flush();
  assert.equal(env.attempts.some((a) => a.request.subtaskId === "child"), false);
  const latestSource = env.attempts.filter((a) => a.request.subtaskId === "source").at(-1)!;
  assert.notEqual(latestSource.request.attemptId, env.attempts[0].request.attemptId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).pending.some((a) => a.subtaskId === "child"), true);
  latestSource.resolve({ outcome: "completed", detail: "latest source" });
  await flush();
  assert.equal(env.attempts.filter((a) => a.request.subtaskId === "child").length, 1);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("failed prerequisite dispatches same-id repair while independent delivery remains live", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "失败依赖可修复" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    dependentSubtask("failed-source", []), dependentSubtask("waiting-child", ["failed-source"]), dependentSubtask("independent", []),
  ] }));
  await flush();
  assert.deepEqual(env.attempts.map((a) => a.request.subtaskId), ["failed-source", "independent"]);
  env.attempts[0].resolve({ outcome: "failed", detail: "validation failed" });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: attemptEvent(env.attempts[0]),
    reviews: [{ reviewEventId: attemptEvent(env.attempts[0]), acceptance: "failed", reason: "validation failed", repairGuidance: "修复验证失败项并重跑该检查。" }],
    subtasks: [],
  }));
  await flush();
  assert.equal(env.mains.length, 2, "independent execution remains live");
  assert.equal(env.attempts.length, 3);
  assert.equal(env.attempts[2].request.subtaskId, "failed-source");
  env.attempts[1].resolve({ outcome: "completed", detail: "independent passed" });
  await flush();
  env.mains[2].resolve(decisionJson({ status: "accept", reviewEventId: attemptEvent(env.attempts[1]),
    reviews: [{ reviewEventId: attemptEvent(env.attempts[1]), acceptance: "passed", reason: "independent delivery passed" }], subtasks: [] }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).seenAttempts[0].acceptance, "failed");
  assert.equal(env.attempts.some((a) => a.request.subtaskId === "waiting-child"), false);
  env.attempts[2].resolve({ outcome: "completed", detail: "repair passed" });
  await flush();
  env.mains[3].resolve(decisionJson({ status: "accept", reviewEventId: attemptEvent(env.attempts[2]),
    reviews: [{ reviewEventId: attemptEvent(env.attempts[2]), acceptance: "passed", reason: "repair passed" }], subtasks: [] }));
  await flush();
  assert.equal(env.attempts[3].request.subtaskId, "waiting-child");
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("failed review starts exactly one same-ID repair while admitting independent work", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "修复失败交付" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["source.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "交付存在问题" });
  await flush();
  const original = env.attempts[0];
  const review = env.mains[1];
  const failedEventId = review.request.reviewEventIds![0];
  review.resolve(decisionJson({ status: "accept", reviewEventIds: [failedEventId], reviews: [
    { reviewEventId: failedEventId, acceptance: "failed", reason: "验证失败", repairGuidance: "修复验证失败项并运行针对性复验。" },
  ], independentSubtaskIds: ["independent"], subtasks: [
    subtask("independent", ["independent.ts"]),
  ] }));
  await flush();
  const snapshot = snapshotOf(env.tasks.get(run.taskId!));
  assert.equal(snapshot.seenAttempts[0].acceptance, "failed");
  assert.equal(snapshot.seenAttempts[0].repairRequired, undefined, "the persisted repair marker is consumed after launch");
  assert.equal(snapshot.running.some((item) => item.subtaskId === "independent"), true);
  const repairs = env.attempts.filter(item => item.request.subtaskId === "source" && item.request.attemptId !== original.request.attemptId);
  assert.equal(repairs.length, 1);
  const repair = repairs[0];
  assert.equal(snapshot.seenAttempts.find(item => item.attemptId === repair.request.attemptId)?.repairOfAttemptId, original.request.attemptId);
  const independent = env.attempts.find(item => item.request.subtaskId === "independent");
  assert.ok(independent);
  repair.resolve({ outcome: "completed", detail: "同 ID 返工通过" });
  independent.resolve({ outcome: "completed", detail: "独立交付通过" });
  await flush();
  const nextReview = env.mains.at(-1)!;
  const repairEventId = buildLoopPlusFinishEventId("source", repair.request.attemptId);
  const independentEventId = buildLoopPlusFinishEventId("independent", independent.request.attemptId);
  assert.deepEqual(nextReview.request.reviewEventIds, [repairEventId], "the first finished attempt freezes before its later sibling receipt");
  assert.deepEqual(new Set([snapshotOf(env.tasks.get(run.taskId!)).currentReview?.eventId,
    ...snapshotOf(env.tasks.get(run.taskId!)).reviewQueue.map((item) => item.eventId)]), new Set([repairEventId, independentEventId]));
  nextReview.resolve(acceptWithIndependentWork(nextReview.request.reviewEventIds ?? [], []));
  await flush();
  const independentReview = env.mains.at(-1)!;
  assert.deepEqual(independentReview.request.reviewEventIds, [independentEventId]);
  independentReview.resolve(acceptWithIndependentWork(independentReview.request.reviewEventIds ?? [], []));
  await flush();
  const closeout = env.mains.at(-1)!;
  assert.equal(closeout.request.kind, "closeout");
  closeout.resolve(completedDecision());
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).seenAttempts.some(item => item.repairRequired), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

async function resumeFrozenReviewAfterLateReport() {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "验收期间读取后到报告" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  const snapshot = () => snapshotOf(env.tasks.get(taskId));
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("delivery", ["delivery.ts"]), { ...subtask("report", ["report.md"]), requiresAcceptance: false },
    subtask("in-flight", ["in-flight.ts"]),
  ] }));
  await flush();
  const [delivery, report, inFlight] = env.attempts;
  delivery.resolve({ outcome: "completed", detail: "待验收交付" });
  await flush();
  const frozen = env.mains[1];
  const frozenIds = [attemptEvent(delivery)];
  assert.deepEqual(frozen.request.reviewEventIds, frozenIds);
  assert.deepEqual(frozen.request.reportEventIds, []);
  report.resolve({ outcome: "completed", detail: "LATE_REPORT_EVIDENCE" });
  await flush();
  frozen.resolve(decisionJson({ status: "blocked", finalSummary: "需要读取新报告" }));
  await flush();
  const reportRequest = env.mains[2];
  assert.deepEqual(reportRequest.request.reviewEventIds, []);
  assert.equal(reportRequest.request.reportOnly, true);
  const reportIds = [attemptEvent(report)];
  assert.deepEqual(reportRequest.request.reportEventIds, reportIds);
  assert.match(reportRequest.request.prompt, /LATE_REPORT_EVIDENCE/);
  reportRequest.resolve(decisionJson({ status: "wait", reportEventIds: reportIds }));
  await flush();
  const resumed = env.mains[3];
  assert.deepEqual(resumed.request.reviewEventIds, frozenIds);
  assert.deepEqual(resumed.request.reportEventIds, []);
  assert.deepEqual(snapshot().reportQueue ?? [], []);
  assert.deepEqual(snapshot().seenAttempts.filter((item) => item.disposition === "reported").map((item) => item.attemptId),
    [report.request.attemptId]);
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview, undefined);
  return { env, run, taskId, snapshot, resumed, frozenIds, inFlight };
}

test("late no-acceptance report handoff waits after accept and wakes on the next finish", async () => {
  const { env, run, taskId, snapshot, resumed, frozenIds, inFlight } = await resumeFrozenReviewAfterLateReport();
  resumed.resolve(decisionJson({ status: "accept", reviewEventIds: frozenIds }));
  await flush();
  assert.deepEqual(snapshot().running.map((item) => item.attemptId), [inFlight.request.attemptId]);
  assert.equal(snapshot().currentReview, null);
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.mains.length, 4, "the finished report handoff must not trigger another main request while work is in flight");

  inFlight.resolve({ outcome: "completed", detail: "在途交付已完成" });
  await flush();
  assert.equal(env.mains.length, 5);
  const next = env.mains[4];
  const nextIds = [attemptEvent(inFlight)];
  assert.deepEqual(next.request.reviewEventIds, nextIds);
  assert.deepEqual(next.request.reportEventIds, []);
  next.resolve(completedDecision({ reviewEventIds: nextIds }));
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "completed");
  await run.done;
});

test("late no-acceptance report handoff still allows a real blocker to trigger review and pause", async () => {
  const { env, run, taskId, snapshot, resumed, frozenIds, inFlight } = await resumeFrozenReviewAfterLateReport();
  const cause = "外部接口契约仍需负责人确认";
  const blocked = decisionJson({ status: "blocked", finalSummary: cause });
  resumed.resolve(blocked);
  await flush();
  assert.equal(env.tasks.get(taskId)?.loopPlusBlockReview?.state, "pending");
  assert.equal(env.mains.length, 5);
  const recheck = env.mains[4];
  assert.deepEqual(recheck.request.reviewEventIds, frozenIds);
  assert.deepEqual(recheck.request.reportEventIds, []);
  recheck.resolve(blocked);
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "running");
  assert.equal(env.mains.length, 5);
  inFlight.resolve({ outcome: "failed", detail: "测试账号无权访问接口" });
  await flush();
  env.mains[5].resolve(blocked);
  await flush();
  env.mains[6].resolve(blocked);
  await flush();
  assert.equal(env.tasks.get(taskId)?.status, "needs-review");
  assert.equal(env.tasks.get(taskId)?.finalSummary, buildLoopBlockerSummary(loopBlockerFixture(cause), "event_driven"));
  assert.equal(env.messages.filter((item) => item === "loop-plus-block-review").length, 2);
  assert.equal(env.messages.filter((item) => item === "loop-plus-blocked").length, 1);
  assert.deepEqual(snapshot().reviewQueue.map((item) => item.eventId), [...frozenIds, attemptEvent(inFlight)]);
  assert.equal(env.mains.length, 7);
  await run.done;
});

test("failed repair persistence restores the durable failed obligation and blocks completion", async () => {
  let failRepairWrite = false;
  const env = harness({ beforeUpdateTask: (patch) => {
    const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    if (failRepairWrite && snapshot?.seenAttempts.some((item) => item.subtaskId === "source"
      && item.attemptId !== "lp1-source" && item.disposition === "open")) {
      failRepairWrite = false;
      throw new Error("repair write failed");
    }
  } });
  const run = env.host.tryRun({ displayPrompt: "持久化返工" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("source", ["source.ts"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "需要返工" });
  await flush();
  const review = env.mains[1];
  const eventId = review.request.reviewEventIds![0];
  failRepairWrite = true;
  review.resolve(decisionJson({ status: "accept", reviewEventIds: [eventId], reviews: [
    { reviewEventId: eventId, acceptance: "failed", reason: "验证失败", repairGuidance: "修复验证失败项并运行针对性复验。" },
  ], subtasks: [] }));
  await run.done;
  const durable = snapshotOf(env.tasks.get(run.taskId!));
  assert.equal(durable.seenAttempts[0].acceptance, "failed");
  assert.equal(durable.seenAttempts[0].repairRequired, true);
  assert.equal(durable.running.concat(durable.pending).some((item) => item.subtaskId === "source"), false);
  assert.notEqual(env.tasks.get(run.taskId!)?.status, "completed");
});

test("reprompt inherits dependencies and resets acceptance, explicit empty list clears, invalid graph aborts nothing", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "依赖控制预检" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    dependentSubtask("source", []), {
      ...dependentSubtask("child", ["source"], false), conflictGroup: "old-group",
      writeFiles: ["src/old-child.ts"], taskType: "backend", codingDelivery: true,
    },
  ] }));
  await flush();
  env.host.submitUserMessage(run.taskId!, "调整依赖");
  await flush();
  const control = { id: "child", action: "reprompt", title: "调整后继任务", prompt: longPrompt("child", ["src/child.ts"]) };
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [control] }));
  await flush();
  const inherited = snapshotOf(env.tasks.get(run.taskId!)).pending.find((a) => a.subtaskId === "child")!;
  assert.deepEqual(inherited.dependsOn, ["source"]);
  assert.notEqual(inherited.requiresAcceptance, false);
  const inheritedRecord = env.tasks.get(run.taskId!)?.subTasks.find((a) => a.id === "child");
  assert.deepEqual(inheritedRecord?.dependsOn, ["source"]);
  assert.equal(inheritedRecord?.conflictGroup, "old-group");
  assert.deepEqual(inheritedRecord?.writeFiles, ["src/old-child.ts"]);
  assert.equal(inheritedRecord?.taskType, "backend");
  assert.equal(inheritedRecord?.codingDelivery, true);
  assert.equal(inheritedRecord?.requiresAcceptance, undefined, "reprompt record does not carry old acceptance exemption");
  env.host.submitUserMessage(run.taskId!, "拒绝未知前置");
  await flush();
  const before = snapshotOf(env.tasks.get(run.taskId!));
  env.mains[2].resolve(decisionJson({ status: "dispatch", controls: [{ ...control, dependsOn: ["new-id"] }],
    subtasks: [dependentSubtask("new-id", [])],
  }));
  await flush();
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).seenAttempts, before.seenAttempts);
  assert.equal(env.abortedAttemptIds.length, 0);
  env.mains[3].resolve(decisionJson({ status: "steer", controls: [{ ...control, dependsOn: [], writeFiles: [], conflictGroup: "", codingDelivery: false, requiresAcceptance: false }] }));
  await flush();
  assert.equal(env.attempts[1].request.subtaskId, "child");
  assert.deepEqual(env.attempts[1].request.dependsOn, []);
  assert.deepEqual(env.attempts[1].request.writeFiles, []);
  assert.equal(env.attempts[1].request.conflictGroup, undefined, "command projection keeps its existing empty-string shape");
  const replacedAttempt = snapshotOf(env.tasks.get(run.taskId!)).running.find((item) => item.subtaskId === "child");
  assert.equal(replacedAttempt?.requiresAcceptance, false);
  const explicitlyReplaced = env.tasks.get(run.taskId!)?.subTasks.find((a) => a.id === "child");
  assert.deepEqual(explicitlyReplaced?.dependsOn, []);
  assert.deepEqual(explicitlyReplaced?.writeFiles, []);
  assert.equal(explicitlyReplaced?.conflictGroup, "");
  assert.equal(explicitlyReplaced?.taskType, "backend");
  assert.equal(explicitlyReplaced?.codingDelivery, undefined);
  assert.equal(explicitlyReplaced?.requiresAcceptance, false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("closed prerequisite wakes dependency planning, unbounded correction and explicit resume recover", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "关闭依赖后继续规划" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("source", []), dependentSubtask("child", ["source"])] }));
  await flush();
  env.host.submitUserMessage(run.taskId!, "关闭前置");
  await flush();
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [{ id: "source", action: "close" }] }));
  await flush();
  assert.match(env.mains[2].request.prompt, /reason=closed/);
  for (let index = 2; index < 6; index += 1) {
    assert.match(env.mains[index].request.prompt, /reason=closed/);
    env.mains[index].resolve(decisionJson({ status: "wait" }));
    await tickMainWatchdog(env.host);
  }
  assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  assert.equal(env.logs.filter((l) => l.event === "loop-plus-protocol-miss").length, 4);
  assert.equal(env.attempts.some((item) => item.request.subtaskId === "child"), false);
  assert.equal(await isSettled(run.done), false);
  env.host.stopParent(run.taskId!);
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "stopped");
  const resumed = env.host.tryRun({ displayPrompt: "恢复依赖" }, env.target, { resumeTaskId: run.taskId, resumeRequested: true });
  await flush();
  const retry = env.mains.at(-1)!;
  assert.match(retry.request.prompt, /reason=closed/);
  retry.resolve(decisionJson({ status: "steer", controls: [{ id: "child", action: "reprompt", title: "独立执行后继", prompt: longPrompt("child", []), dependsOn: [] }] }));
  await flush();
  assert.equal(env.attempts[1].request.subtaskId, "child");
  env.host.stopParent(run.taskId!);
  await resumed.done;
});

test("immediate resume after dependency promotion failure preserves its lifecycle and drains queued wake once", async () => {
  let rejectPromotion = false;
  const env = harness({ beforeUpdateTask(patch) {
    if (rejectPromotion && (patch.loopPlus as LoopPlusSchedulerSnapshot | undefined)?.running.some((a) => a.subtaskId === "child")) {
      rejectPromotion = false;
      throw new Error("dependency reservation disk failure");
    }
  } });
  const run = env.host.tryRun({ displayPrompt: "依赖准入立即恢复" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("source", []), dependentSubtask("child", ["source"])] }));
  await flush();
  const childId = snapshotOf(env.tasks.get(run.taskId!)).pending[0].attemptId;
  rejectPromotion = true;
  env.attempts[0].resolve({ outcome: "completed", detail: "source finished" });
  await run.done;
  const saved = snapshotOf(env.tasks.get(run.taskId!));
  assert.deepEqual(saved.pending.map((a) => a.attemptId), [childId]);
  assert.deepEqual(saved.running, []);
  assert.equal(saved.currentReview?.eventId, attemptEvent(env.attempts[0]));
  assert.equal(env.attempts.length, 1);
  // Do not flush the failed consumer before resuming and queuing the next wake.
  const resumed = env.host.tryRun({ displayPrompt: "立即恢复" }, env.target, { resumeTaskId: run.taskId, resumeRequested: true });
  assert.equal(env.host.submitUserMessage(run.taskId!, "恢复后仅消费一次的消息"), true);
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.equal(env.attempts[1].request.attemptId, childId);
  assert.deepEqual(env.attempts[1].request.dependsOn, ["source"]);
  assert.equal(env.mains.length, 2);
  assert.equal(env.mains[1].request.kind, "review");
  assert.deepEqual(env.mains[1].request.reviewEventIds, [attemptEvent(env.attempts[0])]);
  assert.equal(env.maxMains(), 1);
  assert.equal(await isSettled(resumed.done), false);
  assert.equal(env.tasks.get(run.taskId!)?.status, "running");
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).seenAttempts, saved.seenAttempts);
  env.mains[1].resolve(decisionJson({ status: "accept", reviewEventId: attemptEvent(env.attempts[0]), subtasks: [] }));
  await flush();
  assert.equal(env.mains.length, 3);
  assert.equal(env.mains[2].request.kind, "user");
  assert.match(env.mains[2].request.prompt, /恢复后仅消费一次的消息/);
  env.mains[2].resolve(decisionJson({ status: "wait" }));
  await flush();
  assert.equal(env.mains.length, 3);
  assert.equal(env.attempts.length, 2);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).userMessageQueue, []);
  assert.deepEqual(env.abortedAttemptIds, []);
  env.host.stopParent(run.taskId!);
  await resumed.done;
});

test("failed persistence of dependency promotion rolls back reservations and reload starts once", async () => {
  let rejectPromotion = false;
  const env = harness({ beforeUpdateTask(patch) {
    if (rejectPromotion && (patch.loopPlus as LoopPlusSchedulerSnapshot | undefined)?.running.some((a) => a.subtaskId === "child")) {
      rejectPromotion = false;
      throw new Error("dependency reservation disk failure");
    }
  } });
  const run = env.host.tryRun({ displayPrompt: "依赖准入必须先落盘" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("source", []), dependentSubtask("child", ["source"])] }));
  await flush();
  rejectPromotion = true;
  env.attempts[0].resolve({ outcome: "completed", detail: "source finished" });
  await run.done;
  await flush();
  const saved = snapshotOf(env.tasks.get(run.taskId!));
  assert.equal(saved.running.length, 0);
  assert.deepEqual(saved.pending.map((a) => a.subtaskId), ["child"]);
  assert.equal(saved.currentReview?.eventId, attemptEvent(env.attempts[0]));
  assert.equal(env.attempts.length, 1);
  const reloaded = env.reloadHost();
  const resumed = reloaded.tryRun({ displayPrompt: "重试落盘" }, env.target, { resumeTaskId: run.taskId, resumeRequested: true });
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.deepEqual(env.attempts[1].request.dependsOn, ["source"]);
  assert.match(env.attempts[1].request.modelPrompt, /dependsOn.*source/);
  reloaded.stopParent(run.taskId!);
  await resumed.done;
});

test("cold dependency-only snapshot wakes planning and watchdog preserves a live repair", async () => {
  const env = harness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([{ subtaskId: "source", attemptId: "old-source" }, { subtaskId: "child", attemptId: "old-child", dependsOn: ["source"] }]);
  scheduler.applyControls([{ subtaskId: "source", action: "close" }]);
  const task = baseTask("dependency-cold", scheduler.snapshot());
  task.subTasks = [dependentSubtask("source", []), dependentSubtask("child", ["source"])].map((s) => ({ ...s, id: s.id!, status: "pending" }));
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "恢复阻塞图" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  assert.equal(env.attempts.length, 0);
  assert.match(env.mains[0].request.prompt, /dependsOn=source latestAttempt=old-source reason=closed/);
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("source", [])] }));
  await flush();
  assert.equal(env.attempts[0].request.subtaskId, "source");
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.attempts.length, 1, "watchdog keeps the live repair");
  env.host.stopParent(task.id);
  await run.done;
});


test("acknowledging a report and redispatching its logical id only blocks newly queued successors", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "报告与重派同一决策" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("source", [], false), dependentSubtask("child", ["source"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "first report" });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "dispatch", reportEventIds: [attemptEvent(env.attempts[0])],
    subtasks: [dependentSubtask("late-child", ["source"]), dependentSubtask("source", [], false)],
  }));
  await flush();
  assert.deepEqual(env.attempts.map((a) => a.request.subtaskId), ["source", "child", "source"]);
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).pending[0].subtaskId, "late-child");
  env.attempts[2].resolve({ outcome: "completed", detail: "latest report" });
  await flush();
  assert.equal(env.attempts[3].request.subtaskId, "late-child");
  env.host.stopParent(run.taskId!);
  await run.done;
});


test("wait acknowledging the last report arms closeout rather than waiting without live work", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "确认最后报告后收口" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("report", [], false)] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "last report" });
  await flush();
  env.mains[1].resolve(decisionJson({ status: "wait", reportEventIds: [attemptEvent(env.attempts[0])] }));
  await flush();
  assert.equal(env.mains[2].request.kind, "closeout");
  env.mains[2].resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
});


test("close preserves the dependency projection of the closed attempt", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "关闭不改写历史依赖" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [dependentSubtask("source", []), dependentSubtask("child", ["source"])] }));
  await flush();
  env.host.submitUserMessage(run.taskId!, "关闭后继");
  await flush();
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [{ id: "child", action: "close", dependsOn: [] }] }));
  await flush();
  assert.deepEqual(env.tasks.get(run.taskId!)?.subTasks.find((a) => a.id === "child")?.dependsOn, ["source"]);
  assert.deepEqual(snapshotOf(env.tasks.get(run.taskId!)).seenAttempts.find((a) => a.subtaskId === "child")?.dependsOn, ["source"]);
  env.host.stopParent(run.taskId!);
  await run.done;
});


test("allows parallel dispatch beyond the former cumulative subtask limit", async () => {
  const env = harness();
  const task = baseTask("parallel-budget", reviewedRoundsScheduler(49).snapshot());
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "implement" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["a.ts"]), subtask("beta", ["b.ts"])] }));
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.deepEqual(env.attempts.map((item) => item.request.subtaskId), ["alpha", "beta"]);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.length, 51);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("acceptance-exempt attempts, pending reservations, and reprompts continue past the former limit", async () => {
  const env = harness({ maxConcurrency: 1 });
  const task = baseTask("pending-budget", reviewedRoundsScheduler(48, 1).snapshot());
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "implement" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    { ...subtask("alpha", ["a.ts"]), requiresAcceptance: false }, subtask("beta", ["b.ts"]),
  ] }));
  await flush();
  const taskId = run.taskId ?? "";
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.length, 50);
  assert.equal(snapshotOf(env.tasks.get(taskId)).pending.length, 1);
  env.host.submitUserMessage(taskId, "stop alpha");
  await flush();
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [{ id: "alpha", action: "close" }] }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.length, 50);
  assert.equal(env.attempts.length, 2, "already reserved beta still launches at the limit");
  env.host.submitUserMessage(taskId, "reprompt beta");
  await flush();
  env.mains[2].resolve(decisionJson({ status: "steer", controls: [{ id: "beta", action: "reprompt", title: "修正 beta", prompt: longPrompt("beta", ["b.ts"]) }] }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.length, 51);
  assert.equal(env.attempts.length, 3);
  assert.notEqual(env.attempts[1].request.attemptId, env.attempts[2].request.attemptId);
  env.host.stopParent(taskId);
  await run.done;
});

test("reprompt creates a new attempt beyond the former cumulative subtask limit", async () => {
  const env = harness();
  const task = baseTask("reprompt-no-total-limit", reviewedRoundsScheduler(49).snapshot());
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "implement" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["a.ts"])] }));
  await flush();
  env.host.submitUserMessage(run.taskId ?? "", "correct alpha");
  await flush();
  env.mains[1].resolve(decisionJson({ status: "steer", controls: [{ id: "alpha", action: "reprompt", title: "修正 alpha", prompt: longPrompt("alpha", ["a.ts"]) }] }));
  await flush();
  assert.equal(env.attempts.length, 2);
  assert.notEqual(env.attempts[0].request.attemptId, env.attempts[1].request.attemptId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.length, 51);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});


test("Loop+ completes after more than 100 subtasks and 200 main decisions", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "implement sequential deliveries" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  for (let round = 0; round < 101; round += 1) {
    env.mains.at(-1)!.resolve(decisionJson({ status: "dispatch", subtasks: [subtask(`item-${round}`, [`item-${round}.ts`])] }));
    await flush();
    env.attempts.at(-1)!.resolve({ outcome: "completed", detail: "done" });
    await flush();
    const review = env.mains.at(-1)!;
    review.resolve(decisionJson({ status: "accept", reviewEventIds: review.request.reviewEventIds, subtasks: [] }));
    await flush();
  }
  assert.ok(env.mains.length > 200);
  env.mains.at(-1)!.resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).seenAttempts.filter((item) => item.disposition === "reviewed").length, 101);
});

// Build the dependency history through real host decisions, never by injecting
// an impossible dependent execution into a snapshot.
async function runningReviewDependency(options: { report?: boolean; independent?: boolean; reportCompanion?: boolean; inactive?: () => boolean } = {}) {
  const env = harness({ isAttemptActive: options.inactive });
  const run = env.host.tryRun({ displayPrompt: "验收选序与执行准入分别处理" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [
    subtask("source", ["src/source.ts"]),
    { ...subtask("successor", ["src/successor.ts"]), dependsOn: ["source"] },
    ...(options.independent ? [subtask("independent", ["src/independent.ts"])] : []),
    ...(options.reportCompanion ? [{ ...subtask("report", ["src/report.ts"]), requiresAcceptance: false }] : []),
  ] }));
  await flush();
  env.attempts.find((item) => item.request.subtaskId === "source")!.resolve({ outcome: "completed", detail: null });
  await flush();
  const first = env.mains.at(-1)!;
  first.resolve(decisionJson({ status: "accept", reviewEventIds: first.request.reviewEventIds, subtasks: [] }));
  await flush();
  assert.ok(env.attempts.some((item) => item.request.subtaskId === "successor"));
  env.host.submitUserMessage(taskId, "重新执行前置，保留已启动后继交付");
  await flush();
  env.mains.at(-1)!.resolve(decisionJson({ status: "dispatch", subtasks: [{
    ...subtask("source", ["src/source.ts"]), title: "source again",
    ...(options.report ? { requiresAcceptance: false } : {}),
  }] }));
  await flush();
  const source = env.attempts.filter((item) => item.request.subtaskId === "source").at(-1)!;
  const successor = env.attempts.find((item) => item.request.subtaskId === "successor")!;
  assert.notEqual(source.request.attemptId, env.attempts[0].request.attemptId);
  const id = (attempt: AttemptCall) => buildLoopPlusFinishEventId(attempt.request.subtaskId, attempt.request.attemptId);
  return { ...env, run, taskId, source, successor, id };
}

test("review selection defers only a running prerequisite's successor, then orders the new prerequisite first without a busy loop", async () => {
  const env = await runningReviewDependency({ independent: true });
  env.successor.resolve({ outcome: "completed", detail: "successor arrived first" });
  await flush();
  assert.equal(env.mains.length, 3);
  assert.equal(env.tasks.get(env.taskId)?.status, "running");
  const dependencyWait = env.tasks.get(env.taskId);
  env.host.checkWaitingMainTasks();
  env.host.checkWaitingMainTasks();
  assert.equal(env.tasks.get(env.taskId), dependencyWait, "unchanged dependency wait does not persist the same batch on every tick");
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(env.mains.length, 3, "watchdog leaves a live prerequisite alone");
  const independent = env.attempts.find((item) => item.request.subtaskId === "independent")!;
  independent.resolve({ outcome: "completed", detail: null });
  await flush();
  const frozen = env.mains.at(-1)!;
  assert.deepEqual(frozen.request.reviewEventIds, [env.id(independent)]);
  assert.match(frozen.request.prompt, /source.*attempt|execution_pending/s);
  env.source.resolve({ outcome: "completed", detail: null });
  await flush();
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), [env.id(independent)], "late prerequisite cannot rewrite the frozen batch");
  frozen.resolve(acceptWithIndependentWork(frozen.request.reviewEventIds ?? [], []));
  await flush();
  const next = env.mains.at(-1)!;
  assert.deepEqual(next.request.reviewEventIds, [env.id(env.source), env.id(env.successor)]);
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), next.request.reviewEventIds);
  next.resolve(acceptWithIndependentWork(next.request.reviewEventIds ?? [], []));
  await flush();
  const closeout = env.mains.at(-1)!;
  assert.equal(closeout.request.kind, "closeout");
  closeout.resolve(completedDecision());
  await env.run.done;
  assert.equal(env.tasks.get(env.taskId)?.status, "completed");
  assert.equal(env.maxMains(), 1);
});

for (const outcome of ["completed", "failed"] as const) {
  test(`frozen review explanations expire on prerequisite ${outcome} for both prompt refresh and main retry`, async () => {
    const env = await runningReviewDependency({ independent: true, reportCompanion: true });
    env.successor.resolve({ outcome: "completed", detail: "successor delivered before the new prerequisite" });
    await flush();
    env.host.submitUserMessage(env.taskId, "planning message before the frozen prefix");
    await flush();
    const user = env.mains.at(-1)!;
    assert.equal(user.request.kind, "user");
    const report = env.attempts.find((item) => item.request.subtaskId === "report")!;
    const independent = env.attempts.find((item) => item.request.subtaskId === "independent")!;
    report.resolve({ outcome: "completed", detail: "captured report evidence" });
    independent.resolve({ outcome: "completed", detail: "independent evidence" });
    env.host.submitUserMessage(env.taskId, "captured frozen message");
    await flush();
    user.reject(new Error("planning request failed while reports and reviews arrived"));
    await flush();
    const first = env.mains.at(-1)!;
    const identity = {
      eventId: first.request.reviewEventId,
      eventIds: first.request.reviewEventIds,
      reportIds: first.request.reportEventIds,
      messageCount: first.request.userMessageCount,
    };
    assert.deepEqual(identity, { eventId: env.id(independent), eventIds: [env.id(independent)],
      reportIds: [env.id(report)], messageCount: 2 });
    assert.match(first.request.prompt, /reason=execution_pending/);
    assert.match(first.request.prompt, new RegExp(env.source.request.attemptId));
    assert.match(first.request.prompt, /captured frozen message/);
    assert.match(first.request.prompt, /captured report evidence/);

    // An interrupted runner retains its open reservation and persists a
    // prompt refresh without changing the scheduler or its selection sequence.
    const selectionState = snapshotOf(env.tasks.get(env.taskId));
    const mainCount = env.mains.length;
    env.source.resolve({ outcome: "stopped", detail: "awaiting controlled continuation" });
    await flush();
    assert.equal(env.mains.length, mainCount);
    assert.deepEqual(snapshotOf(env.tasks.get(env.taskId)), selectionState);
    assert.match(first.request.prompt, /reason=execution_pending/,
      "refresh preserves an explanation still tied to the current scheduler state");

    // Retrying unchanged scheduler state uses that same validity rule.
    first.reject(new Error("temporary main failure before dependency state changes"));
    await tickMainWatchdog(env.host);
    const retry = env.mains.at(-1)!;
    assert.notEqual(retry, first);
    assert.match(retry.request.prompt, /reason=execution_pending/);
    assert.deepEqual(snapshotOf(env.tasks.get(env.taskId)), selectionState,
      "retrying a held batch must not prepare or mutate the scheduler");

    // A real finish persists and refreshes the in-flight request, without
    // selecting again or changing the identity submitted by this main call.
    assert.equal(env.host.notifySubtaskContinuation(env.taskId, "source", outcome,
      "new prerequisite finished during frozen review", undefined, undefined, env.source.request.attemptId), true);
    await flush();
    const afterFinish = snapshotOf(env.tasks.get(env.taskId));
    assert.doesNotMatch(retry.request.prompt, /reason=execution_pending/);
    assert.doesNotMatch(retry.request.modelPrompt, /reason=execution_pending/);
    assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), identity.eventIds);
    assert.equal(afterFinish.currentReview?.eventId, identity.eventId);
    assert.deepEqual(afterFinish.reviewQueue.map((item) => item.eventId), [env.id(env.successor), env.id(env.source)]);
    assert.equal(afterFinish.seenAttempts.find((item) => item.attemptId === env.source.request.attemptId)?.disposition, "finished");

    env.host.submitUserMessage(env.taskId, "late message excluded from the frozen prefix");
    await flush();
    const beforeRetry = snapshotOf(env.tasks.get(env.taskId));
    retry.reject(new Error("temporary main failure after dependency state changes"));
    await tickMainWatchdog(env.host);
    const current = env.mains.at(-1)!;
    assert.notEqual(current, retry);
    assert.doesNotMatch(current.request.prompt, /reason=execution_pending/);
    for (const call of [retry, current]) {
      assert.deepEqual({ eventId: call.request.reviewEventId, eventIds: call.request.reviewEventIds,
        reportIds: call.request.reportEventIds, messageCount: call.request.userMessageCount }, identity);
      assert.match(call.request.prompt, /captured frozen message/);
      assert.match(call.request.prompt, /captured report evidence/);
      assert.doesNotMatch(call.request.prompt, /late message excluded/);
    }
    assert.deepEqual(snapshotOf(env.tasks.get(env.taskId)), beforeRetry,
      "failure retry must not reorder, acknowledge, or expand any prefix");
    assert.equal(env.attempts.length, 5, "refresh and retry launch no additional attempts");
    assert.equal(env.tasks.get(env.taskId)?.status, "running");

    current.resolve(completedDecision({ reviewEventIds: identity.eventIds, reportEventIds: identity.reportIds }));
    await flush();
    const next = env.mains.at(-1)!;
    assert.deepEqual(next.request.reviewEventIds, [env.id(env.source), env.id(env.successor)],
      "the next new batch still selects the latest prerequisite before its successor");
    const confirmed = snapshotOf(env.tasks.get(env.taskId));
    assert.equal(confirmed.completed, false, "remaining unconfirmed events still prevent global completed");
    assert.equal(confirmed.seenAttempts.find((item) => item.attemptId === independent.request.attemptId)?.disposition, "reviewed");
    assert.equal(confirmed.seenAttempts.find((item) => item.attemptId === report.request.attemptId)?.disposition, "reported");
    assert.deepEqual(confirmed.userMessageQueue, ["late message excluded from the frozen prefix"]);
    assert.equal(next.request.userMessageCount, 1);
    assert.deepEqual(next.request.reportEventIds, []);
    assert.equal(env.maxMains(), 1);
    env.host.stopParent(env.taskId);
    await env.run.done;
  });
}

test("review selection consumes an unconfirmed prerequisite report FIFO before selecting its successor", async () => {
  const env = await runningReviewDependency({ report: true });
  env.successor.resolve({ outcome: "completed", detail: null });
  await flush();
  assert.equal(env.mains.length, 3);
  env.source.resolve({ outcome: "completed", detail: "source report evidence" });
  await flush();
  const report = env.mains.at(-1)!;
  assert.equal(report.request.kind, "continue");
  assert.deepEqual(report.request.reviewEventIds, []);
  assert.deepEqual(report.request.reportEventIds, [env.id(env.source)]);
  assert.match(report.request.prompt, /reason=report_pending/);
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);
  report.resolve(decisionJson({ status: "wait", reportEventIds: report.request.reportEventIds }));
  await flush();
  const review = env.mains.at(-1)!;
  assert.deepEqual(review.request.reviewEventIds, [env.id(env.successor)]);
  assert.deepEqual(review.request.reportEventIds, []);
  review.resolve(completedDecision({ reviewEventIds: review.request.reviewEventIds }));
  await env.run.done;
});

test("review selection survives same-host stop/resume and watchdog recovery", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  let active = true;
  const env = await runningReviewDependency({ inactive: () => active });
  env.successor.resolve({ outcome: "completed", detail: null });
  await flush();
  env.host.stopParent(env.taskId);
  await env.run.done;
  const resumed = env.host.tryRun({ displayPrompt: "恢复待审任务" }, env.target, { resumeTaskId: env.taskId, resumeRequested: true });
  await flush();
  const continuedSource = env.attempts.at(-1)!;
  assert.equal(continuedSource.request.attemptId, env.source.request.attemptId);
  const beforeDelivery = snapshotOf(env.tasks.get(env.taskId));
  assert.deepEqual([beforeDelivery.currentReview, ...beforeDelivery.reviewQueue].filter(Boolean).map(item => item?.eventId),
    [env.id(env.successor)]);
  continuedSource.resolve({ outcome: "completed", detail: "前置任务续跑后交付" });
  await flush();
  const review = env.mains.at(-1)!;
  assert.deepEqual(review.request.reviewEventIds, [env.id(env.source), env.id(env.successor)]);
  review.resolve(decisionJson({
    status: "accept",
    reviewEventIds: review.request.reviewEventIds,
    reviews: [
      { reviewEventId: env.id(env.source), acceptance: "passed", reason: "前置交付已完成" },
      { reviewEventId: env.id(env.successor), acceptance: "passed", reason: "后继交付已完成" },
    ],
    subtasks: [],
  }));
  await flush();
  const closeout = env.mains.at(-1)!;
  assert.equal(closeout.request.kind, "closeout");
  closeout.resolve(completedDecision());
  await resumed.done;

  const watched = await runningReviewDependency({ inactive: () => active });
  watched.successor.resolve({ outcome: "completed", detail: null });
  await flush();
  active = false;
  now += 300_000;
  watched.host.checkWaitingTasks();
  await flush();
  assert.equal(watched.mains.length, 4);
  assert.deepEqual(watched.mains.at(-1)?.request.reviewEventIds, [watched.id(watched.source), watched.id(watched.successor)]);
  const recovered = snapshotOf(watched.tasks.get(watched.taskId));
  assert.equal(recovered.currentReview?.outcome, "unconfirmed");
  assert.equal(recovered.reviewQueue[0].outcome, "completed");
  watched.host.stopParent(watched.taskId);
  await watched.run.done;
});

function dependencyReviewChainTask(id: string) {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  const spec = (index: number, attempt: string) => ({ subtaskId: `chain-${index}`, attemptId: attempt,
    writeFiles: [`src/chain-${index}.ts`], dependsOn: index ? [`chain-${index - 1}`] : [] });
  // Each old predecessor passes before the next execution is admitted.
  for (let index = 0; index < 5; index += 1) {
    const item = spec(index, `old-${index}`);
    assert.equal(scheduler.dispatch([item]).started.length, 1);
    scheduler.finish({ ...item, outcome: "completed" });
    const review = scheduler.claimNextReview();
    assert.ok(review.item);
    scheduler.submitReviewBatch([review.item.eventId], [
      loopPlusReviewVerdictFixture(review.item.eventId, "passed", "依赖前置验收通过"),
    ]);
  }
  // Reprompt from the leaf up while its latest predecessor is still passed.
  for (let index = 4; index >= 0; index -= 1) {
    assert.equal(scheduler.dispatch([spec(index, `new-${index}`)]).started.length, 1);
  }
  for (let index = 4; index >= 0; index -= 1) scheduler.finish({ ...spec(index, `new-${index}`), outcome: "completed" });
  const task = baseTask(id, scheduler.snapshot());
  task.subTasks = Array.from({ length: 5 }, (_, index) => ({ id: `chain-${index}`, title: `chain-${index}`, status: "completed" as const, updatedAt: 1 }));
  return task;
}

test("review selection cold recovery sorts a real reversed transitive chain and truncates at four", async () => {
  const env = harness();
  const task = dependencyReviewChainTask("transitive-review");
  env.tasks.set(task.id, task);
      const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, { resumeTaskId: task.id });
  await flush();
  const ordered = Array.from({ length: 5 }, (_, index) => buildLoopPlusFinishEventId(`chain-${index}`, `new-${index}`));
  assert.deepEqual(env.mains[0].request.reviewEventIds, ordered.slice(0, 4));
  env.mains[0].resolve(acceptWithIndependentWork(ordered.slice(0, 4), []));
  await flush();
  assert.equal(env.tasks.get(task.id)?.status, "running", "the fifth unconfirmed event still gates completed");
  assert.deepEqual(env.mains[1].request.reviewEventIds, ordered.slice(4));
  env.mains[1].resolve(acceptWithIndependentWork(ordered.slice(4), []));
  await flush();
  const closeout = env.mains.at(-1)!;
  assert.equal(closeout.request.kind, "closeout");
  closeout.resolve(completedDecision());
  await run.done;
  assert.equal(env.tasks.get(task.id)?.status, "completed");
});

test("review selection a failed predecessor can be reviewed before existing successor evidence but cannot admit new execution", async () => {
  const env = await runningReviewDependency();
  env.successor.resolve({ outcome: "completed", detail: null });
  await flush();
  env.source.resolve({ outcome: "failed", detail: "real failed prerequisite" });
  await flush();
  const review = env.mains.at(-1)!;
  assert.deepEqual(review.request.reviewEventIds, [env.id(env.source), env.id(env.successor)]);
  review.resolve(decisionJson({ status: "accept", reviewEventIds: review.request.reviewEventIds,
    reviews: [
      { reviewEventId: env.id(env.source), acceptance: "failed", reason: "执行失败，保留真实失败",
        repairGuidance: "修复前置失败并重跑其针对性验证。" },
      { reviewEventId: env.id(env.successor), acceptance: "passed", reason: "后继已有独立有效交付" },
    ], acceptance: { passed: false, checks: loopPlusAcceptanceChecksFixture().map((item) => ({ ...item, passed: false })) },
    subtasks: [{ ...subtask("new-dependent", ["src/new-dependent.ts"]), dependsOn: ["source"] }],
    independentSubtaskIds: ["new-dependent"],
  }));
  await flush();
  const state = snapshotOf(env.tasks.get(env.taskId));
  assert.equal(state.seenAttempts.find((item) => item.attemptId === env.source.request.attemptId)?.acceptance, "failed");
  assert.equal(state.seenAttempts.find((item) => item.attemptId === env.successor.request.attemptId)?.acceptance, "passed");
  assert.equal(state.pending.some((item) => item.subtaskId === "new-dependent"), true);
  assert.equal(env.attempts.some((item) => item.request.subtaskId === "new-dependent"), false);
  env.host.stopParent(env.taskId);
  await env.run.done;
});

test("a dependency-blocked idle parent keeps wait/completed corrections unbounded without dispatch", async () => {
  for (const status of ["wait", "completed"] as const) {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
    const root = { subtaskId: "root", attemptId: "root-cancelled" };
    scheduler.dispatch([root]);
    scheduler.finish({ ...root, outcome: "failed" });
    scheduler.claimNextReview();
    const rootEventId = buildLoopPlusFinishEventId(root.subtaskId, root.attemptId);
    assert.equal(scheduler.submitReviewBatch([rootEventId], [
      loopPlusReviewVerdictFixture(rootEventId, "cancelled", "需求已撤销"),
    ]).ok, true);
    assert.equal(scheduler.dispatch([{ subtaskId: "source", attemptId: "source-pending", dependsOn: ["root"] }]).started.length, 0);
    const env = harness();
    const task = baseTask(`review-deadlock-${status}`, scheduler.snapshot());
    env.tasks.set(task.id, task);
    const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, { resumeTaskId: task.id });
    await flush();
    for (let index = 0; index < 4; index += 1) {
      const main = env.mains[index];
      assert.ok(main, JSON.stringify({
        status,
        index,
        runHandled: run.handled,
        mainCount: env.mains.length,
        taskStatus: env.tasks.get(task.id)?.status,
        snapshot: snapshotOf(env.tasks.get(task.id)),
        logs: env.logs.map((item) => ({ event: item.event, payload: item.payload })),
        messages: env.messages,
      }));
      assert.equal(main.request.kind, "continue", JSON.stringify({
        status,
        index,
        actualKind: main.request.kind,
        reviewEventIds: main.request.reviewEventIds,
        snapshot: snapshotOf(env.tasks.get(task.id)),
      }));
      assert.deepEqual(main.request.reviewEventIds, []);
      assert.match(main.request.prompt, /source-pending/);
      assert.match(main.request.prompt, /reason=closed/);
      main.resolve(status === "wait" ? decisionJson({ status }) : completedDecision());
      await tickMainWatchdog(env.host);
    }
    assert.equal(env.mains.length, 5, "a new correction request remains active beyond the former retry ceiling");
    assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 4);
    const saved = snapshotOf(env.tasks.get(task.id));
    assert.equal(saved.completed, false);
    assert.equal(saved.reviewQueue.length, 0);
    assert.equal(saved.pending[0].attemptId, "source-pending");
    assert.equal(env.tasks.get(task.id)?.status, "running");
    assert.equal(env.attempts.length, 0);
    assert.equal(await isSettled(run.done), false);
    env.host.stopParent(task.id);
    await run.done;
  }
});

test("需求变更时撤销冻结验收并保留晚到事件，随后可以正常完成", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "按最新需求交付" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("old", []), subtask("keep", [])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "旧需求实现" });
  await flush();
  const oldReview = env.mains[1];
  const eventId = oldReview.request.reviewEventIds![0];
  env.attempts[1].resolve({ outcome: "completed", detail: "当前需求实现" });
  env.host.submitUserMessage(run.taskId!, "旧需求取消，不再验收旧交付");
  await flush();
  oldReview.resolve(JSON.stringify({ status: "accept", progressPercent: 70, reviewEventId: eventId,
    progressEstimate: { delivered: 70, implementation: 30, verification: 0, rework: 0 },
    reviews: [{ reviewEventId: eventId, acceptance: "cancelled", reason: "用户已取消旧需求" }],
    remainingGoalAssessment: {
      requirements: [{
        requirement: "保留当前需求的交付",
        disposition: "covered",
        reason: "已有子任务继续交付且即将进入验收。",
        subtaskIds: ["keep"],
      }],
    } }));
  await flush();
  const snapshot = snapshotOf(env.tasks.get(run.taskId!));
  assert.equal(snapshot.seenAttempts.find((item) => item.subtaskId === "old")?.acceptance, "cancelled");
  assert.equal(snapshot.seenAttempts.find((item) => item.subtaskId === "old")?.acceptanceReason, "用户已取消旧需求");
  assert.equal(env.acceptanceFeedback.length, 1);
  assert.match(env.acceptanceFeedback[0].body, /验收已撤销/u);
  assert.doesNotMatch(env.acceptanceFeedback[0].body, /❌|✅/u);
  assert.equal(env.mains[2].request.reviewEventIds!.length, 1);
  assert.notEqual(env.mains[2].request.reviewEventIds![0], eventId);
  assert.notEqual(env.tasks.get(run.taskId!)?.status, "completed");
  env.mains[2].resolve(completedDecision({ reviewEventId: env.mains[2].request.reviewEventIds![0] }));
  await flush();
  await run.done;
  assert.equal(env.tasks.get(run.taskId!)?.status, "completed");
});

test("consumer failure summary is Chinese and an explicit summary stays ahead of it", () => {
  const explicit = "请先恢复隔离环境后再继续验收。";
  assert.equal(resolveLoopPlusPauseFinalSummary("error", "loop-plus-consumer-failed", explicit), explicit);
  assert.equal(resolveLoopPlusPauseFinalSummary("error", "loop-plus-consumer-failed"), LOOP_PLUS_CONSUMER_FAILURE_SUMMARY);
  assert.equal(resolveLoopPlusPauseFinalSummary("error", "loop-plus-consumer-failed", ""), "");
  assert.equal(resolveLoopPlusPauseFinalSummary("needs-review", "loop-plus-protocol-paused"), undefined);
  const fallback = buildLoopGroupChatFinalStatusSection({
    id: "task-consumer",
    status: "error",
    schedulingMode: "event_driven",
    updatedAt: 0,
    finalSummary: LOOP_PLUS_CONSUMER_FAILURE_SUMMARY,
  });
  assert.equal(fallback?.heading, "任务中断");
  assert.match(fallback?.body ?? "", /### 中断说明\n主任务执行意外中断/);
  assert.match(fallback?.body ?? "", /点击“继续执行”/);
  assert.doesNotMatch(fallback?.body ?? "", /execution-error|loop-plus-consumer-failed/);
  const preferred = buildLoopGroupChatFinalStatusSection({
    id: "task-consumer",
    status: "error",
    schedulingMode: "event_driven",
    updatedAt: 0,
    finalSummary: explicit,
  });
  assert.match(preferred?.body ?? "", /请先恢复隔离环境后再继续验收/);
  assert.doesNotMatch(preferred?.body ?? "", /execution-error|loop-plus-consumer-failed|主任务执行意外中断/);
});

test("a non-retryable projection write error after dispatch pauses without replaying the decision", async () => {
  let failEstimateWrite = true;
  const env = harness({
    maxConcurrency: 1,
    beforeUpdateTask: (patch) => {
      if (failEstimateWrite && patch.estimatedRemainingRounds === 3) {
        failEstimateWrite = false;
        throw new Error("estimated rounds write failed");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    estimatedRemainingRounds: 3,
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await run.done;

  const taskId = run.taskId ?? "";
  const task = env.tasks.get(taskId);
  assert.equal(task?.status, "error");
  assert.equal(env.mains.length, 1);
  assert.equal(env.attempts.length, 0);
  assert.deepEqual(snapshotOf(task).pending.map((item) => item.subtaskId), ["alpha", "beta"]);
  assert.equal(snapshotOf(task).running.length, 0);
  const failure = env.logs.find((item) => item.event === "loop-plus-consumer-failed")?.payload as Record<string, unknown>;
  assert.equal(failure.stage, "estimated-rounds-commit");
  assert.equal(failure.reason, "unknown");
  assert.equal(env.messages.includes("loop-plus-consumer-failed"), true);

  env.host.stopParent(taskId);
  await run.done;
});

test("transient projection and reservation locks after dispatch recover the committed FIFO queue without replay", async () => {
  const retry = deferred<void>();
  let projectionLocks = 0;
  let reservationLocks = 0;
  let pauseWrites = 0;
  let reservationBeforeLaunch: LoopPlusSchedulerSnapshot | undefined;
  const env = harness({
    maxConcurrency: 1,
    delay: () => retry.promise,
    beforeUpdateTask: (patch) => {
      if (patch.status === "error" || patch.status === "needs-review") pauseWrites += 1;
      if (patch.estimatedRemainingRounds === 3 && projectionLocks === 0) {
        projectionLocks += 1;
        throw new OrdinaryUpdateIdentityLockBusy("estimated-rounds");
      }
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (snapshot?.running.some((item) => item.subtaskId === "alpha") && reservationLocks === 0) {
        reservationLocks += 1;
        throw new OrdinaryUpdateIdentityLockBusy("reservation-write");
      }
    },
    prepareCommunication: (task) => {
      reservationBeforeLaunch = snapshotOf(task);
      return null;
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  const taskId = run.taskId!;
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    estimatedRemainingRounds: 3,
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));

  try {
    await flush();
    assert.equal(projectionLocks, 1);
    const lockedTask = env.tasks.get(taskId);
    assert.equal(lockedTask?.status, "running", "projection identity lock must not pause the parent");
    assert.equal(reservationLocks, 1);
    const committed = snapshotOf(lockedTask);
    assert.deepEqual(committed.pending.map((item) => item.subtaskId), ["alpha", "beta"]);
    assert.deepEqual(committed.running, []);
    assert.equal(env.mains.length, 1);
    assert.equal(env.attempts.length, 0);

    retry.resolve();
    await flush();
    const task = env.tasks.get(taskId);
    assert.equal(task?.status, "running");
    assert.equal(pauseWrites, 0);
    assert.equal(await isSettled(run.done), false);
    assert.deepEqual(env.mains.map((item) => item.request.kind), ["initial", "continue"]);
    assert.deepEqual(env.attempts.map(({ request }) => [request.subtaskId, request.attemptId]), [
      ["alpha", committed.pending[0].attemptId],
    ]);
    const saved = snapshotOf(task);
    assert.deepEqual(saved.pending, [committed.pending[1]]);
    assert.deepEqual(saved.running.map((item) => item.attemptId), [committed.pending[0].attemptId]);
    assert.deepEqual(reservationBeforeLaunch?.running, saved.running);
    assert.deepEqual(reservationBeforeLaunch?.pending, saved.pending);
    assert.equal(env.logs.some((item) => item.event === "loop-plus-consumer-failed"), false);
    assert.equal(env.messages.includes("loop-plus-consumer-failed"), false);
    const retryReasons = env.logs.filter((item) => item.event === "loop-plus-consumer-commit-retry")
      .map((item) => item.payload as { stage: string; reason: string });
    assert.deepEqual(retryReasons.map(({ stage, reason }) => [stage, reason]), [
      ["estimated-rounds", "identity-lock-present"],
      ["estimated-rounds", "identity-lock-released"],
    ]);
  } finally {
    env.host.stopParent(taskId);
    retry.resolve();
    await run.done;
  }
});

test("consumer failure persists execution-error through pause and a later finish only carries it", async () => {
  let explode = false;
  let pauseWriteAttempts = 0;
  let observePauseRetries = false;
  const pauseRetryDelays: number[] = [];
  const env = harness({
    delay: async (ms) => {
      if (observePauseRetries) pauseRetryDelays.push(ms);
    },
    beforeReadTask: () => {
      if (!explode) return;
      explode = false;
      throw new Error("synthetic-consumer-escape");
    },
    beforeUpdateTask: (patch) => {
      if (patch.status === "error") {
        pauseWriteAttempts += 1;
        if (pauseWriteAttempts > 10) return;
        throw new OrdinaryUpdateIdentityLockBusy("pause-write");
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  assert.equal(env.attempts.length, 2);
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.at(-1)!;
  assert.equal(review.request.kind, "review");
  explode = true;
  observePauseRetries = true;
  review.resolve(decisionJson({ status: "wait" }));
  await run.done;
  const taskId = run.taskId ?? "";
  const paused = env.tasks.get(taskId);
  assert.equal(paused?.status, "error");
  assert.equal(pauseWriteAttempts, 11);
  assert.deepEqual(pauseRetryDelays, [100, 400, 1000, 2000, 5000, 10000, 30000, 30000, 30000, 30000]);
  assert.equal(paused?.finalSummary, LOOP_PLUS_CONSUMER_FAILURE_SUMMARY);
  const pauseWriteFailure = env.logs.find((item) => item.event === "loop-plus-persist-failed"
    && (item.payload as { stage?: string } | undefined)?.stage === "pause-commit")?.payload as { reason?: string } | undefined;
  assert.equal(pauseWriteFailure?.reason, "identity-lock-present");
  assert.equal(env.logs.some((item) => item.event === "loop-plus-pause-retry-failed"), false);
  const consumerFailure = env.logs.find((item) => item.event === "loop-plus-consumer-failed")?.payload as Record<string, unknown>;
  assert.equal(consumerFailure.decisionKind, "review");
  assert.equal(consumerFailure.stage, "decision-processing");
  assert.equal("error" in consumerFailure, false);
  const projected = buildLoopGroupChatFinalStatusSection(paused!);
  assert.equal(projected?.heading, "任务中断");
  assert.equal(projected?.terminalStatus, "interrupted");
  assert.match(projected?.body ?? "", /### 中断说明\n主任务执行意外中断，已完成的子任务结果仍保留/);
  assert.match(projected?.body ?? "", /点击“继续执行”/);
  assert.doesNotMatch(projected?.body ?? "", /execution-error|loop-plus-consumer-failed|synthetic-consumer-escape/);
  assert.equal(paused?.loopPlusInterruption?.reason, "execution-error");
  assert.equal(typeof paused?.loopPlusInterruption?.phase, "string");
  assert.equal(env.messages.includes("loop-plus-consumer-failed"), true);
  assert.equal(JSON.stringify(paused).includes("synthetic-consumer-escape"), false);
  const transition = env.logs.filter((item) => item.event === "loop-plus-interruption-source"
    && (item.payload as { carried?: boolean } | undefined)?.carried !== true);
  assert.ok(transition.length >= 1);
  assert.deepEqual(transition[0]?.payload, {
    phase: paused?.loopPlusInterruption?.phase,
    reason: "execution-error",
    carried: false,
  });
  env.attempts[1].resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  const carriedTask = env.tasks.get(taskId);
  assert.equal(carriedTask?.status, "error");
  assert.deepEqual(carriedTask?.loopPlusInterruption, paused?.loopPlusInterruption);
  assert.equal(carriedTask?.finalSummary, paused?.finalSummary);
  const carried = env.logs.filter((item) => item.event === "loop-plus-interruption-source"
    && (item.payload as { carried?: boolean } | undefined)?.carried === true);
  assert.ok(carried.length >= 1);
  assert.deepEqual(Object.keys(carried.at(-1)?.payload as object).sort(), ["carried", "phase", "reason"]);
  assert.equal((carried.at(-1)?.payload as { reason?: string }).reason, "execution-error");
  const normalized = normalizeLoopTaskRecord(carriedTask);
  assert.deepEqual(normalized?.loopPlusInterruption, carriedTask?.loopPlusInterruption);
  assert.deepEqual(normalizeLoopTaskRecord({
    ...carriedTask!,
    loopPlusInterruption: {
      phase: "reviewing",
      reason: "execution-error",
      taskId: "msg_secret",
      error: "synthetic-consumer-escape",
    } as LoopTaskRecord["loopPlusInterruption"],
  })?.loopPlusInterruption, { phase: "reviewing", reason: "execution-error" });
  assert.equal(normalizeLoopTaskRecord({
    ...carriedTask!,
    loopPlusInterruption: { phase: "nope", reason: "execution-error" } as unknown as LoopTaskRecord["loopPlusInterruption"],
  })?.loopPlusInterruption, undefined);
  env.host.stopParent(taskId, "ai-panel");
  const stopped = env.tasks.get(taskId);
  assert.equal(stopped?.status, "stopped");
  assert.equal(stopped?.loopPlusInterruption?.reason, "user-stop");
});

test("pause retry recognizes a write that committed before its result became unconfirmed", async () => {
  let explode = false;
  let pauseWriteAttempts = 0;
  let taskId = "";
  let env: ReturnType<typeof harness>;
  env = harness({
    beforeReadTask: () => {
      if (!explode) return;
      explode = false;
      throw new Error("synthetic-consumer-escape");
    },
    beforeUpdateTask: (patch) => {
      if (patch.status !== "error") return;
      pauseWriteAttempts += 1;
      const task = env.tasks.get(taskId);
      if (task) env.tasks.set(taskId, { ...task, ...patch, id: task.id });
      throw new LoopPlusUpdateUnconfirmedError(taskId, "synthetic-pause-commit");
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", [])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.at(-1)!;
  explode = true;
  review.resolve(decisionJson({ status: "wait" }));
  await run.done;

  assert.equal(pauseWriteAttempts, 1);
  assert.equal(env.tasks.get(taskId)?.status, "error");
  assert.equal(env.messages.filter((message) => message === "loop-plus-consumer-failed").length, 1);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-pause-commit-retry"
    && (item.payload as { reason?: string } | undefined)?.reason === "update-unconfirmed"), true);
  env.host.stopParent(taskId);
});

test("pause retry does not overwrite a newer scheduler snapshot", async () => {
  let explode = false;
  let taskId = "";
  let env: ReturnType<typeof harness>;
  env = harness({
    delay: async () => {
      const task = env.tasks.get(taskId);
      if (!task?.loopPlus) return;
      const newer = createLoopPlusScheduler({ snapshot: task.loopPlus });
      newer.enqueueUserMessage("newer external event");
      env.tasks.set(taskId, { ...task, loopPlus: newer.snapshot(), updatedAt: task.updatedAt + 1 });
    },
    beforeReadTask: () => {
      if (!explode) return;
      explode = false;
      throw new Error("synthetic-consumer-escape");
    },
    beforeUpdateTask: (patch) => {
      if (patch.status === "error") throw new OrdinaryUpdateIdentityLockBusy("pause-write");
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", [])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.at(-1)!;
  explode = true;
  review.resolve(decisionJson({ status: "wait" }));
  await run.done;

  const task = env.tasks.get(taskId)!;
  assert.equal(task.status, "running");
  assert.deepEqual(snapshotOf(task).userMessageQueue, ["newer external event"]);
  assert.equal(task.finalSummary, undefined);
  assert.equal(env.messages.includes("loop-plus-consumer-failed"), false);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-pause-commit-retry"
    && (item.payload as { result?: string; reason?: string } | undefined)?.result === "superseded"
    && (item.payload as { result?: string; reason?: string } | undefined)?.reason === "snapshot-diverged"), true);
  env.host.stopParent(taskId);
});

test("an expanded reply does not name reviews[1] when the host froze one event", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "alpha done" });
  await flush();
  const review = env.mains.at(-1)!;
  const frozen = review.request.reviewEventIds?.slice() ?? [];
  assert.deepEqual(frozen, [buildLoopPlusFinishEventId("alpha", env.attempts[0].request.attemptId)]);
  env.attempts[1].resolve({ outcome: "completed", detail: "beta arrived late" });
  await flush();
  const lateId = buildLoopPlusFinishEventId("beta", env.attempts[1].request.attemptId);
  const live = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.equal(live.currentReview?.eventId, frozen[0]);
  assert.ok(live.reviewQueue.some((item) => item.eventId === lateId));
  assert.deepEqual(review.request.reviewEventIds, frozen);
  const expanded = decisionJson({
    status: "accept",
    reviewEventIds: [frozen[0], lateId],
    reviews: [
      { reviewEventId: frozen[0], acceptance: "passed", reason: "第一项符合冻结批次" },
      { reviewEventId: lateId, acceptance: "maybe", reason: "第二项自报有误" },
    ],
  });
  review.resolve(expanded);
  await flush();
  const correction = env.mains.at(-1)!;
  assert.equal(correction.request.kind, "review");
  assert.deepEqual(correction.request.reviewEventIds, frozen);
  assert.match(correction.request.prompt, /修正提示：/);
  assert.match(correction.request.prompt, /validation\.accept\.invalid_reviews/);
  assert.doesNotMatch(correction.request.prompt, /reviews\[1\]/);
  assert.equal((env.logs.find((item) => item.event === "loop-plus-protocol-miss")?.payload as { fieldPath?: string }).fieldPath, "accept.reviews");
  const nextMainIndex = await continueProtocolRejections(env, run, 1, expanded, true);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.match(env.mains[nextMainIndex].request.prompt, /validation\.accept\.invalid_reviews/);
  assert.match(env.mains[nextMainIndex].request.prompt, /accept\.reviews/);
  assert.doesNotMatch(env.mains[nextMainIndex].request.prompt, /reviews\[1\]|第二项自报有误|maybe/);
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

test("a real two-event frozen batch still names the wrong second review field", async (context) => {
  const env = protocolHarness(context);
  const task = baseTask("frozen-two-field", twoFinishedReviews());
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: task.rootPrompt }, env.target, {
    resumeTaskId: task.id,
    schedulingMode: "event_driven",
  });
  await flush();
  const review = env.mains[0];
  const frozen = review.request.reviewEventIds?.slice() ?? [];
  assert.equal(frozen.length, 2);
  const wrong = decisionJson({
    status: "accept",
    reviewEventIds: frozen,
    reviews: [
      { reviewEventId: frozen[0], acceptance: "passed", reason: "第一项符合要求" },
      { reviewEventId: frozen[1], acceptance: "maybe", reason: "第二项结论无效" },
    ],
  });
  review.resolve(wrong);
  await flush();
  const correction = env.mains[1];
  assert.deepEqual(correction.request.reviewEventIds, frozen);
  assert.match(correction.request.prompt, /修正提示：/);
  assert.match(correction.request.prompt, /受控字段：accept\.reviews\[1\]\.acceptance/);
  const nextMainIndex = await continueProtocolRejections(env, run, 0, wrong, true);
  assert.equal(env.tasks.get(task.id)?.status, "running");
  assert.match(env.mains[nextMainIndex].request.prompt, /accept\.reviews\[1\]\.acceptance/);
  assert.doesNotMatch(env.mains[nextMainIndex].request.prompt, /第二项结论无效|maybe/);
  env.host.stopParent(task.id);
  await run.done;
});

test("a legal decision writes no protocol rejection summary", async () => {
  const env = harness();
  const run = env.host.tryRun({ displayPrompt: "处理一个明确、低风险的简单事项" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(directCompletionDecision());
  await run.done;
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "completed");
  assert.equal(env.attempts.length, 0);
  assert.equal(env.mains.length, 1);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 0);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-rejection").length, 0);
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-recovery").length, 0);
});

test("format, cross-field, and preflight rejections keep one summary and the original recovery contract", async (context) => {
  const format = protocolHarness(context);
  const formatRun = format.host.tryRun({ displayPrompt: "ship the feature" }, format.target, { schedulingMode: "event_driven" });
  await flush();
  format.mains[0].resolve('{\n  "status" "synthetic-format-secret"\n}');
  await flush();
  const formatMiss = format.logs.filter((item) => item.event === "loop-plus-protocol-miss");
  const formatRejection = format.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
  assert.equal(formatMiss.length, 1);
  assert.equal(formatRejection.length, 1);
  assert.equal((formatMiss[0]?.payload as { taskId?: string }).taskId, formatRun.taskId);
  assert.equal("recoveryStage" in (formatMiss[0]?.payload as object), false);
  assert.doesNotMatch(JSON.stringify(formatRejection[0]?.payload), /synthetic-format-secret|task-/);
  const formatSummary = summarizeLoopPlusProtocolRejection(formatRejection[0]?.payload);
  const {
    phase: formatPhase, batchKey: formatBatch, batchEvidence: formatEvidence, invocationKey: formatInvocation,
    requestPhase: formatRequestPhase, responseShape: formatShape,
    charCount: formatChars, elapsedMs: formatElapsed, attempt: formatAttempt, ...formatContract
  } = formatSummary;
  assert.deepEqual(formatContract, {
    rejectionKind: "format",
    reasonCode: "format.ColonExpected",
    protocolFailureCount: 1,
    recoveryStage: "continuation_requested",
    dispatchWindow: "closed",
  });
  assert.equal(formatPhase, "protocol_recovery");
  assert.equal(formatEvidence, "frozen_id_sequence");
  assert.match(formatInvocation ?? "", /^[a-f0-9]{12}$/);
  assert.equal(formatRequestPhase, "initial");
  assert.equal(formatShape, "json_object");
  assert.equal(formatChars, '{\n  "status" "synthetic-format-secret"\n}'.length);
  assert.equal(formatAttempt, 1);
  assert.equal(formatBatch, loopPlusFrozenBatchKey([], []));
  assert.equal(Number.isSafeInteger(formatElapsed) && (formatElapsed ?? -1) >= 0, true);
  assert.deepEqual(format.logs.filter((item) => item.event === "loop-plus-protocol-recovery").map((item) => item.payload), [{
    taskId: formatRun.taskId,
    attemptState: "first",
    protocolFailureCount: 1,
    result: "continuation_requested",
  }]);
  assert.equal(format.attempts.length, 0);
  assert.equal(format.tasks.get(formatRun.taskId ?? "")?.status, "running");
  format.mains[1].resolve(directCompletionDecision());
  await formatRun.done;
  assert.equal(format.logs.filter((item) => item.event === "loop-plus-protocol-rejection").length, 1);
  assert.deepEqual(format.logs.filter((item) => item.event === "loop-plus-protocol-recovery").map((item) => (item.payload as { result?: string }).result), [
    "continuation_requested",
    "recovered",
  ]);
  assert.equal(format.tasks.get(formatRun.taskId ?? "")?.status, "completed");
  assert.equal(format.attempts.length, 0);

  const cross = protocolHarness(context);
  const crossRun = cross.host.tryRun({ displayPrompt: "ship the feature" }, cross.target, { schedulingMode: "event_driven" });
  await flush();
  cross.mains[0].resolve(JSON.stringify({
    status: "completed",
    directCompletion: true,
    nextStepPlan: { objective: "SECRET_CROSS_FIELD" },
    answerConclusion: "SECRET_CROSS_FIELD",
    finalSummary: "SECRET_CROSS_FIELD",
  }));
  await flush();
  const crossRejection = cross.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
  assert.equal(cross.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 1);
  assert.equal(crossRejection.length, 1);
  const crossSummary = summarizeLoopPlusProtocolRejection(crossRejection[0]?.payload);
  const {
    phase: crossPhase, batchKey: crossBatch, batchEvidence: crossEvidence, invocationKey: crossInvocation,
    requestPhase: crossRequestPhase, responseShape: crossShape,
    charCount: crossChars, elapsedMs: crossElapsed, attempt: crossAttempt, ...crossContract
  } = crossSummary;
  assert.deepEqual(crossContract, {
    rejectionKind: "validation",
    reasonCode: "validation.progress.estimate_invalid",
    fieldPath: "progressEstimate",
    protocolFailureCount: 1,
    recoveryStage: "continuation_requested",
    dispatchWindow: "closed",
  });
  assert.equal(crossPhase, "protocol_recovery");
  assert.equal(crossEvidence, "frozen_id_sequence");
  assert.match(crossInvocation ?? "", /^[a-f0-9]{12}$/);
  assert.equal(crossRequestPhase, "initial");
  assert.equal(crossShape, "json_object");
  assert.equal(crossAttempt, 1);
  assert.equal(crossBatch, loopPlusFrozenBatchKey([], []));
  assert.equal(typeof crossChars === "number" && crossChars > 0, true);
  assert.equal(Number.isSafeInteger(crossElapsed) && (crossElapsed ?? -1) >= 0, true);
  assert.equal(JSON.stringify(crossRejection[0]?.payload).includes("SECRET_CROSS_FIELD"), false);
  assert.equal(JSON.stringify(crossRejection[0]?.payload).includes(crossRun.taskId ?? "missing-task"), false);
  assert.equal(cross.attempts.length, 0);
  assert.equal(cross.tasks.get(crossRun.taskId ?? "")?.status, "running");
  assert.equal((cross.logs.find((item) => item.event === "loop-plus-protocol-recovery")?.payload as { result?: string }).result, "continuation_requested");
  cross.host.stopParent(crossRun.taskId ?? "");
  await crossRun.done;

  const preflight = harness();
  const opened = await openFrozenReview(preflight, [subtask("first", ["src/first.ts"])]);
  const before = JSON.stringify(snapshotOf(preflight.tasks.get(opened.taskId)));
  opened.review.resolve(decisionJson({
    status: "dispatch",
    subtasks: [{
      ...subtask("preview-secret-child", ["src/preview-secret-evil.ts"]),
      dependsOn: ["missing-preview-secret"],
      prompt: `${longPrompt("preview-secret-child", ["src/preview-secret-evil.ts"])} PROMPT_PREVIEW_SECRET`,
    }],
    nextStepPlan: { objective: "预检拒绝后只留下协议摘要" },
  }));
  await flush();
  const preflightRejection = preflight.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
  const dispatchRejections = preflight.logs.filter((item) => item.event === "loop-plus-dispatch-rejected");
  assert.equal(preflight.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 1);
  assert.equal(preflightRejection.length, 1);
  assert.equal(dispatchRejections.length, 0);
  const preflightSummary = summarizeLoopPlusProtocolRejection(preflightRejection[0]?.payload);
  const {
    phase: preflightPhase, batchKey: preflightBatch, batchEvidence: preflightEvidence, invocationKey: preflightInvocation,
    requestPhase: preflightRequestPhase, responseShape: preflightShape,
    charCount: preflightChars, elapsedMs: preflightElapsed, attempt: preflightAttempt, ...preflightContract
  } = preflightSummary;
  assert.deepEqual(preflightContract, {
    rejectionKind: "state",
    reasonCode: "state.review_batch_open.dispatch_forbidden",
    protocolFailureCount: 1,
    recoveryStage: "continuation_requested",
    dispatchWindow: "closed",
  });
  assert.equal(preflightPhase, "protocol_recovery");
  assert.equal(preflightEvidence, "frozen_id_sequence");
  assert.match(preflightInvocation ?? "", /^[a-f0-9]{12}$/);
  assert.equal(preflightRequestPhase, "review");
  assert.equal(preflightShape, "json_object");
  assert.equal(preflightBatch, loopPlusFrozenBatchKey(
    opened.review.request.reviewEventIds ?? [],
    opened.review.request.reportEventIds ?? [],
  ));
  assert.equal(typeof preflightChars === "number" && preflightChars > 0, true);
  assert.equal(Number.isSafeInteger(preflightAttempt) && (preflightAttempt ?? 0) > 0, true);
  assert.equal(Number.isSafeInteger(preflightElapsed) && (preflightElapsed ?? -1) >= 0, true);
  assert.equal(JSON.stringify(preflightRejection[0]?.payload).includes("reasonCounts"), false);
  assert.equal(JSON.stringify(snapshotOf(preflight.tasks.get(opened.taskId))), before);
  assert.equal(preflight.attempts.length, 1);
  assert.equal(preflight.tasks.get(opened.taskId)?.status, "running");
  preflight.host.stopParent(opened.taskId);
  await opened.run.done;
});

test("protocol rejections keep requesting correction beyond the old retry ceiling", async (context) => {
  const env = protocolHarness(context);
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  await continueProtocolRejections(env, run, 0, "not json");
  const summaries = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection")
    .map((item) => summarizeLoopPlusProtocolRejection(item.payload));
  assert.deepEqual(summaries.map((item) => item.protocolFailureCount), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(summaries.map((item) => item.recoveryStage), Array(6).fill("continuation_requested"));
  assert.deepEqual(summaries.map((item) => item.reasonCode), Array(6).fill("format.ObjectNotFound"));
  assert.deepEqual(env.logs.filter((item) => item.event === "loop-plus-protocol-recovery")
    .map((item) => (item.payload as { result?: string }).result), Array(6).fill("continuation_requested"));
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-protocol-miss").length, 6);
  assert.equal(env.mains.length, 7);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  env.host.stopParent(run.taskId ?? "");
  await run.done;
});

for (const phase of ["initial", "user"] as const) {
  for (const action of ["stop", "dispose"] as const) {
    test(`${action} during ${phase} records cancellation without a missing-response error`, async () => {
      const env = harness();
      const run = env.host.tryRun({ displayPrompt: "cancellation diagnostic" }, env.target, { schedulingMode: "event_driven" });
      await flush();
      if (phase === "user") {
        env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("work", ["src/work.ts"])] }));
        await flush();
        env.host.submitUserMessage(run.taskId ?? "", "补充要求");
        await flush();
      }
      const before = env.logs.filter((item) => item.event === "loop-plus-main-terminal").length;
      assert.equal(env.mains.at(-1)?.request.kind, phase);
      if (action === "stop") env.host.stopParent(run.taskId ?? "");
      else env.host.dispose();
      await run.done;
      await flush();
      assert.equal(env.logs.filter((item) => item.event === "loop-plus-main-terminal").length, before);
      assert.deepEqual(env.logs.filter((item) => item.event === "loop-plus-main-cancelled")
        .map((item) => item.payload), [{ requestPhase: phase }]);
      assert.equal(env.logs.some((item) => item.event === "loop-plus-protocol-rejection"), false);
    });
  }
}

test("native confirmed cancellation is distinct from an unconfirmed null response", async () => {
  const env = harness({ adaptMain: () => ({ promise: Promise.resolve(null), wasCancelled: () => true, abort: () => undefined }) });
  const run = env.host.tryRun({ displayPrompt: "native cancellation" }, env.target, { schedulingMode: "event_driven" });
  await run.done;
  assert.equal(env.logs.filter((item) => item.event === "loop-plus-main-cancelled").length, 1);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-main-terminal"), false);

  const missing = harness();
  const missingRun = missing.host.tryRun({ displayPrompt: "missing terminal" }, missing.target, { schedulingMode: "event_driven" });
  await flush();
  missing.mains[0].resolve(null);
  await missingRun.done;
  const terminal = missing.logs.find((item) => item.event === "loop-plus-main-terminal")?.payload as { responseShape?: string; reasonCode?: string };
  assert.equal(terminal.responseShape, "execution_failed");
  assert.equal(terminal.reasonCode, "LOOP_PLUS_RUN_UNCONFIRMED");
  assert.equal(missing.logs.some((item) => item.event === "loop-plus-main-cancelled"), false);
});

test("an execution failure racing a stop remains an error terminal", async () => {
  const env = harness({ deferMainAbort: true });
  const run = env.host.tryRun({ displayPrompt: "failure during stop" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.host.stopParent(run.taskId ?? "");
  env.mains[0].reject(new Error("real execution failure"));
  await run.done;
  await flush();
  assert.equal(env.logs.some((item) => item.event === "loop-plus-main-cancelled"), false);
  const terminal = env.logs.find((item) => item.event === "loop-plus-main-terminal")?.payload as { responseShape?: string };
  assert.equal(terminal.responseShape, "execution_failed");
});

test("empty and whitespace replies share one frozen batch and continue beyond the old retry ceiling", async () => {
  const env = harness();
  const secret = "SECRET_RESPONSE_BODY_do_not_log";
  const run = env.host.tryRun({ displayPrompt: `ship ${secret}` }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const emptyBatch = loopPlusFrozenBatchKey([], []);
  env.mains[0].resolve("");
  await flush();
  env.mains[1].resolve("");
  await tickMainWatchdog(env.host);
  env.mains[2].resolve(" \n\t");
  await tickMainWatchdog(env.host);
  env.mains[3].resolve(secret);
  await tickMainWatchdog(env.host);
  assert.equal(env.mains.length, 5);
  assert.equal(env.tasks.get(run.taskId ?? "")?.status, "running");
  assert.equal(await isSettled(run.done), false);
  assert.equal(env.mains[4].request.kind, "continue");
  env.host.stopParent(run.taskId ?? "");
  await run.done;

  const terminals = env.logs.filter((item) => item.event === "loop-plus-main-terminal");
  const rejections = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection");
  assert.equal(terminals.length, 4);
  assert.equal(rejections.length, 4);
  const terminalPayloads = terminals.map((item) => item.payload as {
    phase?: string; batchKey?: string; batchEvidence?: string; invocationKey?: string; attempt?: number; requestPhase?: string;
    responseShape?: string; charCount?: number; elapsedMs?: number;
  });
  const rejectionPayloads = rejections.map((item) => item.payload as {
    phase?: string; batchKey?: string; batchEvidence?: string; invocationKey?: string; attempt?: number; requestPhase?: string;
    responseShape?: string; charCount?: number; protocolFailureCount?: number; reasonCode?: string;
    recoveryStage?: string;
  });
  assert.deepEqual(terminalPayloads.map((item) => item.responseShape), ["empty", "empty", "whitespace", "text"]);
  assert.deepEqual(terminalPayloads.map((item) => item.charCount), [0, 0, 3, secret.length]);
  assert.deepEqual(terminalPayloads.map((item) => item.requestPhase), ["initial", "continue", "continue", "continue"]);
  assert.deepEqual(terminalPayloads.map((item) => item.attempt), [1, 2, 3, 4]);
  assert.deepEqual(rejectionPayloads.map((item) => item.reasonCode), [
    "format.EmptyResponse", "format.EmptyResponse", "format.EmptyResponse", "format.ObjectNotFound",
  ]);
  assert.deepEqual(rejectionPayloads.map((item) => item.protocolFailureCount), [1, 2, 3, 4]);
  assert.deepEqual(rejectionPayloads.map((item) => item.recoveryStage), [
    "continuation_requested", "continuation_requested", "continuation_requested", "continuation_requested",
  ]);
  for (let index = 0; index < 4; index += 1) {
    assert.equal(terminalPayloads[index]?.phase, "main_terminal");
    assert.equal(rejectionPayloads[index]?.phase, "protocol_recovery");
    assert.equal(terminalPayloads[index]?.batchKey, emptyBatch);
    assert.equal(terminalPayloads[index]?.batchEvidence, "frozen_id_sequence");
    assert.equal(rejectionPayloads[index]?.batchEvidence, "frozen_id_sequence");
    assert.equal(rejectionPayloads[index]?.batchKey, terminalPayloads[index]?.batchKey);
    assert.match(terminalPayloads[index]?.invocationKey ?? "", /^[a-f0-9]{12}$/);
    assert.equal(rejectionPayloads[index]?.invocationKey, terminalPayloads[index]?.invocationKey);
    assert.equal(rejectionPayloads[index]?.attempt, terminalPayloads[index]?.attempt);
    assert.equal(rejectionPayloads[index]?.requestPhase, terminalPayloads[index]?.requestPhase);
    assert.equal(rejectionPayloads[index]?.responseShape, terminalPayloads[index]?.responseShape);
    assert.equal(rejectionPayloads[index]?.charCount, terminalPayloads[index]?.charCount);
    assert.equal(Number.isSafeInteger(terminalPayloads[index]?.elapsedMs), true);
  }
  assert.equal(terminalPayloads[0]?.attempt === terminalPayloads[1]?.attempt, false);
  assert.equal(new Set(terminalPayloads.map((item) => item.invocationKey)).size, 4);
  const logged = JSON.stringify(terminals.concat(rejections));
  assert.equal(logged.includes(secret), false);
  assert.equal(logged.includes(run.taskId ?? "missing-task"), false);
  assert.equal(logged.includes("ship "), false);

  const taskId = run.taskId ?? "";
  const reviewed = harness();
  const reviewedRun = reviewed.host.tryRun({ displayPrompt: "ship one slice" }, reviewed.target, { schedulingMode: "event_driven" });
  await flush();
  reviewed.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  reviewed.attempts[0].resolve({ outcome: "completed", detail: "done" });
  await flush();
  const review = reviewed.mains.find((item) => item.request.kind === "review");
  assert.ok(review?.request.reviewEventId);
  const frozenKey = loopPlusFrozenBatchKey(review.request.reviewEventIds ?? [], review.request.reportEventIds ?? []);
  assert.notEqual(frozenKey, emptyBatch);
  review.resolve("");
  await flush();
  const reviewTerminal = reviewed.logs.filter((item) => item.event === "loop-plus-main-terminal").at(-1)?.payload as { batchKey?: string; responseShape?: string; requestPhase?: string };
  const reviewRejection = reviewed.logs.filter((item) => item.event === "loop-plus-protocol-rejection").at(-1)?.payload as { batchKey?: string; attempt?: number; responseShape?: string };
  assert.equal(reviewTerminal?.requestPhase, "review");
  assert.equal(reviewTerminal?.responseShape, "empty");
  assert.equal(reviewTerminal?.batchKey, frozenKey);
  assert.equal(reviewRejection?.batchKey, frozenKey);
  assert.equal(reviewRejection?.responseShape, "empty");
  reviewed.host.stopParent(reviewedRun.taskId ?? "");
  await reviewedRun.done;
  assert.equal(JSON.stringify(reviewTerminal).includes(taskId), false);
});

test("concurrent empty batches pair by invocation key and unknown execution codes stay out of the log", async () => {
  const env = harness();
  const left = env.host.tryRun({ displayPrompt: "left empty batch" }, env.target, { schedulingMode: "event_driven" });
  const right = env.host.tryRun({ displayPrompt: "right empty batch" }, {
    tabId: "tab-right", cli: "codex", sessionId: "session-right",
  }, { schedulingMode: "event_driven" });
  await flush();
  assert.equal(env.mains.length, 2);
  const firstCalls = env.mains.slice();
  firstCalls[0].resolve("");
  firstCalls[1].resolve("");
  await flush();
  const emptyBatch = loopPlusFrozenBatchKey([], []);
  const terminals = env.logs.filter((item) => item.event === "loop-plus-main-terminal").map((item) => item.payload as {
    batchKey?: string; batchEvidence?: string; invocationKey?: string; attempt?: number; responseShape?: string;
  });
  const rejections = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection").map((item) => item.payload as {
    batchKey?: string; invocationKey?: string; attempt?: number; responseShape?: string;
  });
  assert.equal(terminals.length, 2);
  assert.equal(rejections.length, 2);
  assert.deepEqual(terminals.map((item) => item.batchKey), [emptyBatch, emptyBatch]);
  assert.deepEqual(terminals.map((item) => item.attempt), [1, 1]);
  assert.deepEqual(rejections.map((item) => item.attempt), [1, 1]);
  assert.equal(terminals[0]?.invocationKey === terminals[1]?.invocationKey, false);
  for (const terminal of terminals) {
    assert.equal(terminal.batchEvidence, "frozen_id_sequence");
    assert.equal(terminal.responseShape, "empty");
    const match = rejections.filter((item) => item.invocationKey === terminal.invocationKey);
    assert.equal(match.length, 1);
    assert.equal(match[0]?.batchKey, emptyBatch);
    assert.equal(match[0]?.responseShape, "empty");
  }
  const leftRetry = env.mains.find((item) => item.request.taskId === left.taskId && !firstCalls.includes(item));
  assert.ok(leftRetry);
  leftRetry.resolve("");
  await flush();
  const retried = env.logs.filter((item) => item.event === "loop-plus-main-terminal"
    && (item.payload as { attempt?: number }).attempt === 2);
  assert.equal(retried.length, 1);
  assert.equal((retried[0]?.payload as { batchKey?: string }).batchKey, emptyBatch);
  assert.equal((retried[0]?.payload as { batchEvidence?: string }).batchEvidence, "frozen_id_sequence");
  const retryKey = (retried[0]?.payload as { invocationKey?: string }).invocationKey;
  assert.match(retryKey ?? "", /^[a-f0-9]{12}$/);
  assert.equal(terminals.some((item) => item.invocationKey === retryKey), false);
  const retryRejection = env.logs.filter((item) => item.event === "loop-plus-protocol-rejection"
    && (item.payload as { invocationKey?: string }).invocationKey === retryKey);
  assert.equal(retryRejection.length, 1);
  assert.equal((retryRejection[0]?.payload as { attempt?: number }).attempt, 2);
  env.host.stopParent(left.taskId ?? "");
  env.host.stopParent(right.taskId ?? "");
  await left.done;
  await right.done;

  const coded = harness();
  const codedRun = coded.host.tryRun({ displayPrompt: "classify execution codes" }, coded.target, { schedulingMode: "event_driven" });
  await flush();
  const synthetic = "PROMPT_SECRET_BODY";
  coded.mains[0].reject(Object.assign(new Error(`raw ${synthetic}`), { code: synthetic }));
  await flush();
  const hidden = coded.logs.filter((item) => item.event === "loop-plus-main-terminal").at(-1)?.payload as {
    responseShape?: string; reasonCode?: string; invocationKey?: string;
  };
  assert.equal(hidden?.responseShape, "execution_failed");
  assert.equal(hidden?.reasonCode, undefined);
  assert.equal(JSON.stringify(hidden).includes(synthetic), false);
  coded.mains[1].reject(Object.assign(new Error("native execution detail"), { code: "SESSION_RUN_ACTIVE" }));
  await flush();
  const kept = coded.logs.filter((item) => item.event === "loop-plus-main-terminal").at(-1)?.payload as {
    responseShape?: string; reasonCode?: string; invocationKey?: string;
  };
  assert.equal(kept?.responseShape, "execution_failed");
  assert.equal(kept?.reasonCode, "SESSION_RUN_ACTIVE");
  assert.notEqual(kept?.invocationKey, hidden?.invocationKey);
  assert.equal(JSON.stringify(kept).includes("native execution detail"), false);
  await codedRun.done;
});

function launchStartSubtaskId(patch: Partial<LoopTaskRecord>): string | null {
  const subtask = patch.subTasks?.find((item) => item.status === "running" && typeof item.lastStartedAt === "number");
  return subtask?.id ?? null;
}

function launchPersistEntries(logs: ReadonlyArray<{ event: string; payload?: unknown }>): Array<{
  taskId?: string; attemptId?: string; stage?: string; result?: string; reason?: string; attempt?: number;
}> {
  return logs.filter((item) => item.event === "loop-plus-launch-persist").map((item) => item.payload as {
    taskId?: string; attemptId?: string; stage?: string; result?: string; reason?: string; attempt?: number;
  });
}

test("normal Loop+ launch persists the start once and starts one attempt", async () => {
  let launchWrites = 0;
  const env = harness({
    beforeUpdateTask: (patch) => {
      if (launchStartSubtaskId(patch)) launchWrites += 1;
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  const entries = launchPersistEntries(env.logs);
  assert.equal(launchWrites, 1);
  assert.equal(env.attempts.length, 1);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.taskId, run.taskId);
  assert.equal(entries[0]?.attemptId, env.attempts[0]?.request.attemptId);
  assert.equal(entries[0]?.stage, "launch-commit");
  assert.equal(entries[0]?.result, "committed");
  assert.equal(entries[0]?.reason, undefined);
  assert.equal(typeof task?.subTasks.find((item) => item.id === "alpha")?.lastStartedAt, "number");
  assert.equal(env.logs.some((item) => item.event === "loop-plus-launch-failed"), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("a short identity lock during launch commit starts the attempt once", async () => {
  let launchWrites = 0;
  let delays = 0;
  const env = harness({
    maxConcurrency: 2,
    delay: async () => { delays += 1; },
    beforeUpdateTask: (patch) => {
      const subtaskId = launchStartSubtaskId(patch);
      if (!subtaskId) return;
      launchWrites += 1;
      if (subtaskId === "alpha" && launchWrites === 1) throw new OrdinaryUpdateIdentityLockBusy("host-route");
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const entries = launchPersistEntries(env.logs).filter((item) => item.attemptId?.includes("alpha"));
  assert.equal(delays, 1);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "alpha").length, 1);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "beta").length, 1);
  assert.equal(launchWrites, 3);
  assert.deepEqual(entries.map((item) => item.result), ["retry", "committed"]);
  assert.equal(entries[0]?.stage, "launch-commit");
  assert.equal(entries[0]?.reason, "identity-lock-present");
  assert.equal(entries[0]?.taskId, run.taskId);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-launch-failed"), false);
  assert.equal(JSON.stringify(entries).includes("host-route"), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("sustained launch contention records a redacted reason and does not start", async () => {
  let alphaWrites = 0;
  const secret = "SECRET_LAUNCH_LOCK_BODY";
  const env = harness({
    maxConcurrency: 2,
    beforeUpdateTask: (patch) => {
      if (launchStartSubtaskId(patch) !== "alpha") return;
      alphaWrites += 1;
      throw new LoopPlusUpdateUnconfirmedError(secret);
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  const entries = launchPersistEntries(env.logs).filter((item) => item.attemptId?.includes("alpha"));
  assert.equal(alphaWrites, 3);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "alpha").length, 0);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "beta").length, 1);
  assert.deepEqual(entries.map((item) => item.result), ["retry", "retry", "contended"]);
  assert.equal(entries.every((item) => item.stage === "launch-commit" && item.reason === "update-unconfirmed" && item.taskId === run.taskId), true);
  assert.equal(snapshotOf(task).running.some((item) => item.subtaskId === "alpha"), false);
  assert.equal(snapshotOf(task).pending.some((item) => item.subtaskId === "alpha"), true);
  assert.equal(snapshotOf(task).currentReview, null);
  assert.equal(snapshotOf(task).reviewQueue.length, 0);
  assert.equal(snapshotOf(task).seenAttempts.find((item) => item.subtaskId === "alpha")?.disposition, "open");
  assert.equal(env.logs.some((item) => item.event === "loop-plus-launch-failed"), false);
  assert.equal(JSON.stringify(launchPersistEntries(env.logs)).includes(secret), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("cancelling during launch recovery starts nothing", async () => {
  let releaseDelay: (() => void) | undefined;
  let launchWrites = 0;
  const env = harness({
    delay: () => new Promise((resolve) => { releaseDelay = resolve; }),
    beforeUpdateTask: (patch) => {
      if (!launchStartSubtaskId(patch)) return;
      launchWrites += 1;
      throw new OrdinaryUpdateIdentityLockBusy("host-route");
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  assert.equal(launchWrites, 1);
  assert.equal(typeof releaseDelay, "function");
  env.host.stopParent(run.taskId!);
  releaseDelay?.();
  await flush();
  assert.equal(env.attempts.length, 0);
  assert.equal(launchWrites, 1);
  const entries = launchPersistEntries(env.logs);
  assert.equal(entries.some((item) => item.result === "cancelled" && item.reason === "stopped" && item.stage === "launch-commit"), true);
  assert.equal(JSON.stringify(entries).includes("identity lock is busy"), false);
  await run.done;
});

test("a stale task snapshot during launch recovery does not start or rewrite acceptance", async () => {
  let releaseDelay: (() => void) | undefined;
  let launchWrites = 0;
  const env = harness({
    delay: () => new Promise((resolve) => { releaseDelay = resolve; }),
    beforeUpdateTask: (patch) => {
      if (launchStartSubtaskId(patch) && launchWrites++ === 0) throw new OrdinaryUpdateIdentityLockBusy("host-route");
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const task = env.tasks.get(run.taskId ?? "");
  const storedSnapshot = task?.loopPlus as LoopPlusSchedulerSnapshot | undefined;
  assert.ok(task && storedSnapshot);
  task.loopPlus = {
    ...storedSnapshot,
    seq: storedSnapshot.seq + 1,
    userMessageQueue: [...storedSnapshot.userMessageQueue, "existing acceptance"],
  };
  releaseDelay?.();
  await flush();
  assert.equal(launchWrites, 1);
  assert.equal(env.attempts.length, 0);
  const preserved = env.tasks.get(run.taskId ?? "")?.loopPlus as LoopPlusSchedulerSnapshot | undefined;
  assert.equal(preserved?.seq, storedSnapshot.seq + 1);
  assert.deepEqual(preserved?.userMessageQueue, [...storedSnapshot.userMessageQueue, "existing acceptance"]);
  const entries = launchPersistEntries(env.logs);
  assert.deepEqual(entries.map((item) => ({ result: item.result, reason: item.reason, stage: item.stage })), [
    { result: "retry", reason: "identity-lock-present", stage: "launch-commit" },
    { result: "unconfirmed", reason: "snapshot-diverged", stage: "launch-commit" },
  ]);
  assert.equal(JSON.stringify(entries).includes("existing acceptance"), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("an unclear launch write is not repeated and does not start", async () => {
  let launchWrites = 0;
  const secret = "SECRET_LAUNCH_PATH";
  const env = harness({
    beforeUpdateTask: (patch) => {
      if (!launchStartSubtaskId(patch)) return;
      launchWrites += 1;
      throw Object.assign(new Error(`disk /tmp/${secret}`), { code: "ENOSPC" });
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const entries = launchPersistEntries(env.logs);
  assert.equal(launchWrites, 1);
  assert.equal(env.attempts.length, 0);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.result, "unconfirmed");
  assert.equal(entries[0]?.reason, "write-unconfirmed");
  assert.equal(entries[0]?.stage, "launch-commit");
  assert.equal(entries[0]?.taskId, run.taskId);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).running.some((item) => item.subtaskId === "alpha"), true);
  assert.equal(snapshotOf(env.tasks.get(run.taskId ?? "")).reviewQueue.length, 0);
  assert.equal(JSON.stringify(entries).includes(secret), false);
  assert.equal(env.logs.some((item) => item.event === "loop-plus-launch-failed"), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("a stored start marker is ignored when the reread parent is already stopped", async () => {
  let launchWrites = 0;
  let taskId = "";
  const notices: Array<{ phase?: string; subtaskId?: string }> = [];
  const preservedMessages = ["keep acceptance order"];
  const env = harness({
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase, subtaskId: notice.subtaskId });
    },
    beforeUpdateTask: (patch) => {
      if (!launchStartSubtaskId(patch)) return;
      launchWrites += 1;
      if (launchWrites > 1) return;
      const task = env.tasks.get(taskId);
      assert.ok(task);
      const stored = task.loopPlus as LoopPlusSchedulerSnapshot;
      task.subTasks = (patch.subTasks ?? task.subTasks).map((item) => ({ ...item }));
      task.loopPlus = { ...stored, parentStopped: true, seq: stored.seq, userMessageQueue: preservedMessages.slice() };
      task.status = "stopped";
      throw new LoopPlusUpdateUnconfirmedError(task.id);
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const stored = env.tasks.get(taskId);
  const snapshot = snapshotOf(stored);
  const entries = launchPersistEntries(env.logs);
  assert.equal(launchWrites, 1);
  assert.equal(env.attempts.length, 0);
  assert.equal(notices.filter((item) => item.phase === "started").length, 0);
  assert.equal(entries.some((item) => item.result === "cancelled" && item.reason === "stopped" && item.stage === "launch-commit"), true);
  assert.equal(entries.some((item) => item.result === "committed"), false);
  assert.equal(stored?.status, "stopped");
  assert.equal(snapshot.parentStopped, true);
  assert.deepEqual(snapshot.userMessageQueue, preservedMessages);
  assert.equal(snapshot.reviewQueue.length, 0);
  assert.equal(snapshot.currentReview, null);
  env.host.stopParent(taskId);
  await run.done;
});

test("a stored start marker is ignored when the reread generation has moved on", async () => {
  let launchWrites = 0;
  let taskId = "";
  const notices: Array<{ phase?: string }> = [];
  const preservedMessages = ["queued before the stale generation"];
  const env = harness({
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase });
    },
    beforeUpdateTask: (patch) => {
      if (!launchStartSubtaskId(patch)) return;
      launchWrites += 1;
      if (launchWrites > 1) return;
      const task = env.tasks.get(taskId);
      assert.ok(task);
      const stored = task.loopPlus as LoopPlusSchedulerSnapshot;
      task.subTasks = (patch.subTasks ?? task.subTasks).map((item) => ({ ...item }));
      task.loopPlus = {
        ...stored,
        seq: stored.seq + 1,
        userMessageQueue: preservedMessages.slice(),
      };
      if (typeof patch.updatedAt === "number") task.updatedAt = patch.updatedAt;
      throw new LoopPlusUpdateUnconfirmedError(task.id);
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const stored = env.tasks.get(taskId);
  const snapshot = snapshotOf(stored);
  const entries = launchPersistEntries(env.logs);
  assert.equal(launchWrites, 1);
  assert.equal(env.attempts.length, 0);
  assert.equal(notices.filter((item) => item.phase === "started").length, 0);
  assert.equal(entries.some((item) => item.result === "committed"), false);
  assert.equal(entries.some((item) => item.result === "cancelled" && item.reason === "stale-generation" && item.stage === "launch-commit"), true);
  assert.equal(snapshot.seq > 0, true);
  assert.deepEqual(snapshot.userMessageQueue, preservedMessages);
  assert.equal(snapshot.reviewQueue.length, 0);
  assert.equal(snapshot.currentReview, null);
  env.host.stopParent(taskId);
  await run.done;
});

test("sustained launch contention parks the reservation and resumes it once after the lock clears", async () => {
  let alphaWrites = 0;
  let locked = true;
  const secret = "SECRET_PARKED_LAUNCH";
  const notices: Array<{ phase?: string; subtaskId?: string }> = [];
  const env = harness({
    maxConcurrency: 2,
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase, subtaskId: notice.subtaskId });
    },
    beforeUpdateTask: (patch) => {
      if (launchStartSubtaskId(patch) !== "alpha") return;
      alphaWrites += 1;
      if (locked) throw new LoopPlusUpdateUnconfirmedError(secret);
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])],
  }));
  await flush();
  const parked = snapshotOf(env.tasks.get(run.taskId ?? ""));
  const attemptId = parked.pending.find((item) => item.subtaskId === "alpha")?.attemptId;
  const reservation = env.logs.filter((item) => item.event === "loop-plus-launch-reservation").map((item) => item.payload as {
    attemptId?: string; slot?: string; recovery?: string;
  });
  assert.equal(typeof attemptId, "string");
  assert.equal(parked.running.some((item) => item.subtaskId === "alpha"), false);
  assert.equal(parked.running.some((item) => item.subtaskId === "beta"), true);
  assert.equal(parked.pending.filter((item) => item.attemptId === attemptId).length, 1);
  assert.equal(parked.seenAttempts.find((item) => item.attemptId === attemptId)?.disposition, "open");
  assert.equal(parked.reviewQueue.length, 0);
  assert.equal(parked.currentReview, null);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "alpha").length, 0);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "beta").length, 1);
  assert.equal(notices.filter((item) => item.phase === "started" && item.subtaskId === "alpha").length, 0);
  assert.equal(reservation.filter((item) => item.attemptId === attemptId && item.slot === "pending" && item.recovery === "promote-pending").length, 1);
  const contended = launchPersistEntries(env.logs).filter((item) => item.attemptId === attemptId);
  assert.deepEqual(contended.map((item) => item.result), ["retry", "retry", "contended"]);
  assert.equal(JSON.stringify(contended).includes(secret), false);
  locked = false;
  env.attempts.find((item) => item.request.subtaskId === "beta")?.resolve({ outcome: "completed", detail: "beta done" });
  await flush();
  const resumed = snapshotOf(env.tasks.get(run.taskId ?? ""));
  const alphaAttempts = env.attempts.filter((item) => item.request.subtaskId === "alpha");
  assert.equal(alphaAttempts.length, 1);
  assert.equal(alphaAttempts[0]?.request.attemptId, attemptId);
  assert.equal(resumed.running.filter((item) => item.attemptId === attemptId).length, 1);
  assert.equal(resumed.pending.some((item) => item.attemptId === attemptId), false);
  assert.equal(notices.filter((item) => item.phase === "started" && item.subtaskId === "alpha").length, 1);
  assert.equal(alphaWrites, 4);
  assert.equal(resumed.currentReview?.subtaskId, "beta");
  assert.equal(resumed.reviewQueue.some((item) => item.subtaskId === "alpha"), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("a committed launch does not start when the reservation is pending at a newer seq", async () => {
  let taskId = "";
  let armFinalRead = false;
  const preservedMessages = ["keep the queued note"];
  const notices: Array<{ phase?: string; subtaskId?: string }> = [];
  const env = harness({
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase, subtaskId: notice.subtaskId });
    },
    beforeUpdateTask: (patch) => {
      if (launchStartSubtaskId(patch) === "alpha") armFinalRead = true;
    },
    beforeReadTask: () => {
      if (!armFinalRead) return;
      armFinalRead = false;
      const task = env.tasks.get(taskId);
      const stored = task?.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      assert.ok(task && stored);
      const moved = stored.running.filter((item) => item.subtaskId === "alpha")
        .map((item) => ({ ...item, state: "pending" as const }));
      task.loopPlus = {
        ...stored,
        seq: stored.seq + 1,
        running: stored.running.filter((item) => item.subtaskId !== "alpha"),
        pending: [...moved, ...stored.pending.filter((item) => item.subtaskId !== "alpha")],
        userMessageQueue: preservedMessages.slice(),
      };
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const stored = snapshotOf(env.tasks.get(taskId));
  assert.equal(env.attempts.length, 0);
  assert.equal(notices.filter((item) => item.phase === "started").length, 0);
  assert.equal(launchPersistEntries(env.logs).some((item) => item.result === "committed"), true);
  assert.equal(stored.pending.filter((item) => item.subtaskId === "alpha").length, 1);
  assert.equal(stored.running.some((item) => item.subtaskId === "alpha"), false);
  assert.deepEqual(stored.userMessageQueue, preservedMessages);
  assert.equal(stored.reviewQueue.length, 0);
  assert.equal(stored.currentReview, null);
  env.host.stopParent(taskId);
  await run.done;
});

test("a committed launch does not start when the final reread is empty", async () => {
  let taskId = "";
  let armFinalRead = false;
  const preservedMessages = ["keep acceptance order"];
  const notices: Array<{ phase?: string }> = [];
  const env = harness({
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase });
    },
    beforeUpdateTask: (patch) => {
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (launchStartSubtaskId(patch) !== "alpha" || !snapshot) return;
      snapshot.userMessageQueue = preservedMessages.slice();
      armFinalRead = true;
    },
    projectReadTask: (task) => {
      if (!armFinalRead) return task;
      armFinalRead = false;
      return null;
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const stored = snapshotOf(env.tasks.get(taskId));
  assert.equal(env.attempts.length, 0);
  assert.equal(notices.filter((item) => item.phase === "started").length, 0);
  assert.equal(launchPersistEntries(env.logs).some((item) => item.result === "committed"), true);
  assert.deepEqual(stored.userMessageQueue, preservedMessages);
  assert.equal(stored.reviewQueue.length, 0);
  assert.equal(stored.currentReview, null);
  env.host.stopParent(taskId);
  await run.done;
});

test("a confirmed running launch starts once and posts one started bubble", async () => {
  const notices: Array<{ phase?: string; subtaskId?: string }> = [];
  const env = harness({
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase, subtaskId: notice.subtaskId });
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const stored = snapshotOf(env.tasks.get(run.taskId ?? ""));
  assert.equal(env.attempts.length, 1);
  assert.equal(notices.filter((item) => item.phase === "started").length, 1);
  assert.equal(stored.running.filter((item) => item.attemptId === env.attempts[0]?.request.attemptId).length, 1);
  assert.equal(stored.pending.length, 0);
  assert.equal(stored.reviewQueue.length, 0);
  env.host.stopParent(run.taskId!);
  await run.done;
});

async function recoverRejectedPark(withSibling: boolean): Promise<void> {
  let launchWrites = 0;
  let parkWrites = 0;
  let locked = true;
  const secret = withSibling ? "SECRET_PARK_SIBLING" : "SECRET_PARK_ALONE";
  const notices: Array<{ phase?: string; subtaskId?: string }> = [];
  const env = harness({
    maxConcurrency: 2,
    appendSubtaskChat: (_target, notice) => {
      notices.push({ phase: notice.phase, subtaskId: notice.subtaskId });
    },
    beforeUpdateTask: (patch) => {
      if (!locked) return;
      const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      if (launchStartSubtaskId(patch) === "alpha") {
        launchWrites += 1;
        throw new LoopPlusUpdateUnconfirmedError(secret);
      }
      if (launchWrites >= 3 && snapshot?.pending.some((item) => item.subtaskId === "alpha")
        && !snapshot.running.some((item) => item.subtaskId === "alpha")) {
        parkWrites += 1;
        throw new LoopPlusUpdateUnconfirmedError(secret);
      }
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({
    status: "dispatch",
    subtasks: withSibling
      ? [subtask("alpha", ["src/alpha.ts"]), subtask("beta", ["src/beta.ts"])]
      : [subtask("alpha", ["src/alpha.ts"])],
  }));
  await flush();
  const parked = snapshotOf(env.tasks.get(run.taskId ?? ""));
  const attemptId = parked.running.find((item) => item.subtaskId === "alpha")?.attemptId;
  const reservation = env.logs.filter((item) => item.event === "loop-plus-launch-reservation").map((item) => item.payload as {
    attemptId?: string; slot?: string; recovery?: string;
  });
  assert.equal(typeof attemptId, "string");
  assert.equal(launchWrites, 3);
  assert.equal(parkWrites, 1);
  assert.equal(env.attempts.filter((item) => item.request.subtaskId === "alpha").length, 0);
  assert.equal(notices.filter((item) => item.phase === "started" && item.subtaskId === "alpha").length, 0);
  assert.equal(parked.running.filter((item) => item.attemptId === attemptId).length, 1);
  assert.equal(parked.pending.some((item) => item.attemptId === attemptId), false);
  assert.equal(parked.seenAttempts.find((item) => item.attemptId === attemptId)?.disposition, "open");
  assert.equal(parked.reviewQueue.length, 0);
  assert.equal(parked.currentReview, null);
  assert.equal(reservation.filter((item) => item.slot === "running" && item.recovery === "promote-pending").length, 0);
  assert.equal(reservation.filter((item) => item.attemptId === attemptId && item.slot === "running" && item.recovery === "resume-interrupted").length, 1);
  assert.equal(JSON.stringify(launchPersistEntries(env.logs)).includes(secret), false);
  locked = false;
  if (withSibling) {
    env.attempts.find((item) => item.request.subtaskId === "beta")?.resolve({ outcome: "completed", detail: "beta done" });
  } else {
    env.host.checkWaitingTasks();
    if (!env.attempts.some((item) => item.request.subtaskId === "alpha")) {
      env.host.resumeInterruptedSubtasks(run.taskId ?? "");
    }
  }
  await flush();
  const resumed = snapshotOf(env.tasks.get(run.taskId ?? ""));
  const alphaAttempts = env.attempts.filter((item) => item.request.subtaskId === attemptId || item.request.attemptId === attemptId);
  assert.equal(alphaAttempts.length, 1);
  assert.equal(alphaAttempts[0]?.request.attemptId, attemptId);
  assert.equal(notices.filter((item) => item.phase === "started" && item.subtaskId === "alpha").length, 1);
  assert.equal(resumed.running.filter((item) => item.attemptId === attemptId).length, 1);
  assert.equal(resumed.pending.some((item) => item.attemptId === attemptId), false);
  if (withSibling) {
    assert.equal(resumed.currentReview?.subtaskId, "beta");
    assert.equal(resumed.reviewQueue.some((item) => item.subtaskId === "alpha"), false);
  } else {
    assert.equal(resumed.reviewQueue.length, 0);
    assert.equal(resumed.currentReview, null);
  }
  env.host.stopParent(run.taskId!);
  await run.done;
}

test("a rejected pending park resumes the same attempt once when its sibling finishes", async () => {
  await recoverRejectedPark(true);
});

test("a rejected pending park resumes the same attempt once without a sibling", async () => {
  await recoverRejectedPark(false);
});

test("a launch update that reports unconfirmed after the start is already stored starts once", async () => {
  let launchWrites = 0;
  let taskId = "";
  const env = harness({
    beforeUpdateTask: (patch) => {
      if (!launchStartSubtaskId(patch)) return;
      launchWrites += 1;
      if (launchWrites > 1) return;
      const task = env.tasks.get(taskId);
      assert.ok(task);
      task.subTasks = (patch.subTasks ?? task.subTasks).map((item) => ({ ...item }));
      if (patch.loopPlus) task.loopPlus = patch.loopPlus;
      if (patch.status) task.status = patch.status;
      if (typeof patch.updatedAt === "number") task.updatedAt = patch.updatedAt;
      throw new LoopPlusUpdateUnconfirmedError(task.id);
    },
  });
  const run = env.host.tryRun({ displayPrompt: "ship the feature" }, env.target, { schedulingMode: "event_driven" });
  taskId = run.taskId ?? "";
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("alpha", ["src/alpha.ts"])] }));
  await flush();
  const entries = launchPersistEntries(env.logs);
  assert.equal(launchWrites, 1);
  assert.equal(env.attempts.length, 1);
  assert.equal(entries.some((item) => item.result === "committed" && item.stage === "launch-commit" && item.attemptId === env.attempts[0]?.request.attemptId), true);
  assert.equal(entries.some((item) => item.result === "retry"), false);
  env.host.stopParent(run.taskId!);
  await run.done;
});

test("a restored legacy waiting repair starts once across overlapping wakeups while ordinary pending work is blocked", async () => {
  const startupGate = deferred<void>();
  const startedRepairs: string[] = [];
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  assert.equal(scheduler.dispatch([
    { subtaskId: "source", attemptId: "source-1", requiresAcceptance: true, writeFiles: ["src/source.ts"] },
    { subtaskId: "owner", attemptId: "owner-1", requiresAcceptance: false, writeFiles: ["src/shared.ts"] },
  ]).started.length, 2);
  scheduler.dispatch([{ subtaskId: "blocked", attemptId: "blocked-1", requiresAcceptance: false, writeFiles: ["src/shared.ts"] }]);
  scheduler.finish({ subtaskId: "source", attemptId: "source-1", outcome: "completed", detail: "待验收原交付" });
  const review = scheduler.prepareReviewBatch(1, true).items[0];
  assert.ok(review);
  assert.equal(scheduler.submitReviewBatch([review.eventId], [
    loopPlusReviewVerdictFixture(review.eventId, "failed", "校验缺口"),
  ], { eventIds: [review.eventId] }).ok, true);
  const snapshot = scheduler.snapshot();
  assert.deepEqual(snapshot.pending.map(item => item.subtaskId), ["blocked"]);
  const legacyRepair = snapshot.seenAttempts.find(item => item.attemptId === "source-1")!;
  legacyRepair.repairDispatch = "main";
  delete legacyRepair.repairOrder;

  const env = harness({ maxConcurrency: 2, decisionSubtaskMax: () => 2,
    startupFinished: request => request.subtaskId === "source" ? startupGate.promise : Promise.resolve(),
    appendSubtaskChat: (_target, notice) => {
      if (notice.phase === "started" && notice.subtaskId === "source") startedRepairs.push(notice.subtaskId);
    },
    hasActiveSubtask: (_taskId, subtaskId) => subtaskId === "owner" });
  const task = baseTask("restored-main-repair-capacity", snapshot);
  task.subTasks = [
    { id: "source", title: "source", prompt: "原交付及复验范围", writeFiles: ["src/source.ts"], status: "completed" },
    { id: "owner", title: "owner", prompt: "共享文件占用者", writeFiles: ["src/shared.ts"], status: "blocked" },
    { id: "blocked", title: "blocked", prompt: "依赖共享文件的普通任务", writeFiles: ["src/shared.ts"], status: "pending" },
  ];
  env.tasks.set(task.id, task);
  const host = env.reloadHost();
  const run = host.tryRun({ displayPrompt: "恢复任务" }, env.target,
    { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  assert.deepEqual(env.attempts.map(item => item.request.subtaskId), ["source"]);
  host.checkWaitingTasks();
  host.resumeInterruptedSubtasks(task.id);
  host.checkWaitingMainTasks();
  await flush();
  startupGate.resolve();
  await flush();

  assert.deepEqual(env.attempts.map(item => item.request.subtaskId), ["source"],
    "overlapping wakeups start only the repair and leave ordinary pending work parked");
  const repairs = env.attempts.filter(item => item.request.subtaskId === "source");
  assert.equal(repairs.length, 1, "the persisted main-dispatched repair starts once after restoration");
  assert.deepEqual(startedRepairs, ["source"], "the host confirms the repair start once after its committed reservation");
  const persisted = snapshotOf(env.tasks.get(task.id));
  assert.equal(persisted.running.filter(item => item.attemptId === repairs[0].request.attemptId).length, 1);
  assert.equal(persisted.seenAttempts.filter(item => item.repairOfAttemptId === "source-1").length, 1);
  assert.deepEqual(persisted.pending.map(item => item.subtaskId), ["blocked"], "the write-conflict blocker remains parked");
  assert.equal(launchPersistEntries(env.logs).filter(item => item.attemptId === repairs[0].request.attemptId
    && item.stage === "launch-commit" && item.result === "committed").length, 1,
  "the repair's running reservation is committed exactly once");

  host.checkWaitingTasks();
  host.resumeInterruptedSubtasks(task.id);
  await flush();
  assert.equal(env.attempts.filter(item => item.request.attemptId === repairs[0].request.attemptId).length, 1,
    "repeated wakeups do not start the same repair attempt again");
  host.stopParent(task.id);
  await run.done;
});

test("a restored repair starts once as the eleventh execution and preserves the configured ten slots", async (t) => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  assert.equal(scheduler.dispatch([
    { subtaskId: "source", attemptId: "source-1", requiresAcceptance: true, writeFiles: ["src/source.ts"] },
    ...Array.from({ length: 9 }, (_, index) => ({
      subtaskId: `owner-${index}`, attemptId: `owner-${index}-1`, requiresAcceptance: false,
      writeFiles: [index === 0 ? "src/shared.ts" : `src/owner-${index}.ts`],
    })),
  ]).started.length, 10);
  scheduler.dispatch([
    { subtaskId: "blocked", attemptId: "blocked-1", requiresAcceptance: false, writeFiles: ["src/shared.ts"] },
    { subtaskId: "refill", attemptId: "refill-1", requiresAcceptance: false, writeFiles: ["src/refill.ts"] },
  ]);
  assert.equal(scheduler.finish({ subtaskId: "source", attemptId: "source-1", outcome: "completed", detail: "待验收原交付" }).started.length, 1);
  const review = scheduler.prepareReviewBatch(1, true).items[0];
  assert.ok(review);
  assert.equal(scheduler.submitReviewBatch([review.eventId], [
    loopPlusReviewVerdictFixture(review.eventId, "failed", "校验缺口"),
  ], { eventIds: [review.eventId] }).ok, true);
  const snapshot = scheduler.snapshot();
  assert.equal(snapshot.running.length, 10);
  assert.deepEqual(snapshot.pending.map(item => item.subtaskId), ["blocked"]);

  const runningIds = snapshot.running.map(item => item.subtaskId);
  const env = harness({ maxConcurrency: 10, decisionSubtaskMax: () => 10,
    hasActiveSubtask: (_taskId, subtaskId) => runningIds.includes(subtaskId) });
  const task = baseTask("restored-full-capacity-repair", snapshot);
  task.subTasks = [
    { id: "source", title: "source", prompt: "原交付", writeFiles: ["src/source.ts"], status: "completed" },
    ...Array.from({ length: 9 }, (_, index) => ({ id: `owner-${index}`, title: `owner-${index}`, prompt: "占用名额",
      writeFiles: [index === 0 ? "src/shared.ts" : `src/owner-${index}.ts`], status: "running" as const })),
    { id: "blocked", title: "blocked", prompt: "共享文件冲突", writeFiles: ["src/shared.ts"], status: "pending" },
    { id: "refill", title: "refill", prompt: "补入任务", writeFiles: ["src/refill.ts"], status: "running" },
  ];
  env.tasks.set(task.id, task);
  const host = env.reloadHost();
  const run = host.tryRun({ displayPrompt: "恢复满载任务" }, env.target,
    { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  const full = snapshotOf(env.tasks.get(task.id));
  assert.equal(full.running.length, 11);
  assert.equal(full.maxConcurrency, 10);
  assert.deepEqual(full.pending.map(item => item.subtaskId), ["blocked"]);
  host.reportAttempt(task.id, { subtaskId: "refill", attemptId: "refill-1", outcome: "completed" });
  host.checkWaitingTasks();
  host.resumeInterruptedSubtasks(task.id);
  await flush();
  const repairs = env.attempts.filter(item => item.request.subtaskId === "source");
  assert.equal(repairs.length, 1);
  const id = repairs[0].request.attemptId;
  const commits = launchPersistEntries(env.logs).filter(item => item.attemptId === id
    && item.stage === "launch-commit" && item.result === "committed");
  assert.equal(commits.length, 1);
  assert.equal(snapshotOf(env.tasks.get(task.id)).running.length, 10);
  const saved = structuredClone(env.tasks.get(task.id)!);
  const recovered = harness({ maxConcurrency: 10, decisionSubtaskMax: () => 10,
    hasActiveSubtask: (taskId, subtaskId, attemptId) => taskId === saved.id && snapshotOf(saved).running.some(
      item => item.subtaskId === subtaskId && item.attemptId === attemptId) });
  recovered.tasks.set(task.id, saved);
  const restart = recovered.host.tryRun({ displayPrompt: "恢复已启动返修" }, recovered.target,
    { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  assert.equal(recovered.attempts.length, 0);
  assert.ok(snapshotOf(recovered.tasks.get(task.id)).running.some(item => item.attemptId === id));
  recovered.host.stopParent(task.id);
  await restart.done;
  host.stopParent(task.id);
  await run.done;
});


test("all three startup confirmations precede launching the fourth reservation", async () => {
  const gates = Array.from({ length: 4 }, () => deferred<void>());
  const env = harness({ maxConcurrency: 4, startupFinished: request => gates[Number(request.subtaskId)].promise });
  const run = env.host.tryRun({ displayPrompt: "分批启动" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: gates.map((_, i) => subtask(String(i), [`src/${i}.ts`])) }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(run.taskId!)).running.length, 4);
  assert.deepEqual(env.attempts.map(call => call.request.subtaskId), ["0", "1", "2"]);
  gates[0].resolve();
  gates[2].resolve();
  await flush();
  assert.equal(env.attempts.length, 3);
  gates[1].resolve();
  await flush();
  assert.deepEqual(env.attempts.map(call => call.request.subtaskId), ["0", "1", "2", "3"]);
  gates[3].resolve();
  env.host.stopParent(run.taskId!);
  await run.done;
});

for (const blocker of ["dependsOn", "writeFiles"] as const) {
  test(`a main repair blocked by its own ${blocker} starts once after release`, async () => {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    scheduler.dispatch([
      { subtaskId: "source", attemptId: "s1", writeFiles: ["source"] },
      { subtaskId: "owner", attemptId: "o1", writeFiles: ["owner"] },
    ]);
    scheduler.finish({ subtaskId: "source", attemptId: "s1", outcome: "completed" });
    const review = scheduler.prepareReviewBatch(1, true).items[0];
    assert.ok(scheduler.submitReviewBatch([review.eventId], [
      loopPlusReviewVerdictFixture(review.eventId, "failed", "需返修"),
    ], { eventIds: [review.eventId] }).ok);
    assert.equal(scheduler.snapshot().seenAttempts.find(item => item.attemptId === "s1")?.repairDispatch, "parallel");
    assert.equal(scheduler.dispatch([{ subtaskId: "source", attemptId: "s2", writeFiles: ["source"],
      [blocker]: ["owner"] }]).started.length, 0);
    const task = baseTask("blocked-repair-" + blocker, scheduler.snapshot());
    task.subTasks = [
      { id: "source", title: "source", prompt: "返修", status: "pending", writeFiles: ["source"], [blocker]: ["owner"] },
      { id: "owner", title: "owner", prompt: "占用", status: "running", writeFiles: ["owner"] },
    ];
    const env = harness({ maxConcurrency: 2, hasActiveSubtask: (_task, id, attempt) => id === "owner" && attempt === "o1" });
    env.tasks.set(task.id, task);
    const run = env.host.tryRun({ displayPrompt: "恢复受阻返修" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
    await flush();
    env.host.checkWaitingTasks();
    await flush();
    assert.equal(env.attempts.length, 0);
    assert.deepEqual(snapshotOf(env.tasks.get(task.id)).pending.map(item => item.attemptId), ["s2"]);
    env.host.reportAttempt(task.id, { subtaskId: "owner", attemptId: "o1", outcome: "completed" });
    env.host.checkWaitingTasks();
    env.host.resumeInterruptedSubtasks(task.id);
    await flush();
    assert.deepEqual(env.attempts.map(item => item.request.attemptId), ["s2"]);
    assert.deepEqual(snapshotOf(env.tasks.get(task.id)).seenAttempts.filter(item => item.repairOfAttemptId === "s1")
      .map(item => item.attemptId), ["s2"]);
    env.host.stopParent(task.id);
    await run.done;
  });
}

test("automatic repair takes the first launch position alongside already queued ordinary reservations", async () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const ordinary = Array.from({ length: 5 }, (_, i) => `ordinary-${i}`);
  scheduler.dispatch(["source", ...ordinary].map(id => ({ subtaskId: id, attemptId: id + "-1", writeFiles: [id] })));
  scheduler.finish({ subtaskId: "source", attemptId: "source-1", outcome: "completed" });
  const review = scheduler.prepareReviewBatch(1, true).items[0];
  assert.ok(scheduler.submitReviewBatch([review.eventId], [
    loopPlusReviewVerdictFixture(review.eventId, "failed", "需返修"),
  ], { eventIds: [review.eventId] }).ok);
  const gate = deferred<void>();
  const env = harness({ maxConcurrency: 6, decisionSubtaskMax: () => 6,
    hasActiveSubtask: (_task, id, attempt) => id === ordinary[0] && attempt === id + "-1",
    startupFinished: () => gate.promise });
  const task = baseTask("repair-with-reserved-batch", scheduler.snapshot());
  task.subTasks = ["source", ...ordinary].map(id => ({ id, title: id, prompt: id, writeFiles: [id],
    status: id === "source" ? "completed" : id === ordinary[0] ? "running" : "pending" }));
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "恢复预约" }, env.target, { resumeTaskId: task.id, resumeRequested: true });
  await flush();
  env.host.checkWaitingTasks();
  await flush();
  assert.equal(snapshotOf(env.tasks.get(task.id)).running.length, 6);
  assert.deepEqual(env.attempts.map(item => item.request.subtaskId), ["source", ...ordinary.slice(1, 3)]);
  gate.resolve();
  env.host.checkWaitingTasks();
  env.host.resumeInterruptedSubtasks(task.id);
  await flush();
  const repairs = env.attempts.filter(item => item.request.subtaskId === "source");
  assert.equal(repairs.length, 1);
  assert.equal(launchPersistEntries(env.logs).filter(item => item.attemptId === repairs[0].request.attemptId
    && item.stage === "launch-commit" && item.result === "committed").length, 1);
  env.host.stopParent(task.id);
  await run.done;
});

test("third failure persists the split and resumes independently accepted repairs with one slot", async t => {
  let interruptDispatch = true;
  const env = harness({ maxConcurrency: 1, decisionSubtaskMax: () => 1, beforeUpdateTask: patch => {
    const snapshot = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    if (interruptDispatch && snapshot?.seenAttempts.some(item => item.acceptanceGate)) {
      interruptDispatch = false;
      throw new Error("interrupted before saving split dispatch");
    }
  } });
  const task = finishedReviewTask("split-repair-after-three", 1);
  const seed = snapshotOf(task);
  const event = seed.currentReview!;
  // Restore the second repair while it is still running. Its delivery arrives in the live host.
  const running = createLoopPlusScheduler({ maxConcurrency: 1 });
  running.dispatch([{ subtaskId: event.subtaskId, attemptId: event.attemptId }]);
  const pendingDelivery = running.snapshot();
  pendingDelivery.seenAttempts.unshift(...Array.from({ length: 2 }, (_, i) => ({ subtaskId: event.subtaskId, attemptId: "earlier-" + i,
    disposition: "reviewed" as const, outcome: "completed" as const, acceptance: "failed" as const })));
  task.loopPlus = pendingDelivery;
  env.tasks.set(task.id, task);
  const run = env.host.tryRun({ displayPrompt: "验收" }, env.target, { resumeTaskId: task.id });
  await flush();
  const idleMain = env.mains.at(-1);
  env.host.reportAttempt(task.id, { subtaskId: event.subtaskId, attemptId: event.attemptId, outcome: "completed" });
  idleMain?.resolve(decisionJson({ status: "wait" }));
  await flush();
  const repairParts = [
    { title: "空输入", prompt: "在共享入口归一化空输入", verification: "输入 null 返回空集合" },
    { title: "非空输入", prompt: "保留有效输入的次序", verification: "输入 [2,1] 返回 [2,1]" },
  ];
  const row = { reviewEventId: event.eventId, acceptance: "failed", reason: "输入处理不符合契约", repairGuidance: "分别修复两种输入",
    repairAnalysis: { requirementGap: "空值抛错且结果错序", failedApproach: "调用方修正未覆盖共享入口", verification: "执行输入契约用例" } };
  const submit = (review: object) => env.mains.at(-1)!.resolve(decisionJson({ status: "accept", reviewEventId: event.eventId, reviews: [review] }));
  assert.match(env.mains.at(-1)!.request.modelPrompt, /repairParts/);
  submit(row);
  await flush();
  assert.deepEqual(env.mains.at(-1)!.request.reviewEventIds, [event.eventId]);
  assert.equal(env.attempts.length, 0);
  submit({ ...row, repairParts });
  await run.done;
  const durable = env.tasks.get(task.id)!;
  const obligation = snapshotOf(durable).seenAttempts.at(-1)!;
  assert.deepEqual(obligation.repairParts, repairParts);
  assert.equal(obligation.repairRequired, true);
  assert.equal(env.attempts.length, 0);

  const resumed = harness({ maxConcurrency: 1, decisionSubtaskMax: () => 1 });
  resumed.tasks.set(task.id, JSON.parse(JSON.stringify(durable)));
  const recovery = resumed.host.tryRun({ displayPrompt: "继续" }, resumed.target, { resumeTaskId: task.id, resumeRequested: true });
  t.after(async () => { resumed.host.stopParent(task.id); await recovery.done; });
  await flush();
  const state = () => snapshotOf(resumed.tasks.get(task.id));
  const children = state().seenAttempts.filter(item => item.acceptanceGate && item.subtaskId !== event.subtaskId);
  assert.equal(children.length, 2);
  assert.equal(resumed.attempts.length, 1);
  assert.deepEqual(state().seenAttempts.find(item => item.attemptId === event.attemptId)?.splitInto, children.map(item => item.subtaskId));
  assert.equal(state().pending.some(item => item.subtaskId === event.subtaskId), false);
  assert.ok(children.every(item => item.requiresAcceptance));
  assert.equal(state().seenAttempts.filter(item => item.repairRequired).length, 0);
  const finish = async (index: number) => {
    const pendingMain = resumed.mains.at(-1);
    if (pendingMain && !pendingMain.request.reviewEventIds?.length) {
      pendingMain.resolve(decisionJson({ status: "wait" }));
      await flush();
    }
    const attempt = resumed.attempts[index];
    attempt.resolve({ outcome: "completed", detail: "本项复验通过" });
    await flush();
    return attemptEvent(attempt);
  };
  const accept = async (reviewEventId: string, acceptance: "failed" | "passed") => {
    const main = resumed.mains.at(-1)!;
    assert.deepEqual(main.request.reviewEventIds, [reviewEventId]);
    main.resolve(decisionJson({ status: "accept", reviewEventId, reviews: [{ reviewEventId, acceptance, reason: "检查本项输入",
      ...(acceptance === "failed" ? { repairGuidance: "修复空输入并重跑用例" } : {}) }] }));
    await flush();
  };
  assert.ok(resumed.attempts[0].request.prompt.includes(repairParts[0].verification));
  await accept(await finish(0), "failed");
  assert.equal(resumed.attempts[1].request.subtaskId, children[1].subtaskId);
  await accept(await finish(1), "passed");
  assert.equal(resumed.attempts[2].request.subtaskId, children[0].subtaskId);
  const last = await finish(2);
  assert.equal(resumed.attempts.length, 3, "the retired source task must never receive an integration attempt");
  await accept(last, "passed");
  assert.equal(resumed.attempts.length, 3);
  assert.equal(state().seenAttempts.filter(item => item.repairOfAttemptId === event.attemptId).length, 0);
  assert.equal(state().seenAttempts.filter(item => item.repairParts).length, 1);
});

test("activation plans a legacy third failed verdict before other repairs and deliveries", async t => {
  const env = durableWakeHarness({ maxConcurrency: 1, decisionSubtaskMax: () => 1 });
  const task = finishedReviewTask("restored-third-failure", 3);
  const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
  const [split, repair] = scheduler.prepareReviewBatch(2, true).items;
  const ids = [split.eventId, repair.eventId];
  assert.ok(scheduler.submitReviewBatch(ids, ids.map(id => loopPlusReviewVerdictFixture(id, "failed", "检查失败"))).ok);
  const saved = scheduler.snapshot();
  saved.seenAttempts.unshift(...Array.from({ length: 2 }, (_, i) => ({
    subtaskId: split.subtaskId, attemptId: "legacy-" + i, disposition: "reviewed" as const,
    acceptance: "failed" as const, outcome: "completed" as const,
  })));
  assert.equal(createLoopPlusScheduler({ snapshot: saved }).dispatch([{ subtaskId: split.subtaskId, attemptId: "reuse" }]).decisions.length, 0);
  env.tasks.set(task.id, { ...task, loopPlus: saved, status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: Date.now() });
  const host = env.controller("restored");
  t.after(host.dispose);
  host.checkDurableMainTasks("activation");
  await flush();
  assert.equal(host.getActiveSplitEventId(task.id), split.eventId);
  assert.match(env.mains[0].request.modelPrompt, /已正式验收失败 3 次/u);
  assert.equal(env.attempts.length, 0);
  env.mains[0].resolve(JSON.stringify({ eventId: split.eventId, repairParts: [
    { title: "读", prompt: "补齐读取校验", verification: "空输入返回空集合" },
    { title: "写", prompt: "补齐写入校验", verification: "非法值返回原因" },
  ] }));
  await flush();
  host.checkDurableMainTasks();
  await flush();
  const snapshot = snapshotOf(env.tasks.get(task.id));
  const source = snapshot.seenAttempts.find(item => item.attemptId === split.attemptId)!;
  assert.equal(source.acceptance, "failed");
  assert.equal(source.splitInto?.length, 2);
  assert.deepEqual(env.attempts.map(row => row.request.subtaskId), [source.splitInto![0], repair.subtaskId]);
  assert.deepEqual(env.mains.at(-1)!.request.reviewEventIds, [saved.reviewQueue[0].eventId]);
  assert.equal(snapshot.seenAttempts.filter(item => item.repairOfAttemptId === split.attemptId).length, 0);
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot }));
});

test("cold patrol splits every restored x3+ event before review, preserves siblings and never adds a failure", async t => {
  const env = durableWakeHarness({ maxConcurrency: 1 });
  const task = finishedReviewTask("cold-split-priority", 6);
  const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
  const frozen = scheduler.prepareReviewBatch(4, true).items.map(item => item.eventId);
  const seed = scheduler.snapshot();
  const events = [seed.currentReview!, ...seed.reviewQueue];
  const oldFailures = (subtaskId: string, count: number) => Array.from({ length: count }, (_, i) => ({
    subtaskId, attemptId: subtaskId + "-prior-" + i, disposition: "reviewed" as const,
    outcome: "completed" as const, acceptance: "failed" as const,
  }));
  // x2 at the head still needs its third review, x3 in the middle and x4 beyond the batch limit split first.
  seed.seenAttempts.unshift(...oldFailures(events[0].subtaskId, 2), ...oldFailures(events[1].subtaskId, 3),
    ...oldFailures(events[5].subtaskId, 4));
  task.loopPlus = seed;
  env.tasks.set(task.id, { ...task, status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: Date.now() });
  const host = env.controller("restart");
  t.after(host.dispose);
  const normal = finishedReviewTask("ordinary-backlog", 1);
  env.tasks.set(normal.id, { ...normal, status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: Date.now() });
  host.checkDurableMainTasks("activation");
  await flush();
  assert.equal(env.tasks.get(normal.id)?.status, "stopped");
  assert.equal(env.mains.length, 1);
  const state = () => snapshotOf(env.tasks.get(task.id));
  assert.equal(host.getActiveSplitEventId(task.id), events[1].eventId);
  assert.deepEqual(host.getWaitingSplitEventIds(task.id), [events[1].eventId, events[5].eventId]);
  assert.deepEqual(host.getActiveReviewEventIds(task.id), []);
  assert.match(env.mains[0].request.modelPrompt, /待验收 x3/);
  const repairParts = [
    { title: "读取", prompt: "处理读取边界", verification: "空输入返回空集合" },
    { title: "写入", prompt: "保留写入顺序", verification: "写入两项后顺序一致" },
  ];
  env.mains[0].resolve(JSON.stringify({ eventId: events[0].eventId, repairParts }));
  await flush();
  assert.deepEqual(state().frozenCloneReviewEventIds, frozen);
  assert.equal(env.attempts.length, 0);
  assert.equal(host.getActiveSplitEventId(task.id), events[1].eventId);
  env.mains.at(-1)!.resolve(JSON.stringify({ eventId: events[1].eventId, repairParts }));
  await flush();
  assert.match(env.mains.at(-1)!.request.modelPrompt, /待验收 x4/);
  assert.equal(host.getActiveSplitEventId(task.id), events[5].eventId);
  assert.deepEqual(host.getWaitingSplitEventIds(task.id), [events[5].eventId]);
  const source = state().seenAttempts.find(row => row.attemptId === events[1].attemptId)!;
  assert.equal(source.disposition, "closed");
  assert.equal(source.acceptance, undefined);
  assert.deepEqual(source.repairParts, repairParts);
  const children = source.splitInto!;
  assert.equal(children.length, 2);
  assert.ok(children.every(id => state().seenAttempts.some(row => row.subtaskId === id && row.acceptanceGate && row.requiresAcceptance)));
  assert.equal(state().seenAttempts.filter(row => row.acceptance === "failed").length, 9);
  env.mains.at(-1)!.resolve(JSON.stringify({ eventId: events[5].eventId, acceptance: "cancelled", reason: "该需求已撤销" }));
  await flush();
  assert.equal(host.getActiveSplitEventId(task.id), undefined);
  assert.deepEqual(env.mains.at(-1)!.request.reviewEventIds, frozen.filter(id => id !== events[1].eventId));
  assert.equal(state().seenAttempts.find(row => row.attemptId === events[5].attemptId)?.acceptanceReason, "该需求已撤销");
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(state())) }));
});


for (const maximum of [1, 21, 30]) {
  test(`task dispatch ${maximum} reaches Loop+ prompts, parser, submission and restored controller`, async () => {
    const env: ReturnType<typeof harness> = harness({ decisionSubtaskMax: id => env.tasks.get(id ?? "")?.dispatchLimit ?? 6 });
    const run = env.host.tryRun({ displayPrompt: "task limit" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    const id = run.taskId!;
    env.tasks.get(id)!.dispatchLimit = maximum;
    env.host.notifyDispatchLimitChanged(id);
    assert.match(env.mains[0].request.modelPrompt, new RegExp(`Decision subtask limit: ${maximum}\\b`));
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: Array.from({ length: maximum }, (_, i) => subtask(`task-${i}`, [`src/task-${i}.ts`])) }));
    await flush();
    assert.equal(env.attempts.length, maximum);
    assert.equal(snapshotOf(env.tasks.get(id)).running.length, maximum);
    env.host.stopParent(id);
    await run.done;
    const host = env.reloadHost();
    const resumed = host.tryRun({ displayPrompt: "continue" }, env.target, { resumeTaskId: id, resumeRequested: true });
    await flush();
    assert.match(env.mains.at(-1)!.request.modelPrompt, new RegExp(`Decision subtask limit: ${maximum}\\b`));
    host.stopParent(id);
    await resumed.done;
  });
}

test("live task dispatch changes backfill immediately during frozen review and never restart stopped parents", async () => {
  const env: ReturnType<typeof harness> = harness({ decisionSubtaskMax: id => env.tasks.get(id ?? "")?.dispatchLimit ?? 2 });
  const run = env.host.tryRun({ displayPrompt: "task limit" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  const id = run.taskId!;
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("a", ["a"]), subtask("b", ["b"])] }));
  await flush();
  env.attempts[0].resolve({ outcome: "completed", detail: "done" });
  await flush();
  const firstReview = env.mains.at(-1)!;
  firstReview.resolve(acceptWithIndependentWork(firstReview.request.reviewEventIds!, [subtask("c", ["c"]), subtask("d", ["d"])]));
  await flush();
  assert.equal(env.attempts.length, 3);
  assert.equal(snapshotOf(env.tasks.get(id)).pending.length, 1);
  env.tasks.get(id)!.dispatchLimit = 1;
  env.host.notifyDispatchLimitChanged(id);
  assert.equal(snapshotOf(env.tasks.get(id)).running.length, 2);
  assert.equal(env.abortedAttemptIds.length, 0);
  env.attempts[1].resolve({ outcome: "completed", detail: "done" });
  await flush();
  const frozenReview = env.mains.at(-1)!;
  const frozenIds = [...frozenReview.request.reviewEventIds!];
  env.tasks.get(id)!.dispatchLimit = 30;
  env.host.notifyDispatchLimitChanged(id);
  await flush();
  assert.equal(env.attempts.length, 4, "raises capacity without waiting for another completion or review");
  assert.deepEqual(frozenReview.request.reviewEventIds, frozenIds);
  frozenReview.resolve(acceptWithIndependentWork(frozenIds, []));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(id)).seenAttempts.filter(item => item.acceptance === "passed").length, 2);
  env.host.stopParent(id);
  await run.done;
  const attempts = env.attempts.length;
  env.tasks.get(id)!.dispatchLimit = 21;
  env.host.notifyDispatchLimitChanged(id);
  await flush();
  assert.equal(env.tasks.get(id)!.status, "stopped");
  assert.equal(env.attempts.length, attempts);
});

test("two Loop+ task IDs in one workspace inherit global changes independently of task overrides", async () => {
  let global = 6;
  const env: ReturnType<typeof harness> = harness({ decisionSubtaskMax: id => env.tasks.get(id ?? "")?.dispatchLimit ?? global });
  const first = env.host.tryRun({ displayPrompt: "first" }, env.target, { schedulingMode: "event_driven" });
  const second = env.host.tryRun({ displayPrompt: "second" }, { ...env.target, tabId: "other-tab", sessionId: "other-session" }, { schedulingMode: "event_driven" });
  await flush();
  assert.notEqual(first.taskId, second.taskId);
  const one = first.taskId!, two = second.taskId!;
  assert.equal(env.tasks.get(one)!.workspaceKey, env.tasks.get(two)!.workspaceKey);
  assert.equal(env.tasks.get(one)!.dispatchLimit, undefined);
  assert.equal(env.tasks.get(two)!.dispatchLimit, undefined);
  env.tasks.get(one)!.dispatchLimit = 21;
  global = 9;
  env.host.notifyDispatchLimitChanged(one);
  env.host.notifyDispatchLimitChanged(two);
  const firstMain = env.mains.find(item => item.request.taskId === one)!;
  const secondMain = env.mains.find(item => item.request.taskId === two)!;
  assert.match(firstMain.request.modelPrompt, /Decision subtask limit: 21/);
  assert.match(secondMain.request.modelPrompt, /Decision subtask limit: 9/);
  firstMain.resolve(decisionJson({ status: "dispatch", subtasks: Array.from({ length: 21 }, (_, i) => subtask(`first-${i}`, [`first/${i}`])) }));
  secondMain.resolve(decisionJson({ status: "dispatch", subtasks: Array.from({ length: 9 }, (_, i) => subtask(`second-${i}`, [`second/${i}`])) }));
  await flush();
  assert.equal(snapshotOf(env.tasks.get(one)).running.length, 21);
  assert.equal(snapshotOf(env.tasks.get(two)).running.length, 9);
  assert.equal(env.tasks.get(two)!.dispatchLimit, undefined);
  env.host.stopParent(one);
  env.host.stopParent(two);
  await Promise.all([first.done, second.done]);
});

test("需求12 Loop+ durable: 五分钟匹配标签门禁与唯一待验收、补充及接收确认重试", async t => {
  let now = 1_000;
  let activeTabAttempt = "";
  let deliver = false;
  let wake = false;
  let ack = false;
  let wakes = 0;
  const inbox: ChatMessage[] = [];
  const env = durableWakeHarness({ now: () => now, isAttemptActive: () => false, deferAttemptAbort: true,
    hasRunningSubtaskTab: (_task, _subtask, attempt) => activeTabAttempt === attempt });
  const receiver = createLoopOrphanNoticeReceiver({
    eligible: task => task.sessionId === env.target.sessionId && task.status === "running",
    readMessages: () => inbox,
    persistMessages: (_task, messages) => { if (deliver) inbox.splice(0, inbox.length, ...messages); },
    wake: () => { if (!wake) return false; wakes++; return true; },
  });
  const controller = env.controller("owner", {
    deliverOrphanNotice: receiver,
    commitOrdinaryRun: (expected, patch) => {
      const current = env.tasks.get(expected.id);
      if (!current || current.updatedAt !== expected.updatedAt
        || (!ack && patch.loopOrphanNotices?.some(notice => notice.delivered))) return null;
      const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      env.tasks.set(expected.id, saved); return saved;
    },
  });
  t.after(controller.dispose);
  const run = controller.tryRun({ displayPrompt: "检查失联成员" }, env.target, { schedulingMode: "event_driven" });
  await flush();
  env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("lost", ["src/lost.ts"])] }));
  await flush();
  const taskId = run.taskId!;
  const attemptId = env.attempts[0].request.attemptId;
  env.tasks.get(taskId)!.subTasks[0].launchReservation = { state: "claimed", attemptId };
  now += 299_999;
  controller.checkWaitingTasks(); await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.length, 1);
  now++;
  activeTabAttempt = attemptId; // Current tab can be unselected and invisible.
  controller.checkWaitingTasks(); await flush();
  assert.equal(snapshotOf(env.tasks.get(taskId)).running.length, 1);
  activeTabAttempt = "old-attempt";
  t.mock.timers.enable({ apis: ["setInterval"] } as never);
  const stop = startLoopWaitWatchdog([controller.checkWaitingTasks], error => { throw error; });
  t.mock.timers.tick(300_000);
  await flush(); stop();
  const saved = env.tasks.get(taskId)!;
  const snapshot = snapshotOf(saved);
  assert.equal(saved.status, "running");
  assert.equal(snapshot.currentReview?.outcome, "unconfirmed", JSON.stringify({ task: saved, logs: env.logs.slice(-12) }));
  assert.equal(snapshot.completed, false);
  assert.equal(saved.subTasks[0].status, "blocked");
  assert.equal(snapshot.running.length, 0);
  assert.equal(snapshot.reviewQueue.length, 0);
  assert.equal(saved.loopOrphanNotices?.length, 1);
  assert.equal(saved.supplementalRequirements?.filter(text => text.includes("loop-orphan:")).length, 1);
  assert.equal(inbox.length, 0);
  assert.equal(env.mains.length, 2, "原主任务实际被唤醒");
  assert.match(env.mains[1].request.prompt, /结果未知/);
  assert.ok(env.mains[1].request.prompt.includes(`taskId: ${taskId}`));
  assert.ok(env.mains[1].request.prompt.includes(`attemptId: ${attemptId}`));
  const panel = projectLoopPlusPanel(saved);
  assert.ok(panel?.ok);
  assert.equal(panel.currentReview?.outcome, "unconfirmed", "复用既有待验收投影");
  deliver = true;
  controller.checkWaitingTasks(); await flush();
  assert.equal(inbox.length, 1);
  assert.equal(wakes, 0);
  wake = true;
  controller.checkWaitingTasks(); await flush();
  assert.equal(env.tasks.get(taskId)?.loopOrphanNotices?.[0].delivered, undefined);
  ack = true;
  controller.checkWaitingTasks(); await flush();
  const afterAck = wakes;
  controller.checkWaitingTasks(); await flush();
  assert.equal(wakes, afterAck);
  assert.equal(env.tasks.get(taskId)?.loopOrphanNotices?.[0].delivered, true);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].id, saved.loopOrphanNotices![0].key);
  assert.equal(env.tasks.get(taskId)?.supplementalRequirements?.filter(text => text.includes("loop-orphan:")).length, 1);
  assert.equal(snapshotOf(env.tasks.get(taskId)).seenAttempts.filter(item => item.attemptId === attemptId).length, 1);
  assert.equal(snapshotOf(env.tasks.get(taskId)).currentReview?.eventId, snapshot.currentReview?.eventId);
  controller.stopParent(taskId);
  env.attempts[0].resolve({ outcome: "stopped", detail: null });
  await run.done;
});

for (const gate of ["cli", "launch", "receipt", "user-stop", "paused", "parent-session", "foreign-owner", "snapshot-conflict", "write-conflict"] as const) {
  test(`需求12 Loop+ durable: ${gate} 不误结算未知 attempt`, async t => {
    let now = 1_000;
    let cli = false;
    let reject = false;
    const env = durableWakeHarness({ now: () => now, isAttemptActive: () => false, deferAttemptAbort: true,
      hasActiveSubtask: () => cli });
    const controller = env.controller("owner", {
      commitOrdinaryRun: (expected, patch) => {
        const current = env.tasks.get(expected.id);
        if (reject || !current || expected.updatedAt !== current.updatedAt) return null;
        const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
        env.tasks.set(expected.id, saved); return saved;
      },
      ...(gate === "foreign-owner" ? { durableWake: {
        acquire: () => true, release: () => undefined, openMainTabs: () => new Map(), isTabBusy: () => false,
        owns: () => false, commit: () => null,
      } } : {}),
    });
    t.after(controller.dispose);
    const run = controller.tryRun({ displayPrompt: "安全门禁" }, env.target, { schedulingMode: "event_driven" });
    await flush();
    env.mains[0].resolve(decisionJson({ status: "dispatch", subtasks: [subtask("lost", ["src/lost.ts"])] }));
    await flush();
    const task = env.tasks.get(run.taskId!)!;
    const attemptId = env.attempts[0].request.attemptId;
    task.subTasks[0].launchReservation = { state: "claimed", attemptId };
    if (gate === "cli") cli = true;
    if (gate === "launch") task.subTasks[0].launchReservation = { state: "waiting", attemptId };
    if (gate === "receipt") task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "lost", attemptId, detail: "真实完成回执" }];
    if (gate === "user-stop") task.userStopSource = "ai-panel";
    if (gate === "paused") task.status = "needs-review";
    if (gate === "parent-session") task.sessionId = "other-session";
    if (gate === "snapshot-conflict") (task.loopPlus as LoopPlusSchedulerSnapshot).seq++;
    if (gate === "write-conflict") reject = true;
    now += 300_000;
    controller.checkWaitingTasks(); await flush();
    const after = env.tasks.get(task.id)!;
    if (gate === "receipt") {
      assert.equal(snapshotOf(after).currentReview?.outcome, "completed", "完成回执须对账而非丢弃");
    } else {
      assert.equal(snapshotOf(after).running[0]?.attemptId, attemptId);
      assert.equal(after.subTasks[0].status, "running");
      assert.equal(snapshotOf(after).currentReview, null);
    }
    assert.equal(after.loopOrphanNotices?.length ?? 0, 0);
    reject = false;
    controller.stopParent(task.id);
    env.attempts[0].resolve({ outcome: "stopped", detail: null });
    await run.done;
  });
}
