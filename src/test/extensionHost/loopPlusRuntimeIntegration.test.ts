import { withLoopBlockerFixture } from "../loopBlockerFixture";
import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("fs");
import { spawnSync } from "node:child_process";
import os = require("os");
import path = require("path");
import vm = require("node:vm");
import ts = require("typescript");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { createLoopSubtaskExecutionRoot, resolveGrokLoopExecutionCwd } = require("../../loopSubtaskExecutionRoot") as typeof import("../../loopSubtaskExecutionRoot");
const { schedulingModeForInteractiveMode } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
const { createLoopPlusScheduler } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
const { buildLoopPlusFinishEventId } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
const {
  createLoopPlusRuntimeFixture,
  createLoopPlusExtensionStopHarness,
  seedMainParent,
  waitForLoopPlus,
} = require("./fixtures/loopPlusRuntimeFixture") as typeof import("./fixtures/loopPlusRuntimeFixture");
const {
  selectLoopPlusContinuationDetail,
  selectLoopPlusInvocationAssistant,
  selectLoopPlusInvocationRun,
} = require("../../extensionHost/loopPlusRuntimeAdapter") as typeof import("../../extensionHost/loopPlusRuntimeAdapter");
const { buildLoopGroupChatPanelState, createLoopGroupChatPanelCoordinator } = require("../../extensionHost/loopGroupChatPanelCoordinator") as typeof import("../../extensionHost/loopGroupChatPanelCoordinator");
const { buildLoopGroupChatPanelHtml } = require("../../webview/loopGroupChatPanel") as typeof import("../../webview/loopGroupChatPanel");

import { loopPlusAcceptanceChecksFixture, loopPlusReviewVerdictFixture, withLoopPlusAcceptReviews } from "../loopPlusAcceptFixture";
import { withLoopSubtaskSession } from "../../loopSubtaskSession";
import { loopSubtaskAutoCompactions } from "../../loopSubtaskAutoCompact";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION } from "../../loopPlusAcceptancePolicy";
import { buildSystemLoopPlusAcceptancePlanSnapshot } from "../../loopPlusAcceptancePlan";
import type { LoopPlusSchedulerSnapshot } from "../../loopPlusScheduler";
import type { PromptRunInput } from "../../promptRunTypes";
import { mergeLoopTaskRecordPatch, normalizeLoopTaskRecord, type LoopTaskRecord } from "../../loopTaskStore";
import { isLoopTaskPromptResumeCandidate } from "../../loopTaskMessagePolicy";
import { LOOP_MAIN_AI_FAILURE_LIMIT } from "../../loopMainFailure";
import { RUNTIME_CONFIG_LOCK_TIMEOUT, RUNTIME_CONFIG_LOCK_TIMEOUT_MESSAGE } from "../../loopMainFailure";
import { assertModeAvailable } from "../../modeAvailability";
import { loopClarificationScope } from "../../orchestratorClarification";
import * as logger from "../../logger";
import { createPerformanceTrace, type PerformanceEntry } from "../../performanceLog";
import { projectLoopPlusPanel } from "../../loopPlusPanelProjection";
import { createLoopSupplementAppender } from "../../extensionHost/loopSupplementAppend";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";

test("real Loop+ adapter initial round zero reaches the shared appender through its logical main slot", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  let running: Promise<boolean> | undefined;
  let taskId = "";
  try {
    fixture.queueMain(async () => { await fixture.holdMain(); });
    running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.mainCalls.length === 1, "initial real adapter main input");
    const input = fixture.mainCalls[0];
    taskId = input.loopTaskId!;
    const task = fixture.readTask(taskId)!;
    assert.equal(task.currentRound, 0, "do not repair the persisted fixture to match the runner");
    assert.equal(input.loopRound, 1);
    const received: string[] = [];
    // This is an adapter/appender contract fixture. Actual native readiness and
    // confirmation are covered separately by the real Extension Host smoke.
    const run: InteractiveTabRun = { runId: "adapter-main", tabId: fixture.target.tabId,
      cli: fixture.target.cli, sessionId: fixture.target.sessionId, startedAt: 1,
      prompt: input.displayPrompt, messageTarget: [], stopped: false,
      taskRole: input.taskRole, loopTaskId: input.loopTaskId, loopRound: input.loopRound,
      appendPromptReady: true, stop: () => assert.fail("append must not stop the initial invocation"),
      appendPrompt: async addition => { received.push(addition.displayPrompt); } };
    const append = createLoopSupplementAppender({ runs: new Map([[run.tabId, run]]),
      getTab: () => ({ id: run.tabId, cli: run.cli, sessionId: run.sessionId, loopTaskId: taskId,
        sessionIdByCli: {}, createdAt: 1 }), readTask: fixture.readTask, workspaceKey: () => task.workspaceKey });
    assert.equal(fixture.adapter.host().submitSupplementalRequirement(taskId, "初始补充"), "live");
    assert.equal(await fixture.adapter.host().appendSupplementToCurrentMain(taskId, "初始补充", append), true);
    assert.deepEqual(received, ["初始补充"]);
    assert.equal(fixture.mainCalls.length, 1);
    assert.deepEqual(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot().userMessageQueue,
      ["初始补充"], "native confirmation alone never consumes the queue");
  } finally {
    if (taskId) fixture.adapter.host().stopParent(taskId);
    await running;
    fixture.dispose();
  }
});

function createDeferred<T = void>(): { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function createMemoryTaskPersistence() {
  const records = new Map<string, LoopTaskRecord>();
  return {
    commitOrdinaryRun: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
      const current = records.get(expected.id);
      if (current?.status !== "running" || current.updatedAt !== expected.updatedAt) return null;
      const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      records.set(current.id, saved);
      return saved;
    },
    create: (task: LoopTaskRecord) => { records.set(task.id, task); return task; },
    read: (taskId: string) => records.get(taskId) ?? null,
    save: (task: LoopTaskRecord) => { records.set(task.id, task); },
    remove: (taskId: string) => { records.delete(taskId); },
  };
}

test("injected task persistence remains the single task source across remove failures and saves", () => {
  const records = new Map<string, LoopTaskRecord>();
  let refuseRemoval = false;
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: {
    create: (task) => { records.set(task.id, task); return task; },
    read: (taskId) => records.get(taskId) ?? null,
    save: (task) => { records.set(task.id, task); },
    remove: (taskId) => { if (refuseRemoval) return false; records.delete(taskId); return true; },
  } });
  try {
    const task = { id: "persisted", cli: "codex", workspaceKey: "workspace", taskStoreFile: fixture.storeFile,
      rootPrompt: "task", schedulingMode: "event_driven" as const, status: "stopped" as const, createdAt: Date.now(), updatedAt: Date.now(),
      maxRounds: 2, currentRound: 0, communicationDir: fixture.rootDir, mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
      subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [] } as LoopTaskRecord;
    fixture.saveTask(task);
    assert.equal(fixture.readTask(task.id)?.id, task.id);

    refuseRemoval = true;
    assert.throws(() => fixture.removeTask(task.id), /refused removal/);
    assert.equal(fixture.readTask(task.id)?.id, task.id, "a rejected durable delete must remain readable");
    assert.equal(records.get(task.id)?.id, task.id);

    refuseRemoval = false;
    fixture.removeTask(task.id);
    assert.equal(fixture.readTask(task.id), null);
    assert.equal(records.has(task.id), false, "successful delete must update the injected source");
    fixture.saveTask({ ...task, status: "running" });
    assert.equal(fixture.readTask(task.id)?.status, "running", "a later successful save restores visibility");
  } finally { fixture.dispose(); }

  const missed = createLoopPlusRuntimeFixture({ taskPersistence: {
    create: (task) => task, read: () => null, save: () => undefined, remove: () => undefined,
  } });
  try {
    const task = { id: "map-only", cli: "codex", workspaceKey: "workspace", taskStoreFile: missed.storeFile,
      rootPrompt: "task", schedulingMode: "event_driven" as const, status: "stopped" as const, createdAt: Date.now(), updatedAt: Date.now(),
      maxRounds: 2, currentRound: 0, communicationDir: missed.rootDir, mainCommunicationFile: path.join(missed.rootDir, "main.md"),
      subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [] } as LoopTaskRecord;
    missed.saveTask(task);
    assert.equal(missed.readTask(task.id), null, "an injected source miss must not fall back to the fixture Map");
  } finally { missed.dispose(); }
});


function longPrompt(id: string, file: string): string {
  return `Implement ${id} without editing the parent task record or scheduler snapshot. Write scope: ${file}. Report only the attempt result.`;
}

function decision(value: unknown): string {
  const candidate = withLoopPlusAcceptReviews(withLoopBlockerFixture(value));
  let enriched = candidate;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)
    && !Object.prototype.hasOwnProperty.call(candidate, "progressEstimate")) {
    const record = candidate as Record<string, unknown>;
    const progressPercent = typeof record.progressPercent === "number"
      ? Math.max(0, Math.min(999, Math.round(record.progressPercent * 10)))
      : 0;
    enriched = { ...candidate, progressEstimate: {
      delivered: progressPercent,
      implementation: progressPercent === 0 ? 1 : 1000 - progressPercent,
      verification: 0,
      rework: 0,
    } };
  }
  if (enriched && typeof enriched === "object" && !Array.isArray(enriched)
    && (enriched as { status?: unknown }).status === "accept"
    && !Object.prototype.hasOwnProperty.call(enriched, "progressPercent")) {
    return JSON.stringify({ ...enriched, progressPercent: 23 });
  }
  return JSON.stringify(enriched);
}

function subtask(id: string, file: string, conflictGroup?: string) {
  return {
    id,
    title: id,
    prompt: longPrompt(id, file),
    writeFiles: [file],
    progressWeightPercent: 10,
    taskType: "backend" as const,
    ...(conflictGroup ? { conflictGroup } : {}),
  };
}

function completedDecision(reviewEventId?: string | null): string {
  return decision({
    status: "completed",
    ...(reviewEventId ? { reviewEventId } : {}),
    answerConclusion: "finished",
    finalSummary: "everything passed",
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    requirementCoverage: [{ name: "scope", passed: true }],
  });
}

test("普通 Loop+ 新派发先保存 waiting，准入后只认领并启动一次", { timeout: 10000 }, async () => {
  const records = createMemoryTaskPersistence();
  const admission = createDeferred();
  const release = createDeferred();
  const claimed: string[] = [];
  const fixture = createLoopPlusRuntimeFixture({
    taskPersistence: records,
    acquireAttemptExecution: async () => {
      admission.resolve();
      await release.promise;
      return { release: () => undefined };
    },
    commitOrdinaryRun: (expected, patch) => {
      const before = expected.subTasks[0]?.launchReservation;
      const saved = records.commitOrdinaryRun(expected, patch);
      const after = saved?.subTasks[0]?.launchReservation;
      if (before?.state === "waiting" && after?.state === "claimed") claimed.push(after.attemptId);
      return saved;
    },
  });
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("plot", "src/plot.ts")] }) }));
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) }));
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await admission.promise;
    const taskId = fixture.createdTaskIds[0];
    const waiting = records.read(taskId)!;
    const attemptId = createLoopPlusScheduler({ snapshot: waiting.loopPlus }).snapshot().running[0].attemptId;
    assert.deepEqual(waiting.subTasks[0].launchReservation, { attemptId, state: "waiting" });
    fixture.adapter.host().checkWaitingTasks();
    assert.deepEqual(claimed, []);
    assert.equal(fixture.createdSubtaskTargets.length, 0);
    release.resolve();
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("plot"), "已放行的子任务");
    assert.deepEqual(records.read(taskId)?.subTasks[0].launchReservation, { attemptId, state: "claimed" });
    assert.deepEqual(claimed, [attemptId]);
    assert.deepEqual(fixture.attemptCalls.map(call => call.loopAttemptId), [attemptId]);
    fixture.finishParked("plot", { status: "end", content: "交付已完成" });
    await running;
    assert.equal(records.read(taskId)?.status, "completed");
  } finally { release.resolve(); fixture.dispose(); }
});

for (const state of ["waiting", "claimed", "legacy"] as const) {
  test(`宿主重建后五分钟巡检按 ${state} 记录恢复同一开放 attempt`, { timeout: 5000 }, async () => {
    const records = createMemoryTaskPersistence();
    const fixture = createLoopPlusRuntimeFixture({ taskPersistence: records, commitOrdinaryRun: records.commitOrdinaryRun });
    const taskId = `restart-${state}`;
    const host = fixture.adapter.host();
    try {
      seedMainParent(fixture, taskId);
      const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
      const attemptId = "lp1-plot";
      scheduler.dispatch([{ subtaskId: "plot", attemptId, writeFiles: ["src/plot.ts"] }]);
      records.save({ ...records.read(taskId)!, loopPlus: scheduler.snapshot(), subTasks: [{ id: "plot", title: "修复主图", status: "running",
        ...(state === "legacy" ? {} : { launchReservation: { attemptId, state } }) }] });
      host.tryRun(prompt(), fixture.target, { resumeTaskId: taskId });
      await new Promise(resolve => setImmediate(resolve));
      host.checkWaitingTasks(false);
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("plot"), `巡检恢复 ${state} attempt`);
      const task = records.read(taskId)!;
      assert.deepEqual(task.subTasks[0].launchReservation, { attemptId, state: "claimed" });
      assert.deepEqual(fixture.attemptCalls.map(call => call.loopAttemptId), [attemptId]);
      const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
      assert.deepEqual(snapshot.running.map(item => [item.subtaskId, item.attemptId]), [["plot", attemptId]]);
      assert.deepEqual(task.activeSubtaskIds, ["plot"]);
      assert.equal(snapshot.currentReview?.outcome, undefined, "an open attempt must not be represented as an unconfirmed review");
      const projection = projectLoopPlusPanel(task);
      assert.ok(projection?.ok && projection.running.length === 1);
    } finally {
      host.stopParent(taskId);
      if (fixture.parkedSubtaskIds().includes("plot")) fixture.finishParked("plot", { status: "stopped" });
      await new Promise(resolve => setImmediate(resolve));
      fixture.dispose();
    }
  });
}

test("父任务停止能结束来源会话等待，保留开放预约且不启动 CLI", { timeout: 3000 }, async () => {
  const statuses: string[] = [];
  const fixture = createLoopPlusRuntimeFixture({ onSubtaskPreparationFailed: (_tabId, status) => { statuses.push(status); } });
  let release!: () => void;
  let previous: Promise<void> | undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  try {
    fixture.queueMain(async (input, tabId) => {
      previous = withLoopSubtaskSession("codex", null, () => hold, {
        taskId: input.loopTaskId!, subtaskId: "waiting-child",
      });
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "dispatch", subtasks: [subtask("waiting-child", "src/a.ts")] }),
      });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.createdSubtaskTargets.length === 1, "attempt waiting for source lease");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    assert.equal(fixture.attemptCalls.length, 0);
    fixture.adapter.host().stopParent(taskId);
    await running;
    const snapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot();
    assert.equal(snapshot.parentStopped, true);
    assert.equal(snapshot.reviewQueue.length, 0);
    assert.equal(snapshot.running[0]?.subtaskId, "waiting-child");
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(fixture.attemptCalls.length, 0);
    assert.deepEqual(statuses, ["stopped"]);
    release();
    await previous;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.attemptCalls.length, 0);
  } finally {
    release();
    await previous;
    fixture.dispose();
  }
});

test("子任务尚无 CLI 且启动准备未返回时，停止后仍能继续主任务，迟到准备不会再启动", { timeout: 3000 }, async () => {
  let release!: () => void;
  let preparing = false;
  let preparationCount = 0;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const fixture = createLoopPlusRuntimeFixture({ beforeRun: async (input) => {
    if (input.taskRole === "subtask" && preparationCount++ === 0) { preparing = true; await hold; }
  } });
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "dispatch", subtasks: [subtask("unstarted", "src/a.ts")] }),
      });
    });
    const first = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => preparing, "invocation preparation");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    fixture.adapter.host().stopParent(taskId);
    await first;
    const interrupted = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    const originalId = interrupted.running[0]?.attemptId;
    assert.ok(originalId);
    assert.deepEqual(interrupted.reviewQueue, []);
    fixture.queueMain(async (input, tabId) => {
      assert.match(input.displayPrompt, /Prompt kind: review/);
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "accept", reviewEventId: currentEventId(input.displayPrompt), subtasks: [],
          reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: "passed" }] }),
      });
    });
    fixture.setAttemptAction((input, tabId) => fixture.publish(input, tabId, { status: "end", content: "返工已完成" }));
    for (const boundedReview of [false, true]) {
      fixture.queueMain(async (input, tabId) => {
        assert.equal(input.modelPrompt.includes("Bounded blocked review"), boundedReview);
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "blocked", finalSummary: "未启动的交付仍需主任务后续处理" }) });
      });
    }
    await fixture.adapter.runEventDriven(prompt("继续"), { resumeTaskId: taskId, resumeRequested: true }, fixture.target);
    assert.equal(fixture.readTask(taskId)?.status, "needs-review");
    assert.equal(fixture.hostMessages.includes("loop-plus-resume-blocked"), false);
    assert.equal(fixture.attemptCalls.length, 1);
    const snapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    assert.equal(fixture.attemptCalls[0]?.loopAttemptId, originalId);
    assert.equal(snapshot.seenAttempts.length, 1);
    assert.equal(snapshot.seenAttempts[0]?.outcome, "completed");
    release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.attemptCalls.length, 1);
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    release();
    await new Promise((resolve) => setImmediate(resolve));
    fixture.dispose();
  }
});

test("等待后台压缩的 attempt 可取消，原压缩与后续会话保护继续有效", { timeout: 3000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({ configId: "profile" });
  const taskId = "cancel-compaction-parent";
  const sessionId = "cancel-compaction-session";
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  try {
    fixture.saveTask({
      id: taskId, cli: "codex", rootPrompt: "继续", status: "running", createdAt: Date.now(), updatedAt: Date.now(),
      workspaceKey: "workspace", taskStoreFile: fixture.storeFile, sessionId: fixture.target.sessionId,
      communicationDir: fixture.rootDir, mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
      completionRoundSummaries: [], completionRequirementCoverage: [],
      maxRounds: 20, currentRound: 1, rounds: [], activeSubtaskId: null,
      subTasks: [{ id: "source", title: "来源", status: "completed", executionSession: { cli: "codex", configId: "profile", sessionId } }],
    });
    loopSubtaskAutoCompactions.defer({
      ...prompt(), taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: "source",
    }, { cli: "codex", tabId: "source-tab", sessionId }, () => hold);
    loopSubtaskAutoCompactions.notify(taskId, "source", true);
    assert.equal(fixture.readTask(taskId)?.subTasks[0]?.executionSession?.sessionId, sessionId);
    const attempt = fixture.adapter.startAttempt({
      taskId, subtaskId: "follow-up", continueFromSubtaskId: "source", attemptId: "follow-up-1", title: "续接",
      prompt: longPrompt("follow-up", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"], round: 1, targetCli: "codex",
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.attemptCalls.length, 0);
    attempt.abort();
    assert.equal((await attempt.promise).outcome, "stopped");
    assert.equal(loopSubtaskAutoCompactions.has("codex", sessionId), true);
    assert.equal(fixture.attemptCalls.length, 0);
    release();
    await loopSubtaskAutoCompactions.wait("codex", sessionId);
    assert.equal(fixture.attemptCalls.length, 0);
  } finally {
    release();
    loopSubtaskAutoCompactions.notify(taskId, "source", false);
    await loopSubtaskAutoCompactions.wait("codex", sessionId);
    fixture.dispose();
  }
});

test("冷启动后子任务完成重建编排并经真实适配器验收至父任务完成", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  const taskId = "cold-manual-completion";
  try {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
    scheduler.dispatch([{ subtaskId: "A", attemptId: "A-1", writeFiles: ["src/a.ts"] }]);
    const communicationFile = path.join(fixture.rootDir, "a-report.md");
    fs.writeFileSync(communicationFile, "子任务恢复后完成，验证证据已记录。\n");
    fixture.saveTask({
      id: taskId, cli: "codex", workspaceKey: "workspace", taskStoreFile: fixture.storeFile,
      rootPrompt: "实现并验收功能", schedulingMode: "event_driven", loopPlus: scheduler.snapshot(),
      status: "stopped", runtimeInterrupted: true, createdAt: Date.now(), updatedAt: Date.now(),
      maxRounds: 20, currentRound: 1, sessionId: fixture.target.sessionId,
      communicationDir: fixture.rootDir, mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
      activeSubtaskId: "A", activeSubtaskIds: ["A"],
      subTasks: [{ id: "A", title: "功能实现", status: "blocked", communicationFile }],
      rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
      modelRouting: { main: { model: "original-main" }, subtask: { model: "original-sub" } },
      originProfile: { configId: "original-config", mainThinkingMode: "high" },
    });
    fixture.queueMain((input, tabId) => {
      assert.equal(input.loopTaskId, taskId);
      assert.equal(input.loopMainModel, "original-main");
      assert.equal(input.loopMainThinkingMode, "high");
      assert.match(input.displayPrompt, /恢复后实现完成/);
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    const host = fixture.adapter.host();
    assert.equal(host.hasController(taskId), false);
    assert.equal(host.notifySubtaskContinuation(taskId, "A", "completed", "旧 attempt 的迟到续接", {
      target: fixture.target, input: { displayPrompt: "实现并验收功能" },
    }, undefined, "A-previous"), false);
    assert.equal(fixture.readTask(taskId)?.status, "stopped");
    assert.equal(fixture.mainCalls.length, 0);
    assert.equal(host.notifySubtaskContinuation(taskId, "A", "completed", "恢复后实现完成", {
      target: fixture.target, input: { displayPrompt: "实现并验收功能" },
    }, undefined, "A-1"), true);
    await waitForLoopPlus(() => fixture.readTask(taskId)?.status === "completed", "恢复后的父任务完成验收");
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(fixture.attemptCalls.length, 0);
    assert.equal(fixture.readTask(taskId)?.subTasks[0].status, "completed");
    assert.match(fs.readFileSync(communicationFile, "utf8"), /attempt: A-1[\s\S]*恢复后实现完成/);
    assert.equal(fixture.completionMessages.length, 1);
    assert.equal(host.hasController(taskId), false);
    assert.deepEqual(host.collectRunningTaskIds(), []);
  } finally {
    fixture.dispose();
  }
});


async function verifyColdInterruptedReview(storedStatus: "running" | "stopped" | "error"): Promise<void> {
  const taskId = "cold-interrupted-acceptance";
  const publications: Array<{ registered: boolean; owned: boolean; active: LoopTaskRecord["activeSubtaskIds"] }> = [];
  const fixture = createLoopPlusRuntimeFixture({
    taskPersistenceFactory: (rootDir) => {
      const file = path.join(rootDir, "recovery-tasks.json");
      const save = (task: LoopTaskRecord): void => fs.writeFileSync(file, JSON.stringify(task));
      return {
        create: (task) => { save(task); return task; },
        read: (id) => {
          if (!fs.existsSync(file)) return null;
          const task = JSON.parse(fs.readFileSync(file, "utf8")) as LoopTaskRecord;
          return task.id === id ? task : null;
        },
        save,
        remove: () => fs.rmSync(file, { force: true }),
      };
    },
    onTaskSurfaceRefresh: (id) => {
      const task = fixture.readTask(id);
      if (task?.status === "running") {
        publications.push({ registered: fixture.adapter.host().hasController(id), owned: fixture.adapter.host().collectRunningTaskIds().includes(id), active: task.activeSubtaskIds });
      }
    },
  });
  try {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
    scheduler.dispatch(["A", "B"].map(id => ({ subtaskId: id, attemptId: `${id}-1`, writeFiles: [`${id}.ts`] })));
    for (const id of ["A", "B"]) scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: "completed", detail: `${id} 的已提交交付` });
    seedMainParent(fixture, taskId);
    const files = ["A", "B"].map(id => path.join(fixture.rootDir, `${id}-original.md`));
    files.forEach(file => fs.writeFileSync(file, "原始完整交付及验收证据\n"));
    fixture.saveTask({ ...fixture.readTask(taskId)!, loopPlus: scheduler.snapshot(),
      status: storedStatus, runtimeInterrupted: storedStatus === "stopped", activeSubtaskIds: ["A", "B"], activeSubtaskId: "A",
      subTasks: ["A", "B"].map((id, index) => ({ id, title: id, status: index ? "completed" : "blocked",
        communicationFile: files[index], summary: `${id} 已完成，等待验收` })) });
    fixture.queueMain(async (input, tabId) => {
      const task = fixture.readTask(taskId)!;
      const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
      assert.deepEqual(snapshot.running, []);
      assert.deepEqual(task.activeSubtaskIds, []);
      assert.deepEqual(snapshot.userMessageQueue, ["继续验收"]);
      assert.deepEqual(task.supplementalRequirements, ["继续验收"]);
      const events = [snapshot.currentReview!, ...snapshot.reviewQueue];
      assert.deepEqual(events.map(event => [event.subtaskId, event.outcome]), [["A", "completed"], ["B", "completed"]]);
      assert.match(input.displayPrompt, /Prompt kind: review/);
      assert.match(input.displayPrompt, /For each frozen event, use its subtask and attempt to locate its communicationFile/);
      for (const event of events) assert.ok(input.displayPrompt.includes(event.eventId));
      files.forEach(file => assert.equal(fs.readFileSync(file, "utf8"), "原始完整交付及验收证据\n"));
      const projection = projectLoopPlusPanel(task, events.map(event => event.eventId));
      assert.ok(projection?.ok);
      assert.equal(projection.runningCount, 0);
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "accept",
        reviewEventIds: events.map(event => event.eventId), answerConclusion: "原交付验收通过", finalSummary: "完整验收通过",
        acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() }, requirementCoverage: [{ name: "scope", passed: true }] }) });
    });
    fixture.queueMain((input, tabId) => {
      assert.match(input.displayPrompt, /^Prompt kind: closeout$/m);
      fixture.publish(input, tabId, { status: "end", content: completedDecision() });
    });
    await fixture.adapter.runEventDriven(prompt("继续验收"), { resumeTaskId: taskId, resumeRequested: true, resumeUserMessage: "继续验收" }, fixture.target);
    const completed = fixture.readTask(taskId)!;
    assert.equal(completed.status, "completed");
    assert.ok(publications.length > 0);
    for (const publication of publications) assert.deepEqual(publication, { registered: true, owned: true, active: [] });
    assert.ok(completed.subTasks.every(task => task.status === "completed"));
    assert.deepEqual(completed.subTasks.map(task => task.communicationFile), files);
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.attemptCalls.length, 0);
    assert.equal(fixture.adapter.host().hasController(taskId), false);
    assert.deepEqual(fixture.adapter.host().collectRunningTaskIds(), []);
  } finally {
    fixture.dispose();
  }
}

for (const storedStatus of ["running", "stopped", "error"] as const) {
  test(`磁盘中的中断和虚假运行任务从 ${storedStatus} 继续后保留报告，经主任务验收完成`, { timeout: 5000 }, () => verifyColdInterruptedReview(storedStatus));
}

test("冷启动激活从磁盘恢复开放 attempt 一次，交付后才进入对应验收", { timeout: 5000 }, async () => {
  let fixture!: ReturnType<typeof createLoopPlusRuntimeFixture>;
  let lease: string | undefined;
  const fixtureOptions = {
    taskPersistenceFactory: (rootDir: string) => {
      const file = path.join(rootDir, "cold-open-task.json");
      const save = (task: LoopTaskRecord): void => fs.writeFileSync(file, JSON.stringify(task));
      return {
        create: (task: LoopTaskRecord) => { save(task); return task; },
        read: (id: string) => {
          if (!fs.existsSync(file)) return null;
          const task = JSON.parse(fs.readFileSync(file, "utf8")) as LoopTaskRecord;
          return task.id === id ? task : null;
        },
        save,
        remove: () => fs.rmSync(file, { force: true }),
      };
    },
    durableWake: {
      openMainTabs: () => new Map([["cold-open", fixture.target]]),
      isTabBusy: () => false,
      acquire: (id: string) => { lease ??= id; return lease === id; },
      release: (id: string) => { if (lease === id) lease = undefined; },
      commit: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
        const current = fixture.readTask(expected.id);
        if (!current || current.updatedAt !== expected.updatedAt || current.status !== expected.status || current.userStopSource) return null;
        const next = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
        fixture.saveTask(next);
        return next;
      },
    },
    commitOrdinaryRun: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
      const current = fixture.readTask(expected.id);
      if (!current || current.updatedAt !== expected.updatedAt || current.status !== expected.status || current.userStopSource) return null;
      const next = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      fixture.saveTask(next);
      return next;
    },
  };
  fixture = createLoopPlusRuntimeFixture(fixtureOptions);
  const taskId = "cold-open";
  const attemptId = "lp1-cold-open-1";
  const communicationFile = path.join(fixture.rootDir, "original-subtask-report.md");
  fs.writeFileSync(communicationFile, "原始任务沟通和返修证据\n");
  try {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    scheduler.dispatch([{ subtaskId: "ordinary", attemptId, writeFiles: ["src/original.ts"] }]);
    seedMainParent(fixture, taskId);
    fixture.saveTask({ ...fixture.readTask(taskId)!, loopPlus: scheduler.snapshot(), status: "stopped", runtimeInterrupted: true,
      loopPlusInterruptedAt: Date.now(), activeSubtaskId: "ordinary", activeSubtaskIds: ["ordinary"],
      subTasks: [{ id: "ordinary", title: "普通执行", status: "running", communicationFile,
        prompt: longPrompt("普通执行", "src/original.ts"), launchReservation: { attemptId, state: "claimed" } }] });
    fixture.queueMain((input, tabId) => {
      assert.match(input.displayPrompt, /^Prompt kind: review$/m);
      const reviewEventId = currentEventId(input.displayPrompt);
      assert.equal(reviewEventId, buildLoopPlusFinishEventId("ordinary", attemptId));
      const reviewState = projectLoopPlusPanel(fixture.readTask(taskId)!);
      assert.ok(reviewState?.ok && reviewState.visibleReviewCount === 1 && reviewState.running.length === 0);
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "accept", reviewEventId,
        answerConclusion: "交付通过", finalSummary: "按原子任务验收", acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
        requirementCoverage: [{ name: "scope", passed: true }] }) });
    });
    fixture.queueMain((input, tabId) => {
      assert.match(input.displayPrompt, /^Prompt kind: closeout$/m);
      fixture.publish(input, tabId, { status: "end", content: completedDecision() });
    });
    fixture.adapter.host().checkDurableMainTasks("activation");
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("ordinary"), "激活恢复原 attempt");
    assert.equal(fixture.attemptCalls.length, 1);
    assert.equal(fixture.attemptCalls[0].loopAttemptId, attemptId);
    assert.equal(fixture.attemptCalls[0].loopSubtaskId, "ordinary");
    assert.match(fixture.attemptCalls[0].displayPrompt, /src\/original\.ts/);
    assert.equal(fs.readFileSync(communicationFile, "utf8"), "原始任务沟通和返修证据\n");
    assert.equal(fixture.mainCalls.length, 0, "启动时没有伪验收");
    const running = fixture.readTask(taskId)!;
    assert.equal(running.status, "running");
    assert.deepEqual(running.activeSubtaskIds, ["ordinary"]);
    const runningProjection = projectLoopPlusPanel(running);
    assert.ok(runningProjection?.ok && runningProjection.running.some(item => item.subtaskId === "ordinary"));
    fixture.adapter.host().checkDurableMainTasks("activation");
    assert.equal(fixture.attemptCalls.length, 1, "重复激活不重复启动");
    fixture.finishParked("ordinary", { status: "end", content: "原 attempt 已交付" });
    await waitForLoopPlus(() => fixture.readTask(taskId)?.status === "completed", "按验收结果完成主任务");
    assert.equal(fixture.readTask(taskId)?.loopPlus && createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot().seenAttempts[0]?.acceptance, "passed");
    assert.equal(currentEventId(fixture.mainCalls[0].displayPrompt), buildLoopPlusFinishEventId("ordinary", attemptId));
    assert.equal(fixture.mainCalls.length, 2);
  } finally {
    fixture.adapter.host().stopParent(taskId);
    fixture.dispose();
  }
});

// All entry points receive independent disk copies of this scheduler-produced history.
function coldDualMemberSnapshot(): LoopPlusSchedulerSnapshot {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  for (const round of [0, 1]) {
    const attemptId = `repair-${round}`;
    assert.equal(scheduler.dispatch([{ subtaskId: "repair", attemptId, writeFiles: ["src/repair.ts"] }]).rejected.length, 0);
    const result = scheduler.finish({ subtaskId: "repair", attemptId, outcome: "completed", detail: `第 ${round + 1} 次交付` });
    assert.equal(result.applied, true);
    const eventId = scheduler.snapshot().currentReview!.eventId;
    assert.equal(scheduler.submitReviewBatch([eventId], [{
      ...loopPlusReviewVerdictFixture(eventId, "failed", `第 ${round + 1} 次正式验收：恢复后仍丢失原上下文`),
      repairGuidance: `第 ${round + 1} 次修复依据：保留原会话并核对持久化身份`,
      reviewReport: `个人审查第 ${round + 1} 轮：修复 src/repair.ts 的上下文恢复，复验原 ID 只执行一次。`,
    }]).ok, true);
  }
  assert.deepEqual(scheduler.dispatch([
    { subtaskId: "ordinary", attemptId: "ordinary-original", requiresAcceptance: false, writeFiles: ["src/ordinary.ts"] },
    { subtaskId: "repair", attemptId: "repair-original", requiresAcceptance: true, writeFiles: ["src/repair.ts"] },
  ]).rejected, []);
  return scheduler.snapshot();
}

const coldDualSourceSnapshot = JSON.stringify(coldDualMemberSnapshot());

for (const { entry, productionMerge, failResetWrite } of [
  { entry: "激活", productionMerge: false, failResetWrite: false }, { entry: "五分钟巡检", productionMerge: false, failResetWrite: false },
  { entry: "显式继续", productionMerge: false, failResetWrite: false }, { entry: "激活", productionMerge: true, failResetWrite: false },
  { entry: "五分钟巡检", productionMerge: true, failResetWrite: false }, { entry: "显式继续", productionMerge: true, failResetWrite: false },
  { entry: "激活", productionMerge: true, failResetWrite: true },
  { entry: "关窗后的停止记录", productionMerge: true, failResetWrite: false },
  { entry: "群聊中止后重开", productionMerge: true, failResetWrite: false },
  { entry: "旧版中断验收记录", productionMerge: true, failResetWrite: false },
] as const) {
  test(`同父开放成员冷恢复：${entry}${productionMerge ? "（生产合并）" : ""}${failResetWrite ? "写盘失败回滚后重试" : ""}沿两个原 ID 执行，分别确认普通报告和第二轮返修`, { timeout: 10000 }, async t => {
    const { startLoopWaitWatchdog, LOOP_WAIT_WATCHDOG_INTERVAL_MS } = await import("../../loopWaitWatchdog");
    if (entry === "五分钟巡检") t.mock.timers.enable({ apis: ["setInterval"] } as never);
    const taskId = "cold-dual-members";
    let fixture!: ReturnType<typeof createLoopPlusRuntimeFixture>;
    let owner: string | undefined;
    let stopWatchdog = () => undefined as void;
    const invocations: Promise<boolean>[] = [];
    const claims: string[] = [];
    const reports: string[] = [];
    const reviews: string[] = [];
    const reservationWrites: Array<{ proposed: unknown; saved: unknown }> = [];
    let scans = 0;
    let reads = 0;
    let writes = 0;
    let failedResetWrites = 0;
    const counts = () => ({ scans, reads, writes, claims: claims.length, runners: fixture.attemptCalls.length });
    const commit = (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
      const current = fixture.readTask(expected.id);
      if (!current || current.updatedAt !== expected.updatedAt || current.status !== expected.status || current.userStopSource) return null;
      const next = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      fixture.saveTask(next);
      const saved = fixture.readTask(expected.id)!;
      for (const row of saved.subTasks) {
        if (row.launchReservation?.state === "claimed"
          && current.subTasks.find(previous => previous.id === row.id)?.launchReservation?.state === "waiting") {
          claims.push(row.launchReservation.attemptId);
        }
      }
      return saved;
    };
    fixture = createLoopPlusRuntimeFixture({
      maxConcurrency: 2,
      taskPersistenceFactory: rootDir => {
        const file = path.join(rootDir, "cold-dual.json");
        const save = (task: LoopTaskRecord) => {
          const previous = productionMerge && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as LoopTaskRecord : null;
          const saved = previous ? mergeLoopTaskRecordPatch(previous, task) : task;
          if (failResetWrite && !failedResetWrites && previous
            && previous.subTasks.some(row => row.launchReservation?.state === "claimed")
            && saved.subTasks.every(row => row.launchReservation?.state === "waiting")) {
            failedResetWrites += 1;
            throw new Error("fixture: cold recovery reservation write failed before commit");
          }
          if (productionMerge) reservationWrites.push({
            proposed: task.subTasks.map(row => ({ subtaskId: row.id, ...row.launchReservation })),
            saved: saved.subTasks.map(row => ({ subtaskId: row.id, ...row.launchReservation })),
          });
          writes += 1;
          fs.writeFileSync(file, JSON.stringify(saved));
        };
        return {
          create: task => { save(task); return task; },
          read: id => {
            reads += 1;
            if (!fs.existsSync(file)) return null;
            const task = JSON.parse(fs.readFileSync(file, "utf8")) as LoopTaskRecord;
            return task.id === id ? task : null;
          },
          save,
          remove: () => fs.rmSync(file, { force: true }),
        };
      },
      commitOrdinaryRun: commit,
      durableWake: {
        openMainTabs: () => { scans += 1; return new Map([[taskId, fixture.target]]); },
        isTabBusy: () => false,
        acquire: id => { owner ??= id; return owner === id; },
        release: id => { if (owner === id) owner = undefined; },
        commit,
      },
    });
    const host = fixture.adapter.host();
    const diskTask = () => JSON.parse(fs.readFileSync(path.join(fixture.rootDir, "cold-dual.json"), "utf8")) as LoopTaskRecord;
    const snapshot = () => createLoopPlusScheduler({ snapshot: diskTask().loopPlus }).snapshot();
    const ordinaryEventId = buildLoopPlusFinishEventId("ordinary", "ordinary-original");
    const repairEventId = buildLoopPlusFinishEventId("repair", "repair-original");
    const repairSource = { subtaskId: "repair", attemptId: "repair-1", finishEventId: buildLoopPlusFinishEventId("repair", "repair-1") };
    const trigger = () => {
      if (entry === "激活") host.checkDurableMainTasks("activation");
      else if (entry === "五分钟巡检") t.mock.timers.tick(LOOP_WAIT_WATCHDOG_INTERVAL_MS);
      else invocations.push(fixture.adapter.runEventDriven(prompt("继续原任务"), { resumeTaskId: taskId, resumeRequested: true }, fixture.target));
    };
    try {
      seedMainParent(fixture, taskId);
      const manuallyStopped = entry === "群聊中止后重开" || entry === "旧版中断验收记录";
      const previous = createLoopPlusScheduler({ snapshot: JSON.parse(coldDualSourceSnapshot) });
      if (manuallyStopped) previous.stopParent();
      if (entry === "旧版中断验收记录") {
        previous.finish({ subtaskId: "ordinary", attemptId: "ordinary-original", outcome: "stopped", detail: "lost-process" });
        previous.finish({ subtaskId: "repair", attemptId: "repair-original", outcome: "stopped", detail: "lost-process" });
      }
      const communicationFiles = ["ordinary", "repair"].map(id => path.join(fixture.rootDir, `${id}-original.md`));
      communicationFiles.forEach((file, index) => fs.writeFileSync(file, `原始沟通 ${index}，保留已确认上下文\n`));
      fixture.saveTask({ ...diskTask(), loopPlus: previous.snapshot(), status: "stopped", runtimeInterrupted: !manuallyStopped,
        ...(manuallyStopped ? { userStopSource: "group-chat" as const } : {}),
        loopPlusInterruptedAt: Date.now(), currentRound: 3, activeSubtaskIds: ["ordinary", "repair"], activeSubtaskId: "ordinary",
        subTasks: ["ordinary", "repair"].map((id, index) => ({ id, title: id, status: manuallyStopped ? "blocked" : "running",
          prompt: longPrompt(id, `src/${id}.ts`), writeFiles: [`src/${id}.ts`], taskType: "backend",
          requiresAcceptance: index !== 0,
          communicationFile: communicationFiles[index], summary: `${id} 原有执行摘要`,
          executionSession: { cli: "codex", configId: null, sessionId: `${id}-original-context` },
          ...(id === "repair" ? { repairSource } : {}),
          launchReservation: { attemptId: index ? "repair-original" : "ordinary-original", state: "claimed" },
        })) });
      if (entry === "关窗后的停止记录") {
        for (const id of ["ordinary", "repair"]) fixture.seedHistory({
          ...prompt("退出时停止"), taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: id, loopAttemptId: `${id}-original`,
        }, `${id}-closing-tab`, { status: "stopped", content: "", sessionId: `${id}-original-context` });
      }
      if (manuallyStopped) {
        host.checkDurableMainTasks("activation");
        host.checkDurableMainTasks();
        assert.equal(fixture.attemptCalls.length, 0);
        assert.deepEqual(snapshot(), previous.snapshot());
      }
      const originalHistory = (JSON.parse(coldDualSourceSnapshot) as LoopPlusSchedulerSnapshot).seenAttempts;
      fixture.queueMain((input, tabId) => {
        assert.deepEqual(snapshot().reportQueue?.map(item => item.eventId), [ordinaryEventId]);
        assert.equal(snapshot().currentReview, null);
        assert.ok(input.modelPrompt.includes(ordinaryEventId));
        reports.push(ordinaryEventId);
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "wait", reportEventIds: [ordinaryEventId] }) });
      });
      fixture.queueMain((input, tabId) => {
        assert.equal(currentEventId(input.displayPrompt), repairEventId);
        assert.deepEqual(snapshot().reportQueue ?? [], []);
        reviews.push(repairEventId);
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "accept", reviewEventId: repairEventId }) });
      });
      fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: completedDecision() }));
      if (entry === "五分钟巡检") {
        stopWatchdog = startLoopWaitWatchdog([host.checkDurableMainTasks], error => { throw error; });
        t.mock.timers.tick(LOOP_WAIT_WATCHDOG_INTERVAL_MS - 1);
        assert.deepEqual(fixture.attemptCalls, []);
        t.mock.timers.tick(1);
      } else {
        const beforeWake = diskTask();
        trigger();
        if (failResetWrite) {
          assert.equal(failedResetWrites, 1);
          assert.deepEqual(diskTask(), beforeWake, "恢复写盘失败原子保留原快照及 claimed 预约");
          assert.deepEqual(fixture.attemptCalls, []);
          assert.deepEqual(claims, []);
          assert.equal(fixture.mainCalls.length, 0, "失败发布不产生启动或伪验收");
          trigger();
        }
      }
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 2, `${entry} 两个原执行器等待交付`);
      const assertRunning = () => {
        assert.deepEqual(fixture.attemptCalls.map(input => input.loopAttemptId).sort(), ["ordinary-original", "repair-original"]);
        assert.deepEqual(claims.slice().sort(), ["ordinary-original", "repair-original"]);
        const task = diskTask();
        assert.equal(task.status, "running");
        assert.deepEqual(task.activeSubtaskIds?.slice().sort(), ["ordinary", "repair"]);
        assert.deepEqual(task.subTasks.map(row => row.communicationFile), communicationFiles);
        assert.deepEqual(snapshot().seenAttempts, originalHistory);
        assert.equal(snapshot().currentReview, null);
        assert.deepEqual(snapshot().reviewQueue, []);
        assert.deepEqual(snapshot().reportQueue ?? [], []);
        assert.equal(fixture.mainCalls.length, 0, "实际交付前不生成主任务伪验收或报告");
        const panel = projectLoopPlusPanel(task);
        assert.ok(panel?.ok);
        assert.equal(panel.visibleReviewCount, 0);
        assert.deepEqual(panel.running.map(row => [row.subtaskId, Boolean(row.repairing)]).sort(), [["ordinary", false], ["repair", true]]);
        assert.equal(panel.repairRoundsBySubtask?.repair, 2);
        assert.deepEqual(task.subTasks.find(row => row.id === "repair")?.repairSource, repairSource);
        for (const [index, id] of ["ordinary", "repair"].entries()) {
          const target = fixture.createdSubtaskTargets.find(row => row.loopSubtaskId === id)!;
          assert.equal(target.sessionId, `${id}-original-context`);
          assert.equal(target.reuseExistingTab, true);
          assert.equal(task.subTasks[index].launchReservation?.state, "claimed");
          assert.equal(fs.readFileSync(communicationFiles[index], "utf8"), `原始沟通 ${index}，保留已确认上下文\n`);
          assert.ok(fixture.peekParked(id)!.input.modelPrompt.includes(communicationFiles[index]));
        }
        assert.match(fixture.peekParked("repair")!.input.modelPrompt, /个人审查第 2 轮：修复 src\/repair\.ts/);
      };
      assertRunning();
      const beforeRepeat = counts();
      const activePanel = projectLoopPlusPanel(diskTask());
      const resetWrite = reservationWrites.find(write =>
        (write.proposed as Array<{ state?: string }>).length === 2
        && (write.proposed as Array<{ state?: string }>).every(row => row.state === "waiting"));
      if (productionMerge) {
        assert.ok(resetWrite, "冷恢复提出两个 waiting 预约");
        assert.deepEqual(resetWrite.saved, resetWrite.proposed, "生产合并实际保存条件重置，不保留旧 claimed");
      }
      trigger();
      await new Promise(resolve => setImmediate(resolve));
      const afterRepeat = counts();
      assertRunning();
      fixture.finishParked("ordinary", { status: "end", content: "普通成员已按原上下文交付" });
      await waitForLoopPlus(() => snapshot().seenAttempts.find(row => row.attemptId === "ordinary-original")?.disposition === "reported", "原普通报告仅确认一次");
      assert.deepEqual(reports, [ordinaryEventId]);
      assert.deepEqual(reviews, []);
      assert.deepEqual(snapshot().running.map(row => row.attemptId), ["repair-original"]);
      fixture.finishParked("repair", { status: "end", content: "第二轮返修已完成并复验" });
      await waitForLoopPlus(() => diskTask().status === "completed", "返修正式验收后完成父任务");
      await Promise.all(invocations);
      const finished = snapshot();
      assert.deepEqual(reports, [ordinaryEventId]);
      assert.deepEqual(reviews, [repairEventId]);
      assert.equal(finished.seenAttempts.filter(row => row.attemptId === "ordinary-original" && row.disposition === "reported" && !row.acceptance).length, 1);
      assert.equal(finished.seenAttempts.filter(row => row.attemptId === "repair-original" && row.disposition === "reviewed" && row.acceptance === "passed").length, 1);
      assert.deepEqual(finished.running, []);
      assert.deepEqual(finished.reportQueue ?? [], []);
      assert.equal(finished.currentReview, null);
      assert.deepEqual(finished.reviewQueue, []);
      assert.equal(fixture.attemptCalls.length, 2);
      assert.equal(fixture.mainCalls.length, 3);
      assert.equal(fixture.completionSubscriptionCount(), 0);
      assert.equal(fixture.rootsDisposed.length, 2);
      assert.deepEqual(diskTask().subTasks.find(row => row.id === "repair")?.repairSource, repairSource);
      t.diagnostic(JSON.stringify({ entry, productionMerge, failedResetWrites, taskId, resetWrite, activePanel, repeatedEntry: { before: beforeRepeat, after: afterRepeat }, runners: fixture.attemptCalls.map(input => ({
        subtaskId: input.loopSubtaskId, attemptId: input.loopAttemptId,
        sessionId: fixture.createdSubtaskTargets.find(target => target.loopSubtaskId === input.loopSubtaskId)?.sessionId,
        calls: fixture.attemptCalls.filter(other => other.loopAttemptId === input.loopAttemptId).length,
      })), claims, repairSource, reports, reviews, mainCalls: fixture.mainCalls.length }));
    } catch (error) {
      const failureDir = path.join(os.tmpdir(), "cold-dual-adapter-failures");
      fs.mkdirSync(failureDir, { recursive: true });
      const failureFile = path.join(failureDir, `${entry}${productionMerge ? "-production-merge" : ""}-${process.pid}.json`);
      const failedTask = fixture.readTask(taskId)!;
      fs.writeFileSync(failureFile, JSON.stringify({ error: String(error), task: failedTask, panel: projectLoopPlusPanel(failedTask),
        reservationWrites, counts: counts(), claims, reports, reviews, attempts: fixture.attemptCalls, mains: fixture.mainCalls, logs: fixture.logs }, null, 2));
      t.diagnostic(`Cold recovery failure context: ${failureFile}`);
      throw error;
    } finally {
      stopWatchdog();
      host.stopParent(taskId);
      for (const id of fixture.parkedSubtaskIds()) fixture.releaseParked(id);
      fixture.releaseHeldMain();
      await Promise.allSettled(invocations);
      host.dispose();
      await new Promise(resolve => setImmediate(resolve));
      fixture.dispose();
      if (entry === "五分钟巡检") t.mock.timers.reset();
    }
  });
}

function currentEventId(promptText: string): string {
  const match = promptText.match(/Current review eventId: (\S+)/);
  if (!match || match[1] === "(none)") {
    throw new Error("missing current review event id");
  }
  return match[1];
}

test("S1.V ignores late completion after a same-ID repair starts", { timeout: 5000 }, async t => {
  const records = createMemoryTaskPersistence();
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: records, commitOrdinaryRun: records.commitOrdinaryRun });
  const host = fixture.adapter.host();
  const worker = subtask("A", "src/a.ts");
  const reply = (content: string) => (input: PromptRunInput, tabId: string) =>
    fixture.publish(input, tabId, { status: "end", content });
  fixture.queueMain(reply(decision({ status: "dispatch", subtasks: [worker] })));
  fixture.queueMain((input, tabId) => {
    const reviewEventId = currentEventId(input.displayPrompt);
    reply(decision({ status: "accept", reviewEventId, subtasks: [],
      reviews: [{ reviewEventId, acceptance: "failed", reason: "first delivery needs repair",
        repairGuidance: "Correct the first delivery and verify it." }] }))(input, tabId);
  });
  fixture.queueMain((input, tabId) => reply(completedDecision(currentEventId(input.displayPrompt)))(input, tabId));

  const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
  const taskId = fixture.createdTaskIds[0];
  const read = () => records.read(taskId)!;
  const snapshot = () => createLoopPlusScheduler({ snapshot: read().loopPlus }).snapshot();
  try {
    await waitForLoopPlus(() => fixture.peekParked("A") !== null, "original worker parked");
    const old = fixture.peekParked("A")!;
    fixture.finishParked("A", { status: "error", failureDetail: "synthetic first execution failure" });
    await waitForLoopPlus(() => fixture.attemptCalls.length === 2 && fixture.peekParked("A") !== null,
      "failed original and same-ID repair parked");
    const fresh = fixture.peekParked("A")!;
    const oldId = old.input.loopAttemptId!;
    const freshId = fresh.input.loopAttemptId!;
    assert.notEqual(freshId, oldId);
    assert.notEqual(fresh.tabId, old.tabId);
    assert.deepEqual(snapshot().running.map(row => row.attemptId), [freshId]);
    assert.deepEqual(read().activeSubtaskIds, ["A"]);
    const before = read();
    const effects = () => ({
      mainCalls: fixture.mainCalls.length, cancelled: fixture.cancelledTabs.slice(),
      closeAttempts: fixture.closeSubtaskTabAttempts.slice(), closed: fixture.closedSubtaskTabs.slice(),
      rootsDisposed: fixture.rootsDisposed.length,
    });
    const beforeEffects = effects();
    const stale = { subtaskId: "A", attemptId: oldId, outcome: "completed" as const, detail: "late old completion" };
    host.reportAttempt(taskId, stale);
    // Drain pump microtasks before measuring observable wake and cleanup.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(read(), before);
    assert.deepEqual(effects(), beforeEffects);
    assert.equal(fixture.peekParked("A")?.tabId, fresh.tabId);
    fixture.finishParked("A", { status: "end", content: "verified repair delivery" });
    await running;
    await fixture.adapter.waitForTaskIdle(taskId);
    const end = snapshot();
    assert.equal(read().status, "completed");
    assert.deepEqual(read().activeSubtaskIds, []);
    assert.deepEqual(end.seenAttempts.map(row => [row.attemptId, row.outcome, row.acceptance]),
      [[oldId, "failed", "failed"], [freshId, "completed", "passed"]]);
    assert.deepEqual(fixture.closedSubtaskTabs, [fresh.tabId]);
    assert.equal(fixture.mainCalls.length, beforeEffects.mainCalls + 1);
    t.diagnostic(JSON.stringify({ stale, freshId, freshTab: fresh.tabId, activeBeforeAndAfter: before.activeSubtaskIds,
      wakeSeqBeforeAndAfter: (before.loopPlus as LoopPlusSchedulerSnapshot).wakeSeq, beforeEffects, afterRepair: effects() }));
  } finally {
    host.dispose();
    fixture.releaseParkedIfPresent("A");
    await running;
    fixture.dispose();
  }
});

test("S1.V reverse sibling completions survive one write conflict and duplicate host reports", { timeout: 5000 }, async t => {
  const records = createMemoryTaskPersistence();
  const writes: Array<{ stage: "checkpoint" | "terminal"; attemptId: string; saved: boolean }> = [];
  let rejectAttempt: string | undefined;
  let rejectedRecord: LoopTaskRecord | undefined;
  const fixture = createLoopPlusRuntimeFixture({
    taskPersistence: records,
    maxConcurrency: 2,
    commitOrdinaryRun: (expected, patch) => {
      const added = patch.loopPlusAttemptCompletionReceipts?.find(receipt =>
        !expected.loopPlusAttemptCompletionReceipts?.some(previous => previous.attemptId === receipt.attemptId));
      const terminal = patch.loopPlus ? expected.loopPlusAttemptCompletionReceipts?.find(receipt =>
        !(patch.loopPlus as LoopPlusSchedulerSnapshot).running.some(row => row.attemptId === receipt.attemptId)) : undefined;
      if (terminal && terminal.attemptId === rejectAttempt) {
        rejectAttempt = undefined;
        rejectedRecord = { ...expected, updatedAt: expected.updatedAt + 1 };
        records.save(rejectedRecord);
        writes.push({ stage: "terminal", attemptId: terminal.attemptId, saved: false });
        return null;
      }
      const saved = records.commitOrdinaryRun(expected, patch);
      if (added) writes.push({ stage: "checkpoint", attemptId: added.attemptId, saved: Boolean(saved) });
      if (terminal) writes.push({ stage: "terminal", attemptId: terminal.attemptId, saved: Boolean(saved) });
      return saved;
    },
  });
  const host = fixture.adapter.host();
  const reviewEntered = createDeferred();
  const releaseReview = createDeferred();
  fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: decision({
    status: "dispatch", subtasks: [{ ...subtask("A", "src/a.ts"), requiresAcceptance: false }, subtask("B", "src/b.ts")],
  }) }));
  fixture.queueMain(async (input, tabId) => {
    reviewEntered.resolve();
    await releaseReview.promise;
    fixture.publish(input, tabId, { status: "end", content: decision({
      status: "accept", reviewEventId: currentEventId(input.displayPrompt),
    }) });
  });
  let reportId = "";
  fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
    content: decision({ status: "wait", reportEventIds: [reportId] }) }));
  fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: completedDecision() }));
  const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
  const taskId = fixture.createdTaskIds[0];
  const read = () => records.read(taskId)!;
  const snapshot = () => createLoopPlusScheduler({ snapshot: read().loopPlus }).snapshot();
  try {
    await waitForLoopPlus(() => fixture.parkedAttempts().length === 2, "both workers parked");
    const a = fixture.peekParked("A")!;
    const b = fixture.peekParked("B")!;
    const aId = a.input.loopAttemptId!;
    const bId = b.input.loopAttemptId!;
    const reviewId = buildLoopPlusFinishEventId("B", bId);
    reportId = buildLoopPlusFinishEventId("A", aId);
    assert.deepEqual(fixture.attemptCalls.map(input => input.loopSubtaskId), ["A", "B"]);
    fixture.finishParked("B", { status: "end", content: "B completed first" });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "B review reached the barrier");
    await reviewEntered.promise;
    assert.equal(snapshot().currentReview?.eventId, reviewId);
    assert.deepEqual(read().activeSubtaskIds, ["A"]);
    rejectAttempt = aId;
    fixture.finishParked("A", { status: "end", content: "A completed second" });
    await waitForLoopPlus(() => snapshot().reportQueue?.some(row => row.eventId === reportId) === true
      && fixture.closedSubtaskTabs.length === 2, "A terminal retry and both tab closes");
    const settled = read();
    const beforeDuplicate = snapshot();
    assert.ok(rejectedRecord);
    assert.deepEqual(rejectedRecord.activeSubtaskIds, ["A"]);
    assert.deepEqual(rejectedRecord.loopPlusAttemptCompletionReceipts,
      [{ subtaskId: "A", attemptId: aId, detail: "A completed second" }]);
    const atConflict = createLoopPlusScheduler({ snapshot: rejectedRecord.loopPlus }).snapshot();
    assert.equal(atConflict.currentReview?.eventId, reviewId);
    assert.deepEqual(atConflict.reportQueue ?? [], []);
    assert.equal(beforeDuplicate.currentReview?.eventId, reviewId);
    assert.deepEqual(beforeDuplicate.reviewQueue, []);
    assert.deepEqual(beforeDuplicate.reportQueue?.map(row => row.eventId), [reportId]);
    assert.deepEqual(beforeDuplicate.running, []);
    assert.deepEqual(settled.activeSubtaskIds, []);
    assert.deepEqual(settled.subTasks.map(row => [row.id, row.status, row.summary]).sort(),
      [["A", "completed", "A completed second"], ["B", "completed", "B completed first"]]);
    assert.deepEqual(settled.loopPlusAttemptCompletionReceipts ?? [], []);
    assert.deepEqual(writes, [
      { stage: "checkpoint", attemptId: bId, saved: true }, { stage: "terminal", attemptId: bId, saved: true },
      { stage: "checkpoint", attemptId: aId, saved: true }, { stage: "terminal", attemptId: aId, saved: false },
      { stage: "terminal", attemptId: aId, saved: true },
    ]);
    const effects = () => ({
      writes: writes.length, calls: fixture.mainCalls.length, closes: fixture.closeSubtaskTabAttempts.slice(),
      closed: fixture.closedSubtaskTabs.slice(), rootsDisposed: fixture.rootsDisposed.length, report: reportText(fixture.rootDir),
    });
    const beforeEffects = effects();
    assert.deepEqual(beforeEffects.closes, [b.tabId, a.tabId]);
    assert.equal(beforeEffects.rootsDisposed, 2);
    for (const attemptId of [aId, bId]) {
      assert.equal(beforeEffects.report.split("\n").filter(line => line === `- attempt: ${attemptId}`).length, 1);
    }
    for (const [subtaskId, attemptId, detail] of [
      ["A", aId, "A completed second"], ["B", bId, "B completed first"],
    ]) {
      const report = { subtaskId, attemptId, outcome: "completed" as const, detail };
      host.reportAttempt(taskId, report);
      host.reportAttempt(taskId, report);
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(read(), settled);
    assert.deepEqual(effects(), beforeEffects);
    releaseReview.resolve();
    await running;
    await fixture.adapter.waitForTaskIdle(taskId);
    assert.equal(read().status, "completed");
    assert.deepEqual(snapshot().seenAttempts.map(row => [row.attemptId, row.disposition]).sort(),
      [[aId, "reported"], [bId, "reviewed"]].sort());
    assert.equal(fixture.mainCalls.length, 4);
    assert.equal(fixture.completionMessages.length, 1);
    t.diagnostic(JSON.stringify({ dispatch: [aId, bId], completion: [bId, aId], writes,
      atConflict: { active: rejectedRecord.activeSubtaskIds, receipts: rejectedRecord.loopPlusAttemptCompletionReceipts },
      active: settled.activeSubtaskIds, frozenReview: reviewId, reportQueue: [reportId], duplicateDeliveries: 4,
      wakeSeqBeforeAndAfterReplay: beforeDuplicate.wakeSeq, tabCloses: beforeEffects.closed, rootsDisposed: 2,
      mainCallsBeforeAndAfterReplay: beforeEffects.calls, mainCallsAtCompletion: fixture.mainCalls.length }));
  } finally {
    host.dispose();
    releaseReview.resolve();
    for (const id of fixture.parkedSubtaskIds()) fixture.releaseParked(id);
    await running;
    fixture.dispose();
  }
});

test("S1.V fresh host consumes a persisted completion checkpoint exactly once", { timeout: 5000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-receipt-restart-"));
  const file = path.join(directory, "parent.json");
  const save = (task: LoopTaskRecord) => fs.writeFileSync(file, JSON.stringify(task));
  const records = {
    read: (id: string) => {
      if (!fs.existsSync(file)) return null;
      const task = JSON.parse(fs.readFileSync(file, "utf8")) as LoopTaskRecord;
      return task.id === id ? task : null;
    },
    save,
    create: (task: LoopTaskRecord) => { save(task); return task; },
    remove: () => fs.rmSync(file, { force: true }),
  };
  const commit = (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
    const current = records.read(expected.id);
    if (!current || current.status !== expected.status || current.updatedAt !== expected.updatedAt) return null;
    const next = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
    save(next);
    return next;
  };
  let terminalRejections = 0;
  const first = createLoopPlusRuntimeFixture({
    taskPersistence: records,
    commitOrdinaryRun: (expected, patch) => {
      if (expected.loopPlusAttemptCompletionReceipts?.length && patch.loopPlus
        && !(patch.loopPlus as LoopPlusSchedulerSnapshot).running.length) {
        terminalRejections += 1;
        save({ ...expected, updatedAt: expected.updatedAt + 1 });
        return null;
      }
      return commit(expected, patch);
    },
  });
  first.queueMain((input, tabId) => first.publish(input, tabId, { status: "end",
    content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) }));
  const running = first.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, first.target);
  const taskId = first.createdTaskIds[0];
  let rebuilt: ReturnType<typeof createLoopPlusRuntimeFixture> | undefined;
  let recovered: Promise<boolean> | undefined;
  const releaseReview = createDeferred();
  try {
    await waitForLoopPlus(() => first.peekParked("A") !== null, "first host worker parked");
    const attemptId = first.peekParked("A")!.input.loopAttemptId!;
    const eventId = buildLoopPlusFinishEventId("A", attemptId);
    first.finishParked("A", { status: "end", content: "completion survived host exit" });
    await waitForLoopPlus(() => first.logs.some(entry => entry.event === "loop-plus-finish-contention"
      && (entry.detail as { result?: string }).result === "waiting-for-watchdog"), "terminal write held after durable checkpoint");
    assert.ok(terminalRejections > 0);
    const checkpoint = records.read(taskId)!;
    const before = createLoopPlusScheduler({ snapshot: checkpoint.loopPlus }).snapshot();
    assert.deepEqual(checkpoint.loopPlusAttemptCompletionReceipts,
      [{ subtaskId: "A", attemptId, detail: "completion survived host exit" }]);
    assert.deepEqual(before.running.map(row => row.attemptId), [attemptId]);
    assert.equal(before.currentReview, null);
    assert.deepEqual(checkpoint.activeSubtaskIds, ["A"]);
    assert.deepEqual(first.closeSubtaskTabAttempts, []);
    assert.equal(first.mainCalls.length, 1);
    first.adapter.host().dispose();
    await running;
    assert.deepEqual(records.read(taskId), checkpoint);

    const next = rebuilt = createLoopPlusRuntimeFixture({ taskPersistence: records, commitOrdinaryRun: commit });
    next.queueMain(async (input, tabId) => {
      await releaseReview.promise;
      next.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    recovered = next.adapter.runEventDriven(prompt("resume from persisted completion"), {
      resumeTaskId: taskId, resumeRequested: true,
    }, next.target);
    await waitForLoopPlus(() => next.mainCalls.length === 1, "rebuilt host starts recovered review");
    const restored = records.read(taskId)!;
    const snapshot = createLoopPlusScheduler({ snapshot: restored.loopPlus }).snapshot();
    assert.equal(currentEventId(next.mainCalls[0].displayPrompt), eventId);
    assert.equal(snapshot.currentReview?.eventId, eventId);
    assert.equal(snapshot.currentReview?.detail, "completion survived host exit");
    assert.deepEqual(snapshot.reviewQueue, []);
    assert.deepEqual(snapshot.running, []);
    assert.deepEqual(restored.activeSubtaskIds, []);
    assert.equal(restored.subTasks[0].status, "completed");
    assert.deepEqual(restored.loopPlusAttemptCompletionReceipts ?? [], []);
    assert.deepEqual(next.attemptCalls, []);
    assert.deepEqual(next.closeSubtaskTabAttempts, []);
    next.adapter.host().reportAttempt(taskId, { subtaskId: "A", attemptId, outcome: "completed", detail: "completion survived host exit" });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(records.read(taskId), restored);
    assert.equal(next.mainCalls.length, 1);
    releaseReview.resolve();
    await recovered;
    const end = records.read(taskId)!;
    assert.equal(end.status, "completed");
    assert.deepEqual(createLoopPlusScheduler({ snapshot: end.loopPlus }).snapshot().seenAttempts
      .map(row => [row.attemptId, row.disposition, row.acceptance]), [[attemptId, "reviewed", "passed"]]);
    assert.equal(next.completionMessages.length, 1);
    assert.equal(next.mainCalls.length, 1);
    t.diagnostic(JSON.stringify({ attemptId, eventId, terminalRejections, checkpoint: checkpoint.loopPlusAttemptCompletionReceipts,
      before: { active: checkpoint.activeSubtaskIds, wakeSeq: before.wakeSeq, review: before.currentReview },
      after: { active: restored.activeSubtaskIds, wakeSeq: snapshot.wakeSeq, extractedReview: snapshot.currentReview?.eventId },
      initialMainCalls: first.mainCalls.length, recoveryMainCalls: next.mainCalls.length, recoveryRunners: next.attemptCalls.length,
      initialCloses: first.closeSubtaskTabAttempts.length, recoveryCloses: next.closeSubtaskTabAttempts.length }));
  } finally {
    first.adapter.host().dispose();
    first.releaseParkedIfPresent("A");
    rebuilt?.adapter.host().dispose();
    releaseReview.resolve();
    await Promise.allSettled([running, recovered]);
    rebuilt?.dispose();
    first.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test("Loop+ 在原主任务中修复验收 JSON，不重复执行已完成子任务", { timeout: 3000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    let taskId = "";
    let eventId = "";
    fixture.queueMain((input, tabId) => {
      taskId = input.loopTaskId!;
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.setAttemptAction((input, tabId) => fixture.publish(input, tabId, { status: "end", content: "实现完成" }));
    fixture.queueMain((input, tabId) => {
      eventId = currentEventId(input.modelPrompt);
      fixture.publish(input, tabId, { status: "end", content: '{"status":"completed",' });
    });
    fixture.queueMain((input, tabId) => {
      assert.equal(input.loopTaskId, taskId);
      assert.equal(tabId, fixture.target.tabId);
      assert.equal(currentEventId(input.modelPrompt), eventId);
      assert.match(input.modelPrompt, /Loop\+ 继续执行/);
      assert.match(input.modelPrompt, /^上一次决策被拒绝。拒绝类别：format。原因码：format\.PropertyNameExpected$/m);
      assert.equal(fixture.attemptCalls.length, 1);
      const completed = completedDecision(eventId).slice(1, -1);
      fixture.publish(input, tabId, { status: "end", content: ["```jsonc", `{/* 实际验收结论 */${completed},}`, "```"].join("\n") });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.equal(fixture.mainCalls.length, 3);
    assert.equal(fixture.attemptCalls.length, 1);
  } finally {
    fixture.dispose();
  }
});

test("本次完成记录从共享历史丢失后仍进入验收并自动关闭子任务 Tab", async () => {
  const fixture = createLoopPlusRuntimeFixture({ readRuns: () => [] });
  let taskId = "";
  try {
    fixture.queueMain((input, tabId) => {
      taskId = input.loopTaskId!;
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "执行报告已写入本轮报告，其中列出了修改文件、检查命令和未覆盖边界。" });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.equal(fixture.readTask(taskId)?.subTasks[0].status, "completed");
    await waitForLoopPlus(() => fixture.closedSubtaskTabs.includes(fixture.createdSubtaskTargets[0].tabId), "成功回报后关闭子任务标签");
    const closeDecision = fixture.logs.find(({ event }) => event === "loop-plus-subtask-close-decision")?.detail as Record<string, unknown>;
    assert.equal(closeDecision.taskId, taskId);
    assert.equal(closeDecision.subtaskId, "A");
    assert.equal(closeDecision.reason, "close-directly");
    assert.deepEqual(fixture.closedSubtaskTabs, [fixture.createdSubtaskTargets[0].tabId]);
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    fixture.dispose();
  }
});

test("authoritative main final is validated on its first call when the chat projection is absent", async () => {
  const runs: import("../../promptRunState").TaskRunRecord[] = [];
  let invocationCount = 0;
  const terminal = decision({ status: "completed", answerConclusion: "first terminal", finalSummary: "validated without retry",
    acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() }, requirementCoverage: [{ name: "scope", passed: true }] });
  const fixture = createLoopPlusRuntimeFixture({ readRuns: () => runs, runPromptOverride: async (input) => {
    invocationCount += 1;
    const runId = "main-terminal-call";
    const startedAt = Date.now();
    const handoff = input.loopPlusFinalAssistantHandoff;
    assert.equal(input.taskRole, "main");
    assert.ok(handoff);
    runs.push({ id: runId, cli: "codex", sessionId: fixture.target.sessionId, prompt: input.displayPrompt,
      startedAt, endedAt: startedAt + 1, durationMs: 1, status: "end", taskRole: "main",
      loopTaskId: input.loopTaskId, loopRound: input.loopRound, loopAttemptId: input.loopAttemptId });
    handoff({ runId, sessionId: fixture.target.sessionId, taskId: input.loopTaskId!, round: input.loopRound!,
      role: "main", attemptId: input.loopAttemptId, content: terminal });
  } });
  try {
    assert.equal(await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target), true);
    assert.equal(invocationCount, 1);
    assert.equal(fixture.readTask(fixture.createdTaskIds[0])?.status, "completed");
    assert.equal(fixture.getMessages(fixture.target.tabId).some((message) => message.role === "assistant"), false);
  } finally {
    fixture.dispose();
  }
});

test("native terminal paths keep completion authority and never scan projected messages or history again", async () => {
  for (const terminal of ["bound", "unbound", "mismatched"] as const) {
    let historyReads = 0;
    let published = false;
    const fixture = createLoopPlusRuntimeFixture({ readRuns: () => {
      historyReads += 1;
      assert.equal(published, false, "completedRun must prevent another history read");
      return [];
    } });
    try {
      assert.equal(historyReads, 0, "adapter construction is lazy");
      const taskId = `native-lazy-${terminal}`;
      seedMainParent(fixture, taskId);
      fixture.queueMain((input, tabId) => {
        input.loopPlusNativeFinalObserved?.();
        if (terminal !== "unbound") input.loopPlusFinalAssistantHandoff?.({
          runId: terminal === "bound" ? "native-run" : "other-run",
          sessionId: fixture.target.sessionId, taskId, round: input.loopRound!, role: "main",
          attemptId: input.loopAttemptId, content: "native result",
        });
        fixture.publish(input, tabId, { status: "end", runId: "native-run" });
        published = true;
        const poison = { role: "assistant", content: "must not be read" } as import("../../webview/types").ChatMessage;
        Object.defineProperty(poison, "id", { get: () => assert.fail("native terminal must not scan the chat projection") });
        fixture.getMessages(tabId).push(poison);
      });
      const handle = fixture.adapter.runMain({ taskId, kind: "review", prompt: "native authority",
        modelPrompt: "native authority", reviewEventId: "event", target: fixture.target });
      if (terminal === "bound") {
        assert.equal(await handle.promise, "native result");
      } else {
        await assert.rejects(handle.promise, { code: "LOOP_PLUS_FINAL_UNCONFIRMED" });
      }
      assert.equal(historyReads, 1, "only the invocation boundary reads history");
      assert.equal(fixture.completionSubscriptionCount(), 0);
      const diagnostics = fixture.logs.filter(entry => entry.event === "loop-plus-invocation-diagnostic");
      assert.ok(diagnostics.some(entry => (entry.detail as { code: string }).code ===
        (terminal === "bound" ? "authoritative-handoff-used" : terminal === "mismatched" ? "identity-rejected" : "terminal-content-unknown")));
    } finally {
      fixture.dispose();
    }
  }
});

test("冻结验收遇到身份锁后异步等待，在原批次只执行一次验收并完成", async () => {
  const records = createMemoryTaskPersistence();
  let deniedReads = 0;
  let busy = false;
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: { ...records, read: (id, options) => {
    if (busy && options?.onUnavailable && deniedReads < 4) {
      deniedReads++;
      options.onUnavailable("identity-lock-present");
      return null;
    }
    return records.read(id);
  } } });
  try {
    let frozenEvent: string | null = null;
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("deliver", "src/deliver.ts")] }) }));
    fixture.setAttemptAction((input, tabId) => fixture.publish(input, tabId, { status: "end", content: "交付及检查结果已就绪" }));
    fixture.queueMain((input) => {
      frozenEvent = currentEventId(input.displayPrompt);
      busy = true;
      assert.equal(input.loopPlusMainAdmission!.isParentInactive(), true);
    });
    fixture.queueMain((input, tabId) => {
      assert.ok(frozenEvent);
      assert.equal(currentEventId(input.displayPrompt), frozenEvent);
      input.loopPlusMainAdmission!.onRunOpened();
      fixture.publish(input, tabId, { status: "end", content: completedDecision(frozenEvent) });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    const task = fixture.readTask(fixture.createdTaskIds[0]);
    assert.equal(deniedReads, 4);
    assert.equal(task?.status, "completed");
    assert.equal(task?.loopPlusProgressPercent, 100);
    assert.equal(task?.sessionId, fixture.target.sessionId);
    assert.equal(fixture.attemptCalls.length, 1);
    assert.equal(fixture.completionMessages.length, 1);
    assert.equal(fixture.logs.some((entry) => entry.event === "loop-plus-protocol-miss"), false);
  } finally { fixture.dispose(); }
});

test("持续身份锁释放后补记一次执行暂停，复用原验收完成", async () => {
  const records = createMemoryTaskPersistence();
  let busy = false;
  let eventId = "";
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: { ...records, read: (id, options) => {
    if (!busy) return records.read(id);
    options?.onUnavailable?.("identity-lock-present");
    return null;
  } } });
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("deliver", "src/deliver.ts")] }) }));
    fixture.setAttemptAction((input, tabId) => fixture.publish(input, tabId, { status: "end", content: "交付已就绪" }));
    fixture.queueMain((input) => {
      eventId = currentEventId(input.displayPrompt);
      busy = true;
      assert.equal(input.loopPlusMainAdmission!.isParentInactive(), true);
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    const id = fixture.createdTaskIds[0];
    assert.equal(records.read(id)?.status, "running");
    assert.equal(fixture.logs.some((entry) => entry.event === "loop-plus-consumer-failed" || entry.event === "loop-plus-protocol-miss"), false);
    busy = false;
    fixture.adapter.host().checkWaitingTasks();
    fixture.adapter.host().checkWaitingTasks();
    const paused = records.read(id)!;
    assert.equal(paused.status, "needs-review");
    assert.equal(paused.mainAiLastFailureCode, "LOOP_PLUS_IDENTITY_BUSY");
    assert.equal(paused.mainAiFailureCount, 1);
    assert.equal((paused.loopPlus as LoopPlusSchedulerSnapshot).currentReview?.eventId, eventId);
    assert.equal(fixture.hostMessages.filter((message) => message === "loop-plus-main-non-retryable").length, 1);
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: completedDecision(eventId) }));
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven", resumeTaskId: id, resumeRequested: true }, fixture.target);
    assert.equal(records.read(id)?.status, "completed");
    assert.equal(records.read(id)?.loopPlusProgressPercent, 100);
    assert.equal(fixture.attemptCalls.length, 1);
  } finally { fixture.dispose(); }
});

for (const change of ["stop", "owner"] as const) {
  test(`准备等待期间发生 ${change} 时旧调用不能再次发送或改写父任务`, async () => {
    const records = createMemoryTaskPersistence();
    let refuseOnce = false;
    const fixture = createLoopPlusRuntimeFixture({ taskPersistence: { ...records, read: (id, options) => {
      if (refuseOnce && options?.onUnavailable) {
        refuseOnce = false;
        const parent = records.read(id)!;
        records.save(change === "stop" ? { ...parent, status: "stopped" } : { ...parent, sessionId: "different-session" });
        options.onUnavailable("identity-lock-present");
        return null;
      }
      return records.read(id);
    } } });
    try {
      fixture.queueMain((input) => { refuseOnce = true; assert.equal(input.loopPlusMainAdmission!.isParentInactive(), true); });
      await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      fixture.adapter.host().checkWaitingTasks();
      const parent = records.read(fixture.createdTaskIds[0])!;
      assert.equal(parent.status, change === "stop" ? "stopped" : "running");
      assert.equal(parent.mainAiLastFailureCode, undefined);
      assert.equal(fixture.mainCalls.length, 1);
      assert.equal(fixture.hostMessages.includes("loop-plus-main-non-retryable"), false);
    } finally { fixture.dispose(); }
  });
}

test("运行打开后锁触发的 stopped 回执保留为待核对执行，不能转成用户停止", async () => {
  const records = createMemoryTaskPersistence();
  let busy = false;
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: { ...records, read: (id, options) => {
    if (!busy) return records.read(id);
    options?.onUnavailable?.("identity-lock-present");
    return null;
  } } });
  try {
    fixture.queueMain((input, tabId) => {
      input.loopPlusMainAdmission!.onRunOpened();
      busy = true;
      assert.equal(input.loopPlusMainAdmission!.isParentInactive(), true);
      busy = false;
      fixture.publish(input, tabId, { status: "stopped" });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    const task = records.read(fixture.createdTaskIds[0])!;
    assert.equal(task.mainAiLastFailureCode, "LOOP_PLUS_RUN_UNCONFIRMED");
    assert.equal(task.loopPlusBlockerKind, "admin_required");
    assert.equal(task.status, "needs-review");
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(fixture.hostMessages.includes("loop-plus-stopped"), false);
  } finally { fixture.dispose(); }
});

for (const stage of ["before-start", "opened", "error", "missing-final"] as const) {
  test(`主调用 ${stage} 按运行证据结算并保留冻结验收`, async () => {
    let dispatched = false;
    const errorReviewIds: string[] = [];
    const fixture = createLoopPlusRuntimeFixture({ runPromptOverride: async (input, options) => {
      const tab = options!.targetTabId!;
      if (input.taskRole === "subtask") {
        fixture.publish(input, tab, { status: "end", content: "交付结果" });
      } else if (!dispatched) {
        dispatched = true;
        fixture.publish(input, tab, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("deliver", "src/deliver.ts")] }) });
      } else {
        if (stage === "opened") input.loopPlusMainAdmission!.onRunOpened();
        else if (stage !== "before-start") options!.onStarted?.();
        if (stage === "error") {
          const eventId = currentEventId(input.displayPrompt);
          errorReviewIds.push(eventId);
          fixture.publish(input, tab, errorReviewIds.length <= 6
            ? { status: "error", failureDetail: "CLI 执行失败" }
            : { status: "end", content: completedDecision(eventId) });
        }
        if (stage === "missing-final") fixture.publish(input, tab, { status: "end" });
      }
    } });
    try {
      const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      if (stage === "error") {
        for (let attempt = 2; attempt <= 6; attempt += 1) {
          await waitForLoopPlus(() => errorReviewIds.length === attempt, `冻结验收调用 ${attempt}`);
          await new Promise<void>(resolve => setImmediate(resolve));
          fixture.adapter.host().checkWaitingMainTasks();
        }
      }
      await running;
      const task = fixture.readTask(fixture.createdTaskIds[0])!;
      const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot;
      assert.equal(snapshot.seenAttempts.length, 1);
      assert.equal(fixture.logs.some((entry) => entry.event === "loop-plus-protocol-miss"), false);
      if (stage === "error") {
        assert.equal(errorReviewIds.length, 7);
        assert.equal(new Set(errorReviewIds).size, 1);
        assert.equal(task.status, "completed");
        assert.equal(fixture.completionMessages.length, 1);
        return;
      }
      assert.equal(task.status, "needs-review");
      assert.equal(snapshot.currentReview?.subtaskId, "deliver");
      assert.equal(fixture.completionMessages.length, 0);
      assert.equal(task.mainAiLastFailureCode, { "before-start": "LOOP_PLUS_RUN_NOT_STARTED",
        "opened": "LOOP_PLUS_RUN_UNCONFIRMED", "missing-final": "LOOP_PLUS_FINAL_UNCONFIRMED" }[stage]);
    } finally { fixture.dispose(); }
  });
}

test("Loop+ invocation diagnostics distinguish evidenced exit and transport failures without raw errors", async () => {
  const unexpected = require("../../interactive/codexRunner").CodexUnexpectedTurnExitError as new (message: string, threadId: string) => Error;
  const cases: Array<{ error: Error; expected: string }> = [
    { error: new unexpected("private detail", "private-session"), expected: "early-exit" },
    { error: Object.assign(new Error("private detail"), { code: "ECONNRESET" }), expected: "transport-interrupted" },
    { error: new Error("private detail"), expected: "unknown" },
  ];
  for (const [index, item] of cases.entries()) {
    const fixture = createLoopPlusRuntimeFixture({ runPromptOverride: async () => { throw item.error; } });
    try {
      seedMainParent(fixture, `diagnostic-${index}`);
      await assert.rejects(fixture.adapter.runMain({ taskId: `diagnostic-${index}`, kind: "review",
        prompt: "controlled", modelPrompt: "controlled", reviewEventId: `event-${index}`, target: fixture.target }).promise);
      const diagnostic = fixture.logs.find((entry) => entry.event === "loop-plus-invocation-diagnostic");
      assert.deepEqual(diagnostic?.detail, { stage: "execution", code: item.expected });
      assert.equal(JSON.stringify(diagnostic).includes("private detail"), false);
      assert.equal(JSON.stringify(diagnostic).includes("private-session"), false);
    } finally {
      fixture.dispose();
    }
  }
});

test("projected main replies can continue the task but cannot authorize parallel materials", async t => {
  const fixture = createLoopPlusRuntimeFixture({ prepareReviewPermit: () => assert.fail("only a native final may authorize materials") });
  t.after(fixture.dispose);
  const taskId = "projected-main";
  seedMainParent(fixture, taskId);
  fixture.queueMain((input, tab) => fixture.publish(input, tab, { status: "end", content: "已就绪" }));
  const handle = fixture.adapter.runMain({ taskId, kind: "continue", prompt: "restore", modelPrompt: "restore",
    reviewEventId: null, target: fixture.target });
  assert.equal(await handle.promise, "已就绪");
  assert.equal(handle.getReviewPermit?.()?.reason, "permit-native-final-missing");
  assert.equal(handle.getReviewPermit?.()?.issue, undefined);
});

test("the native review permit is prepared cheaply and issued only after the parallel decision", async t => {
  let prepared = 0;
  let issued = 0;
  const fixture = createLoopPlusRuntimeFixture({ prepareReviewPermit: () => {
    prepared += 1;
    return async () => { issued += 1; return "permit-issued"; };
  } });
  t.after(fixture.dispose);
  const taskId = "deferred-review-permit";
  const runId = "native-main-final";
  seedMainParent(fixture, taskId);
  fixture.queueMain((input, tab) => {
    input.loopPlusNativeFinalObserved?.();
    input.loopPlusFinalAssistantHandoff?.({ runId, sessionId: fixture.target.sessionId!, taskId,
      round: input.loopRound!, role: "main", attemptId: input.loopAttemptId, content: "parallel_review" });
    fixture.publish(input, tab, { status: "end", content: "parallel_review", runId });
  });

  const handle = fixture.adapter.runMain({ taskId, kind: "review", prompt: "decision", modelPrompt: "decision",
    reviewEventId: "frozen-event", reviewPermitEventIds: ["frozen-event"], target: fixture.target });
  assert.equal(await handle.promise, "parallel_review");
  assert.equal(prepared, 1);
  assert.equal(issued, 0, "returning any main decision must not perform provider/account reads");
  assert.equal(handle.getReviewPermit?.()?.reason, "deferred");
  assert.equal(fixture.logs.some(entry => entry.event === "loop-plus-clone-review-permit"), false);

  const permit = handle.getReviewPermit?.();
  assert.ok(permit?.issue);
  assert.equal(await permit.issue!(new AbortController().signal, () => {}), "permit-issued");
  assert.equal(issued, 1);
});

test("Loop+ rejects an otherwise complete terminal bound to another session", async () => {
  const runs: import("../../promptRunState").TaskRunRecord[] = [];
  const fixture = createLoopPlusRuntimeFixture({ readRuns: () => runs, runPromptOverride: async (input) => {
    const runId = "session-bound-call";
    const startedAt = Date.now();
    runs.push({ id: runId, cli: "codex", sessionId: fixture.target.sessionId, prompt: input.displayPrompt,
      startedAt, endedAt: startedAt + 1, durationMs: 1, status: "end", taskRole: "main",
      loopTaskId: input.loopTaskId, loopRound: input.loopRound, loopAttemptId: input.loopAttemptId });
    input.loopPlusFinalAssistantHandoff?.({ runId, sessionId: "unrelated-session", taskId: input.loopTaskId!,
      round: input.loopRound!, role: "main", attemptId: input.loopAttemptId, content: "must not be accepted" });
  } });
  try {
    seedMainParent(fixture, "session-bound-task");
    await assert.rejects(fixture.adapter.runMain({ taskId: "session-bound-task", kind: "review", prompt: "controlled",
      modelPrompt: "controlled", reviewEventId: "session-bound-review", target: fixture.target }).promise, { code: "LOOP_PLUS_FINAL_UNCONFIRMED" });
    assert.ok(fixture.logs.some((entry) => entry.event === "loop-plus-invocation-diagnostic"
      && (entry.detail as { code?: string }).code === "identity-rejected"));
  } finally {
    fixture.dispose();
  }
});

test("Loop+ never falls back to ordinary assistant projection after observing an unbound native terminal", async () => {
  for (const mismatch of [false, true]) {
    const fixture = createLoopPlusRuntimeFixture();
    try {
      fixture.queueMain((input, tabId) => {
        input.loopPlusNativeFinalObserved?.();
        if (mismatch) input.loopPlusFinalAssistantHandoff?.({ runId: "wrong-run", sessionId: "wrong-session",
          taskId: input.loopTaskId!, round: input.loopRound!, role: "main", attemptId: input.loopAttemptId,
          content: "mismatched terminal content" });
        fixture.publish(input, tabId, {
          status: "end",
          content: decision({ status: "completed", finalSummary: "ordinary assistant text is not terminal proof" }),
        });
      });
      seedMainParent(fixture, "native-terminal-gap");
      await assert.rejects(fixture.adapter.runMain({ taskId: "native-terminal-gap", kind: "review",
        prompt: "controlled", modelPrompt: "controlled", reviewEventId: "native-terminal-review", target: fixture.target }).promise, { code: "LOOP_PLUS_FINAL_UNCONFIRMED" });
      assert.equal(fixture.mainCalls.length, 1);
      assert.ok(fixture.logs.some((entry) => entry.event === "loop-plus-invocation-diagnostic"
        && (entry.detail as { stage?: string; code?: string }).stage === "projection"
        && (entry.detail as { code?: string }).code === "terminal-content-unknown"));
    } finally {
      fixture.dispose();
    }
  }
});

test("Loop+ records main-turn and attempt lifecycle performance stages", async (context) => {
  const entries: PerformanceEntry[] = [];
  context.mock.method(logger, "writePerformanceLog", async (entry: PerformanceEntry) => {
    entries.push(entry);
  });
  const fixture = createLoopPlusRuntimeFixture({
    createPerformanceTrace,
    acquireAttemptExecution: async () => ({ release: () => undefined }),
  });
  let taskId = "";
  try {
    fixture.queueMain((input, tabId) => {
      taskId = input.loopTaskId!;
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "执行已完成" });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.deepEqual(new Set(entries.map((entry) => entry.phase)), new Set([
      "main-turn", "attempt", "attempt-admission", "attempt-execution", "attempt-cleanup",
    ]));
    assert.ok(entries.every((entry) => entry.mode === "loop_plus" && entry.durationMs >= 0));
  } finally {
    fixture.dispose();
  }
});

test("Loop+ automatically retries a failed CLI attempt on its original ID and keeps diagnostics redacted", { timeout: 8000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  const failure = "interactive-session-conflict";
  const incompleteOutput = "PARTIAL_OUTPUT_IS_NOT_A_CLI_ERROR";
  let taskId = "";
  let running: Promise<boolean> | undefined;
  try {
    fixture.queueMain((input, tabId) => {
      taskId = input.loopTaskId ?? "";
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, fixture.attemptCalls.length === 1
        ? { status: "error", content: incompleteOutput, failureDetail: `${failure}: token=synthetic-fixture-value` }
        : { status: "end", content: "在恢复 CLI 会话后完成返工" });
    });
    fixture.queueMain((input, tabId) => {
      assert.match(input.modelPrompt, /outcome=failed detail=interactive-session-conflict/);
      assert.doesNotMatch(input.modelPrompt, /PARTIAL_OUTPUT_IS_NOT_A_CLI_ERROR|synthetic-fixture-value/);
      fixture.setAttemptAction(null);
      fixture.publish(input, tabId, { status: "end", content: decision({
        status: "accept", reviewEventId: currentEventId(input.displayPrompt), subtasks: [],
        reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: "failed",
          reason: "CLI 会话冲突导致首次执行失败。", repairGuidance: "恢复外部会话后重试并复验交付。" }],
      }) });
    });
    running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "same-ID automatic repair is persisted and started");
    const task = fixture.readTask(taskId);
    assert.equal(fixture.attemptCalls.length, 2);
    const snapshot = createLoopPlusScheduler({ snapshot: task?.loopPlus }).snapshot();
    const failedAttempts = snapshot.seenAttempts.filter((item) => item.subtaskId === "A" && item.outcome === "failed");
    assert.equal(failedAttempts.length, 1);
    assert.equal(failedAttempts[0].acceptance, "failed");
    const repairInput = fixture.attemptCalls[1];
    assert.equal(repairInput.loopSubtaskId, fixture.attemptCalls[0].loopSubtaskId);
    assert.notEqual(repairInput.loopAttemptId, fixture.attemptCalls[0].loopAttemptId);
    assert.equal(snapshot.running.find((item) => item.subtaskId === "A")?.attemptId, repairInput.loopAttemptId);
    const repairAttempt = snapshot.seenAttempts.find((item) => item.repairOfAttemptId === failedAttempts[0].attemptId);
    assert.equal(repairAttempt?.subtaskId, "A");
    assert.equal(repairAttempt?.attemptId, repairInput.loopAttemptId);
    fixture.adapter.host().stopParent(taskId);
    fixture.releaseParkedIfPresent("A");
    await running;
    const stoppedTask = fixture.readTask(taskId);
    const stoppedSnapshot = createLoopPlusScheduler({ snapshot: stoppedTask?.loopPlus }).snapshot();
    const stoppedAttempt = stoppedSnapshot.seenAttempts.find((item) => item.repairOfAttemptId === failedAttempts[0].attemptId);
    assert.equal(stoppedAttempt?.disposition, "open");
    assert.equal(stoppedAttempt?.outcome, undefined);
    const report = fs.readFileSync(stoppedTask?.subTasks[0]?.communicationFile ?? "", "utf8");
    assert.doesNotMatch(report, /synthetic-fixture-value|PARTIAL_OUTPUT_IS_NOT_A_CLI_ERROR/);
  } finally {
    if (taskId) fixture.adapter.host().stopParent(taskId);
    fixture.releaseParkedIfPresent("A");
    fixture.dispose();
    if (running) await running;
  }
});

test("Loop+ does not reuse a CLI failure after the same subtask succeeds on a new attempt", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  let taskId = "";
  try {
    fixture.queueMain((input, tabId) => {
      taskId = input.loopTaskId ?? "";
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, fixture.attemptCalls.length === 1
        ? { status: "error", failureDetail: "CLI_CONFIG_DENIED" }
        : { status: "end", content: "本次执行成功" });
    });
    fixture.queueMain((input, tabId) => {
      const reviewEventId = currentEventId(input.displayPrompt);
      assert.match(input.modelPrompt, /CLI_CONFIG_DENIED/);
      fixture.publish(input, tabId, { status: "end", content: decision({
        status: "accept", reviewEventId, subtasks: [subtask("A", "src/a.ts")],
        reviews: [{ reviewEventId, acceptance: "failed", subtaskIds: ["A"] }],
      }) });
    });
    fixture.queueMain((input, tabId) => {
      assert.doesNotMatch(input.modelPrompt, /CLI_CONFIG_DENIED/);
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    assert.equal(fixture.attemptCalls.length, 2);
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.equal(fixture.readTask(taskId)?.subTasks[0]?.executionFailure, undefined);
  } finally {
    fixture.dispose();
  }
});

for (const status of ["end", "error", "stopped", null] as const) {
  test(`共享历史缺失时只按本次真实完成状态 ${status} 决定是否关页`, async () => {
    const fixture = createLoopPlusRuntimeFixture({ readRuns: () => [] });
    try {
      fixture.setAttemptAction((input, tabId) => {
        fixture.publish(input, tabId, { status, content: "任务已完成，执行报告已写入本轮报告。" });
      });
      const handle = fixture.adapter.startAttempt({
        taskId: "task-main", subtaskId: "A", attemptId: "attempt-A", title: "A",
        prompt: longPrompt("A", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"], round: 1, targetCli: "codex",
      });
      const result = await handle.promise;
      assert.equal(fixture.closedSubtaskTabs.length, 0);
      if (result.outcome === "completed") await handle.onCompleted?.();
      assert.equal(result.outcome, status === "end" ? "completed" : status === "stopped" ? "stopped" : "failed");
      assert.equal(fixture.closedSubtaskTabs.length, status === "end" ? 1 : 0);
      assert.equal(fixture.completionSubscriptionCount(), 0);
    } finally {
      fixture.dispose();
    }
  });
}

test("迟到的旧 attempt 清理期间新 attempt 保持同一会话但不复用旧标签", async () => {
  const oldTabClose = createDeferred<void>();
  let oldTabId = "";
  const fixture = createLoopPlusRuntimeFixture({ reuseSubtaskTabs: true, beforeCloseSubtaskTab: async tabId => {
    if (tabId === oldTabId) await oldTabClose.promise;
  } });
  try {
    seedMainParent(fixture, "attempt-tab-race");
    const task = fixture.readTask("attempt-tab-race")!;
    task.subTasks = [{ id: "A", title: "A", status: "blocked", continueFromSubtaskId: "A",
      executionSession: { cli: "codex", sessionId: "shared-session", configId: null } }];
    fixture.saveTask(task);

    const first = fixture.adapter.startAttempt({ taskId: task.id, subtaskId: "A", attemptId: "attempt-old", title: "A",
      prompt: longPrompt("A", "src/a.ts"), modelPrompt: "旧 attempt", writeFiles: ["src/a.ts"], continueFromSubtaskId: "A",
      round: 1, targetCli: "codex" });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "旧 attempt 已启动");
    oldTabId = fixture.peekParked("A")!.tabId;
    fixture.finishParked("A", { status: "end", content: "旧 attempt 已完成" });
    assert.equal((await first.promise).outcome, "completed");
    const oldCleanup = first.onCompleted?.();
    await waitForLoopPlus(() => fixture.closeSubtaskTabAttempts.includes(oldTabId), "旧 attempt 开始异步关页");

    const second = fixture.adapter.startAttempt({ taskId: task.id, subtaskId: "A", attemptId: "attempt-new", title: "A",
      prompt: longPrompt("A", "src/a.ts"), modelPrompt: "新 attempt", writeFiles: ["src/a.ts"], continueFromSubtaskId: "A",
      round: 2, targetCli: "codex" });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "新 attempt 已启动");
    const newTabId = fixture.peekParked("A")!.tabId;
    assert.notEqual(newTabId, oldTabId);
    assert.equal(fixture.createdSubtaskTargets[1].sessionId, "shared-session");
    assert.equal(fixture.createdSubtaskTargets[1].reuseExistingTab, false);
    assert.ok(!fixture.closedSubtaskTabs.includes(newTabId));

    fixture.finishParked("A", { status: "end", content: "新 attempt 已完成" });
    assert.equal((await second.promise).outcome, "completed");
    await second.onCompleted?.();
    assert.ok(fixture.closedSubtaskTabs.includes(newTabId));
    assert.ok(!fixture.closedSubtaskTabs.includes(oldTabId));

    oldTabClose.resolve();
    await oldCleanup;
    assert.deepEqual(fixture.closedSubtaskTabs, [newTabId, oldTabId]);
  } finally {
    oldTabClose.resolve();
    fixture.dispose();
  }
});

test("completion subscription and history scan both reject a run owned by another attempt", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: "stale attempt result",
        attemptId: "attempt-old",
      });
    });
    const handle = fixture.adapter.startAttempt({
      taskId: "task-main", subtaskId: "A", attemptId: "attempt-current", title: "A",
      prompt: longPrompt("A", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"], round: 1, targetCli: "codex",
    });
    const result = await handle.promise;
    assert.equal(result.outcome, "failed");
    assert.equal(fixture.closedSubtaskTabs.length, 0);
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    fixture.dispose();
  }
});

for (const hasCompatibleSession of [true, false]) test(`legacy repair ${hasCompatibleSession ? "reuses" : "recreates"} context for ${hasCompatibleSession ? "a compatible" : "a missing"} session`, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    seedMainParent(fixture, "task-main");
    const parent = fixture.readTask("task-main");
    assert.ok(parent);
    parent.subTasks = [{
      id: "A", title: "A", status: "blocked", continueFromSubtaskId: "A",
      ...(hasCompatibleSession ? { executionSession: { cli: "codex", sessionId: "source-session", configId: null } } : {}),
    }];
    fixture.saveTask(parent);
    fixture.setAttemptAction((input, tabId) => fixture.publish(input, tabId, { status: "end", content: "修复完成" }));
    const handle = fixture.adapter.startAttempt({
      taskId: "task-main", subtaskId: "A", attemptId: "legacy-repair", title: "A",
      prompt: "修复原子任务并保留本轮报告", modelPrompt: "仅个人审查报告",
      freshSessionModelPrompt: "原子任务目标和仅个人审查报告", writeFiles: ["src/a.ts"],
      continueFromSubtaskId: "A", round: 1, targetCli: "codex",
    });
    assert.equal((await handle.promise).outcome, "completed");
    const input = fixture.attemptCalls[0];
    assert.ok(input.modelPrompt.includes(hasCompatibleSession ? "仅个人审查报告" : "原子任务目标和仅个人审查报告"));
    assert.equal(fixture.createdSubtaskTargets[0].sessionId, hasCompatibleSession ? "source-session" : null);
    assert.equal(fixture.createdSubtaskTargets[0].reuseExistingTab, hasCompatibleSession);
  } finally {
    fixture.dispose();
  }
});

test("并行调用的完成事件不能替代本次缺失的结果，结束后释放各自订阅", async () => {
  const fixture = createLoopPlusRuntimeFixture({ readRuns: () => [] });
  try {
    const start = (id: string) => fixture.adapter.startAttempt({
      taskId: "task-main", subtaskId: id, attemptId: `attempt-${id}`, title: id,
      prompt: longPrompt(id, `src/${id}.ts`), modelPrompt: "model", writeFiles: [`src/${id}.ts`], round: 1, targetCli: "codex",
    });
    const first = start("A");
    const second = start("B");
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 2, "两个调用均已启动");
    assert.equal(fixture.completionSubscriptionCount(), 2);
    fixture.finishParked("B", { status: "end", content: "B 已完成" });
    assert.equal((await second.promise).outcome, "completed");
    assert.deepEqual(fixture.closedSubtaskTabs, []);
    await second.onCompleted?.();
    assert.equal(fixture.completionSubscriptionCount(), 1);
    fixture.releaseParked("A");
    assert.equal((await first.promise).outcome, "failed");
    assert.deepEqual(fixture.closedSubtaskTabs, [fixture.createdSubtaskTargets[1].tabId]);
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    fixture.dispose();
  }
});

test("完成后共享历史读取异常不影响结果，CLI 收口异常仍为失败且释放订阅", async () => {
  for (const throwsAfterCompletion of [false, true]) {
    let completed = false;
    const fixture = createLoopPlusRuntimeFixture({ readRuns: () => {
      if (completed) throw new Error("共享历史读取失败");
      return [];
    } });
    try {
      fixture.setAttemptAction((input, tabId) => {
        fixture.publish(input, tabId, { status: "end", content: "本次真实完成结果" });
        completed = true;
        if (throwsAfterCompletion) throw new Error("CLI 收口失败");
      });
      const handle = fixture.adapter.startAttempt({
        taskId: "task-main", subtaskId: "A", attemptId: "attempt-A", title: "A",
        prompt: longPrompt("A", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"], round: 1, targetCli: "codex",
      });
      const result = await handle.promise;
      assert.equal(fixture.closedSubtaskTabs.length, 0);
      if (result.outcome === "completed") await handle.onCompleted?.();
      assert.equal(result.outcome, throwsAfterCompletion ? "failed" : "completed");
      assert.equal(result.detail, throwsAfterCompletion ? "CLI 收口失败" : "本次真实完成结果");
      const terminal = fixture.logs.find(({ event }) => event === "loop-plus-subtask-terminal")?.detail as Record<string, unknown>;
      assert.equal(terminal.tabId, fixture.createdSubtaskTargets[0].tabId);
      assert.equal(terminal.attemptId, "attempt-A");
      assert.equal(terminal.hasFinalResponse, true);
      assert.equal(terminal.runStatus, "end");
      assert.equal(terminal.thrown, throwsAfterCompletion);
      assert.equal(terminal.outcome, result.outcome);
      assert.equal(fixture.closedSubtaskTabs.length, throwsAfterCompletion ? 0 : 1);
      assert.equal(fixture.completionSubscriptionCount(), 0);
    } finally {
      fixture.dispose();
    }
  }
});

test("未提供完成事件端口的适配器继续读取历史记录", async () => {
  const fixture = createLoopPlusRuntimeFixture({ observeRunCompletions: false });
  try {
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "兼容历史读取" });
    });
    const handle = fixture.adapter.startAttempt({
      taskId: "task-main", subtaskId: "A", attemptId: "attempt-A", title: "A",
      prompt: longPrompt("A", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"], round: 1, targetCli: "codex",
    });
    const result = await handle.promise;
    assert.equal(fixture.closedSubtaskTabs.length, 0);
    await handle.onCompleted?.();
    assert.deepEqual(result, { outcome: "completed", detail: "兼容历史读取" });
    assert.equal(fixture.closedSubtaskTabs.length, 1);
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    fixture.dispose();
  }
});

test("file-writing attempts receive the actual delivery root while Codex starts in the isolated cwd", async () => {
  const fixture = createLoopPlusRuntimeFixture({ executionRootFactory: () => createLoopSubtaskExecutionRoot(workspace) });
  const workspace = path.join(fixture.rootDir, "delivery workspace");
  try {
    fs.mkdirSync(workspace);
    fixture.setAttemptAction((input, tabId) => {
      assert.notEqual(input.executionCwd, workspace);
      assert.equal(input.isolateProjectInstructions, true);
      assert.ok(input.modelPrompt.includes(JSON.stringify(workspace)));
      fixture.publish(input, tabId, { status: "end", content: "已核对交付位置" });
    });
    const attempt = fixture.adapter.startAttempt({
      taskId: "task-main", subtaskId: "A", attemptId: "attempt-A", title: "根目录交付", round: 1,
      prompt: "新增文件", modelPrompt: "新增文件", writeFiles: ["Sample.java"], targetCli: "codex",
    });
    assert.equal((await attempt.promise).outcome, "completed");
  } finally {
    fixture.dispose();
  }
});

for (const configId of [null, "active-profile"]) {
for (const continuationKind of ["repair", "follow-up"] as const) {
  test(`Loop+ ${continuationKind} with ${configId ?? "no profile"} restores the original session after its tab was closed`, async () => {
    const fixture = createLoopPlusRuntimeFixture({ configId });
    const nextSubtaskId = continuationKind === "repair" ? "A" : "B";
    let taskId = "";
    try {
      fixture.queueMain((input, tabId) => {
        taskId = input.loopTaskId ?? "";
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
      });
      fixture.queueMain(async (input, tabId) => {
        await waitForLoopPlus(() => fixture.closedSubtaskTabs.includes(fixture.createdSubtaskTargets[0].tabId), "复用会话前原子任务标签已关闭");
        assert.equal(fixture.readTask(taskId)?.subTasks.find((item) => item.id === "A")?.executionSession?.sessionId, "original-subtask-thread");
        fixture.publish(input, tabId, { status: "end", content: decision({
          status: "accept", reviewEventId: currentEventId(input.displayPrompt),
          reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: continuationKind === "repair" ? "failed" : "passed", subtaskIds: [nextSubtaskId] }],
          subtasks: [{ ...subtask(nextSubtaskId, "src/a.ts"), ...(continuationKind === "follow-up" ? { continueFromSubtaskId: "A" } : {}) }],
        }) });
      });
      fixture.queueMain((input, tabId) => {
        fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
      });
      fixture.setAttemptAction((input, tabId) => {
        const target = fixture.createdSubtaskTargets.find((item) => item.tabId === tabId);
        assert.ok(target);
        if (tabId === fixture.createdSubtaskTargets[0].tabId) {
          assert.equal(target.sessionId, null);
          target.sessionId = "original-subtask-thread";
        } else {
          assert.equal(target.sessionId, "original-subtask-thread");
        }
        fixture.publish(input, tabId, { status: "end", content: `${input.loopSubtaskId} 已执行并汇报` });
      });
      await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      assert.equal(fixture.readTask(taskId)?.status, "completed");
      assert.equal(fixture.createdSubtaskTargets.length, 2);
      assert.equal(fixture.attemptCalls[1]?.loopSubtaskConfigId ?? null, configId);
      assert.deepEqual(fixture.attemptCalls.map((input) => input.loopSubtaskId), ["A", nextSubtaskId]);
      assert.ok(fixture.attemptCalls.every((input) => input.loopAttemptId));
      assert.notEqual(fixture.attemptCalls[0].loopAttemptId, fixture.attemptCalls[1].loopAttemptId);
      assert.equal(fixture.readTask(taskId)?.subTasks.find((item) => item.id === nextSubtaskId)?.executionSession?.configId, configId);
      assert.notEqual(fixture.createdSubtaskTargets[0].tabId, fixture.createdSubtaskTargets[1].tabId);
      assert.equal(fixture.readTask(taskId)?.subTasks.find((item) => item.id === nextSubtaskId)?.executionSession?.sessionId, "original-subtask-thread");
    } finally {
      fixture.dispose();
    }
  });
}
}

test("Grok Loop+ restores legacy sessions when possible and continues safely when their cwd is missing", async () => {
  let legacyCwd = "";
  const fixture = createLoopPlusRuntimeFixture({ configId: "profile",
    findLegacyGrokExecutionCwd: async (sessionId) => sessionId === "legacy-session" ? legacyCwd : null,
    executionRootFactory: (rootId, _useWorkspaceCwd, previousCwd) => {
    assert.ok(rootId);
    const workspace = path.join(fixture.rootDir, "workspace");
    return createLoopSubtaskExecutionRoot(workspace, { persistentCwd: previousCwd ?? resolveGrokLoopExecutionCwd(workspace, rootId, fixture.rootDir) });
  } });
  try {
    const workspace = path.join(fixture.rootDir, "workspace");
    fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "AGENTS.md"), "private project instructions");
    fixture.saveTask({ id: "grok-task", cli: "codex", status: "running", workspaceKey: "workspace", subTasks: [
      { id: "first", title: "首轮", status: "running" },
      { id: "next", title: "修补", status: "running" },
      { id: "further", title: "续接", status: "running" },
      { id: "independent", title: "独立", status: "running" },
      { id: "legacy-found", title: "可恢复旧会话", status: "running", executionSession: { cli: "grok", configId: "profile", sessionId: "legacy-session" } },
      { id: "legacy-missing", title: "目录缺失旧会话", status: "running", executionSession: { cli: "grok", configId: "profile", sessionId: "legacy-session-missing" } },
    ] } as LoopTaskRecord);
    legacyCwd = path.join(fixture.rootDir, "sinitek-loop-subtask-Ab12Cd");
    fs.mkdirSync(legacyCwd);
    const seen: string[] = [];
    const resumeIds: Array<string | null | undefined> = [];
    fixture.setAttemptAction((input, tabId) => {
      const target = fixture.createdSubtaskTargets.find((value) => value.tabId === tabId)!;
      if (input.loopSubtaskId !== "legacy-missing") assert.equal(input.grokLoopResumeSessionId, target.sessionId);
      assert.ok(input.executionCwd);
      assert.equal(fs.existsSync(path.join(input.executionCwd, "AGENTS.md")), false);
      assert.equal(fs.statSync(path.join(input.executionCwd, "src")).isDirectory(), true);
      seen.push(input.executionCwd);
      resumeIds.push(input.grokLoopResumeSessionId);
      target.sessionId = input.grokLoopResumeSessionId ?? `${input.loopSubtaskId}-session`;
      fixture.publish(input, tabId, { status: "end", content: "完成" });
    });
    const run = async (subtaskId: string, round: number, continueFromSubtaskId?: string) => {
      const handle = fixture.adapter.startAttempt({ taskId: "grok-task", subtaskId, attemptId: `attempt-${round}`, continueFromSubtaskId,
        targetCli: "grok", title: subtaskId, prompt: "继续", modelPrompt: "继续", writeFiles: [], round });
      const result = await handle.promise;
      if (result.outcome === "completed") await handle.onCompleted?.();
      return result;
    };
    assert.equal((await run("first", 1)).outcome, "completed");
    const initial = fs.statSync(seen[0], { bigint: true });
    assert.deepEqual(fs.readdirSync(seen[0]), []);
    fs.writeFileSync(path.join(workspace, "new.txt"), "new workspace entry");
    assert.equal((await run("first", 2)).outcome, "completed");
    assert.equal((await run("next", 3, "first")).outcome, "completed");
    assert.equal((await run("further", 4, "next")).outcome, "completed");
    assert.equal((await run("independent", 5)).outcome, "completed");
    assert.deepEqual(seen.slice(0, 4), Array(4).fill(seen[0]));
    assert.notEqual(seen[4], seen[0]);
    assert.equal(fs.statSync(seen[0], { bigint: true }).ino, initial.ino);
    assert.deepEqual(fs.readdirSync(seen[0]), []);
    const [first, next, further, independent] = fixture.readTask("grok-task")!.subTasks;
    assert.ok(first.executionSession?.grokExecutionRootId);
    assert.deepEqual(next.executionSession, first.executionSession);
    assert.deepEqual(further.executionSession, first.executionSession);
    assert.notEqual(independent.executionSession?.grokExecutionRootId, first.executionSession.grokExecutionRootId);
    assert.equal((await run("legacy-found", 6)).outcome, "completed");
    const foundSession = fixture.readTask("grok-task")!.subTasks[4].executionSession;
    assert.equal(seen[5], legacyCwd);
    assert.equal(resumeIds[5], "legacy-session");
    assert.equal(foundSession?.sessionId, "legacy-session");
    assert.equal(foundSession?.grokExecutionCwd, legacyCwd);
    assert.ok(foundSession?.grokExecutionRootId);
    assert.equal((await run("legacy-missing", 7)).outcome, "completed");
    const fallbackCwd = seen[6];
    assert.notEqual(fallbackCwd, legacyCwd);
    assert.equal(resumeIds[6], null);
    assert.match(fixture.attemptCalls[6].displayPrompt, /升级兼容/);
    assert.match(fixture.attemptCalls[6].modelPrompt, /不要假定已继承旧对话/);
    const fallbackSession = fixture.readTask("grok-task")!.subTasks[5].executionSession;
    assert.equal(fallbackSession?.sessionId, "legacy-missing-session");
    assert.ok(fallbackSession?.grokExecutionRootId);
    assert.equal((await run("legacy-missing", 8)).outcome, "completed");
    assert.equal(seen[7], fallbackCwd);
    assert.equal(resumeIds[7], "legacy-missing-session");
    fs.writeFileSync(path.join(seen[0], "unknown.txt"), "preserve");
    assert.match((await run("first", 9)).detail ?? "", /已保留现场/);
    assert.equal(seen.length, 8);
    assert.equal(fs.readFileSync(path.join(seen[0], "unknown.txt"), "utf8"), "preserve");
  } finally { fixture.dispose(); }
});

function prompt(text = "ship the feature") {
  return {
    displayPrompt: text,
    modelPrompt: text,
    contextTags: [] as string[],
    model: "main-model",
    loopMainModel: "main-model",
    loopSubtaskModel: "sub-model",
    loopMainThinkingMode: "low" as const,
    loopSubtaskThinkingMode: "low" as const,
  };
}

for (const compactFails of [false, true]) {
  test(`Loop+ 提交汇报及完成事件后、后台压缩${compactFails ? "失败" : "成功"}前关闭子任务标签`, { timeout: 3000 }, async () => {
    const fixture = createLoopPlusRuntimeFixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const sessionId = `completion-order-${compactFails}`;
    let taskId = "";
    let compactStarted = false;
    try {
      fixture.queueMain((input, tabId) => {
        taskId = input.loopTaskId!;
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
      });
      fixture.queueMain((input, tabId) => {
        fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
      });
      fixture.setAttemptAction((input, tabId) => {
        fixture.createdSubtaskTargets.find((target) => target.tabId === tabId)!.sessionId = sessionId;
        fixture.publish(input, tabId, { status: "end", content: "本轮子任务已完成" });
        loopSubtaskAutoCompactions.defer(input, { cli: "codex", tabId, sessionId }, async () => {
          assert.match(reportText(fixture.rootDir), /Attempt result/);
          assert.equal(fixture.readTask(taskId)?.subTasks.find((item) => item.id === "A")?.status, "completed");
          compactStarted = true;
          assert.deepEqual(fixture.closedSubtaskTabs, [tabId]);
          const snapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
          assert.equal(snapshot.seenAttempts.find((attempt) => attempt.attemptId === input.loopAttemptId)?.outcome, "completed");
          await gate;
          if (compactFails) throw new Error("受控压缩失败");
        });
      });
      await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      assert.equal(fixture.readTask(taskId)?.status, "completed");
      assert.equal(compactStarted, true);
      assert.deepEqual(fixture.closedSubtaskTabs, [fixture.createdSubtaskTargets[0].tabId]);
      release();
      await loopSubtaskAutoCompactions.wait("codex", sessionId);
      assert.deepEqual(fixture.closedSubtaskTabs, [fixture.createdSubtaskTargets[0].tabId]);
    } finally {
      release();
      await loopSubtaskAutoCompactions.wait("codex", sessionId);
      fixture.dispose();
    }
  });
}

test("Loop+ 汇报落盘失败时保留完成标签且取消压缩", { timeout: 3000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  const sessionId = "report-failure-retains-tab";
  let taskId = "";
  try {
    fixture.setReportFailure("受控报告落盘失败");
    fixture.queueMain((input, tabId) => {
      taskId = input.loopTaskId!;
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "执行完成" });
      loopSubtaskAutoCompactions.defer(input, { cli: "codex", tabId, sessionId }, async () => assert.fail("未回报成功不得压缩"));
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await loopSubtaskAutoCompactions.wait("codex", sessionId);
    assert.equal(fixture.readTask(taskId)?.status, "error");
    assert.deepEqual(fixture.closedSubtaskTabs, []);
  } finally {
    fixture.dispose();
  }
});

test("Loop+ 按沟通报告验收：首次验证失败，原子任务返工通过，两次最终回复只给结论", { timeout: 8000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  const checksumLanguage = /sha-?256|checksum|校验和清单|十六进制摘要/iu;
  const exitCodes: number[] = [];
  const reportPaths: string[] = [];
  try {
    fs.writeFileSync(path.join(fixture.rootDir, "verify.cjs"),
      "const value = require('node:fs').readFileSync('result.txt', 'utf8'); process.exit(value === '42' ? 0 : 7);");
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, {
      status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "result.txt")] }),
    }));
    fixture.setAttemptAction((input, tabId) => {
      const reportPath = /^Attempt report file: (.+)$/mu.exec(input.modelPrompt)?.[1];
      assert.ok(reportPath);
      assert.match(input.modelPrompt, /最终回复简述本次结论/);
      assert.doesNotMatch(input.modelPrompt, checksumLanguage);
      fs.writeFileSync(path.join(fixture.rootDir, "result.txt"), reportPaths.length === 0 ? "41" : "42");
      const result = spawnSync(process.execPath, ["verify.cjs"], { cwd: fixture.rootDir });
      assert.ifError(result.error);
      assert.notEqual(result.status, null);
      fs.appendFileSync(reportPath, `\n验证 result.txt：node verify.cjs，退出码 ${result.status}。\n`);
      reportPaths.push(reportPath);
      fixture.publish(input, tabId, { status: "end", content: result.status === 0 ? "复验通过。" : "交付未通过验证。" });
    });
    for (let i = 0; i < 2; i++) {
      fixture.queueMain((input, tabId) => {
        const child = fixture.readTask(input.loopTaskId!)!.subTasks.find(item => item.id === "A")!;
        const report = fs.readFileSync(child.communicationFile!, "utf8");
        const evidence = /node verify\.cjs，退出码 (\d+)。/u.exec(report);
        assert.ok(evidence);
        assert.doesNotMatch(child.summary ?? "", /verify\.cjs|退出码/u);
        const code = Number(evidence[1]);
        exitCodes.push(code);
        const reviewEventId = currentEventId(input.displayPrompt);
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "accept", reviewEventId,
          reviews: [{ reviewEventId, acceptance: code === 0 ? "passed" : "failed", reason: evidence[0],
            ...(code === 0 ? {} : { repairGuidance: "将 result.txt 修正为 42 并复验。" }) }],
        }) });
      });
    }
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: completedDecision() }));
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    const task = fixture.readTask(fixture.createdTaskIds[0])!;
    assert.deepEqual(exitCodes, [7, 0]);
    assert.equal(new Set(reportPaths).size, 2);
    assert.deepEqual(createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot().seenAttempts.map(item => item.acceptance), ["failed", "passed"]);
    assert.equal(task.status, "completed");
  } finally { fixture.dispose(); }
});

function reportText(rootDir: string): string {
  const commDir = path.join(rootDir, "comm");
  if (!fs.existsSync(commDir)) {
    return "";
  }
  const chunks: string[] = [];
  const stack = [commDir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else {
        chunks.push(fs.readFileSync(fullPath, "utf8"));
      }
    }
  }
  return chunks.join("\n");
}

test("model switch applies persisted routing and thinking to the next calls, not the active invocation", async () => {
  const fixture = createLoopPlusRuntimeFixture({
    resolveThinkingMode: (input, _cli, role) => role === "main" ? input.loopMainThinkingMode : input.loopSubtaskThinkingMode,
  });
  try {
    fixture.queueMain(async (input, tabId) => {
      assert.equal(input.model, "main-model");
      assert.equal(input.thinkingModeOverride, "low");
      await fixture.holdMain();
      assert.equal(input.model, "main-model");
      assert.equal(input.thinkingModeOverride, "low");
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("changed", "src/changed.ts")] }) });
    });
    fixture.queueMain((input, tabId) => {
      assert.equal(input.model, "new-main");
      assert.equal(input.thinkingModeOverride, "xhigh");
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.modelPrompt)) });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.mainCalls.length === 1, "first main invocation");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    const record = fixture.readTask(taskId)!;
    fixture.saveTask({ ...record, modelRouting: { main: { model: "new-main" }, subtask: { model: "new-child" } },
      originProfile: { configId: "config", mainThinkingMode: "xhigh", subtaskThinkingMode: "max" },
    });
    fixture.releaseHeldMain();
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("changed"), "changed model child invocation");
    assert.equal(fixture.attemptCalls[0].model, "new-child");
    assert.equal(fixture.attemptCalls[0].thinkingModeOverride, "max");
    fixture.finishParked("changed", { status: "end", content: "已完成" });
    await running;
    assert.equal(fixture.mainCalls[1].model, "new-main");
    assert.equal(fixture.refusals.length, 0);
  } finally {
    fixture.dispose();
  }
});

for (const preserveLoopOrigin of [true, false]) {
  test(`explicit continuation ${preserveLoopOrigin ? "preserves task routing from group chat" : "persists the main tab selection"}`, async () => {
    const fixture = createLoopPlusRuntimeFixture({
      configId: "current-config",
      assertNewTaskModeAvailable: () => { throw new Error("existing continuation must not request new-task authority"); },
    });
    try {
      const task: import("../../loopTaskStore").LoopTaskRecord = {
        id: "resume-models", cli: "codex", workspaceKey: "workspace", taskStoreFile: fixture.storeFile,
        rootPrompt: "完成任务", schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 2 }).snapshot(),
        status: "stopped", createdAt: Date.now(), updatedAt: Date.now(), maxRounds: 20, currentRound: 0,
        communicationDir: path.join(fixture.rootDir, "comm"), mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
        subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
        modelRouting: { main: { model: "stored-main" }, subtask: { model: "stored-child" } },
        originProfile: { configId: "current-config", mainThinkingMode: "xhigh", subtaskThinkingMode: "max" },
      };
      fixture.saveTask(task);
      fixture.queueMain((input, tabId) => {
        assert.equal(input.model, preserveLoopOrigin ? "stored-main" : "main-model");
        assert.equal(input.loopMainThinkingMode, preserveLoopOrigin ? "xhigh" : "low");
        fixture.publish(input, tabId, { status: "end", content: completedDecision() });
      });
      await fixture.adapter.runEventDriven(prompt(), { resumeTaskId: task.id, resumeRequested: true, preserveLoopOrigin }, fixture.target);
      assert.equal(fixture.readTask(task.id)?.status, "completed");
      assert.equal(fixture.readTask(task.id)?.modelRouting?.main.model, preserveLoopOrigin ? "stored-main" : "main-model");
      assert.equal(fixture.readTask(task.id)?.modelRouting?.subtask.model, preserveLoopOrigin ? "stored-child" : "sub-model");
      assert.equal(fixture.readTask(task.id)?.originProfile?.mainThinkingMode, preserveLoopOrigin ? "xhigh" : "low");
      assert.equal(fixture.readTask(task.id)?.originProfile?.subtaskThinkingMode, preserveLoopOrigin ? "max" : "low");
    } finally {
      fixture.dispose();
    }
  });
}

test("rechecks host Loop+ authority after a stale resume candidate disappears during runner wait", async () => {
  for (const enabled of [false, true]) {
    let modeEnabled = true;
    let capturedCandidate: LoopTaskRecord | null = null;
    const fixture = createLoopPlusRuntimeFixture({
      taskPersistence: createMemoryTaskPersistence(),
      assertNewTaskModeAvailable: () => assertModeAvailable("loop_plus", { loopPlusEnabled: modeEnabled }),
    });
    try {
      const candidate: LoopTaskRecord = {
        id: "resume-candidate", cli: "codex", workspaceKey: "workspace", taskStoreFile: fixture.storeFile,
        sessionId: fixture.target.sessionId,
        rootPrompt: "原任务", schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 2 }).snapshot(),
        status: "stopped", createdAt: Date.now(), updatedAt: Date.now(), maxRounds: 20, currentRound: 0,
        communicationDir: path.join(fixture.rootDir, "comm"), mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
        subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
      };
      fixture.saveTask(candidate);
      capturedCandidate = fixture.readTask(candidate.id);
      assert.equal(capturedCandidate?.id, candidate.id);
      if (enabled) {
        fixture.queueMain((input, tabId) => {
          fixture.publish(input, tabId, { status: "end", content: completedDecision() });
        });
      }
      const wait = createDeferred<void>();
      const dispatchAfterRunnerWait = (async () => {
        await wait.promise;
        fixture.removeTask(capturedCandidate!.id);
        modeEnabled = enabled;
        return fixture.adapter.runEventDriven(prompt("继续已失效候选"), {
          resumeTaskId: capturedCandidate!.id,
          resumeCandidate: capturedCandidate,
          resumeRequested: true,
          schedulingMode: "event_driven",
        }, fixture.target);
      })();
      wait.resolve();
      if (enabled) {
        assert.equal(await dispatchAfterRunnerWait, true);
        assert.equal(fixture.createdTaskIds.length, 1, "enabled mode keeps the legacy new-root fallback");
        assert.equal(fixture.mainCalls.length, 1, "the enabled fallback reaches the normal Loop+ main runner");
      } else {
        await assert.rejects(dispatchAfterRunnerWait, /Loop\+已在工具设置中关闭/);
        assert.equal(fixture.createdTaskIds.length, 0);
        assert.equal(fixture.mainCalls.length, 0);
        assert.equal(fixture.attemptCalls.length, 0);
        assert.equal(fixture.rootsCreated.length, 0);
      }
    } finally {
      fixture.dispose();
    }
  }
});

test("stale Loop+ fallback rejects unknown, retired, incompatible, preserved and unreadable candidates", async () => {
  for (const kind of ["unknown", "retired", "workspace", "cli", "session", "preserved", "config-lock", "read-failure", "identity-lock"] as const) {
    const persistence = createMemoryTaskPersistence();
    const fixture = createLoopPlusRuntimeFixture({
      taskPersistence: kind === "read-failure" || kind === "identity-lock" ? { ...persistence,
        read: (_taskId, options) => { options?.onUnavailable?.(kind === "identity-lock" ? "identity-lock-present" : "store-read-rejected"); return null; },
      } : persistence,
      assertNewTaskModeAvailable: () => undefined,
    });
    try {
      const candidate: LoopTaskRecord = {
        id: `candidate-${kind}`, cli: kind === "cli" ? "claude" : "codex",
        workspaceKey: kind === "workspace" ? "different-workspace" : "workspace", sessionId: fixture.target.sessionId,
        taskStoreFile: fixture.storeFile, rootPrompt: "原任务", schedulingMode: "event_driven",
        loopPlus: createLoopPlusScheduler({ maxConcurrency: 2 }).snapshot(), status: "stopped",
        createdAt: Date.now(), updatedAt: Date.now(), maxRounds: 20, currentRound: 0,
        communicationDir: path.join(fixture.rootDir, "comm"), mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
        subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
      };
      const retiredCandidate = kind === "retired" ? { ...candidate, department: {} } as LoopTaskRecord : candidate;
      const configLockCandidate = kind === "config-lock" ? { ...candidate,
        mainAiLastFailureCode: RUNTIME_CONFIG_LOCK_TIMEOUT, mainAiLastFailureMessage: RUNTIME_CONFIG_LOCK_TIMEOUT_MESSAGE,
      } : candidate;
      const resumeCandidate = kind === "unknown" || kind === "read-failure" || kind === "identity-lock"
        ? undefined : kind === "retired" ? retiredCandidate : configLockCandidate;
      if (kind !== "read-failure" && kind !== "unknown") {
        fixture.saveTask(candidate);
        fixture.removeTask(candidate.id);
      }
      const handled = await fixture.adapter.runEventDriven(prompt("继续"), {
        resumeTaskId: candidate.id,
        ...(resumeCandidate ? { resumeCandidate } : {}),
        resumeRequested: true,
        ...(kind === "preserved" ? { preserveLoopOrigin: true } : {}),
        schedulingMode: "event_driven",
      }, kind === "session" ? { ...fixture.target, sessionId: "different-session" } : fixture.target);
      assert.equal(handled, true, kind);
      assert.deepEqual(fixture.createdTaskIds, [], kind);
      assert.equal(fixture.mainCalls.length, 0, kind);
      assert.equal(fixture.attemptCalls.length, 0, kind);
    } finally {
      fixture.dispose();
    }
  }
});

test("valid Loop+ continuation remains available while new Loop+ mode is disabled", async () => {
  let authorityChecks = 0;
  const fixture = createLoopPlusRuntimeFixture({
    taskPersistence: createMemoryTaskPersistence(),
    assertNewTaskModeAvailable: () => { authorityChecks += 1; throw new Error("disabled new-task mode"); },
  });
  try {
    const task: LoopTaskRecord = {
      id: "valid-resume", cli: "codex", workspaceKey: "workspace", taskStoreFile: fixture.storeFile,
      rootPrompt: "原 Loop+ 任务", schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 2 }).snapshot(),
      status: "stopped", createdAt: Date.now(), updatedAt: Date.now(), maxRounds: 20, currentRound: 0,
      communicationDir: path.join(fixture.rootDir, "comm"), mainCommunicationFile: path.join(fixture.rootDir, "main.md"),
      subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
    };
    fixture.saveTask(task);
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision() });
    });
    assert.equal(await fixture.adapter.runEventDriven(prompt("继续原 Loop+"), {
      resumeTaskId: task.id, resumeRequested: true, schedulingMode: "event_driven",
    }, fixture.target), true);
    assert.equal(authorityChecks, 0);
    assert.equal(fixture.createdTaskIds.length, 0);
    assert.equal(fixture.mainCalls.length, 1);
  } finally {
    fixture.dispose();
  }
});

for (const configureDuringMain of [false, true]) {
  test(`adapter starts ten independent subtasks with the dispatch limit configured ${configureDuringMain ? "during the main call" : "before startup"}`, async () => {
    let maximum = configureDuringMain ? 6 : 10;
    const fixture = createLoopPlusRuntimeFixture({ decisionSubtaskMax: () => maximum });
    try {
      fixture.queueMain(async (input, tabId) => {
        assert.match(input.modelPrompt ?? "", new RegExp(`Scheduler concurrency limit: ${maximum}`));
        maximum = 10;
        fixture.publish(input, tabId, {
          status: "end",
          content: decision({
            status: "dispatch",
            subtasks: Array.from({ length: 10 }, (_, index) => subtask(`item-${index}`, `src/item-${index}.ts`)),
          }),
        });

      });
      const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 10, "ten independent attempts started");
      const taskId = fixture.mainCalls[0].loopTaskId ?? "";
      const snapshot = fixture.readTask(taskId)?.loopPlus as import("../../loopPlusScheduler").LoopPlusSchedulerSnapshot;
      assert.equal(snapshot.maxConcurrency, 10);
      assert.equal(snapshot.running.length, 10);
      assert.equal(snapshot.pending.length, 0);
      fixture.adapter.host().stopParent(taskId);
      await running;
    } finally {
      fixture.dispose();
    }
  });
}

test("Loop+ does not carry a stale configuration snapshot through task dispatch", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain((input, tabId) => {
      assert.equal("configSelections" in input, false);
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }) });
    });
    fixture.queueMain((input, tabId) => {
      assert.equal("configSelections" in input, false);
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    fixture.setAttemptAction((input, tabId) => {
      assert.equal("configSelections" in input, false);
      fixture.publish(input, tabId, { status: "end", content: "已完成所见配置任务" });
    });
    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.attemptCalls.length, 1);
  } finally { fixture.dispose(); }
});

test("adapter creates only the normal user prompt bubble in a subtask conversation", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  let messages: ReturnType<typeof fixture.getMessages> = [];
  try {
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }),
      });
    });
    fixture.setAttemptAction((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "A attempt result" });
      messages = fixture.getMessages(tabId).slice();
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: completedDecision(currentEventId(input.displayPrompt)),
      });
    });

    await fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);

    const subtaskTarget = fixture.createdSubtaskTargets[0];
    assert.ok(subtaskTarget);
    assert.equal(subtaskTarget.loopTaskId, fixture.mainCalls[0]?.loopTaskId);
    assert.equal(subtaskTarget.loopSubtaskId, "A");
    const displayPrompt = fixture.attemptCalls[0]?.displayPrompt;
    assert.ok(displayPrompt?.includes(longPrompt("A", "src/a.ts")));
    const promptMessages = messages.filter((message) => message.content === displayPrompt);
    assert.equal(promptMessages.length, 1);
    assert.equal(promptMessages[0]?.role, "user");
    assert.equal(promptMessages[0]?.taskRole, "subtask");
    assert.equal(promptMessages[0]?.loopTaskId, fixture.mainCalls[0]?.loopTaskId);
    assert.equal(promptMessages[0]?.loopRound, fixture.attemptCalls[0]?.loopRound);
    assert.equal(promptMessages[0]?.loopSubtaskId, "A");
    assert.equal(typeof fixture.attemptCalls[0]?.loopAttemptId, "string");
    assert.equal(promptMessages[0]?.loopAttemptId, fixture.attemptCalls[0]?.loopAttemptId);
    assert.equal(messages.find((message) => message.role === "assistant")?.loopAttemptId, fixture.attemptCalls[0]?.loopAttemptId);
    assert.equal(messages.some((message) => message.role === "system"), false);
    assert.equal(fixture.getMessages(fixture.target.tabId).filter((message) => (
      message.role === "user" && message.content === fixture.mainCalls[0]?.displayPrompt
    )).length, 1);
    assert.equal(fixture.completionMessages[0]?.task.status, "completed");
  } finally {
    fixture.dispose();
  }
});

test("adapter runs A review while B is live, then refreshes current and queued finishes", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")],
        }),
      });
    });
    let reviewPrompt = "";
    fixture.queueMain(async (input, tabId) => {
      reviewPrompt = input.displayPrompt;
      await fixture.holdMain();
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "wait", subtasks: [] }) });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 2, "both attempts");
    fixture.finishParked("A", { status: "end", content: "A attempt result" });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "one review");
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.parkedSubtaskIds().includes("B"), true);
    const taskId = fixture.mainCalls[0].loopTaskId ?? "";
    const duringReview = fixture.readTask(taskId);
    assert.equal(duringReview?.loopPlus && (duringReview.loopPlus as { currentReview?: { subtaskId?: string } }).currentReview?.subtaskId, "A");
    fixture.finishParked("B", { status: "end", content: "B attempt result" });
    await waitForLoopPlus(() => fixture.refreshes.some((item) => {
      const snapshot = item.snapshot;
      return item.taskId === taskId
        && snapshot?.currentReview?.subtaskId === "A"
        && snapshot.reviewQueue.some((queued) => queued.subtaskId === "B");
    }), "refresh current and queue");
    const stored = fixture.readTask(taskId);
    const snapshot = stored?.loopPlus as { currentReview?: { subtaskId?: string }; reviewQueue?: Array<{ subtaskId?: string }> };
    assert.equal(snapshot.currentReview?.subtaskId, "A");
    assert.equal(snapshot.reviewQueue?.some((item) => item.subtaskId === "B"), true);
    assert.equal(reviewPrompt.includes("subtask=A"), true);
    const report = reportText(fixture.rootDir);
    assert.equal(report.includes("## Attempt result"), true);
    assert.equal(report.includes("outcome: completed"), true);
    assert.equal(report.includes("A attempt result"), true);
    assert.equal(stored?.schedulingMode, "event_driven");
    assert.equal(fixture.adapter.getLivePrompt(taskId)?.displayPrompt, "ship the feature");
    running.catch(() => undefined);
  } finally {
    fixture.dispose();
  }
});

test("adapter accepts A by adding C while B keeps running and does not call main again", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")],
        }),
      });
    });
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "accept",
          reviewEventId: currentEventId(input.displayPrompt),
          reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: "passed" }],
          independentSubtaskIds: ["C"],
          subtasks: [subtask("C", "src/c.ts")],
        }),
      });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "A started");
    fixture.finishParked("A", { status: "end", content: "A done" });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("C"), "C started");
    assert.deepEqual(fixture.parkedSubtaskIds().sort(), ["B", "C"]);
    assert.equal(fixture.mainCalls.length, 2);
    const taskId = fixture.mainCalls[0].loopTaskId ?? "";
    const snapshot = fixture.readTask(taskId)?.loopPlus as { running?: Array<{ subtaskId?: string }> };
    assert.equal(snapshot.running?.some((item) => item.subtaskId === "B"), true);
    assert.equal(snapshot.running?.some((item) => item.subtaskId === "C"), true);
    running.catch(() => undefined);
  } finally {
    fixture.dispose();
  }
});

test("adapter accept without new work does not call the main AI while another attempt is running", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")],
        }),
      });
    });
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "accept",
          reviewEventId: currentEventId(input.displayPrompt),
          subtasks: [],
          reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: "passed" }],
        }),
      });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "A started");
    fixture.finishParked("A", { status: "end", content: "A done" });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "review returned");
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 1, "only B remains");
    assert.deepEqual(fixture.parkedSubtaskIds(), ["B"]);
    assert.equal(fixture.mainCalls.length, 2);
    running.catch(() => undefined);
  } finally {
    fixture.dispose();
  }
});

test("adapter enforces write conflicts and the supplied concurrency limit", async () => {
  const conflict = createLoopPlusRuntimeFixture();
  const limited = createLoopPlusRuntimeFixture({ maxConcurrency: 1 });
  try {
    conflict.queueMain(async (input, tabId) => {
      conflict.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src\\shared.ts", "shared"), subtask("B", "src/shared.ts", "shared")],
        }),
      });
    });
    const conflictRun = conflict.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, conflict.target);
    await waitForLoopPlus(() => conflict.parkedSubtaskIds().length === 1, "conflict started one");
    assert.deepEqual(conflict.parkedSubtaskIds(), ["A"]);
    const conflictTask = conflict.readTask(conflict.mainCalls[0].loopTaskId ?? "");
    const conflictSnapshot = conflictTask?.loopPlus as { pending?: Array<{ subtaskId?: string }> };
    assert.equal(conflictSnapshot.pending?.some((item) => item.subtaskId === "B"), true);
    conflictRun.catch(() => undefined);

    limited.queueMain(async (input, tabId) => {
      limited.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")],
        }),
      });
    });
    const limitedRun = limited.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, limited.target);
    await waitForLoopPlus(() => limited.parkedSubtaskIds().length === 1, "concurrency started one");
    assert.deepEqual(limited.parkedSubtaskIds(), ["A"]);
    const limitedSnapshot = limited.readTask(limited.mainCalls[0].loopTaskId ?? "")?.loopPlus as { pending?: Array<{ subtaskId?: string }>; running?: unknown[] };
    assert.equal(limitedSnapshot.running?.length, 1);
    assert.equal(limitedSnapshot.pending?.some((item) => item.subtaskId === "B"), true);
    limitedRun.catch(() => undefined);
  } finally {
    conflict.dispose();
    limited.dispose();
  }
});

test("adapter keeps a late sibling finish from turning the parent completed", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")],
        }),
      });
    });
    fixture.queueMain(async (input, tabId) => {
      fixture.finishParked("B", { status: "end", content: "B late result" });
      await waitForLoopPlus(() => !fixture.parkedSubtaskIds().includes("B"), "B finished during review");
      fixture.publish(input, tabId, {
        status: "end",
        content: completedDecision(currentEventId(input.displayPrompt)),
      });
    });
    fixture.queueMain(async () => {
      await fixture.holdMain();
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "A started");
    fixture.finishParked("A", { status: "end", content: "A result" });
    await waitForLoopPlus(() => fixture.mainCalls.length >= 3, "B review started");
    const task = fixture.readTask(fixture.mainCalls[0].loopTaskId ?? "");
    assert.notEqual(task?.status, "completed");
    assert.equal(fixture.mainCalls[2].displayPrompt.includes("subtask=B"), true);
    running.catch(() => undefined);
  } finally {
    fixture.dispose();
  }
});

test("adapter appends main-task completion messages only after Loop+ is persisted completed", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "completed",
          answerConclusion: "主任务已完成。",
          finalSummary: "已完成实现并通过验收。",
          acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
          requirementCoverage: [{ name: "范围", passed: true }],
        }),
      });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.completionMessages.length === 1, "main-task completion message");
    const completion = fixture.completionMessages[0];
    assert.ok(completion);
    assert.equal(completion.target.tabId, fixture.target.tabId);
    assert.equal(completion.task.status, "completed");
    assert.equal(completion.task.answerConclusion, "主任务已完成。");
    assert.equal(completion.task.finalSummary, "已完成实现并通过验收。");
    assert.equal(fixture.hostMessages.filter((message) => message === "loop-plus-completed").length, 1);
    await running;
  } finally {
    fixture.dispose();
  }
});

test("recovery owners contend on the persisted task lock and active attempt identity stays exact", async t => {
  const ownershipDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-recovery-identity-"));
  t.after(() => fs.rmSync(ownershipDirectory, { recursive: true, force: true }));
  const { createLoopPlusHostOwnership } = await import("../../loopPlusHostOwnership");
  const identityCatalog = await import("../../loopTaskIdentityCatalog");
  identityCatalog.initializeLoopTaskLockRecovery("loop-plus-runtime-integration");
  const records = createMemoryTaskPersistence();
  const committedReservations = new Map<string, number>();
  const persistence = {
    ...records,
    commitOrdinaryRun: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
      const previous = records.read(expected.id)?.subTasks.find(item => item.id === "repair")?.launchReservation;
      const saved = records.commitOrdinaryRun(expected, patch);
      const next = saved?.subTasks.find(item => item.id === "repair")?.launchReservation;
      if (previous?.attemptId === next?.attemptId && previous?.state === "waiting" && next?.state === "claimed") {
        committedReservations.set(next.attemptId, (committedReservations.get(next.attemptId) ?? 0) + 1);
      }
      return saved;
    },
  };
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: persistence, commitOrdinaryRun: persistence.commitOrdinaryRun });
  const firstOwner = createLoopPlusHostOwnership(ownershipDirectory);
  const secondOwner = createLoopPlusHostOwnership(ownershipDirectory);
  let running: Promise<boolean> | undefined;
  let firstRecovery: ReturnType<typeof createLoopPlusRuntimeFixture> | undefined;
  let secondRecovery: ReturnType<typeof createLoopPlusRuntimeFixture> | undefined;
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("repair", "src/repair.ts")] }) }));
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "accept", reviewEventId: currentEventId(input.displayPrompt), subtasks: [],
        reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: "failed",
          reason: "repair needed", repairGuidance: "apply and verify the repair" }] }) }));
    fixture.queueMain(() => fixture.holdMain());
    fixture.setAttemptAction((input, tabId) => {
      if (fixture.attemptCalls.length === 1) {
        fixture.publish(input, tabId, { status: "error", content: "original attempt failed", failureDetail: "fixture failure" });
        fixture.setAttemptAction(null);
      }
    });
    running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("repair"), "main-dispatched repair attempt starts");
    const taskId = fixture.createdTaskIds[0];
    const attemptId = fixture.attemptCalls[1].loopAttemptId!;
    const snapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    const repair = snapshot.seenAttempts.find(item => item.attemptId === attemptId);
    assert.equal(repair?.repairOfAttemptId, fixture.attemptCalls[0].loopAttemptId);
    assert.equal(fixture.readTask(taskId)?.subTasks.find(item => item.id === "repair")?.launchReservation?.attemptId, attemptId);
    assert.equal(committedReservations.has(attemptId), true);
    assert.equal(fixture.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 1);

    committedReservations.clear();
    const persisted = fixture.readTask(taskId)!;
    fixture.adapter.host().stopParent(taskId, "group-chat");
    fixture.releaseHeldMain();
    fixture.releaseParkedIfPresent("repair");
    await fixture.adapter.waitForTaskIdle(taskId);
    await running;
    fixture.saveTask({
      ...persisted,
      updatedAt: persisted.updatedAt + 1,
      runtimeInterrupted: true,
      loopPlusInterruptedAt: Date.now() - 1_000,
      userStopSource: undefined,
      subTasks: persisted.subTasks.map(item => item.id === "repair" ? {
        ...item,
        launchReservation: item.launchReservation ? { ...item.launchReservation, state: "waiting" } : undefined,
      } : item),
    });
    const createRecoveryHost = (owner: typeof firstOwner, label: string) => {
      const recovery = createLoopPlusRuntimeFixture({
        taskPersistence: persistence,
        commitOrdinaryRun: persistence.commitOrdinaryRun,
        durableWake: {
          openMainTabs: () => new Map([[taskId, recovery.target]]),
          isTabBusy: () => false,
          acquire: owner.acquire,
          release: owner.release,
          commit: persistence.commitOrdinaryRun,
        },
      });
      assert.equal(recovery.target.tabId, "tab-main", `${label} targets the persisted main tab`);
      return recovery;
    };
    firstRecovery = createRecoveryHost(firstOwner, "first recovery owner");
    secondRecovery = createRecoveryHost(secondOwner, "second recovery owner");
    firstRecovery.adapter.host().checkDurableMainTasks();
    secondRecovery.adapter.host().checkDurableMainTasks();
    await waitForLoopPlus(() => firstRecovery!.attemptCalls.some(input => input.loopAttemptId === attemptId),
      "first recovery owner restarts the persisted waiting reservation");
    assert.equal(committedReservations.get(attemptId), 1, "the waiting reservation is committed once as claimed");
    assert.equal(committedReservations.size, 1);
    assert.equal(firstRecovery.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 1);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(secondRecovery.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 0,
      "the competing recovery entry cannot start while the first owner holds the task lock");
    assert.equal(committedReservations.get(attemptId), 1);
    assert.equal(firstRecovery.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 1);

    firstRecovery.adapter.host().checkDurableMainTasks();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(firstRecovery.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 1,
      "a repeated scan while the recovered runner is active does not start it again");
    firstRecovery.queueMain(() => firstRecovery!.holdMain());
    firstRecovery.finishParked("repair", { status: "end", content: "recovered repair actually delivered" });
    const finishEventId = buildLoopPlusFinishEventId("repair", attemptId);
    await waitForLoopPlus(() => createLoopPlusScheduler({ snapshot: records.read(taskId)?.loopPlus }).snapshot().currentReview?.eventId === finishEventId,
      "the recovered delivery is committed before releasing its owner");
    firstOwner.release(taskId);
    secondRecovery.queueMain(() => secondRecovery!.holdMain());
    secondRecovery.adapter.host().checkDurableMainTasks();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(firstRecovery.attemptCalls.filter(input => input.loopAttemptId === attemptId).length
      + secondRecovery.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 1,
    "a later full recovery scan after lock release reviews the committed delivery without restarting it");
    assert.equal(committedReservations.get(attemptId), 1);

    const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
    const functionStart = source.indexOf("function hasActiveLoopSubtask(");
    const functionEnd = source.indexOf("\nfunction resolveLoopConversationTabContextFromParallelRun", functionStart);
    assert.ok(functionStart >= 0 && functionEnd > functionStart, "production activity predicate is present");
    const activeRuns: Array<{ loopTaskId?: string; loopSubtaskId?: string; loopAttemptId?: string }> = [];
    const tabs: Array<{ id: string; cli: string }> = [];
    const repairingTabs = new Set<string>();
    const tabContexts = new Map<string, { taskId: string; subtaskId: string; attemptId?: string }>();
    const context = {
      getLiveLoopSubtaskRuns: (currentTaskId: string) => activeRuns.filter(run => run.loopTaskId === currentTaskId),
      ensureConversationTabs: () => ({ tabs }),
      promptAutoRepairController: { isRepairing: (tabId: string) => repairingTabs.has(tabId) },
      resolveLoopSubtaskConversationContext: (_cli: string, tabId: string) => tabContexts.get(tabId) ?? null,
    };
    const predicateSource = ts.transpileModule(source.slice(functionStart, functionEnd), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const predicate = vm.runInNewContext(`${predicateSource}\nhasActiveLoopSubtask`, context) as
      (currentTaskId: string, subtaskId: string, currentAttemptId?: string) => boolean;
    activeRuns.push({ loopTaskId: taskId, loopSubtaskId: "repair", loopAttemptId: attemptId });
    assert.equal(predicate(taskId, "repair", attemptId), true);
    assert.equal(predicate(taskId, "other-subtask", attemptId), false);
    assert.equal(predicate(taskId, "repair", "attempt-other"), false);
    assert.equal(predicate("other-task", "repair", attemptId), false);
    activeRuns[0].loopAttemptId = undefined;
    assert.equal(predicate(taskId, "repair", attemptId), true, "legacy active runs without attemptId fall back to task and subtask identity");
    activeRuns.length = 0;
    tabs.push({ id: "repairing-tab", cli: "codex" });
    repairingTabs.add("repairing-tab");
    tabContexts.set("repairing-tab", { taskId, subtaskId: "repair" });
    assert.equal(predicate(taskId, "repair", attemptId), true, "legacy repair contexts without attemptId retain the fallback");
    tabContexts.set("repairing-tab", { taskId, subtaskId: "repair", attemptId: "attempt-other" });
    assert.equal(predicate(taskId, "repair", attemptId), false);
    assert.equal(fixture.attemptCalls.filter(input => input.loopAttemptId === attemptId).length, 1,
      "lock release and repeated activity checks do not start a duplicate attempt");
    assert.equal(committedReservations.get(attemptId), 1);
  } finally {
    const taskId = fixture.createdTaskIds[0];
    if (taskId) {
      firstRecovery?.adapter.host().stopParent(taskId, "group-chat");
      secondRecovery?.adapter.host().stopParent(taskId, "group-chat");
    }
    firstOwner.dispose();
    secondOwner.dispose();
    identityCatalog.initializeLoopTaskLockRecovery(undefined);
    if (running) {
      const taskId = fixture.createdTaskIds[0];
      if (taskId) fixture.adapter.host().stopParent(taskId);
      fixture.releaseHeldMain();
      fixture.releaseParkedIfPresent("repair");
      fixture.releaseParkedIfPresent("repair");
    }
    firstRecovery?.releaseHeldMain();
    secondRecovery?.releaseHeldMain();
    firstRecovery?.dispose();
    secondRecovery?.dispose();
    fixture.dispose();
  }
});

test("ordinary Loop+ requests standalone group chat on start, clarification and resume", async () => {
    const revealed: string[] = [];
    const clarificationScopes: string[] = [];
    const fixture = createLoopPlusRuntimeFixture({
      revealClarification: (taskId) => { revealed.push(taskId); },
      waitForClarification: async (scope, request) => {
        clarificationScopes.push(scope);
        return { interactionId: request.interactionId, status: "aborted", values: {} };
      },
    });
    const input = { ...prompt("完成任务"), loopPlusAcceptancePlan: buildSystemLoopPlusAcceptancePlanSnapshot() };
    try {
      fixture.queueMain((request, tabId) => fixture.publish(request, tabId, { status: "end", content: decision({
        status: "clarify",
        clarification: { formFields: [{ id: "scope", label: "范围", type: "text" }] },
      }) }));
      assert.equal(await fixture.adapter.runEventDriven(input, { schedulingMode: "event_driven" }, fixture.target), true);
      const [taskId] = fixture.createdTaskIds;
      assert.ok(taskId);
      assert.deepEqual(clarificationScopes, [loopClarificationScope(taskId)]);
      assert.equal(fixture.readTask(taskId)?.status, "needs-review");
      assert.deepEqual(revealed, [taskId, taskId]);

      fixture.queueMain((request, tabId) => fixture.publish(request, tabId, { status: "end", content: decision({
        status: "completed", directCompletion: true, answerConclusion: "已完成", finalSummary: "任务完成",
      }) }));
      assert.equal(await fixture.adapter.runEventDriven(input, { resumeTaskId: taskId, resumeRequested: true,
        preserveLoopOrigin: true }, fixture.target), true);
      assert.equal(fixture.readTask(taskId)?.status, "completed");
      assert.deepEqual(revealed, [taskId, taskId, taskId]);
    } finally {
      fixture.dispose();
    }
  });
test("first Loop+ dispatch releases the successor after ordinary acceptance", async () => {
    const requiresAcceptance = true;
    const fixture = createLoopPlusRuntimeFixture({ maxConcurrency: 2 });
    let running: Promise<boolean> | undefined;
    try {
      fixture.queueMain((input, tabId) => fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "dispatch", subtasks: [
          { ...subtask("prerequisite", "source.ts"), requiresAcceptance },
          { ...subtask("successor", "target.ts"), dependsOn: ["prerequisite"] },
        ] }),
      }));
      fixture.queueMain(async (input, tabId) => {
        await fixture.holdMain();
        const task = fixture.readTask(input.loopTaskId!)!;
        const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
        fixture.publish(input, tabId, { status: "end", content: decision(requiresAcceptance
          ? { status: "accept", reviewEventId: currentEventId(input.displayPrompt) }
          : { status: "wait", reportEventIds: snapshot.reportQueue!.map((report) => report.eventId) }) });
      });
      running = fixture.adapter.runEventDriven({
        ...prompt(), loopPlusAcceptancePlan: buildSystemLoopPlusAcceptancePlanSnapshot(),
      }, { schedulingMode: "event_driven" }, fixture.target);
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("prerequisite"), "first prerequisite launched");
      const { modelPrompt } = fixture.peekParked("prerequisite")!.input;
      assert.match(modelPrompt, /^Loop\+ subtask self-check before reporting$/m);
      assert.match(modelPrompt, /Implement prerequisite without editing the parent task record or scheduler snapshot/);
      assert.doesNotMatch(fixture.mainCalls[0].modelPrompt, /^Loop\+ subtask self-check before reporting$/m);
      const [taskId] = fixture.createdTaskIds;
      const snapshot = () => createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot();
      assert.deepEqual(snapshot().pending.map((item) => item.subtaskId), ["successor"]);
      fixture.finishParked("prerequisite", { status: "end", content: "prerequisite complete" });
      await waitForLoopPlus(() => fixture.mainCalls.length === 2, "first review or report main decision held open");
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("successor"), "successor launched");
      const after = snapshot();
      assert.equal(after.currentReview?.subtaskId, "prerequisite", "ordinary execution waits for acceptance");
      assert.match(fixture.mainCalls[0].modelPrompt, /Acceptance or report acknowledgement is not required for execution admission/);
      assert.match(fixture.peekParked("successor")!.input.modelPrompt, /Acceptance or report acknowledgement is not required for execution admission/);
    } finally {
      fixture.adapter.host().stopParent(fixture.createdTaskIds[0] ?? "");
      fixture.releaseHeldMain();
      await running;
      fixture.dispose();
    }
});

test("Loop+ routes an end without a final reply to failure review and keeps its successor pending", { timeout: 5000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({
    maxConcurrency: 2,
    taskPersistenceFactory: (rootDir) => {
      const storeFile = path.join(rootDir, "loop-tasks.json");
      const save = (task: LoopTaskRecord): void => fs.writeFileSync(storeFile, JSON.stringify(task));
      return {
        create: (task) => { save(task); return task; },
        read: (taskId) => {
          if (!fs.existsSync(storeFile)) return null;
          const task = JSON.parse(fs.readFileSync(storeFile, "utf8")) as LoopTaskRecord;
          return task.id === taskId ? task : null;
        },
        save,
        remove: () => fs.rmSync(storeFile, { force: true }),
      };
    },
  });
  const failure = "任务中断，等待主任务重新派发。";
  let running: Promise<boolean> | undefined;
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, {
      status: "end", content: decision({ status: "dispatch", subtasks: [
        { ...subtask("prerequisite", "source.ts"), requiresAcceptance: false },
        { ...subtask("successor", "target.ts"), dependsOn: ["prerequisite"] },
      ] }),
    }));
    fixture.queueMain(() => fixture.holdMain());
    running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);

    await waitForLoopPlus(() => fixture.peekParked("prerequisite") !== null, "prerequisite invocation parked");
    const [taskId] = fixture.createdTaskIds;
    const parked = fixture.peekParked("prerequisite");
    const attemptId = parked?.input.loopAttemptId;
    assert.ok(parked && attemptId);
    assert.equal(parked.input.loopTaskId, taskId);
    const dispatched = fixture.readTask(taskId)?.loopPlus;
    assert.ok(dispatched);
    const before = createLoopPlusScheduler({ snapshot: dispatched }).snapshot();
    assert.deepEqual(before.running.map((item) => item.attemptId), [attemptId]);
    assert.equal(before.seenAttempts.find((item) => item.attemptId === attemptId)?.requiresAcceptance, false);
    assert.deepEqual(before.pending.map((item) => item.subtaskId), ["successor"]);

    fixture.finishParked("prerequisite", { status: "end", attemptId });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "failure review invocation held open");

    const task = fixture.readTask(taskId);
    assert.ok(task?.loopPlus);
    const storedTask = JSON.parse(fs.readFileSync(fixture.storeFile, "utf8")) as LoopTaskRecord;
    assert.equal(storedTask.id, taskId);
    assert.deepEqual(task, storedTask);
    const after = storedTask.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    assert.ok(after);
    const persisted = after.seenAttempts.find((item) => item.attemptId === attemptId);
    assert.equal(persisted?.outcome, "failed");
    assert.equal(persisted.disposition, "finished");
    assert.equal(persisted.requiresAcceptance, false);
    const eventId = buildLoopPlusFinishEventId("prerequisite", attemptId);
    assert.deepEqual(after.currentReview, {
      eventId, subtaskId: "prerequisite", attemptId, outcome: "failed", detail: failure, acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
    });
    assert.equal(currentEventId(fixture.mainCalls[1].displayPrompt), eventId);
    assert.match(fixture.mainCalls[1].modelPrompt, /outcome=failed detail=任务中断，等待主任务重新派发。/);
    assert.equal(task.subTasks.find((item) => item.id === "prerequisite")?.status, "blocked");
    assert.deepEqual(after.reportQueue ?? [], []);
    assert.deepEqual(after.running, []);
    assert.deepEqual(after.pending, before.pending);
    assert.deepEqual(fixture.attemptCalls.map((input) => input.loopAttemptId), [attemptId]);
    assert.deepEqual(fixture.closeSubtaskTabAttempts, []);
    assert.deepEqual(fixture.closedSubtaskTabs, []);
  } finally {
    fixture.adapter.host().stopParent(fixture.createdTaskIds[0] ?? "");
    fixture.releaseHeldMain();
    try {
      await running;
      assert.equal(fixture.completionSubscriptionCount(), 0);
    } finally {
      fixture.dispose();
    }
  }
});

test("applying a plan during review and closeout restarts only those turns and completes the same Loop+ task", async () => {
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: createMemoryTaskPersistence() });
  try {
    fixture.queueMain(async (input, tabId) => fixture.publish(input, tabId, {
      status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }),
    }));
    fixture.queueMain(() => fixture.holdMain());
    fixture.queueMain(async (input, tabId) => fixture.publish(input, tabId, {
      status: "end", content: decision({ status: "accept", reviewEventId: currentEventId(input.displayPrompt), subtasks: [],
        acceptancePlanResults: [{ key: "performance", passed: true, reason: "已核对耗时" }] }),
    }));
    fixture.queueMain(() => fixture.holdMain());
    fixture.queueMain(async (input, tabId) => fixture.publish(input, tabId, { status: "end", content: completedDecision() }));
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "active subtask");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    fixture.finishParked("A", { status: "end", content: "交付完成" });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "first review");
    const plan = { id: "perf", name: "性能", checks: ["performance"], otherText: "", systemDefault: false };
    const host = fixture.adapter.host();
    assert.equal(host.applyAcceptancePlan(taskId, plan).ok, true);
    await waitForLoopPlus(() => fixture.mainCalls.length === 4 || fixture.readTask(taskId)?.status === "stopped", "review restart and closeout");
    assert.equal(fixture.readTask(taskId)?.status, "running");
    assert.equal(currentEventId(fixture.mainCalls[2].displayPrompt), currentEventId(fixture.mainCalls[1].displayPrompt));
    assert.match(fixture.mainCalls[2].modelPrompt!, /Performance review:/);
    assert.match(fixture.mainCalls[3].displayPrompt, /Prompt kind: closeout/);
    assert.equal(host.applyAcceptancePlan(taskId, plan).ok, true);
    assert.deepEqual(fixture.cancelledTabs, [fixture.target.tabId]);
    assert.equal(host.applyAcceptancePlan(taskId, null).ok, true);
    assert.equal(await running, true);
    assert.match(fixture.mainCalls[4].displayPrompt, /Prompt kind: closeout/);
    assert.doesNotMatch(fixture.mainCalls[4].modelPrompt!, /Performance review:/);
    assert.deepEqual(fixture.cancelledTabs, [fixture.target.tabId, fixture.target.tabId]);
    assert.deepEqual(fixture.createdTaskIds, [taskId]);
    assert.equal(fixture.attemptCalls.length, 1);
    assert.equal(fixture.readTask(taskId)?.status, "completed");
  } finally { fixture.dispose(); }
});

test("adapter stop waits for cancellation, then resumes the original attempt before reviewing delivery", { timeout: 8000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: createMemoryTaskPersistence() });
  let taskId = "";
  let first: Promise<boolean> | null = null;
  let blocked: Promise<boolean> | null = null;
  let firstSettled = false;
  let blockedSettled = false;
  let recoveryFailure: unknown;
  try {
    fixture.setHoldAbort(true);
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }),
      });
    });
    first = fixture.adapter.runEventDriven(prompt("keep the saved prompt"), { schedulingMode: "event_driven" }, fixture.target);
    void first.then(() => { firstSettled = true; }, () => { firstSettled = true; });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "A parked");
    taskId = fixture.mainCalls[0].loopTaskId ?? "";
    fixture.adapter.host().stopParent(taskId, "ai-panel");
    assert.equal(firstSettled, false, "the first lifecycle remains live while the parked runner is unsettled");
    assert.equal(fixture.adapter.getLivePrompt(taskId)?.displayPrompt, "keep the saved prompt");
    assert.equal(fixture.parkedSubtaskIds().includes("A"), true);
    blocked = fixture.adapter.runEventDriven(prompt("keep the saved prompt"), {
      schedulingMode: undefined,
      resumeTaskId: taskId,
      resumeRequested: true,
    }, fixture.target);
    void blocked.then(() => { blockedSettled = true; }, () => { blockedSettled = true; });
    await waitForLoopPlus(() => fixture.hostMessages.includes("loop-plus-resume-blocked"), "authoritative blocked-continue refusal notification");
    assert.equal(firstSettled, false, "the first adapter lifecycle remains pending until the runner settles");
    assert.equal(blockedSettled, false, "the rejected continue still waits for the original execution to settle");
    assert.equal(fixture.adapter.hasTaskExecution(taskId), true);
    assert.equal(fixture.readTask(taskId)?.status, "stopped", "the task remains stopped while its original runner owns execution");
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(fixture.attemptCalls.length, 1);
    assert.deepEqual(fixture.createdTaskIds, [taskId], "blocked continue creates no replacement task");
    fixture.setHoldAbort(false);
    fixture.releaseParked("A");
    await waitForLoopPlus(() => !fixture.adapter.hasTaskExecution(taskId) && firstSettled && blockedSettled,
      "cancelled runner, original lifecycle and refused continue settled");
    assert.equal(await first, true);
    assert.equal(await blocked, true, "the stopped task accepts an explicit continue only after runner settlement");
    assert.equal(firstSettled, true);
    assert.equal(blockedSettled, true);
    const originalId = fixture.attemptCalls[0].loopAttemptId!;
    const stoppedSnapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    assert.deepEqual(stoppedSnapshot.running.map(item => item.attemptId), [originalId]);
    assert.deepEqual(stoppedSnapshot.reviewQueue, []);
    assert.equal(stoppedSnapshot.currentReview, null);
    assert.equal(stoppedSnapshot.seenAttempts[0].disposition, "open");
    fixture.setAttemptAction((input, tabId) => fixture.publish(input, tabId, { status: "end", content: "原子任务续跑后交付" }));
    fixture.queueMain(async (input, tabId) => {
      assert.equal(input.displayPrompt.includes("Prompt kind: review"), true);
      assert.equal(input.displayPrompt.includes("subtask=A"), true);
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "accept",
          reviewEventId: currentEventId(input.displayPrompt),
          subtasks: [],
          reviews: [{ reviewEventId: currentEventId(input.displayPrompt), acceptance: "passed" }],
        }),
      });
    });
    fixture.queueMain(async (input, tabId) => {
      assert.equal(input.displayPrompt.includes("Prompt kind: closeout"), true);
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "blocked",
          subtasks: [],
          finalSummary: "stopped attempt reviewed; waiting for a person",
        }),
      });
    });
    fixture.queueMain(async (input, tabId) => {
      assert.match(input.displayPrompt, /Bounded blocked review/);
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({ status: "blocked", finalSummary: "all remaining work needs a person" }),
      });
    });
    await fixture.adapter.runEventDriven(prompt("keep the saved prompt"), {
      resumeTaskId: taskId,
      resumeRequested: true,
    }, fixture.target);
    assert.equal(fixture.mainCalls.length, 4);
    assert.equal(fixture.attemptCalls.length, 2);
    assert.equal(fixture.attemptCalls[1].loopAttemptId, originalId);
    assert.equal(fixture.parkedSubtaskIds().includes("A"), false);
    const resumed = fixture.readTask(taskId);
    const resumedSnapshot = createLoopPlusScheduler({ snapshot: resumed?.loopPlus }).snapshot();
    assert.equal(resumed?.status, "needs-review");
    assert.equal(resumed?.schedulingMode, "event_driven");
    assert.equal(resumedSnapshot?.running?.length, 0);
    assert.equal(resumedSnapshot?.pending?.length, 0);
    assert.equal(resumedSnapshot?.reviewQueue?.length, 0);
    assert.equal(resumedSnapshot.seenAttempts.length, 1);
    const savedAttempt = resumedSnapshot.seenAttempts[0];
    assert.equal(savedAttempt?.disposition, "reviewed");
    assert.equal(savedAttempt.outcome, "completed");
    assert.equal(savedAttempt.acceptance, "passed");
    assert.equal(buildLoopPlusFinishEventId("A", originalId), currentEventId(fixture.mainCalls[1].displayPrompt));
    assert.equal(fixture.adapter.getLivePrompt(taskId)?.displayPrompt, "keep the saved prompt");
  } finally {
    fixture.setHoldAbort(false);
    fixture.releaseParkedIfPresent("A");
    try {
      await waitForLoopPlus(() => (!taskId || !fixture.adapter.hasTaskExecution(taskId))
        && (!first || firstSettled) && (!blocked || blockedSettled), "bounded stop-test runner and lifecycle settlement");
      if (first) await first;
      if (blocked) await blocked;
    } catch (error) { recoveryFailure = error; }
    fixture.dispose();
    if (recoveryFailure) {
      throw new Error(`stop-test fixture recovery failed: ${String(recoveryFailure)}`);
    }
  }
});

test("adapter rejects corrupt snapshots, clears live prompts after completion, and keeps pause state", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    const now = Date.now();
    fixture.saveTask({
      id: "corrupt",
      cli: "codex",
      workspaceKey: "workspace",
      taskStoreFile: fixture.storeFile,
      rootPrompt: "corrupt",
      schedulingMode: "event_driven",
      loopPlus: { nope: true },
      status: "running",
      createdAt: now,
      updatedAt: now,
      maxRounds: 20,
      currentRound: 0,
      communicationDir: path.join(fixture.rootDir, "comm", "corrupt"),
      mainCommunicationFile: path.join(fixture.rootDir, "comm", "corrupt", "main.md"),
      sessionId: "session",
      activeSubtaskId: null,
      activeSubtaskIds: [],
      subTasks: [],
      rounds: [],
      supplementalRequirements: [],
      completionRoundSummaries: [],
      completionRequirementCoverage: [],
    });
    const corruptHandled = await fixture.adapter.runEventDriven(prompt("corrupt"), {
      resumeTaskId: "corrupt",
      resumeRequested: true,
    }, fixture.target);
    assert.equal(corruptHandled, true);
    assert.equal(fixture.readTask("corrupt")?.status, "error");
    assert.equal(fixture.readTask("corrupt")?.schedulingMode, "event_driven");
    assert.equal(fixture.mainCalls.length, 0);

    const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    assert.equal(scheduler.complete().ok, true);
    fixture.saveTask({
      ...(fixture.readTask("corrupt") as NonNullable<ReturnType<typeof fixture.readTask>>),
      id: "done",
      rootPrompt: "done",
      status: "completed",
      schedulingMode: "event_driven",
      loopPlus: scheduler.snapshot(),
      communicationDir: path.join(fixture.rootDir, "comm", "done"),
      mainCommunicationFile: path.join(fixture.rootDir, "comm", "done", "main.md"),
      updatedAt: Date.now(),
    });
    await fixture.adapter.runEventDriven(prompt("done"), { resumeTaskId: "done", resumeRequested: true }, fixture.target);
    assert.equal(fixture.adapter.getLivePrompt("done"), null);
    assert.equal(fixture.adapter.host().hasController("done"), false);

    const idle = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
    fixture.saveTask({
      ...(fixture.readTask("done") as NonNullable<ReturnType<typeof fixture.readTask>>),
      id: "paused",
      rootPrompt: "paused",
      status: "running",
      schedulingMode: "event_driven",
      loopPlus: idle,
      finalSummary: undefined,
      communicationDir: path.join(fixture.rootDir, "comm", "paused"),
      mainCommunicationFile: path.join(fixture.rootDir, "comm", "paused", "main.md"),
      updatedAt: Date.now(),
    });
    for (const reason of ["缺少外部接口约定", "已复核，仍需用户提供接口约定"]) {
      fixture.queueMain((input, tabId) => fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "blocked", finalSummary: reason }),
      }));
    }
    await fixture.adapter.runEventDriven(prompt("hold for resume"), {
      resumeTaskId: "paused",
      resumeRequested: true,
    }, fixture.target);
    assert.equal(fixture.readTask("paused")?.status, "needs-review");
    assert.equal(fixture.adapter.getLivePrompt("paused")?.displayPrompt, "hold for resume");
    assert.equal(fixture.readTask("paused")?.supplementalRequirements?.includes("hold for resume"), true);
  } finally {
    fixture.dispose();
  }
});

test("adapter gives saved Loop+ mode priority and does not capture classic or vibe entry", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    const now = Date.now();
    const base = {
      cli: "codex" as const,
      workspaceKey: "workspace",
      taskStoreFile: fixture.storeFile,
      status: "running" as const,
      createdAt: now,
      updatedAt: now,
      maxRounds: 20,
      currentRound: 0,
      sessionId: "session",
      activeSubtaskId: null,
      activeSubtaskIds: [] as string[],
      subTasks: [],
      rounds: [],
      supplementalRequirements: [] as string[],
      completionRoundSummaries: [],
      completionRequirementCoverage: [],
    };
    fixture.saveTask({
      ...base,
      id: "saved-plus",
      rootPrompt: "saved plus",
      schedulingMode: "event_driven",
      loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(),
      communicationDir: path.join(fixture.rootDir, "comm", "saved-plus"),
      mainCommunicationFile: path.join(fixture.rootDir, "comm", "saved-plus", "main.md"),
    });
    fixture.saveTask({
      ...base,
      id: "saved-classic",
      rootPrompt: "saved classic",
      schedulingMode: "classic",
      communicationDir: path.join(fixture.rootDir, "comm", "saved-classic"),
      mainCommunicationFile: path.join(fixture.rootDir, "comm", "saved-classic", "main.md"),
    });
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision(null) });
    });
    assert.equal(await fixture.adapter.runEventDriven(prompt("manual without mode"), {
      resumeTaskId: "saved-plus",
    }, fixture.target), true);
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(await fixture.adapter.runEventDriven(prompt("timer asks plus"), {
      schedulingMode: schedulingModeForInteractiveMode("loop_plus"),
      resumeTaskId: "saved-classic",
    }, fixture.target), false);
    assert.equal(fixture.readTask("saved-classic")?.status, "running");
    assert.equal(fixture.readTask("saved-classic")?.schedulingMode, "classic");
    fixture.adapter.host().stopParent("saved-classic");
    assert.equal(fixture.readTask("saved-classic")?.status, "running");
    assert.equal(await fixture.adapter.runEventDriven(prompt("classic manual"), {
      schedulingMode: schedulingModeForInteractiveMode("loop"),
    }, fixture.target), false);
    assert.equal(await fixture.adapter.runEventDriven({
      ...prompt("classic-fallback"),
    }, {}, fixture.target), false);
    assert.equal(await fixture.adapter.runEventDriven(prompt("vibe"), {}, fixture.target), false);
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision(null) });
    });
    assert.equal(await fixture.adapter.runEventDriven(prompt("timer plus"), {
      schedulingMode: schedulingModeForInteractiveMode("loop_plus"),
    }, fixture.target), true);
    const created = fixture.readTask(fixture.mainCalls[1].loopTaskId ?? "");
    assert.equal(created?.schedulingMode, "event_driven");
    assert.equal(Object.prototype.hasOwnProperty.call(created, "executionMode"), false);
    assert.equal(created?.status, "completed");
    assert.equal(fixture.adapter.getLivePrompt(created?.id ?? ""), null);
    fixture.setSubtaskConversation(true);
    assert.equal(await fixture.adapter.runEventDriven(prompt("nested"), {
      schedulingMode: "event_driven",
    }, fixture.target), true);
    assert.deepEqual(fixture.refusals, ["nested"]);
  } finally {
    fixture.dispose();
  }
});

test("adapter isolates this invocation from old, missing, failed, retried, and late results", async () => {
  const activityChanges: string[] = [];
  const fixture = createLoopPlusRuntimeFixture({ onMainActivityChange: (taskId) => activityChanges.push(taskId) });
  try {
    const mainTarget = fixture.target;
    const oldMain = {
      ...prompt("previous main decision"),
      taskRole: "main" as const,
      loopTaskId: "task-main",
      loopRound: 1,
    };
    seedMainParent(fixture, "task-main");
    fixture.seedHistory(oldMain, mainTarget.tabId, {
      content: decision({ status: "dispatch", subtasks: [subtask("OLD", "src/old.ts")] }),
      status: "end",
      prompt: "previous main decision",
    });
    fixture.queueMain(async () => undefined);
    await assert.rejects(fixture.adapter.runMain({
      taskId: "task-main",
      kind: "review",
      prompt: "review the new event",
      modelPrompt: "review the new event",
      reviewEventId: "event-new",
      target: mainTarget,
    }).promise, { code: "LOOP_PLUS_RUN_UNCONFIRMED" });

    fixture.queueMain(async () => {
      throw new Error("main failed");
    });
    await assert.rejects(fixture.adapter.runMain({
      taskId: "task-main",
      kind: "review",
      prompt: "review after failure",
      modelPrompt: "review after failure",
      reviewEventId: "event-fail",
      target: mainTarget,
    }).promise, /main failed/);

    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "stopped" });
    });
    const stopped = await fixture.adapter.runMain({
      taskId: "task-main",
      kind: "review",
      prompt: "review after stop",
      modelPrompt: "review after stop",
      reviewEventId: "event-stop",
      target: mainTarget,
    }).promise;
    assert.equal(stopped, null);

    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        late: true,
        status: "end",
        content: decision({ status: "dispatch", subtasks: [subtask("LATE", "src/late.ts")] }),
        prompt: input.displayPrompt,
      });
    });
    await assert.rejects(fixture.adapter.runMain({
      taskId: "task-main",
      kind: "review",
      prompt: "review while old output arrives",
      modelPrompt: "review while old output arrives",
      reviewEventId: "event-late",
      target: mainTarget,
    }).promise, { code: "LOOP_PLUS_RUN_UNCONFIRMED" });

    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "NEW_MAIN_DECISION" });
    });
    const fresh = await fixture.adapter.runMain({
      taskId: "task-main",
      kind: "review",
      prompt: "review with a new answer",
      modelPrompt: "review with a new answer",
      reviewEventId: "event-fresh",
      target: mainTarget,
    }).promise;
    assert.equal(fresh, "NEW_MAIN_DECISION");
    assert.equal(activityChanges.length, 10);
    assert.deepEqual(activityChanges.filter((_, index) => index % 2 === 0), Array(5).fill("task-main"));
    assert.deepEqual(activityChanges.filter((_, index) => index % 2 === 1), Array(5).fill("task-main"));

    fixture.setSubtaskTab("seed-sub");
    fixture.seedHistory({
      ...prompt("old subtask prompt"),
      taskRole: "subtask",
      loopTaskId: "task-main",
      loopRound: 1,
      loopSubtaskId: "A",
    }, "seed-sub", {
      content: "OLD_SUBTASK_RESULT",
      status: "end",
      prompt: "old subtask prompt",
    });
    fixture.setAttemptAction(async () => undefined);
    const retried = await fixture.adapter.startAttempt({
      taskId: "task-main",
      subtaskId: "A",
      attemptId: "retry-a",
      title: "A",
      prompt: longPrompt("A", "src/a.ts"),
      modelPrompt: "model",
      writeFiles: ["src/a.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(retried.outcome, "failed");
    assert.equal(retried.detail === "OLD_SUBTASK_RESULT", false);

    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, {
        late: true,
        status: "end",
        content: "OLD_SUBTASK_RESULT",
        prompt: input.displayPrompt,
      });
    });
    const lateAttempt = await fixture.adapter.startAttempt({
      taskId: "task-main",
      subtaskId: "A",
      attemptId: "late-a",
      title: "A",
      prompt: longPrompt("A", "src/a.ts"),
      modelPrompt: "model",
      writeFiles: ["src/a.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.notEqual(lateAttempt.outcome, "completed");
    assert.equal(lateAttempt.detail === "OLD_SUBTASK_RESULT", false);

    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "stopped", content: "OLD_SUBTASK_RESULT" });
    });
    const stoppedAttempt = await fixture.adapter.startAttempt({
      taskId: "task-main",
      subtaskId: "A",
      attemptId: "stop-a",
      title: "A",
      prompt: longPrompt("A", "src/a.ts"),
      modelPrompt: "model",
      writeFiles: ["src/a.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(stoppedAttempt.outcome, "stopped");
    assert.equal(stoppedAttempt.detail === "OLD_SUBTASK_RESULT", false);

    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "NEW_SUBTASK_RESULT" });
    });
    const succeeded = await fixture.adapter.startAttempt({
      taskId: "task-main",
      subtaskId: "A",
      attemptId: "new-a",
      title: "A",
      prompt: longPrompt("A", "src/a.ts"),
      modelPrompt: "model",
      writeFiles: ["src/a.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(succeeded.outcome, "completed");
    assert.equal(succeeded.detail, "NEW_SUBTASK_RESULT");
    assert.equal(fixture.executionCwds.filter((cwd) => typeof cwd === "string" && cwd.startsWith(fixture.rootDir)).length > 0, true);
    assert.equal(fixture.rootsDisposed.length >= 4, true);
  } finally {
    fixture.dispose();
  }
});

test("adapter releases execution roots after success, failure, and creation failure", async () => {
  const statuses: string[] = [];
  const fixture = createLoopPlusRuntimeFixture({ onSubtaskPreparationFailed: (_tabId, status) => { statuses.push(status); } });
  try {
    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "root ran" });
    });
    const succeeded = await fixture.adapter.startAttempt({
      taskId: "task-root",
      subtaskId: "root",
      attemptId: "root-1",
      title: "root",
      prompt: longPrompt("root", "src/root.ts"),
      modelPrompt: "model",
      writeFiles: ["src/root.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(succeeded.outcome, "completed");
    assert.deepEqual(fixture.rootsDisposed, [1]);

    fixture.setAttemptAction(async () => {
      throw new Error("prompt failed");
    });
    const failed = await fixture.adapter.startAttempt({
      taskId: "task-root",
      subtaskId: "root",
      attemptId: "root-2",
      title: "root",
      prompt: longPrompt("root", "src/root.ts"),
      modelPrompt: "model",
      writeFiles: ["src/root.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(failed.outcome, "failed");
    assert.equal(failed.detail, "prompt failed");
    assert.deepEqual(fixture.rootsDisposed, [1, 2]);
    assert.deepEqual(statuses, []);

    fixture.setRootFailure("root failed");
    const unavailable = await fixture.adapter.startAttempt({
      taskId: "task-root",
      subtaskId: "root",
      attemptId: "root-3",
      title: "root",
      prompt: longPrompt("root", "src/root.ts"),
      modelPrompt: "model",
      writeFiles: ["src/root.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(unavailable.outcome, "failed");
    assert.equal(unavailable.detail, "root failed");
    assert.deepEqual(fixture.rootsDisposed, [1, 2]);
    assert.deepEqual(statuses, ["error"]);
  } finally {
    fixture.dispose();
  }
});

test("ordinary Loop+ completion survives an execution-root cleanup failure", async () => {
  let fixture!: ReturnType<typeof createLoopPlusRuntimeFixture>;
  fixture = createLoopPlusRuntimeFixture({
    executionRootFactory: () => ({
      cwd: path.join(fixture.rootDir, "cleanup-failure"),
      dispose: () => ({ ok: false, reason: "目录仍有内容" }),
    }),
  });
  try {
    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "最终答复已完成" });
    });
    const result = await fixture.adapter.startAttempt({
      taskId: "task-cleanup-failure",
      subtaskId: "cleanup",
      attemptId: "cleanup-1",
      title: "cleanup",
      prompt: longPrompt("cleanup", "src/cleanup.ts"),
      modelPrompt: "model",
      writeFiles: ["src/cleanup.ts"],
      round: 1,
      targetCli: "codex",
    }).promise;
    assert.equal(result.outcome, "completed");
    assert.equal(result.detail, "最终答复已完成");
    assert.equal(fixture.logs.some(({ event }) => event === "loop-plus-execution-root-cleanup-failed"), true);
  } finally {
    fixture.dispose();
  }
});

test("closes a Loop+ subtask tab only after its completed result is reported", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    const request = {
      taskId: "task-close",
      subtaskId: "close-me",
      title: "close-me",
      prompt: longPrompt("close-me", "src/close.ts"),
      modelPrompt: "model",
      writeFiles: ["src/close.ts"],
      round: 1,
      targetCli: "codex" as const,
    };

    fixture.setAttemptAction(async () => {
      throw new Error("prompt failed");
    });
    const failed = await fixture.adapter.startAttempt({ ...request, attemptId: "close-failed" }).promise;
    assert.equal(failed.outcome, "failed");
    assert.deepEqual(fixture.closedSubtaskTabs, []);

    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "stopped", content: "stopped result" });
    });
    const stopped = await fixture.adapter.startAttempt({ ...request, attemptId: "close-stopped" }).promise;
    assert.equal(stopped.outcome, "stopped");
    assert.deepEqual(fixture.closedSubtaskTabs, []);

    fixture.setRootFailure("root failed");
    const unavailable = await fixture.adapter.startAttempt({ ...request, attemptId: "close-root" }).promise;
    assert.equal(unavailable.outcome, "failed");
    assert.deepEqual(fixture.closedSubtaskTabs, []);
    fixture.setRootFailure(null);

    fixture.setCloseSubtaskTabError("模拟瞬时宿主关闭失败");
    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: "kept before close" });
    });
    const handle = fixture.adapter.startAttempt({ ...request, attemptId: "close-ok" });
    const closed = await handle.promise;
    assert.deepEqual(fixture.closedSubtaskTabs, []);
    await handle.onCompleted?.();
    assert.equal(closed.outcome, "completed");
    assert.equal(closed.detail, "kept before close");
    assert.equal(fixture.closedSubtaskTabs.length, 1);
    assert.deepEqual(fixture.closeSubtaskTabAttempts, [fixture.closedSubtaskTabs[0], fixture.closedSubtaskTabs[0]]);
    assert.equal(fixture.logs.filter((item) => item.event === "loop-plus-subtask-tab-auto-close-error").length, 1);
    assert.equal(fixture.logs.some((item) => item.event === "loop-plus-subtask-tab-auto-closed"
      && (item.detail as { closeAttempt?: number }).closeAttempt === 2), true);
    assert.equal(fixture.attemptCalls.at(-1)?.loopSubtaskId, "close-me");

    fixture.setCloseSubtaskTabError("模拟持续宿主关闭失败", 2);
    const retryHandle = fixture.adapter.startAttempt({ ...request, attemptId: "close-retry-after-error" });
    await retryHandle.promise;
    await retryHandle.onCompleted?.();
    assert.equal(fixture.closedSubtaskTabs.length, 1);
    const failedCloseAttempts = fixture.closeSubtaskTabAttempts.length;
    fixture.setCloseSubtaskTabError(null);
    await retryHandle.onCompleted?.();
    assert.equal(fixture.closedSubtaskTabs.length, 2);
    assert.equal(fixture.closeSubtaskTabAttempts.length, failedCloseAttempts + 1);
  } finally {
    fixture.dispose();
  }
});

test("closes a Loop+ subtask tab when the main task aborts that attempt", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    const request = {
      taskId: "task-abort-tab",
      subtaskId: "abort-me",
      title: "abort-me",
      prompt: longPrompt("abort-me", "src/abort.ts"),
      modelPrompt: "model",
      writeFiles: ["src/abort.ts"],
      round: 1,
      targetCli: "codex" as const,
    };

    const controlled = fixture.adapter.startAttempt({ ...request, attemptId: "controlled-stop" });
    await waitForLoopPlus(() => fixture.parkedAttempts().length === 1, "controlled attempt parked");
    const controlledTabId = fixture.parkedAttempts()[0]?.tabId ?? "";
    controlled.abort({ closeTab: true });
    const controlledResult = await controlled.promise;
    assert.equal(controlledResult.outcome, "stopped");
    assert.deepEqual(fixture.closedSubtaskTabs, [controlledTabId]);
    assert.deepEqual(fixture.cancelledTabs, [controlledTabId]);

    const manual = fixture.adapter.startAttempt({ ...request, attemptId: "manual-stop" });
    await waitForLoopPlus(() => fixture.parkedAttempts().length === 1, "manual attempt parked");
    const manualTabId = fixture.parkedAttempts()[0]?.tabId ?? "";
    manual.abort();
    const manualResult = await manual.promise;
    assert.equal(manualResult.outcome, "stopped");
    assert.notEqual(manualTabId, controlledTabId);
    assert.deepEqual(fixture.closedSubtaskTabs, [controlledTabId]);

    fixture.setCloseSubtaskTabError("panel refresh failed");
    const failedClose = fixture.adapter.startAttempt({ ...request, attemptId: "close-error" });
    await waitForLoopPlus(() => fixture.parkedAttempts().length === 1, "close error attempt parked");
    const failedCloseTabId = fixture.parkedAttempts()[0]?.tabId ?? "";
    failedClose.abort({ closeTab: true });
    const failedCloseResult = await failedClose.promise;
    assert.equal(failedCloseResult.outcome, "stopped");
    assert.deepEqual(fixture.closedSubtaskTabs, [controlledTabId, failedCloseTabId]);
  } finally {
    fixture.dispose();
  }
});

test("continuation detail uses only the assistant inside the qualifying run", () => {
  const query = {
    taskId: "task-main",
    round: 1,
    role: "subtask" as const,
    subtaskId: "A",
  };
  const run = {
    id: "run-new",
    cli: "codex" as const,
    sessionId: "session",
    prompt: longPrompt("A", "src/a.ts"),
    startedAt: 2_000,
    endedAt: 3_000,
    durationMs: 1_000,
    status: "end" as const,
    taskRole: "subtask" as const,
    loopTaskId: "task-main",
    loopRound: 1,
    loopSubtaskId: "A",
  };
  const oldMessage = {
    id: "old",
    role: "assistant" as const,
    content: "OLD_SUBTASK_RESULT",
    createdAt: 1_000,
    taskRole: "subtask" as const,
    loopTaskId: "task-main",
    loopRound: 1,
    loopSubtaskId: "A",
  };
  const freshMessage = {
    ...oldMessage,
    id: "fresh",
    content: "NEW_SUBTASK_RESULT",
    createdAt: 2_500,
  };
  assert.equal(selectLoopPlusContinuationDetail([oldMessage, freshMessage], run, query), "NEW_SUBTASK_RESULT");
  assert.equal(selectLoopPlusContinuationDetail([oldMessage], run, query), null);
  assert.equal(selectLoopPlusContinuationDetail([oldMessage, freshMessage], { ...run, status: "stopped" }, query), null);
  assert.equal(selectLoopPlusContinuationDetail([oldMessage, freshMessage], { ...run, loopSubtaskId: "B" }, query), null);
  assert.equal(selectLoopPlusContinuationDetail([{
    ...freshMessage,
    loopSubtaskId: "B",
  }], run, query), null);
});

test("report failure pauses without simulating a user parent stop", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  const harness = createLoopPlusExtensionStopHarness({
    getHost: () => fixture.adapter.host(),
    readTask: (taskId) => fixture.readTask(taskId),
  });
  fixture.setCancelInvocation((tabId) => {
    harness.cancelInvocation(tabId);
  });
  try {
    assert.equal(harness.wiredCancelSource.includes("cancelLoopPlusInvocation("), true);
    assert.equal(harness.wiredCancelSource.includes("stopRunForTab("), false);
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "dispatch",
          subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts"), subtask("C", "src/c.ts")],
        }),
      });
    });
    fixture.queueMain(async (input, tabId) => {
      await fixture.holdMain();
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "accept",
          reviewEventId: currentEventId(input.displayPrompt),
          subtasks: [subtask("D", "src/d.ts")],
        }),
      });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 3, "A B C running");
    const taskId = fixture.mainCalls[0].loopTaskId ?? "";
    harness.noteTab(fixture.target.tabId, { taskRole: "main", loopTaskId: taskId });
    for (const parked of fixture.parkedAttempts()) {
      harness.noteTab(parked.tabId, { taskRole: "subtask", loopTaskId: taskId });
      harness.attachParallel(parked.tabId, {
        loopTaskId: taskId,
        taskRole: "subtask",
        onStop: () => {
          if (fixture.parkedSubtaskIds().includes(parked.subtaskId)) {
            fixture.releaseParked(parked.subtaskId);
          }
        },
      });
    }
    fixture.finishParked("A", { status: "end", content: "A attempt result" });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "review A");
    harness.attachInteractive(fixture.target.tabId, {
      loopTaskId: taskId,
      taskRole: "main",
      onStop: () => fixture.releaseHeldMain(),
    });
    fixture.setReportFailure("report failure");
    fixture.finishParked("B", { status: "end", content: "B attempt result" });
    await waitForLoopPlus(() => fixture.readTask(taskId)?.status === "error", "error pause");
    const paused = fixture.readTask(taskId);
    const snapshot = paused?.loopPlus as {
      parentStopped?: boolean;
      running?: Array<{ subtaskId: string }>;
      pending?: Array<{ subtaskId: string }>;
      currentReview?: { subtaskId?: string } | null;
    };
    assert.equal(paused?.status, "error");
    assert.equal(snapshot.parentStopped, false);
    assert.equal(snapshot.currentReview?.subtaskId, "A");
    assert.equal(snapshot.running?.some((item) => item.subtaskId === "C"), true);
    assert.equal(snapshot.running?.some((item) => item.subtaskId === "D"), false);
    assert.equal(snapshot.pending?.some((item) => item.subtaskId === "D"), false);
    assert.equal(fixture.parkedSubtaskIds().includes("C"), true);
    assert.deepEqual(fixture.cancelledTabs, [fixture.target.tabId]);
    assert.deepEqual(harness.parentStopIds, []);
    assert.deepEqual(harness.fallbackTaskIds, []);
    assert.deepEqual(harness.stoppedTabs, [fixture.target.tabId]);
    assert.equal(fixture.hostMessages.includes("loop-plus-report-failed"), true);
    assert.equal(fixture.hostMessages.includes("loop-plus-stopped"), false);
    assert.equal((paused?.subTasks ?? []).some((item) => item.id === "D"), false);
    assert.equal(fixture.mainCalls.length, 2);

    fixture.queueMain(async (input, tabId) => {
      assert.equal(input.displayPrompt.includes("subtask=A"), true);
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({
          status: "accept",
          reviewEventId: currentEventId(input.displayPrompt),
          subtasks: [],
        }),
      });
    });
    fixture.queueMain(async (input) => {
      assert.equal(input.displayPrompt.includes("subtask=B"), true);
      await fixture.holdMain();
    });
    const resumed = fixture.adapter.runEventDriven(prompt(), {
      resumeTaskId: taskId,
      resumeRequested: true,
    }, fixture.target);
    await waitForLoopPlus(() => (
      fixture.mainCalls.length >= 4 && fixture.readTask(taskId)?.status === "running"
    ), "explicit resume");
    const resumedTask = fixture.readTask(taskId);
    const resumedSnapshot = resumedTask?.loopPlus as {
      parentStopped?: boolean;
      running?: Array<{ subtaskId: string }>;
    };
    assert.equal(resumedTask?.status, "running");
    assert.equal(resumedSnapshot.parentStopped, false);
    assert.equal(resumedSnapshot.running?.some((item) => item.subtaskId === "C"), true);
    assert.equal(fixture.parkedSubtaskIds().includes("C"), true);
    assert.equal(fixture.attemptCalls.some((call) => call.loopSubtaskId === "D"), false);
    assert.equal((resumedTask?.subTasks ?? []).some((item) => item.id === "D"), false);
    assert.deepEqual(harness.parentStopIds, []);
    running.catch(() => undefined);
    resumed.catch(() => undefined);
  } finally {
    fixture.dispose();
  }
});

test("assistant text must fall inside the actual run window and invocation anchor", () => {
  const boundary = {
    messageIds: new Set(["old-assistant", "old-user"]),
    runIds: new Set(["old-run"]),
    startedAt: 100,
  };
  const subtaskQuery = {
    taskId: "task-main",
    round: 1,
    role: "subtask" as const,
    subtaskId: "A",
    displayPrompt: "PROMPT_A",
  };
  const mainQuery = {
    taskId: "task-main",
    round: 1,
    role: "main" as const,
    displayPrompt: "PROMPT_MAIN",
  };
  const run = {
    id: "run-new",
    cli: "codex" as const,
    sessionId: "session",
    prompt: "PROMPT_A",
    startedAt: 200,
    endedAt: 300,
    durationMs: 100,
    status: "end" as const,
    taskRole: "subtask" as const,
    loopTaskId: "task-main",
    loopRound: 1,
    loopSubtaskId: "A",
  };
  const mainRun = {
    ...run,
    id: "run-main",
    prompt: "PROMPT_MAIN",
    taskRole: "main" as const,
    loopSubtaskId: undefined,
  };
  const assistant = {
    role: "assistant" as const,
    taskRole: "subtask" as const,
    loopTaskId: "task-main",
    loopRound: 1,
    loopSubtaskId: "A",
  };
  const mainAssistant = {
    role: "assistant" as const,
    taskRole: "main" as const,
    loopTaskId: "task-main",
    loopRound: 1,
  };
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...assistant,
    id: "stale",
    content: "STALE_BEFORE_ACTUAL_RUN",
    createdAt: 150,
  }], boundary, subtaskQuery, run), null);
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...assistant,
    id: "after",
    content: "AFTER_END",
    createdAt: 350,
  }], boundary, subtaskQuery, run), null);
  assert.equal(selectLoopPlusInvocationAssistant([], boundary, subtaskQuery, run), null);
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...assistant,
    id: "fresh",
    content: "FRESH",
    createdAt: 250,
  }], boundary, subtaskQuery, run), "FRESH");
  assert.equal(selectLoopPlusInvocationAssistant([
    { ...assistant, id: "decision", content: "COMPLETE_DECISION", createdAt: 250 },
    { ...assistant, id: "thinking-tail", content: "reasoning projection", createdAt: 260, kind: "thinking" },
  ], boundary, subtaskQuery, run), "COMPLETE_DECISION");
  assert.equal(selectLoopPlusInvocationAssistant([
    { ...assistant, id: "decision", content: "COMPLETE_DECISION", createdAt: 250 },
    { ...assistant, id: "subagent-tail", content: "delegated output", createdAt: 260, subagentId: "agent-1" },
  ], boundary, subtaskQuery, run), "COMPLETE_DECISION");
  const identifiedQuery = { ...subtaskQuery, attemptId: "attempt-current" };
  const identifiedRun = { ...run, loopAttemptId: "attempt-current" };
  const identifiedAssistant = { ...assistant, loopAttemptId: "attempt-current" };
  const identifiedMessage = { ...identifiedAssistant, id: "identified", content: "IDENTIFIED", createdAt: 250 };
  assert.equal(selectLoopPlusInvocationRun([identifiedRun], boundary, identifiedQuery), identifiedRun);
  assert.equal(selectLoopPlusInvocationRun([run], boundary, identifiedQuery), null);
  assert.equal(selectLoopPlusInvocationAssistant([identifiedMessage], boundary, identifiedQuery, identifiedRun), "IDENTIFIED");
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...identifiedMessage,
    loopAttemptId: undefined,
  }], boundary, identifiedQuery, identifiedRun), null);
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...identifiedMessage,
    loopAttemptId: "attempt-old",
  }], boundary, identifiedQuery, identifiedRun), null);
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...assistant,
    id: "old-assistant",
    content: "REUSED_ID",
    createdAt: 250,
  }], boundary, subtaskQuery, run), null);
  assert.equal(selectLoopPlusInvocationAssistant([
    { ...assistant, id: "dup", content: "FIRST", createdAt: 240 },
    { ...assistant, id: "dup", content: "SECOND", createdAt: 260 },
  ], boundary, subtaskQuery, run), null);
  const invalidRun = { ...run, startedAt: 300, endedAt: 200 };
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...assistant,
    id: "fresh",
    content: "FRESH",
    createdAt: 250,
  }], boundary, subtaskQuery, invalidRun), null);
  assert.equal(selectLoopPlusInvocationRun([invalidRun], boundary, subtaskQuery), null);
  const preloadedUser = {
    id: "user-preload",
    role: "user" as const,
    content: "PROMPT_A",
    createdAt: 120,
    taskRole: "subtask" as const,
    loopTaskId: "task-main",
    loopRound: 1,
    loopSubtaskId: "A",
  };
  const fresh = { ...assistant, id: "fresh", content: "FRESH", createdAt: 250 };
  assert.equal(selectLoopPlusInvocationAssistant([
    preloadedUser,
    fresh,
    {
      id: "user-other",
      role: "user" as const,
      content: "OTHER_PROMPT",
      createdAt: 280,
      taskRole: "subtask" as const,
      loopTaskId: "task-main",
      loopRound: 1,
      loopSubtaskId: "A",
    },
  ], boundary, subtaskQuery, run), "FRESH");
  assert.equal(selectLoopPlusInvocationAssistant([
    preloadedUser,
    fresh,
    { ...preloadedUser, id: "user-b", createdAt: 280, loopSubtaskId: "B" },
  ], boundary, subtaskQuery, run), "FRESH");
  assert.equal(selectLoopPlusInvocationAssistant([
    { ...preloadedUser, id: "old-user", createdAt: 50 },
    fresh,
  ], boundary, subtaskQuery, run), "FRESH");
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...mainAssistant,
    id: "main-stale",
    content: "STALE_BEFORE_ACTUAL_RUN",
    createdAt: 150,
  }], boundary, mainQuery, mainRun), null);
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...mainAssistant,
    id: "main-after",
    content: "AFTER_END",
    createdAt: 350,
  }], boundary, mainQuery, mainRun), null);
  assert.equal(selectLoopPlusInvocationAssistant([], boundary, mainQuery, mainRun), null);
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...mainAssistant,
    id: "main-fresh",
    content: "FRESH_MAIN",
    createdAt: 250,
  }], boundary, mainQuery, mainRun), "FRESH_MAIN");
  assert.equal(selectLoopPlusInvocationAssistant([{
    ...mainAssistant,
    id: "old-assistant",
    content: "REUSED_ID",
    createdAt: 250,
  }], boundary, mainQuery, mainRun), null);

  const continuationQuery = {
    taskId: "task-main",
    round: 1,
    role: "subtask" as const,
    subtaskId: "A",
  };
  assert.equal(selectLoopPlusContinuationDetail([fresh], run, continuationQuery), "FRESH");
  assert.equal(selectLoopPlusContinuationDetail([{
    ...fresh,
    createdAt: 150,
    content: "STALE_BEFORE_ACTUAL_RUN",
  }], run, continuationQuery), null);
  assert.equal(selectLoopPlusContinuationDetail([{
    ...fresh,
    createdAt: 350,
    content: "AFTER_END",
  }], run, continuationQuery), null);
  assert.equal(selectLoopPlusContinuationDetail([], run, continuationQuery), null);
  assert.equal(selectLoopPlusContinuationDetail([
    { ...fresh, id: "dup", createdAt: 150, content: "OLD" },
    { ...fresh, id: "dup", createdAt: 250, content: "NEW" },
  ], run, continuationQuery), null);
});

test("main and attempt reads reject text outside the run, missing text, and reused ids", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    seedMainParent(fixture, "task-main");
    const mainTarget = fixture.target;
    const mainRequest = {
      taskId: "task-main",
      kind: "review" as const,
      prompt: "review the bounded run",
      modelPrompt: "review the bounded run",
      reviewEventId: "event-window",
      target: mainTarget,
    };
    fixture.queueMain(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "STALE_BEFORE_ACTUAL_RUN",
        createdAt: now,
        userCreatedAt: now,
        runStartedAt: now + 1_000,
        runEndedAt: now + 2_000,
      });
    });
    await assert.rejects(fixture.adapter.runMain(mainRequest).promise, { code: "LOOP_PLUS_FINAL_UNCONFIRMED" });

    fixture.queueMain(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "AFTER_END",
        createdAt: now + 3_000,
        userCreatedAt: now,
        runStartedAt: now,
        runEndedAt: now + 1_000,
      });
    });
    await assert.rejects(fixture.adapter.runMain({ ...mainRequest, prompt: "review after the run" }).promise, { code: "LOOP_PLUS_FINAL_UNCONFIRMED" });

    fixture.queueMain(async () => undefined);
    await assert.rejects(fixture.adapter.runMain({ ...mainRequest, prompt: "review without text" }).promise, { code: "LOOP_PLUS_RUN_UNCONFIRMED" });

    fixture.queueMain(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "FRESH_MAIN",
        createdAt: now + 40,
        userCreatedAt: now,
        runStartedAt: now + 20,
        runEndedAt: now + 80,
      });
    });
    assert.equal(await fixture.adapter.runMain({ ...mainRequest, prompt: "review with fresh text" }).promise, "FRESH_MAIN");

    fixture.seedHistory({
      ...prompt("old main"),
      taskRole: "main",
      loopTaskId: "task-main",
      loopRound: 1,
    }, mainTarget.tabId, {
      content: "OLD_MAIN",
      status: "end",
      prompt: "old main",
      assistantId: "reused-main",
    });
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: "REUSED_MAIN",
        assistantId: "reused-main",
      });
    });
    await assert.rejects(fixture.adapter.runMain({ ...mainRequest, prompt: "review with a reused id" }).promise, { code: "LOOP_PLUS_FINAL_UNCONFIRMED" });

    const attempt = {
      taskId: "task-main",
      subtaskId: "A",
      attemptId: "window-a",
      title: "A",
      prompt: longPrompt("A", "src/a.ts"),
      modelPrompt: "model",
      writeFiles: ["src/a.ts"],
      round: 1,
      targetCli: "codex" as const,
    };
    fixture.setAttemptAction(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "STALE_BEFORE_ACTUAL_RUN",
        createdAt: now,
        userCreatedAt: now,
        runStartedAt: now + 1_000,
        runEndedAt: now + 2_000,
      });
    });
    const staleAttempt = await fixture.adapter.startAttempt({ ...attempt, attemptId: "stale-a" }).promise;
    assert.notEqual(staleAttempt.detail, "STALE_BEFORE_ACTUAL_RUN");

    fixture.setAttemptAction(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "AFTER_END",
        createdAt: now + 3_000,
        userCreatedAt: now,
        runStartedAt: now,
        runEndedAt: now + 1_000,
      });
    });
    const lateAttempt = await fixture.adapter.startAttempt({ ...attempt, attemptId: "late-window-a" }).promise;
    assert.notEqual(lateAttempt.detail, "AFTER_END");

    fixture.setAttemptAction(async () => undefined);
    const missingAttempt = await fixture.adapter.startAttempt({ ...attempt, attemptId: "missing-a" }).promise;
    assert.equal(missingAttempt.outcome, "failed");

    fixture.setAttemptAction(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "FRESH_ATTEMPT",
        createdAt: now + 40,
        userCreatedAt: now,
        runStartedAt: now + 20,
        runEndedAt: now + 80,
      });
    });
    const freshAttempt = await fixture.adapter.startAttempt({ ...attempt, attemptId: "fresh-a" }).promise;
    assert.equal(freshAttempt.outcome, "completed");
    assert.equal(freshAttempt.detail, "FRESH_ATTEMPT");

    fixture.setSubtaskTab("dup-sub");
    fixture.seedHistory({
      ...prompt("old subtask"),
      taskRole: "subtask",
      loopTaskId: "task-main",
      loopRound: 1,
      loopSubtaskId: "A",
    }, "dup-sub", {
      content: "OLD_SUBTASK_RESULT",
      status: "end",
      prompt: "old subtask",
      assistantId: "reused-attempt",
    });
    fixture.setAttemptAction(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: "REUSED_ATTEMPT",
        assistantId: "reused-attempt",
      });
    });
    const reusedAttempt = await fixture.adapter.startAttempt({ ...attempt, attemptId: "reused-a" }).promise;
    assert.notEqual(reusedAttempt.detail, "REUSED_ATTEMPT");
    assert.notEqual(reusedAttempt.detail, "OLD_SUBTASK_RESULT");

    fixture.setSubtaskTab(null);
    fixture.setAttemptAction(async (input, tabId) => {
      const now = Date.now();
      fixture.publish(input, tabId, {
        status: "end",
        content: "INVALID_WINDOW",
        createdAt: now + 50,
        runStartedAt: now + 200,
        runEndedAt: now + 100,
      });
    });
    const invalidAttempt = await fixture.adapter.startAttempt({ ...attempt, attemptId: "invalid-a" }).promise;
    assert.equal(invalidAttempt.outcome, "failed");
    assert.notEqual(invalidAttempt.detail, "INVALID_WINDOW");
  } finally {
    fixture.dispose();
  }
});


test("adapter manual stop waits for continuation notification before review", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }),
      });
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "A started");
    const attempt = fixture.peekParked("A");
    assert.ok(attempt);
    const taskId = attempt.input.loopTaskId ?? "";
    fixture.finishParked("A", { status: "stopped", content: "partial work" });
    await waitForLoopPlus(() => fixture.readTask(taskId)?.subTasks[0]?.status === "blocked", "interrupted reservation persisted");
    const interrupted = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    assert.equal(interrupted.running.length, 1);
    assert.equal(interrupted.currentReview, null);
    assert.equal(interrupted.seenAttempts[0]?.disposition, "open");
    assert.equal(fixture.mainCalls.length, 1);
    assert.deepEqual(fixture.closedSubtaskTabs, []);
    assert.doesNotMatch(reportText(fixture.rootDir), /## Attempt result/);

    fixture.publish(attempt.input, attempt.tabId, { status: "stopped", content: "interrupted again" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot().currentReview, null);

    // The extension sends this notification only for the latest successful continuation run.
    fixture.adapter.host().notifySubtaskContinuation(taskId, "A", "completed", "continuation done");
    fixture.adapter.host().notifySubtaskContinuation(taskId, "A", "completed", "duplicate");
    await running;
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    const finished = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    assert.equal(finished.seenAttempts.length, 1);
    assert.equal(finished.seenAttempts[0]?.disposition, "reviewed");
    assert.equal((reportText(fixture.rootDir).match(/## Attempt result/g) ?? []).length, 1);
  } finally {
    fixture.dispose();
  }
});

test("群聊按钮从历史配置锁 needs-review 快照续跑原 Loop+ 并保留验收顺序", { timeout: 5000 }, async () => {
  const configId = "original-config";
  let duringPreparation: (() => Promise<void>) | undefined;
  let admissionAttempts = 0;
  let resumeCommits = 0;
  const persistence = createMemoryTaskPersistence();
  const fixture = createLoopPlusRuntimeFixture({ configId, taskPersistence: persistence, prepareConfigLockResume: async () => {
    admissionAttempts += 1;
    await duringPreparation?.();
  }, commitConfigLockResume: (id, patch) => {
    const current = persistence.read(id);
    if (!current || current.status !== "needs-review" || current.mainAiFailureCount !== LOOP_MAIN_AI_FAILURE_LIMIT
      || current.mainAiLastFailureCode !== RUNTIME_CONFIG_LOCK_TIMEOUT) return null;
    resumeCommits += 1;
    const updated = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
    persistence.save(updated);
    return updated;
  } });
  const reviewStarted = createDeferred();
  const runReview = createDeferred();
  const finishCloseout = createDeferred();
  let restoreBarrier: { entered: ReturnType<typeof createDeferred<void>>; release: ReturnType<typeof createDeferred<void>> } | undefined;
  const runs: Promise<unknown>[] = [];
  const taskId = "historical-config-lock-resume";
  try {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
    const specifications = [
      { subtaskId: "A", attemptId: "attempt-A", requiresAcceptance: true },
      { subtaskId: "B", attemptId: "attempt-B", requiresAcceptance: true },
      { subtaskId: "C", attemptId: "attempt-C", requiresAcceptance: true },
      { subtaskId: "successor", attemptId: "attempt-successor", dependsOn: ["A"], requiresAcceptance: true },
    ];
    scheduler.dispatch(specifications);
    while (scheduler.snapshot().running.length) {
      const attempt = scheduler.snapshot().running[0];
      assert.equal(scheduler.finish({ subtaskId: attempt.subtaskId, attemptId: attempt.attemptId, outcome: "completed" }).applied, true);
    }
    const pausedSnapshot = scheduler.snapshot();
    assert.deepEqual(pausedSnapshot.running, []);
    assert.deepEqual(pausedSnapshot.pending, []);
    const now = Date.now();
    const paused: LoopTaskRecord = {
      id: taskId, cli: "codex", workspaceKey: "workspace", taskStoreFile: fixture.storeFile,
      rootPrompt: "Verify A, B and C, then deliver the successor to A", schedulingMode: "event_driven",
      loopPlus: pausedSnapshot, status: "needs-review", createdAt: now, updatedAt: now,
      maxRounds: 20, currentRound: 1, communicationDir: path.join(fixture.rootDir, "comm", taskId),
      mainCommunicationFile: path.join(fixture.rootDir, "comm", taskId, "main.md"),
      subTasks: specifications.map(specification => ({ id: specification.subtaskId, title: specification.subtaskId,
        status: "completed", summary: `finished ${specification.subtaskId}`, updatedAt: now })),
      rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [], sessionId: fixture.target.sessionId,
      originProfile: { configId, mainThinkingMode: "low" }, loopSubtaskMode: "fullstack",
      modelRouting: { main: { cli: "codex", model: "main-model" }, subtask: { model: "sub-model" },
        subtaskFullstack: { model: "sub-model" } },
      mainAiFailureCount: LOOP_MAIN_AI_FAILURE_LIMIT, mainAiFailureLimitReached: true,
      mainAiLastFailureAt: now, mainAiLastFailureCode: RUNTIME_CONFIG_LOCK_TIMEOUT,
      mainAiLastFailureMessage: RUNTIME_CONFIG_LOCK_TIMEOUT_MESSAGE,
    };
    const restoredPause = normalizeLoopTaskRecord(JSON.parse(JSON.stringify(paused)));
    assert.ok(restoredPause);
    fixture.saveTask(restoredPause);
    const snapshot = () => createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    assert.equal(restoredPause?.mainAiFailureCount, LOOP_MAIN_AI_FAILURE_LIMIT);
    assert.equal(restoredPause?.mainAiLastFailureCode, RUNTIME_CONFIG_LOCK_TIMEOUT);
    assert.equal(paused.status, "needs-review");
    assert.equal(paused.mainAiFailureCount, LOOP_MAIN_AI_FAILURE_LIMIT);
    assert.equal(paused.mainAiLastFailureCode, RUNTIME_CONFIG_LOCK_TIMEOUT);
    assert.equal(pausedSnapshot.currentReview?.subtaskId, "A");
    assert.deepEqual(pausedSnapshot.reviewQueue.map((review) => review.subtaskId), ["B", "C", "successor"]);
    assert.ok(pausedSnapshot.currentReview);
    const frozenReviews = [pausedSnapshot.currentReview, ...pausedSnapshot.reviewQueue];
    const frozenReviewIds = frozenReviews.map((review) => review.eventId);
    assert.equal(pausedSnapshot.version, 1);
    assert.deepEqual(pausedSnapshot.pending, []);

    type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
    type Panel = NonNullable<ReturnType<CoordinatorDeps["panelsByTaskId"]["get"]>>;
    const warnings: string[] = [];
    let busy = false;
    let targetSession = fixture.target.sessionId;
    let restores = 0;
    let submissions = 0;
    let applySettlement: ((message: { canContinue: boolean }) => void) | undefined;
    let state: ReturnType<typeof buildLoopGroupChatPanelState>;
    const panel = {
      binding: { taskId, workspaceKey: "workspace", cli: fixture.target.cli, sessionId: fixture.target.sessionId },
      getState: () => state, setAskThread: () => undefined,
      update: (latest: typeof state) => { state = latest; },
      post: (message: { type: string; canContinue: boolean }) => {
        if (message.type === "loopGroupChatChat:continueTaskSettled") applySettlement?.(message);
      },
    } as unknown as Panel;
    const deps: CoordinatorDeps = {
      getExtensionUri: () => ({ fsPath: fixture.rootDir } as ReturnType<CoordinatorDeps["getExtensionUri"]>),
      panelsByTaskId: new Map([[taskId, panel]]),
      normalizeTaskId: (value: unknown) => typeof value === "string" ? value : null,
      normalizeSupplementalRequirement: () => null,
      appendSupplementalRequirement: () => [],
      appendSupplementalRequirementToCommunication: () => undefined,
      recordPromptHistory: () => undefined,
      readTaskRecord: fixture.readTask,
      updateTaskRecord: () => null,
      listTaskStoreFiles: () => [],
      readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => new Set(fixture.adapter.host().collectRunningTaskIds()),
      resolveMainPromptTarget: () => fixture.target,
      isTabRunActive: () => busy,
      isConfigLockResumeSessionAvailable: (task, restoredTabId) => !busy && task.workspaceKey === "workspace"
        && task.sessionId === targetSession && (!restoredTabId || restoredTabId === fixture.target.tabId),
      getActiveConfigIdForCli: () => configId,
      getSelectedCliModel: () => "main-model",
      restoreOriginalLoopRuntime: async (_task, options) => {
        assert.equal(options?.configLockRecovery, true);
        assert.equal(options?.originalTabId, fixture.target.tabId);
        restores += 1;
        if (restoreBarrier) { restoreBarrier.entered.resolve(); await restoreBarrier.release.promise; }
        return { ok: true, target: fixture.target,
          isOriginalTargetCurrent: () => true, codexConfigEvidence: { identity: "fixture-native-identity", provider: null } };
      },
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      runLoopPrompt: async (input, options) => {
        submissions += 1;
        assert.equal(options.preserveLoopOrigin, true);
        assert.equal(options.resumeRequested, true);
        assert.equal(options.resumeTaskId, taskId);
        assert.equal("configSelections" in input, false);
        await fixture.adapter.runEventDriven(input, options, fixture.target);
      },
      getActiveSubtaskIds: () => [],
      stopRunsForTask: () => undefined,
      markTaskStoppedByUser: () => null,
      getActiveConversationTaskId: () => taskId,
      postPanelState: async () => undefined,
      pickTask: async () => null,
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      buildCompletedConclusionAndSummaryMarkdown: () => "",
      showInformationMessage: () => undefined,
      showWarningMessage: (message) => { warnings.push(message); },
      t: (key: string) => key,
    };
    const coordinator = createLoopGroupChatPanelCoordinator(deps);
    state = buildLoopGroupChatPanelState(paused, deps);
    const message = { type: "loopGroupChatChat:continueTask", prompt: "继续原任务" } as const;
    assert.equal(state.task.canContinue, true);
    assert.equal(state.task.canSupplement, true);
    assert.equal(isLoopTaskPromptResumeCandidate(paused, { hasCompleteCompletionMessages: false }), false);
    await coordinator.continueTask(taskId, "普通入口不能解锁");
    await coordinator.handleMessage(taskId, message);
    fixture.adapter.host().checkWaitingTasks();
    assert.equal(restores, 0);
    assert.equal(fixture.mainCalls.length, 0);

    const stopped = createLoopPlusScheduler({ snapshot: paused.loopPlus });
    stopped.stopParent();
    const reserved = createLoopPlusScheduler({ snapshot: paused.loopPlus });
    assert.equal(reserved.dispatch([{ subtaskId: "dependent", attemptId: "not-yet-owned", writeFiles: ["dependent.ts"] }]).started.length, 1);
    assert.equal(buildLoopGroupChatPanelState({ ...paused, mainAiLastFailureCode: undefined,
      mainAiLastFailureMessage: RUNTIME_CONFIG_LOCK_TIMEOUT_MESSAGE }, deps).task.canContinue, true);
    for (const patch of [
      { status: "completed" }, { status: "stopped" }, { cli: "opencode" },
      { workspaceKey: "other" }, { sessionId: null }, { originProfile: { configId: "" } },
      { loopPlus: undefined }, { loopPlus: {} }, { loopPlus: stopped.snapshot() }, { loopPlus: reserved.snapshot() },
      { pendingClarification: { interactionId: "required", title: "澄清", instruction: "等待回答", formFields: [], submitLabel: "提交", cancelLabel: "取消" } },
      { mainAiLastFailureCode: "SESSION_RUN_ACTIVE" }, { mainAiLastFailureCode: null },
      { mainAiLastFailureCode: undefined, mainAiLastFailureMessage: `prefix ${RUNTIME_CONFIG_LOCK_TIMEOUT_MESSAGE}` },
    ] as Partial<LoopTaskRecord>[]) {
      const ineligible = { ...paused, ...patch };
      fixture.saveTask(ineligible);
      state = buildLoopGroupChatPanelState(ineligible, deps);
      assert.equal(state.task.canContinue, false, JSON.stringify(patch));
      await coordinator.handleMessage(taskId, message, panel);
    }
    fixture.saveTask(paused);
    busy = true;
    state = buildLoopGroupChatPanelState(paused, deps);
    assert.equal(state.task.canContinue, false);
    await coordinator.handleMessage(taskId, message, panel);
    assert.equal(restores, 0);
    busy = false;
    state = buildLoopGroupChatPanelState(paused, deps);

    for (const changed of ["target", "record"]) {
      restoreBarrier = { entered: createDeferred(), release: createDeferred() };
      const stale = coordinator.handleMessage(taskId, message, panel);
      await restoreBarrier.entered.promise;
      if (changed === "target") targetSession = "different-session";
      else fixture.saveTask({ ...paused, originProfile: { configId: "different-config" } });
      restoreBarrier.release.resolve();
      await stale;
      assert.equal(fixture.readTask(taskId)?.status, "needs-review");
      assert.equal(fixture.readTask(taskId)?.mainAiFailureCount, LOOP_MAIN_AI_FAILURE_LIMIT);
      assert.deepEqual(snapshot(), pausedSnapshot);
      assert.equal(submissions, 0);
      if (changed === "record") assert.equal(fixture.readTask(taskId)?.originProfile?.configId, "different-config");
      fixture.saveTask(paused);
      targetSession = fixture.target.sessionId;
      state = buildLoopGroupChatPanelState(paused, deps);
    }
    restoreBarrier = undefined;

    const queued = createLoopPlusScheduler({ snapshot: pausedSnapshot });
    const parkedAttempt = { subtaskId: "pending-child", attemptId: "pending-child-attempt" };
    assert.equal(queued.dispatch([parkedAttempt]).started.length, 1);
    assert.equal(queued.releaseUnstarted([parkedAttempt.attemptId]).released.length, 1);
    fixture.saveTask({ ...paused, loopPlus: queued.snapshot() });
    assert.equal(snapshot().pending.length, 1);
    fixture.saveTask(paused);
    for (const change of ["session", "busy"] as const) {
      const entered = createDeferred();
      const prepared = createDeferred();
      const before = structuredClone(fixture.readTask(taskId));
      const warningCount = warnings.length;
      duringPreparation = async () => { entered.resolve(); await prepared.promise; };
      const refused = coordinator.handleMessage(taskId, message, panel);
      await entered.promise;
      assert.deepEqual(fixture.readTask(taskId), before);
      if (change === "busy") busy = true;
      else targetSession = "rebound-during-preflight";
      prepared.resolve();
      await refused;
      assert.equal(warnings.length, warningCount + 1);
      assert.deepEqual(fixture.readTask(taskId), before);
      assert.equal(fixture.mainCalls.length, 0);
      assert.equal(fixture.attemptCalls.length, 0);
      busy = false;
      targetSession = fixture.target.sessionId;
    }
    duringPreparation = undefined;
    state = buildLoopGroupChatPanelState(paused, deps);
    const rejectedSubmissions = submissions;
    const rejectedAdmissions = admissionAttempts;

    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as Parameters<typeof buildLoopGroupChatPanelHtml>[0], state);
    assert.match(html, /<button class="button primary"[^>]*data-action="continueTask"[^>]*>继续执行<span[^>]*role="status"[^>]*hidden>/u);
    const loading = { hidden: true };
    const attributes = new Map<string, string>();
    const button = {
      disabled: false,
      querySelector: () => loading,
      setAttribute: (key: string, value: string) => { attributes.set(key, value); },
      hasAttribute: (key: string) => attributes.has(key),
      removeAttribute: (key: string) => { attributes.delete(key); },
    };
    const input = { value: "", focus: () => undefined, select: () => undefined, removeAttribute: () => undefined };
    const supplementElements = new Map<string, {
      hidden: boolean;
      tabIndex: number;
      attributes: Map<string, string>;
      active: boolean;
      classList: { toggle: (token: string, active: boolean) => void };
      setAttribute: (key: string, value: string) => void;
      removeAttribute: (key: string) => void;
      focus: () => void;
    }>();
    for (const id of ["supplementTabs", "supplementSubmitTab", "supplementHistoryTab", "supplementSubmitPanel", "supplementHistoryPanel"]) {
      const element = {
        hidden: false,
        tabIndex: 0,
        attributes: new Map<string, string>(),
        active: false,
        classList: { toggle: (_token: string, active: boolean) => { element.active = active; } },
        setAttribute(key: string, value: string) { this.attributes.set(key, value); },
        removeAttribute(key: string) { this.attributes.delete(key); },
        focus() { this.active = true; },
      };
      supplementElements.set(id, element);
    }
    const source = html.slice(html.indexOf("function openContinueDialog"), html.indexOf("function submitSupplementDialog"));
    const actions = vm.runInNewContext(`${source}\n({openContinueDialog, submitContinueDialog, applyContinueTaskSettled})`, {
      continueDialogBackdrop: { classList: { add: () => undefined, remove: () => undefined }, setAttribute: () => undefined },
      continueDialogInput: input, continueDialogConfirm: { dataset: {}, hidden: false, removeAttribute: () => undefined }, continueDialogOpen: false,
      continueDialogMode: undefined, continueDialogOpener: null, continueRequestPending: false,
      supplementDialogGeneration: 0, pendingSupplementUploads: new Map(), supplementUploadsInProgress: 0, supplementUploadError: "",
      setSupplementUploadStatus: () => undefined,
      continueActionSlot: {}, continueAction: { html: "继续执行", canContinue: true }, replaceHtml: () => undefined,
      continueRequestId: null, requestSessionId: "fixture", requestSequence: 0,
      actionButton: () => button, window: {}, document: { activeElement: button, getElementById: (id: string) => supplementElements.get(id) ?? null },
      setContinueDialogError: () => undefined, saveDialogState: () => undefined, requestRefresh: () => undefined,
      clearDialogState: () => undefined,
      vscode: { postMessage: (payload: typeof message) => { runs.push(coordinator.handleMessage(taskId, payload, panel)); } },
    }) as { openContinueDialog: () => void; submitContinueDialog: () => void; applyContinueTaskSettled: typeof applySettlement };
    applySettlement = actions.applyContinueTaskSettled;
    fixture.queueMain(async (input, tabId) => {
      assert.equal(input.loopTaskId, taskId);
      assert.equal(tabId, fixture.target.tabId);
      assert.equal(targetSession, fixture.target.sessionId);
      assert.equal(input.loopMainModel, "main-model");
      assert.equal(currentEventId(input.displayPrompt), pausedSnapshot.currentReview?.eventId);
      reviewStarted.resolve();
      await runReview.promise;
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "accept", reviewEventIds: frozenReviewIds,
        reviews: frozenReviewIds.map((reviewEventId) => ({ reviewEventId, acceptance: "passed", reason: "Synthetic result verified" })),
        acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
        remainingGoalAssessment: { requirements: [], noRemainingReason: "No other unfinished requirements remain." } }) });
    });
    fixture.queueMain(async (input, tabId) => {
      await finishCloseout.promise;
      fixture.publish(input, tabId, { status: "end", content: completedDecision() });
    });
    actions.openContinueDialog();
    assert.equal(supplementElements.get("supplementTabs")?.hidden, true);
    assert.equal(supplementElements.get("supplementSubmitPanel")?.hidden, false);
    assert.equal(supplementElements.get("supplementHistoryPanel")?.hidden, true);
    assert.equal(supplementElements.get("supplementSubmitTab")?.active, true);
    assert.equal(supplementElements.get("supplementHistoryTab")?.active, false);
    actions.submitContinueDialog();
    actions.submitContinueDialog();
    assert.equal(button.disabled, true);
    assert.equal(loading.hidden, false);
    const resumed = runs.at(-1)!;
    await coordinator.handleMessage(taskId, message, panel);
    await Promise.race([reviewStarted.promise, resumed.then(() => {
      assert.fail(`original review did not start: ${warnings.at(-1)}; ${fixture.readTask(taskId)?.finalSummary}`);
    })]);
    assert.equal(submissions, rejectedSubmissions + 1);
    assert.equal(admissionAttempts, rejectedAdmissions + 1);
    assert.equal(fixture.mainCalls.length, 1);
    const reviewPrompt = fixture.mainCalls[0].displayPrompt;
    assert.match(reviewPrompt, /^Prompt kind: review$/m);
    assert.match(reviewPrompt, /^Acceptance batch count: 4$/m);
    assert.match(reviewPrompt, /^Maximum acceptance batch size: 4$/m);
    const frozenBatch = reviewPrompt.match(/^Acceptance batch, frozen host-selected order\.[^\n]*\n([\s\S]*?)\nReview queue count:/m);
    assert.deepEqual(frozenBatch?.[1].split("\n"), frozenReviewIds.map((eventId, index) => `${index + 1}. ${eventId}`));
    assert.equal(resumeCommits, 1);
    assert.deepEqual(fixture.createdTaskIds, []);
    assert.deepEqual(fixture.readTask(taskId)?.modelRouting, paused.modelRouting);
    assert.deepEqual(snapshot().currentReview, pausedSnapshot.currentReview);
    assert.deepEqual(snapshot().reviewQueue, pausedSnapshot.reviewQueue);
    assert.deepEqual(snapshot().pending, []);
    runReview.resolve();
    await waitForLoopPlus(() => fixture.mainCalls.length >= 2, "closeout request after accepting the full frozen batch");
    assert.equal(fixture.mainCalls.length, 2);
    const closeout = fixture.mainCalls[1];
    assert.equal(closeout.loopTaskId, taskId);
    assert.equal(closeout.displayPrompt.match(/^Prompt kind: (\S+)$/m)?.[1], "continue");
    assert.match(closeout.displayPrompt, /^Acceptance batch count: 0$/m);
    assert.match(closeout.displayPrompt, /^Snapshot says completion is allowed: yes$/m);
    const advanced = snapshot();
    assert.equal(advanced.currentReview, null);
    assert.deepEqual(advanced.reviewQueue, []);
    assert.deepEqual(advanced.reportQueue ?? [], pausedSnapshot.reportQueue ?? []);
    assert.deepEqual(advanced.userMessageQueue, []);
    assert.deepEqual(advanced.seenAttempts.map(({ subtaskId, disposition, acceptance }) => [subtaskId, disposition, acceptance]),
      frozenReviews.map(({ subtaskId }) => [subtaskId, "reviewed", "passed"]));
    assert.deepEqual(fixture.attemptCalls, []);
    finishCloseout.resolve();
    await resumed;
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.equal(resumeCommits, 1);
  } finally {
    restoreBarrier?.release.resolve();
    fixture.adapter.host().stopParent(taskId);
    runReview.resolve();
    finishCloseout.resolve();
    await Promise.allSettled(runs);
    fixture.dispose();
  }
});

test("普通 Loop+ 暂停时交还续跑请求，读盘暂不可用仍持续观察活动子任务", { timeout: 5000 }, async () => {
  const records = createMemoryTaskPersistence();
  let failProgress = true;
  let hidePaused = true;
  let refusedCommits = 0;
  const fixture = createLoopPlusRuntimeFixture({ taskPersistence: { ...records,
    read: (id, options) => {
      const task = records.read(id);
      if (hidePaused && task?.status === "error") {
        options?.onUnavailable?.("identity-lock-present");
        return null;
      }
      return task;
    },
    update: (id, patch) => {
      const current = records.read(id);
      if (!current) return null;
      const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      records.save(saved);
      return saved;
    },
  }, commitOrdinaryRun: (expected, patch) => {
    const current = records.read(expected.id);
    if (current?.status !== "running" || current.updatedAt !== expected.updatedAt) return null;
    if (failProgress && patch.loopPlusProgressPercent === 37) {
      refusedCommits++;
      return null;
    }
    const saved = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
    records.save(saved);
    return saved;
  } });
  let taskId = "";
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("A", "a.ts"), subtask("B", "b.ts")] }) }));
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end", content: decision({
      status: "accept", reviewEventId: buildLoopPlusFinishEventId("A", "lp1-A"), progressPercent: 37,
    }) }));
    const first = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 2, "两个子任务就绪");
    taskId = fixture.createdTaskIds[0];
    const observation = fixture.adapter.observeTask!(taskId)!;
    let drained = false;
    void observation.done.then(() => { drained = true; });
    fixture.finishParked("A", { status: "end", content: "A 已交付" });
    assert.equal(await first, true);
    assert.equal(refusedCommits, 1);
    const paused = records.read(taskId)!;
    assert.equal(paused.status, "error");
    assert.equal(paused.loopPlusProgressPercent, 0);
    const snapshot = createLoopPlusScheduler({ snapshot: paused.loopPlus }).snapshot();
    assert.equal(snapshot.seenAttempts.find(item => item.attemptId === "lp1-A")?.disposition, "finished");
    assert.equal(drained, false);
    assert.deepEqual(fixture.parkedSubtaskIds(), ["B"]);
    hidePaused = false;
    failProgress = false;
    fixture.queueMain(async () => { await fixture.holdMain(); });
    const second = fixture.adapter.runEventDriven(prompt("继续"), {
      resumeTaskId: taskId, resumeRequested: true, resumeUserMessage: "继续", preserveLoopOrigin: true,
    }, fixture.target);
    await waitForLoopPlus(() => fixture.mainCalls.length === 3, "暂停后接收下一次续跑");
    assert.equal(fixture.mainCalls.at(-1)?.loopTaskId, taskId);
    assert.deepEqual(fixture.attemptCalls.map(input => input.loopSubtaskId), ["A", "B"]);
    fixture.adapter.host().stopParent(taskId);
    await Promise.all([second, observation.done]);
    assert.equal(drained, true);
  } finally {
    hidePaused = false;
    if (taskId) fixture.adapter.host().stopParent(taskId);
    fixture.dispose();
  }
});

test("群聊补充会让宿主中断的 stopped Loop+ 复用已保存消息续跑一次", { timeout: 5000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  let continuationStarts = 0;
  let continuationRequests = 0;
  let submissionResult = "";
  const continueMessages: string[] = [];
  const continuationLogs: string[] = [];
  const continuationSteps: string[] = [];
  let continuedInput: PromptRunInput | undefined;
  const taskId = "supplement-resumes-interrupted-loop-plus";
  try {
    seedMainParent(fixture, taskId);
    const task = fixture.readTask(taskId)!;
    fixture.saveTask({ ...task, status: "stopped", runtimeInterrupted: true,
      loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), supplementalRequirements: [] });
    fixture.queueMain(async (input, tabId) => {
      continuationStarts += 1;
      continuedInput ??= input;
      fixture.publish(input, tabId, { status: "end", content: completedDecision(null) });
    });

    const coordinator = createLoopGroupChatPanelCoordinator({
      panelsByTaskId: new Map(),
      normalizeTaskId: (value: unknown) => typeof value === "string" ? value : null,
      normalizeSupplementalRequirement: (value: unknown) => typeof value === "string" ? value.trim() : null,
      appendSupplementalRequirement: (_previous: string[] | undefined, value: string) => [value],
      appendSupplementalRequirementToCommunication: () => undefined,
      recordPromptHistory: () => undefined,
      submitLoopPlusSupplement: (id: string, text: string) => {
        submissionResult = fixture.adapter.host().submitSupplementalRequirement(id, text);
        return submissionResult as any;
      },
      readTaskRecord: fixture.readTask,
      updateTaskRecord: (id: string, patch: Partial<LoopTaskRecord>) => {
        const current = fixture.readTask(id);
        if (!current) return null;
        const updated = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
        fixture.saveTask(updated);
        return updated;
      },
      listTaskStoreFiles: () => [], readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => new Set(fixture.adapter.host().collectRunningTaskIds()),
      resolveMainPromptTarget: (_task: LoopTaskRecord, options?: { createIfMissing?: boolean }) => {
        continuationSteps.push(`target:${String(options?.createIfMissing)}`);
        return fixture.target;
      },
      isTabRunActive: () => false,
      revealPanelView: async () => undefined,
      getActiveConfigIdForCli: () => { continuationSteps.push("config"); return null; },
      getSelectedCliModel: () => { continuationSteps.push("model"); return "main-model"; },
      getSelectedLoopCliModel: (_cli: string, role: string) => { continuationSteps.push(`role-model:${role}`); return null; },
      getSelectedLoopSubtaskCli: () => { continuationSteps.push("subtask-cli"); return null; },
      getSelectedLoopFrontendCli: () => { continuationSteps.push("frontend-cli"); return null; },
      getSelectedLoopFullstackCli: () => { continuationSteps.push("fullstack-cli"); return null; },
      getSelectedLoopSubtaskMode: () => { continuationSteps.push("subtask-mode"); return "fullstack"; },
      runLoopPrompt: async (input: PromptRunInput, options: Record<string, unknown>) => {
        continuationRequests += 1;
        assert.equal(options.resumeTaskId, taskId);
        assert.equal(options.resumeRequested, true);
        await fixture.adapter.runEventDriven(input, options as any, fixture.target);
      },
      stopRunsForTask: () => undefined,
      markTaskStoppedByUser: () => null,
      postPanelState: async () => undefined,
      getActiveConversationTaskId: () => taskId,
      showInformationMessage: (message: string) => { continueMessages.push(message); },
      showWarningMessage: (message: string) => { continueMessages.push(message); },
      pickTask: async () => null,
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      getActiveSubtaskIds: () => [],
      switchVisibleConversationTabForLoop: async () => { continuationSteps.push("switch"); },
      logEvent: (event: string, payload: Record<string, unknown>) => { continuationLogs.push(`${event}:${JSON.stringify(payload)}`); },
      t: (key: string) => key,
    } as any);

    await coordinator.handleMessage(taskId, { type: "loopGroupChatChat:supplementTask", prompt: "核对补充要求" });
    for (let attempt = 0; attempt < 200 && fixture.mainCalls.length === 0
      && !continuationLogs.some((entry) => entry.includes("loop-group-chat-continue-settled")); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(continuationRequests, 1,
      `stored supplement enters the ordinary continuation path once: submission=${submissionResult}, requests=${continuationRequests}, steps=${continuationSteps.join(",")}, messages=${continueMessages.join(" | ")}, logs=${continuationLogs.join(" | ")}`);
    assert.equal(fixture.readTask(taskId)?.status, "running",
      `the stopped host-interrupted task enters its normal running state: requests=${continuationRequests}, starts=${continuationStarts}, logs=${continuationLogs.join(" | ")}`);
    assert.equal(continuationStarts, 1, "the resumed main runner starts exactly once");
    assert.ok(fixture.mainCalls.length >= 1, "the ordinary adapter performs its main prompt work");
    assert.ok(fixture.mainCalls.every((input) => input.taskRole === "main"));
    assert.match(JSON.stringify(continuedInput), /核对补充要求/);
    assert.equal(fixture.readTask(taskId)?.supplementalRequirements?.[0], "核对补充要求");
  } finally {
    fixture.adapter.host().stopParent(taskId);
    fixture.dispose();
  }
});

test("群聊在活跃同级结束前拒绝恢复中断子任务", { timeout: 5000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  let originalRun: Promise<boolean> | undefined;
  try {
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")] }),
      });
    });
    fixture.queueMain(async (input) => {
      assert.match(input.displayPrompt, /继续执行/u);
      await fixture.holdMain();
    });
    originalRun = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 2, "初始子任务启动");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    const before = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    const originalRouting = JSON.stringify(fixture.readTask(taskId)?.modelRouting);
    const originalTargetCount = fixture.createdSubtaskTargets.length;
    fixture.finishParked("A", { status: "stopped", content: "手动中断" });
    await waitForLoopPlus(() => fixture.readTask(taskId)?.subTasks[0]?.status === "blocked", "中断状态落盘");

    const coordinator = createLoopGroupChatPanelCoordinator({
      panelsByTaskId: new Map(),
      normalizeTaskId: (value: unknown) => typeof value === "string" ? value : null,
      readTaskRecord: fixture.readTask,
      updateTaskRecord: (id: string, patch: Record<string, unknown>) => {
        const task = fixture.readTask(id);
        if (!task) return null;
        const updated = { ...task, ...patch, updatedAt: Date.now() };
        fixture.saveTask(updated);
        return updated;
      },
      collectRunningTaskIds: () => new Set(fixture.adapter.host().collectRunningTaskIds()),
      resolveMainPromptTarget: () => fixture.target,
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      isTabRunActive: () => false,
      getActiveConfigIdForCli: () => null,
      getSelectedCliModel: () => "main-model",
      resumeLoopSubtasks: (id: string) => fixture.adapter.host().resumeInterruptedSubtasks(id),
      notifyLoopPlusUserMessage: (id: string, text: string) => { fixture.adapter.host().submitUserMessage(id, text); },
      runLoopPrompt: (input: unknown, options: Record<string, unknown>) => {
        return fixture.adapter.runEventDriven(input as any, options as any, fixture.target);
      },
      showInformationMessage: () => undefined,
      showWarningMessage: (message: string) => { throw new Error(message); },
      t: (key: string) => key,
    } as any);

    const beforeCalls = fixture.mainCalls.length;
    await coordinator.handleMessage(taskId, { type: "loopGroupChatChat:continueTask", prompt: "继续执行" });
    assert.equal(fixture.mainCalls.length, beforeCalls);
    assert.deepEqual(fixture.parkedSubtaskIds(), ["B"]);
    const after = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)?.loopPlus }).snapshot();
    assert.deepEqual(after.running.map((attempt) => attempt.attemptId).sort(), before.running.map((attempt) => attempt.attemptId).sort());
    assert.equal(fixture.createdSubtaskTargets.length, originalTargetCount);
    assert.equal(JSON.stringify(fixture.readTask(taskId)?.modelRouting), originalRouting);
    fixture.adapter.host().stopParent(taskId);
    fixture.releaseHeldMain();
    await originalRun;
    await waitForLoopPlus(() => fixture.completionSubscriptionCount() === 0, "停止后释放恢复子任务的完成订阅");
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    fixture.adapter.host().stopParent(fixture.mainCalls[0]?.loopTaskId ?? "");
    await Promise.allSettled([originalRun].filter((run): run is Promise<boolean> => Boolean(run)));
    fixture.dispose();
  }
});

test("切模型消息经真实 adapter 唤醒主模型并保留正在运行的子任务", { timeout: 5000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({ configId: "profile" });
  let originalRun: Promise<boolean> | undefined;
  let switchingRun: Promise<void> | undefined;
  try {
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }),
      });
    });
    fixture.queueMain(async () => { await fixture.holdMain(); });
    originalRun = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "切模型前子任务已启动");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    const coordinator = createLoopGroupChatPanelCoordinator({
      panelsByTaskId: new Map(),
      normalizeTaskId: (value: unknown) => typeof value === "string" ? value : null,
      readTaskRecord: fixture.readTask,
      updateTaskRecord: (id: string, patch: Record<string, unknown>) => {
        const task = fixture.readTask(id);
        if (!task) return null;
        const updated = { ...task, ...patch, updatedAt: Date.now() };
        fixture.saveTask(updated);
        return updated;
      },
      collectRunningTaskIds: () => new Set(fixture.adapter.host().collectRunningTaskIds()),
      resolveMainPromptTarget: () => fixture.target,
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      isTabRunActive: () => false,
      getActiveConfigIdForCli: () => "profile",
      getSelectedCliModel: () => "main-model",
      getLoopModelSwitchOptions: () => ["new-main", "main-model", "sub-model"].map((value) => ({ value, label: value })),
      restoreOriginalLoopRuntime: async () => ({ ok: true, target: fixture.target }),
      resumeLoopSubtasks: (id: string) => fixture.adapter.host().resumeInterruptedSubtasks(id),
      runLoopPrompt: (input: unknown, options: Record<string, unknown>) => {
        switchingRun = fixture.adapter.runEventDriven(input as any, options as any, fixture.target).then(() => undefined);
        return switchingRun;
      },
      showInformationMessage: () => undefined,
      showWarningMessage: (message: string) => { throw new Error(message); },
      t: (key: string) => key,
    } as any);

    const handling = coordinator.handleMessage(taskId, {
      type: "loopGroupChatChat:switchModels",
      models: { main: "new-main", fullstack: "new-main" },
    });
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "切模型触发主模型执行");
    assert.equal(fixture.mainCalls[1]?.loopMainModel, "new-main");
    assert.deepEqual(fixture.parkedSubtaskIds(), ["A"]);
    fixture.adapter.host().stopParent(taskId);
    fixture.releaseHeldMain();
    await Promise.all([handling, originalRun, switchingRun]);
    await waitForLoopPlus(() => fixture.completionSubscriptionCount() === 0, "停止后释放完成订阅");
    assert.equal(fixture.completionSubscriptionCount(), 0);
  } finally {
    fixture.adapter.host().stopParent(fixture.mainCalls[0]?.loopTaskId ?? "");
    fixture.releaseHeldMain();
    await Promise.allSettled([originalRun, switchingRun].filter((run): run is Promise<any> => Boolean(run)));
    fixture.dispose();
  }
});


test("combined accept registers the new prerequisite before filling slots freed by controls", async () => {
  const fixture = createLoopPlusRuntimeFixture({ maxConcurrency: 2 });
  let running: Promise<unknown> | undefined;
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, {
      status: "end", content: decision({ status: "dispatch", subtasks: [subtask("P", "p.ts"), subtask("X", "b.ts"),
        { ...subtask("B", "b.ts"), dependsOn: ["P"] }, subtask("C", "c.ts")] }),
    }));
    fixture.queueMain((input, tabId) => {
      const reviewEventId = currentEventId(input.displayPrompt);
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "accept", reviewEventId,
          reviews: [{ reviewEventId, acceptance: "passed", subtaskIds: ["P"] }],
          controls: [{ id: "X", action: "close" }], subtasks: [subtask("P", "p.ts")] }),
      });
    });
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, {
      status: "end", content: decision({ status: "accept", reviewEventId: currentEventId(input.displayPrompt) }),
    }));
    running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 2, "old P and X running");
    const oldAttemptId = fixture.peekParked("P")!.input.loopAttemptId;
    const taskId = fixture.createdTaskIds[0];
    const snapshot = () => createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot();
    fixture.finishParked("P", { status: "end", content: "old P complete" });
    await waitForLoopPlus(() => fixture.peekParked("P")?.input.loopAttemptId !== undefined
      && fixture.peekParked("P")?.input.loopAttemptId !== oldAttemptId, "new P starts after closing X");
    assert.deepEqual(snapshot().running.map(item => item.subtaskId).sort(), ["C", "P"]);
    assert.deepEqual(snapshot().pending.map(item => item.subtaskId), ["B"]);
    assert.equal(snapshot().seenAttempts.find(item => item.subtaskId === "X")?.disposition, "closed");
    assert.equal(snapshot().seenAttempts.find(item => item.attemptId === oldAttemptId)?.acceptance, "passed");
    assert.equal(fixture.parkedSubtaskIds().includes("B"), false);
    fixture.finishParked("P", { status: "end", content: "new P complete" });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("B"), "B starts after latest P finishes");
    assert.deepEqual(snapshot().running.map(item => item.subtaskId).sort(), ["B", "C"]);
    assert.equal(snapshot().pending.length, 0);
  } finally {
    fixture.adapter.host().stopParent(fixture.createdTaskIds[0] ?? "");
    await running;
    fixture.dispose();
  }
});

for (const hasBinding of [true, false]) test(`main reprompt closes an interrupted tab and ${hasBinding ? "resumes its session" : "opens a fresh session"} for the same logical task`, async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "dispatch", subtasks: [subtask("A", "src/a.ts")] }),
      });
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end", content: decision({ status: "steer", controls: [{
          id: "A", action: "reprompt", title: "修正后重新执行", prompt: longPrompt("A revised", "src/a.ts"),
        }] }),
      });
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: completedDecision(currentEventId(input.displayPrompt)) });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "original attempt started");
    const original = fixture.createdSubtaskTargets[0];
    original.sessionId = hasBinding ? "control-resume-session" : null;
    const taskId = fixture.peekParked("A")?.input.loopTaskId ?? "";
    fixture.finishParked("A", { status: "stopped", content: "等待纠正" });
    await waitForLoopPlus(() => fixture.readTask(taskId)?.subTasks[0]?.status === "blocked", "original attempt interrupted");
    assert.deepEqual(fixture.closedSubtaskTabs, []);
    fixture.adapter.host().checkWaitingMainTasks();
    await waitForLoopPlus(() => fixture.createdSubtaskTargets.length === 2 && fixture.parkedSubtaskIds().includes("A"), "replacement started");
    const replacement = fixture.createdSubtaskTargets[1];
    assert.notEqual(replacement.tabId, original.tabId);
    assert.equal(replacement.sessionId, original.sessionId);
    if (!hasBinding) replacement.sessionId = "fresh-subtask-session";
    assert.deepEqual(fixture.closedSubtaskTabs, [original.tabId]);
    fixture.finishParked("A", { status: "end", content: "纠正完成" });
    await running;
    assert.deepEqual(fixture.closedSubtaskTabs, [original.tabId, replacement.tabId]);
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.equal(fixture.readTask(taskId)?.subTasks[0].executionSession?.sessionId, replacement.sessionId);
  } finally {
    fixture.dispose();
  }
});

for (const closeAfterSettled of [false, true]) {
  test(`main control upgrades an earlier stop to tab cleanup ${closeAfterSettled ? "after" : "before"} the attempt settles`, async () => {
    const fixture = createLoopPlusRuntimeFixture();
    try {
      const attempt = fixture.adapter.startAttempt({
        taskId: "stopped-control", subtaskId: "A", attemptId: "A-1", title: "A",
        prompt: longPrompt("A", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"],
        round: 1, targetCli: "codex",
      });
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "attempt started");
      const tabId = fixture.peekParked("A")?.tabId ?? "";
      fixture.setCancelInvocation(() => undefined);
      attempt.abort();
      if (closeAfterSettled) {
        fixture.finishParked("A", { status: "stopped" });
        assert.equal((await attempt.promise).outcome, "stopped");
      }
      assert.deepEqual(fixture.closedSubtaskTabs, []);
      attempt.abort({ closeTab: true });
      if (!closeAfterSettled) {
        fixture.finishParked("A", { status: "stopped" });
        assert.equal((await attempt.promise).outcome, "stopped");
      }
      await waitForLoopPlus(() => fixture.closedSubtaskTabs.includes(tabId), "stopped tab closed");
      attempt.abort({ closeTab: true });
      assert.deepEqual(fixture.closedSubtaskTabs, [tabId]);
      assert.deepEqual(fixture.cancelledTabs, [tabId]);
    } finally {
      fixture.dispose();
    }
  });
}

test("main control closes an already interrupted attempt tab", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    const attempt = fixture.adapter.startAttempt({
      taskId: "interrupted-control", subtaskId: "A", attemptId: "A-1", title: "A",
      prompt: longPrompt("A", "src/a.ts"), modelPrompt: "model", writeFiles: ["src/a.ts"],
      round: 1, targetCli: "codex",
    });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().includes("A"), "attempt started");
    const tabId = fixture.peekParked("A")?.tabId ?? "";
    fixture.finishParked("A", { status: "stopped" });
    assert.equal((await attempt.promise).outcome, "stopped");
    assert.deepEqual(fixture.closedSubtaskTabs, []);
    attempt.abort({ closeTab: true });
    await waitForLoopPlus(() => fixture.closedSubtaskTabs.includes(tabId), "interrupted tab closed");
    assert.deepEqual(fixture.cancelledTabs, []);
    attempt.abort({ closeTab: true });
    assert.deepEqual(fixture.closedSubtaskTabs, [tabId]);
  } finally {
    fixture.dispose();
  }
});

test("主任务执行 Tab 退出且结束通知丢失时，共享巡检释放原调用并唤醒一次", { timeout: 5000 }, async context => {
  context.mock.timers.enable({ apis: ["setInterval"] } as never);
  let active = true;
  let releaseLate!: () => void;
  const lost = new Promise<void>(resolve => { releaseLate = resolve; });
  const fixture = createLoopPlusRuntimeFixture({ isInvocationActive: () => active });
  try {
    fixture.queueMain(async () => { await lost; });
    fixture.queueMain(async () => { active = true; await fixture.holdMain(); });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.mainCalls.length === 1, "原主调用已启动");
    const host = fixture.adapter.host();
    const { startLoopWaitWatchdog } = await import("../../loopWaitWatchdog");
    context.after(startLoopWaitWatchdog([host.checkWaitingTasks], error => { throw error; }));
    host.checkWaitingTasks();
    active = false;
    context.mock.timers.tick(299_999);
    assert.equal(fixture.mainCalls.length, 1);
    context.mock.timers.tick(1);
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "失联主调用由原任务接续");
    releaseLate();
    host.checkWaitingTasks();
    assert.equal(fixture.mainCalls.length, 2);
    host.stopParent(fixture.mainCalls[0].loopTaskId!, "group-chat");
    await running;
  } finally {
    releaseLate();
    fixture.dispose();
  }
});

test("登记前的交互准备按实际进度巡检，停滞只报告一次启动失败", { timeout: 5000 }, async () => {
  const { LOOP_WAIT_WATCHDOG_INTERVAL_MS: interval } = await import("../../loopWaitWatchdog");
  const entered = createDeferred<PromptRunInput>();
  const release = createDeferred();
  const preparationStatuses: string[] = [];
  const records = createMemoryTaskPersistence();
  let now = Date.now();
  const fixture = createLoopPlusRuntimeFixture({
    now: () => now,
    taskPersistence: records,
    commitOrdinaryRun: records.commitOrdinaryRun,
    durableWake: {
      openMainTabs: () => new Map(fixture.createdTaskIds.map(id => [id, fixture.target])),
      isTabBusy: () => false, acquire: () => true, release: () => undefined, commit: records.commitOrdinaryRun,
    },
    isInvocationActive: () => false,
    onSubtaskPreparationFailed: (_tabId, status) => { preparationStatuses.push(status); },
    beforeRun: async input => {
      if (input.taskRole !== "subtask") return;
      input.onLoopPlusInteractiveStage?.("read-config");
      entered.resolve(input);
      await release.promise;
    },
  });
  try {
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("preparing", "src/work.ts")] }) }));
    fixture.queueMain(() => fixture.holdMain());
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    const worker = await entered.promise;
    const taskId = worker.loopTaskId!;
    const host = fixture.adapter.host();
    const snapshot = () => createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot();
    now += interval - 1;
    worker.onLoopPlusInteractiveStage?.("resolve-model");
    now += interval - 1;
    host.checkWaitingTasks();
    assert.equal(snapshot().running.length, 1);
    worker.onLoopPlusInteractiveStage?.("resolve-model");
    now++;
    host.checkWaitingTasks();
    const result = snapshot().seenAttempts.find(row => row.attemptId === worker.loopAttemptId);
    assert.equal(result?.outcome, "failed");
    assert.match(records.read(taskId)!.subTasks[0].executionFailure!, /resolve-model/);
    assert.equal(fixture.logs.filter(item => item.event === "loop-plus-orphan-queued-for-review").length, 1);
    host.checkWaitingMainTasks();
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "主任务收到启动失败");
    const review = snapshot().currentReview!;
    assert.match(review.detail!, /启动准备超时/);
    assert.match(review.detail!, /resolve-model/);
    release.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    host.checkWaitingTasks();
    assert.equal(fixture.attemptCalls.length, 0);
    assert.deepEqual(preparationStatuses, ["error"]);
    assert.equal(snapshot().currentReview!.eventId, review.eventId);
    assert.equal(snapshot().reviewQueue.length, 0);
    host.stopParent(taskId, "group-chat");
    fixture.releaseHeldMain();
    await running;
  } finally {
    release.resolve();
    fixture.releaseHeldMain();
    fixture.dispose();
  }
});

test("登记前在超时边界主动中止，巡检保留停止结果", { timeout: 3000 }, async () => {
  const { LOOP_WAIT_WATCHDOG_INTERVAL_MS } = await import("../../loopWaitWatchdog");
  const entered = createDeferred();
  const release = createDeferred();
  let now = Date.now();
  const fixture = createLoopPlusRuntimeFixture({ now: () => now, beforeRun: async input => {
    input.onLoopPlusInteractiveStage?.("read-config");
    entered.resolve();
    await release.promise;
  } });
  try {
    const attempt = fixture.adapter.startAttempt({ taskId: "parent", subtaskId: "worker", attemptId: "lp1-worker",
      title: "worker", prompt: "执行", modelPrompt: "执行", writeFiles: [], round: 1, targetCli: "codex" });
    await entered.promise;
    now += LOOP_WAIT_WATCHDOG_INTERVAL_MS;
    attempt.abort();
    assert.equal(attempt.readLostOutcome?.()?.outcome, "stopped");
    assert.equal((await attempt.promise).outcome, "stopped");
    assert.equal(fixture.attemptCalls.length, 0);
  } finally {
    release.resolve();
    fixture.dispose();
  }
});

test("runner 交接后延迟登记 process owner 时保留 attempt，正常启动后不误判超时", { timeout: 5000 }, async () => {
  let active = false;
  let now = Date.now();
  const attemptEntered = createDeferred();
  const releaseAttempt = createDeferred();
  const fixture = createLoopPlusRuntimeFixture({ isInvocationActive: () => active, now: () => now });
  try {
    fixture.setAttemptAction(async (input, tabId) => {
      attemptEntered.resolve();
      await releaseAttempt.promise;
      fixture.publish(input, tabId, { status: "end", content: "交付已完成" });
    });
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: decision({ status: "dispatch", subtasks: [subtask("handoff-gap", "src/handoff.ts")] }) }));
    fixture.queueMain((input, tabId) => fixture.publish(input, tabId, { status: "end",
      content: completedDecision(currentEventId(input.displayPrompt)) }));
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await attemptEntered.promise;
    const taskId = fixture.mainCalls[0].loopTaskId!;
    const host = fixture.adapter.host();
    const { LOOP_WAIT_WATCHDOG_INTERVAL_MS } = await import("../../loopWaitWatchdog");

    host.checkWaitingTasks();
    assert.equal(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot().running.length, 1);
    now += LOOP_WAIT_WATCHDOG_INTERVAL_MS - 1;
    host.checkWaitingTasks();
    assert.equal(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot().running.length, 1);
    assert.equal(fixture.logs.filter(item => item.event === "loop-plus-wait-watchdog-recovered").length, 0);

    active = true;
    now += LOOP_WAIT_WATCHDOG_INTERVAL_MS * 2;
    host.checkWaitingTasks();
    assert.equal(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot().running.length, 1);
    assert.equal(fixture.logs.filter(item => item.event === "loop-plus-wait-watchdog-recovered").length, 0);

    releaseAttempt.resolve();
    await running;
    const finalSnapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot();
    assert.equal(finalSnapshot.running.length, 0);
    assert.equal(finalSnapshot.seenAttempts.some(item => item.outcome === "unconfirmed"), false);
    assert.equal(fixture.logs.filter(item => item.event === "loop-plus-wait-watchdog-recovered").length, 0);
  } finally {
    releaseAttempt.resolve();
    fixture.dispose();
  }
});

test("子任务卡在启动准备超过五分钟后由巡检回收并放行下一项", { timeout: 5000 }, async () => {
  let now = Date.now();
  let preparing = false;
  let releasePreparation!: () => void;
  const preparation = new Promise<void>((resolve) => { releasePreparation = resolve; });
  const fixture = createLoopPlusRuntimeFixture({
    maxConcurrency: 1,
    now: () => now,
    beforeRun: async (input) => {
      if (input.taskRole === "subtask" && input.loopSubtaskId === "A") {
        preparing = true;
        await preparation;
      }
    },
  });
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: decision({
        status: "dispatch",
        subtasks: [subtask("A", "src/a.ts"), subtask("B", "src/b.ts")],
      }) });
    });
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "wait" }) });
    });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => preparing, "首个子任务停在启动准备");
    const taskId = fixture.mainCalls[0].loopTaskId!;
    const host = fixture.adapter.host();
    const { LOOP_WAIT_WATCHDOG_INTERVAL_MS } = await import("../../loopWaitWatchdog");

    host.checkWaitingTasks();
    now += LOOP_WAIT_WATCHDOG_INTERVAL_MS - 1;
    host.checkWaitingTasks();
    assert.equal(fixture.createdSubtaskTargets.length, 1);
    assert.equal(fixture.attemptCalls.length, 0);

    now += 1;
    host.checkWaitingTasks();
    await waitForLoopPlus(() => fixture.attemptCalls.length === 1, "巡检回收首项后启动下一项");
    assert.equal(fixture.attemptCalls[0].loopSubtaskId, "B");
    assert.equal(fixture.createdSubtaskTargets.length, 2);
    assert.equal(fixture.logs.some((item) => item.event === "loop-plus-attempt-lost"), true);

    host.stopParent(taskId);
    await running;
  } finally {
    releasePreparation();
    fixture.dispose();
  }
});

test("本机子进程异常退出且完成 Promise 丢失时，五分钟巡检交回原主任务", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] } as never);
  const { spawn } = require("node:child_process") as typeof import("node:child_process");
  let active = true;
  let now = Date.now();
  let exited = false;
  let releaseLate!: () => void;
  const late = new Promise<void>((resolve) => { releaseLate = resolve; });
  const { createLoopOrphanNoticeReceiver } = await import("../../extensionHost/loopOrphanNoticeReceiver");
  let notificationAvailable = false;
  let receivedWake = 0;
  const receiver = createLoopOrphanNoticeReceiver({
    eligible: task => task.status === "running" && task.sessionId === fixture.target.sessionId,
    readMessages: () => fixture.getMessages(fixture.target.tabId),
    persistMessages: (_task, messages) => {
      if (!notificationAvailable) return;
      fs.writeFileSync(path.join(fixture.rootDir, "orphan-parent-messages.json"), JSON.stringify(messages));
      const bucket = fixture.getMessages(fixture.target.tabId);
      bucket.splice(0, bucket.length, ...messages);
    },
    wake: () => { receivedWake++; return true; },
  });
  const fixture = createLoopPlusRuntimeFixture({ isInvocationActive: tabId => tabId === fixture.target.tabId || active, now: () => now,
    deliverOrphanNotice: receiver });
  let child: ReturnType<typeof spawn> | undefined;
  try {
    fixture.setAttemptAction(async () => {
      child = spawn(process.execPath, ["-e", "process.exit(9)"], { stdio: "ignore" });
      await new Promise<void>((resolve, reject) => {
        child!.once("error", reject);
        child!.once("exit", (code) => {
          assert.equal(code, 9);
          active = false;
          exited = true;
          resolve();
        });
      });
      await late; // 模拟进程已退出，但调用方遗失了完成通知。
    });
    fixture.queueMain((input, tabId) => {
      fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("crashed", "src/crashed.ts")] }) });
    });
    fixture.queueMain(async () => { await fixture.holdMain(); });
    const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => child !== undefined, "真实子进程启动");
    await new Promise<void>((resolve, reject) => {
      if (exited) resolve();
      else {
        child!.once("exit", () => resolve());
        child!.once("error", reject);
      }
    });
    const taskId = fixture.mainCalls[0].loopTaskId!;
    const { LOOP_WAIT_WATCHDOG_INTERVAL_MS, startLoopWaitWatchdog } = await import("../../loopWaitWatchdog");
    t.after(startLoopWaitWatchdog([fixture.adapter.host().checkWaitingTasks], error => { throw error; }));
    assert.equal(fixture.mainCalls.length, 1);
    now += LOOP_WAIT_WATCHDOG_INTERVAL_MS - 1;
    fixture.adapter.host().checkWaitingTasks();
    assert.equal(fixture.mainCalls.length, 1);
    assert.equal(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot().running.length, 1);
    now += 1;
    t.mock.timers.tick(LOOP_WAIT_WATCHDOG_INTERVAL_MS);
    await waitForLoopPlus(() => fixture.rootsDisposed.length === 1, "失联调用释放执行根");
    await waitForLoopPlus(() => fixture.mainCalls.length === 2, "原主任务验收失联子任务");
    const snapshot = createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot();
    assert.equal(snapshot.currentReview?.outcome, "unconfirmed");
    assert.match(snapshot.currentReview?.detail ?? "", new RegExp(`taskId: ${taskId}`));
    assert.match(snapshot.currentReview?.detail ?? "", /subtaskId: crashed/);
    assert.match(snapshot.currentReview?.detail ?? "", new RegExp(`attemptId: ${snapshot.currentReview?.attemptId}`));
    assert.match(snapshot.currentReview?.detail ?? "", /结果未知/);
    assert.equal(snapshot.running.length, 0);
    assert.equal(fixture.readTask(taskId)?.subTasks[0]?.status, "blocked");
    assert.equal(fixture.mainCalls.length, 2);
    const notice = fixture.readTask(taskId)!.loopOrphanNotices![0];
    assert.ok(notice);
    assert.equal(notice.delivered, undefined);
    assert.ok(fixture.mainCalls[1].modelPrompt?.includes(notice.text), "补充进入原主任务模型输入");
    notificationAvailable = true;
    fixture.adapter.host().checkWaitingTasks();
    await waitForLoopPlus(() => fixture.readTask(taskId)!.loopOrphanNotices![0].delivered === true, "原主会话确认收取");
    fixture.adapter.host().checkWaitingTasks();
    assert.equal(fixture.getMessages(fixture.target.tabId).filter(message => message.id === notice.key).length, 1);
    assert.equal(fixture.getMessages("another-session").filter(message => message.id === notice.key).length, 0);
    assert.equal(receivedWake, 1);
    assert.equal(fixture.completionSubscriptionCount(), 1);
    const bound = fixture.logs.find(item => item.event === "loop-plus-subtask-tab-bound")?.detail as Record<string, unknown>;
    const lost = fixture.logs.filter(item => item.event === "loop-plus-attempt-lost");
    assert.equal(lost.length, 1);
    const diagnostic = lost[0].detail as Record<string, unknown>;
    assert.equal(diagnostic.taskId, taskId);
    assert.equal(diagnostic.attemptId, snapshot.currentReview?.attemptId);
    assert.equal(diagnostic.tabId, fixture.createdSubtaskTargets[0].tabId);
    assert.equal(bound.attemptId, diagnostic.attemptId);
    assert.equal(bound.tabId, diagnostic.tabId);
    assert.equal(diagnostic.source, "waiting-watchdog");
    assert.equal(diagnostic.stage, "runner-dispatch");
    assert.equal(diagnostic.handleState, "inactive");
    assert.equal(diagnostic.closeRequested, false);
    assert.ok(Number(diagnostic.attemptElapsedMs) >= Number(diagnostic.stageElapsedMs));
    assert.ok(Number(diagnostic.hostCpuMs) >= 0 && Number(diagnostic.hostRssMiB) > 0);
    assert.equal(fixture.logs.filter(item => item.event === "loop-plus-wait-watchdog-recovered").length, 1);
    await withLoopSubtaskSession("codex", null, async () => undefined, { taskId, subtaskId: "crashed" });
    const communicationFile = fixture.readTask(taskId)!.subTasks[0].communicationFile!;
    assert.match(fs.readFileSync(communicationFile, "utf8"), /outcome: unconfirmed/);
    releaseLate();
    await new Promise((resolve) => setImmediate(resolve));
    fixture.adapter.host().checkWaitingTasks();
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.logs.filter(item => item.event === "loop-plus-wait-watchdog-recovered").length, 1);
    assert.equal(createLoopPlusScheduler({ snapshot: fixture.readTask(taskId)!.loopPlus }).snapshot().currentReview?.outcome, "unconfirmed");
    fixture.adapter.host().stopParent(taskId);
    await running;
  } finally {
    releaseLate();
    child?.kill();
    fixture.dispose();
  }

});

test("retired Loop+ history is refused without task mutation, creation, or runner admission", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  seedMainParent(fixture, "retired-department-task");
  const before = fixture.readTask("retired-department-task")!;
  const department = {
    version: 1 as const,
    rootTaskId: before.id,
    parentTaskId: null,
    leaderSubtaskId: null,
    role: "director" as const,
    moduleTitle: "legacy",
    routes: { director: { cli: "codex" as const }, leader: {}, employee: {} },
    limits: { maxLeaders: 1, maxEmployees: 0 },
  };
  fixture.saveTask({ ...before, department });
  const retired = fixture.readTask(before.id)!;
  try {
    assert.equal(await fixture.adapter.runEventDriven(prompt("不可续跑"), {
      resumeTaskId: before.id,
      resumeRequested: true,
      preserveLoopOrigin: true,
      schedulingMode: "event_driven",
    }, fixture.target), true);
    assert.deepEqual(fixture.refusals, ["retired-task"]);
    assert.deepEqual(fixture.createdTaskIds, []);
    assert.deepEqual(fixture.mainCalls, []);
    assert.deepEqual(fixture.attemptCalls, []);
    assert.deepEqual(fixture.hostMessages, []);
    assert.deepEqual(fixture.readTask(before.id), retired);
  } finally {
    fixture.dispose();
  }
});


for (const limit of [1, 21, 30]) {
  test(`production adapter dispatch honors task limit ${limit} changed inside main execution`, async () => {
    const { resolveEffectiveLoopTaskDispatchLimit } = require("../../loopDispatchLimit") as typeof import("../../loopDispatchLimit");
    let global = 6;
    const fixture: ReturnType<typeof createLoopPlusRuntimeFixture> = createLoopPlusRuntimeFixture({
      decisionSubtaskMax: id => resolveEffectiveLoopTaskDispatchLimit(id ? fixture.readTask(id)?.dispatchLimit : undefined, global),
    });
    try {
      fixture.queueMain((input, tabId) => {
        const task = fixture.readTask(input.loopTaskId!)!;
        assert.equal(task.dispatchLimit, undefined);
        assert.match(input.modelPrompt ?? "", /Decision subtask limit: 6/);
        global = 9;
        fixture.saveTask({ ...task, dispatchLimit: limit });
        fixture.adapter.host().notifyDispatchLimitChanged(task.id);
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch",
          subtasks: Array.from({ length: limit }, (_, i) => subtask(`item-${i}`, `src/item-${i}.ts`)),
        }) });
      });
      const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === limit, `task limit ${limit} admitted`);
      const id = fixture.mainCalls[0].loopTaskId!;
      const persisted = normalizeLoopTaskRecord(JSON.parse(JSON.stringify(fixture.readTask(id))))!;
      assert.equal(persisted.dispatchLimit, limit);
      const snapshot = persisted.loopPlus as LoopPlusSchedulerSnapshot;
      assert.equal(snapshot.running.length, limit);
      assert.equal(snapshot.maxConcurrency, limit);
      fixture.adapter.host().stopParent(id);
      await running;
    } finally { fixture.dispose(); }
  });
}

for (const limit of [1, 30]) {
  test(`production frozen acceptance survives persisted task limit ${limit} with version guarded commits`, async () => {
    const persistence = createMemoryTaskPersistence();
    const fixture = createLoopPlusRuntimeFixture({ taskPersistence: persistence, commitOrdinaryRun: persistence.commitOrdinaryRun,
      decisionSubtaskMax: id => persistence.read(id ?? "")?.dispatchLimit ?? 6,
    });
    try {
      fixture.queueMain((input, tabId) => {
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "dispatch", subtasks: [subtask("a", "src/a.ts")] }) });
      });
      fixture.queueMain((input, tabId) => {
        const eventId = currentEventId(input.displayPrompt);
        const current = fixture.readTask(input.loopTaskId!)!;
        fixture.saveTask({ ...current, updatedAt: current.updatedAt + 1, dispatchLimit: limit });
        fixture.adapter.host().notifyDispatchLimitChanged(current.id);
        fixture.publish(input, tabId, { status: "end", content: decision({ status: "accept", reviewEventId: eventId, subtasks: [] }) });
      });
      const running = fixture.adapter.runEventDriven(prompt(), { schedulingMode: "event_driven" }, fixture.target);
      await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === 1, "first worker admitted");
      fixture.finishParked("a", { status: "end", content: "completed implementation" });
      const id = fixture.mainCalls[0].loopTaskId!;
      await waitForLoopPlus(() => (fixture.readTask(id)?.loopPlus as LoopPlusSchedulerSnapshot).seenAttempts.some(item => item.acceptance === "passed"), "frozen review accepted after task field update").catch(error => { throw new Error(`${error}: ${JSON.stringify({ task: fixture.readTask(id), logs: fixture.logs })}`); });
      assert.equal(fixture.readTask(id)?.dispatchLimit, limit);
      assert.equal(fixture.readTask(id)?.status, "running");
      fixture.adapter.host().stopParent(id);
      await running;
    } finally { fixture.dispose(); }
  });
}
