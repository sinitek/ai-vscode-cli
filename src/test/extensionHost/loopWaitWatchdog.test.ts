import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import type { TestContext } from "node:test";
import { createLoopOrchestrationHost, LOOP_SUBTASK_LAUNCH_INTERVAL_MS, LOOP_SUBTASK_RETRY_DELAY_MS, LOOP_SUBTASK_RETRY_MAX_RETRIES } from "../../extensionHost/loopOrchestration";
import type { TaskRunRecord } from "../../promptRunState";
import { LOOP_WAIT_WATCHDOG_INTERVAL_MS, startLoopWaitWatchdog, waitForLoopInvocation } from "../../loopWaitWatchdog";
import { buildLoopSubtaskExecutionPlan } from "../../loopParallel";
import { isLoopSubtaskProcessLost, observeLoopSubtaskProcess, recordLoopSubtaskProcessResult } from "../../loopSubtaskProcessActivity";
import type { RunProcess } from "../../cli/commandRunner";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { createLoopOrphanNoticeReceiver } from "../../extensionHost/loopOrphanNoticeReceiver";
import { getActiveLoopSubtaskIds as readActiveLoopSubtaskIds } from "../../extensionHost/loopTaskStateMachine";
import { normalizeLoopTaskRecord } from "../../loopTaskStore";
import type { ChatMessage } from "../../webview/types";
import type { PromptRunInput } from "../../promptRunTypes";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createLoopSubtaskTabStartupTracker } from "../../extensionHost/loopSubtaskTabs";
import { loopSubtaskAutoCompactions } from "../../loopSubtaskAutoCompact";
import { withLoopSubtaskSession } from "../../loopSubtaskSession";
import type { ClassicSubtaskRunnerEvidence } from "../../extensionHost/promptExecutionShared";
import logger = require("../../logger");
import { createLoopSubtaskFailure } from "../../loopSubtaskFailure";
import { installVscodeMock } from "../vscodeMock";
import { resolveLoopTaskRunControlState, isLoopTaskRunOrphaned } from "../../loopGroupChat";
import taskStore = require("../../loopTaskStore");

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await new Promise<void>((resolve) => setImmediate(resolve));
}

function failOnWatchdogError(error: unknown): never {
  throw error;
}

function mockWatchdogClock(t: TestContext) {
  // 当前 @types/node 仍描述旧版参数；运行时使用 Node 24 的对象接口。
  t.mock.timers.enable({ apis: ["setInterval"] } as never);
  return {
    tick: (elapsedMs: number, timerMs = elapsedMs): void => {
      t.mock.timers.tick(timerMs);
    },
  };
}

test("全部 Loop/Loop+ 巡检共用十分钟周期，释放后均停止", (t) => {
  const clock = mockWatchdogClock(t);
  const counts = { main: 0, classic: 0, plus: 0 };
  const stop = startLoopWaitWatchdog([
    () => { counts.main++; },
    () => { counts.classic++; },
    () => { counts.plus++; },
  ], failOnWatchdogError);
  assert.deepEqual(counts, { main: 0, classic: 0, plus: 0 });
  clock.tick(599_999);
  assert.deepEqual(counts, { main: 0, classic: 0, plus: 0 });
  clock.tick(1);
  assert.deepEqual(counts, { main: 1, classic: 1, plus: 1 });
  for (let tick = 0; tick < 4; tick++) clock.tick(600_000);
  assert.deepEqual(counts, { main: 5, classic: 5, plus: 5 });
  stop();
  clock.tick(600_000);
  assert.deepEqual(counts, { main: 5, classic: 5, plus: 5 });
});

test("长时间漏拍后只补一次全量巡检，并恢复十分钟周期", (t) => {
  const clock = mockWatchdogClock(t);
  const counts = { main: 0, wait: 0 };
  const stop = startLoopWaitWatchdog([
    () => { counts.main++; },
    () => { counts.wait++; },
  ], failOnWatchdogError);
  t.after(stop);
  clock.tick(600_000);
  assert.deepEqual(counts, { main: 1, wait: 1 });
  clock.tick(2_040_500, 600_000);
  assert.deepEqual(counts, { main: 2, wait: 2 });
  for (let tick = 0; tick < 4; tick++) {
    clock.tick(600_000);
    assert.deepEqual(counts, { main: 3 + tick, wait: 3 + tick });
  }
  clock.tick(599_999);
  assert.deepEqual(counts, { main: 6, wait: 6 });
  clock.tick(1);
  assert.deepEqual(counts, { main: 7, wait: 7 });
});

test("每项巡检的异常分别上报，其它检查继续执行", (t) => {
  const clock = mockWatchdogClock(t);
  const mainError = new Error("主任务巡检失败");
  const classicError = new Error("经典 Loop 巡检失败");
  const errors: unknown[] = [];
  let main = 0;
  let reviews = 0;
  let plus = 0;
  const stop = startLoopWaitWatchdog([() => {
    if (++main === 5) throw mainError;
  }, () => { throw classicError; }, () => { plus++; }, () => { reviews++; }], (error) => { errors.push(error); });
  t.after(stop);
  for (let tick = 0; tick < 5; tick++) clock.tick(600_000);
  assert.equal(errors.length, 6);
  assert.ok(errors.includes(mainError));
  assert.ok(errors.includes(classicError));
  assert.equal(reviews, 5);
  assert.equal(plus, 5);
  clock.tick(600_000);
  assert.equal(main, 6);
  assert.equal(errors.length, 7);
  assert.equal(plus, 6);
});

test("宿主只注册一个十分钟 interval 并调用 unref", (t) => {
  const interval = t.mock.method(globalThis, "setInterval");
  const stop = startLoopWaitWatchdog([assert.fail], failOnWatchdogError);
  try {
    assert.equal(interval.mock.callCount(), 1);
    const [call] = interval.mock.calls;
    assert.equal(call.arguments[1], 600_000);
    assert.equal(call.result?.hasRef(), false);
  } finally {
    stop();
  }
});

test("同一拍释放看门狗后不执行余下的检查", (t) => {
  const clock = mockWatchdogClock(t);
  let main = 0;
  let reviews = 0;
  let tail = 0;
  const stop = startLoopWaitWatchdog([() => {
    if (++main === 5) stop();
  }, () => { reviews++; }, () => { tail++; }], failOnWatchdogError);
  for (let tick = 0; tick < 5; tick++) clock.tick(600_000);
  clock.tick(600_000);
  assert.equal(main, 5);
  assert.equal(reviews, 4);
  assert.equal(tail, 4);
});

test("失联等待可取消并消费迟到的拒绝结果", async () => {
  const controller = new AbortController();
  let reject!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, fail) => { reject = fail; });
  const waiting = waitForLoopInvocation(pending, controller.signal);
  controller.abort(new Error("失联"));
  await assert.rejects(waiting, /失联/);
  reject(new Error("迟到错误"));
  await flush();
  assert.equal(await waitForLoopInvocation(Promise.resolve(7)), 7);
});

test("进程退出须等待一轮巡检，已消费退出的 OpenCode 重试不算失联", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  let resolveLifecycle!: (value: NonNullable<RunProcess["lifecycle"]> extends Promise<infer T> ? T : never) => void;
  const process = { kill: () => undefined, lifecycle: new Promise((resolve) => { resolveLifecycle = resolve; }) } as RunProcess;
  observeLoopSubtaskProcess(process);
  resolveLifecycle({ processTerminal: { status: "confirmed", evidence: "child-process-close" },
    streams: { status: "confirmed", evidence: "owned-stdio-ended-and-closed" },
    temp: { status: "not-applicable", reason: "none" } });
  await flush();
  assert.equal(isLoopSubtaskProcessLost(process), false);
  now += 599_999;
  assert.equal(isLoopSubtaskProcessLost(process), false);
  now += 1;
  assert.equal(isLoopSubtaskProcessLost(process), true);
  recordLoopSubtaskProcessResult(process);
  assert.equal(isLoopSubtaskProcessLost(process), false);
});

function classicHarness(t: TestContext, readRun?: () => TaskRunRecord | null, includeExecutionPlan = false, overrides: Partial<Parameters<typeof createLoopOrchestrationHost>[0]> = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-wait-classic-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let task: LoopTaskRecord = {
    id: "classic-task", cli: "codex", workspaceKey: "workspace", taskStoreFile: path.join(rootDir, "loop-tasks.json"),
    rootPrompt: "实现功能", status: "running", createdAt: 1, updatedAt: 1,
    maxRounds: 10, currentRound: 1, communicationDir: rootDir, mainCommunicationFile: path.join(rootDir, "main.md"),
    sessionId: "parent", activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: ["A", "B"].map((id) => ({ id, title: id, prompt: id, status: "pending", writeFiles: [`src/${id}.ts`] })),
    rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  const active = new Set<string>();
  const calls: Array<{
    input: PromptRunInput;
    start: () => void;
    admit: (input: PromptRunInput, configId: string | null) => Promise<boolean> | undefined;
    observe: (evidence: ClassicSubtaskRunnerEvidence) => void;
    finish: () => void;
    fail: () => void;
    isAborted: () => boolean;
  }> = [];
  const messages: string[] = [];
  const wakes: string[] = [];
  const statuses: Array<{ type: string; tabId: string; status: string }> = [];
  let finalized = 0;
  let roundReports = 0;
  let manualActive = false;
  let includePersistedPatrol = false;
  const host = createLoopOrchestrationHost({
    isTabRunActive: (tabId) => active.has(tabId),
    listPersistedTasks: () => includePersistedPatrol ? [task] : [],
    resolveClassicMainTarget: (candidate) => ({ tabId: `main-${candidate.id}`, cli: candidate.cli, sessionId: candidate.sessionId ?? null }),
    resolveRunningSubtaskTabId: () => null,
    onClassicTaskWake: (taskId) => { wakes.push(taskId); },
    hasActiveSubtasks: () => manualActive,
    readLoopTaskRecord: () => task,
    updateLoopTaskRecord: (_id, patch) => { task = { ...task, ...patch }; return task; },
    getActiveLoopSubtaskIds: (candidate) => readActiveLoopSubtaskIds(candidate),
    isLoopTaskExecutionInterrupted: () => task.status !== "running",
    ...(includeExecutionPlan ? {
      buildLoopSubtaskExecutionPlan,
      buildLoopSubtaskBatchStartedText: () => "批次启动",
      buildLoopSubtaskExecutionGroupStartedText: () => "并发组启动",
      buildLoopSubtaskBatchCompletedText: () => "批次完成",
    } : {}),
    createMessageId: () => "progress",
    getLoopMessagesForTarget: () => [],
    appendMessageToStore: () => undefined,
    persistLoopMessagesForTarget: () => undefined,
    sendPanelMessage: () => undefined,
    sendRunStatusForTab: (tabId, status) => { statuses.push({ type: "runStatus", tabId, status }); },
    buildSubagentProgressLabels: () => ({} as never),
    createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined } as never),
    createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined } as never),
    createLoopSubtaskRunTarget: () => ({ tabId: `child-${calls.length}`, cli: "codex", sessionId: null }),
    prepareLoopSubtaskCommunicationFile: () => path.join(rootDir, "sub.md"),
    buildLoopSubtaskStartedText: () => "子任务启动",
    buildLoopSubtaskRetryText: () => "重试子任务",
    appendSystemMessageForLoop: (_target, message) => { messages.push(message); },
    getLoopSubtaskDisplayTitle: (_index, subtask) => subtask.title,
    formatLoopGroupChatMemberName: (title) => title ?? "子任务",
    ensureLoopMainSubChatTranscript: () => path.join(rootDir, "main.md"),
    resolvePromptRunTargetSessionId: () => null,
    switchVisibleConversationTabForLoop: async () => null,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    runPrompt: (input, options) => new Promise<void>((resolve, reject) => {
      calls.push({
        input, start: () => options?.onStarted?.(),
        admit: (currentInput, configId) => options?.admitClassicSubtask?.(currentInput, "grok", configId),
        observe: (evidence) => options?.onClassicSubtaskRunnerObserved?.(evidence),
        finish: resolve, fail: () => reject(new Error("迟到失败")), isAborted: options?.isAborted ?? (() => false),
      });
    }),
    getLoopRoundRunStatus: () => "stopped",
    getLatestLoopRoundRunRecord: readRun,
    appendLoopRound: () => { roundReports++; },
    buildLoopRoundSummary: () => "异常结果",
    getLastLoopAssistantContent: () => null,
    mapLoopRunStatusToSubagentStatus: () => "interrupted",
    finalizeLoopSubtaskRun: async (result) => {
      finalized++;
      if (result.runStatus === "error") {
        task = { ...task, subTasks: task.subTasks.map((item) => item.id === result.subtaskId
          ? { ...item, status: "blocked", executionFailure: result.failureDetail, failure: result.failure } : item) };
      }
    },
    logError: () => undefined,
    errorToMessage: String,
    t: () => "等待",
    ...overrides,
  });
  // 使用真实编排和临时沟通文件，不访问任何用户任务。
  const run = (subtasks: LoopTaskRecord["subTasks"] = [task.subTasks[0]]) => host.runLoopSubtasksBatchWithRetry({
    input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
    target: { tabId: "main", cli: "codex", sessionId: "parent" }, task, round: 1, subtasks,
  });
  return { host, active, calls, messages, statuses, wakes, run, task: () => task,
    setTask: (patch: Partial<LoopTaskRecord>) => { task = { ...task, ...patch }; },
    setManualActive: (value: boolean) => { manualActive = value; },
    setPersistedPatrol: (value: boolean) => { includePersistedPatrol = value; },
    counts: () => ({ finalized, roundReports }),
  };
}


test("经典 Loop 重试耗尽后将最后一次 CLI 错误交给主任务", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const diagnostics: unknown[] = [];
  let latestRun: TaskRunRecord | null = null;
  const env = classicHarness(t, () => latestRun, false, { logError: (event, data) => {
    if (event === "classic-subtask-attempt-failed") diagnostics.push(data);
  } });
  const pending = env.run();
  for (let index = 0; index <= LOOP_SUBTASK_RETRY_MAX_RETRIES; index++) {
    await flush();
    const call = env.calls[index];
    assert.ok(call);
    call.start();
    latestRun = {
      id: `run-${index}`, cli: "codex", prompt: call.input.displayPrompt, sessionId: null,
      startedAt: index, endedAt: index + 1, durationMs: 1, status: "error",
      failureDetail: index === LOOP_SUBTASK_RETRY_MAX_RETRIES ? "EACCES: CLI 无法读取配置" : "旧的瞬时错误 GROK_RESPONSES_STREAM_INCOMPATIBLE",
      ...(index === LOOP_SUBTASK_RETRY_MAX_RETRIES
        ? { failure: createLoopSubtaskFailure({ code: "EACCES", message: "CLI 无法读取配置" }) } : {}),
    };
    call.finish();
    await flush();
    if (index < LOOP_SUBTASK_RETRY_MAX_RETRIES) t.mock.timers.tick(LOOP_SUBTASK_RETRY_DELAY_MS);
  }
  assert.equal((await pending)[0]?.interruptionReported, true);
  env.host.checkWaitingTasks();
  assert.equal(env.task().status, "running");
  assert.match(env.task().subTasks[0].executionFailure ?? "", /EACCES: CLI 无法读取配置/);
  assert.doesNotMatch(env.task().subTasks[0].executionFailure ?? "", /旧的瞬时错误/);
  assert.equal(env.task().subTasks[0].failure?.category, "permission");
  assert.equal(diagnostics.length, LOOP_SUBTASK_RETRY_MAX_RETRIES + 1);
  assert.match(JSON.stringify(diagnostics[0]), /"failureCategory":"unknown"/u);
  assert.match(JSON.stringify(diagnostics.at(-1)), /"failureCode":"EACCES"/u);
  assert.doesNotMatch(JSON.stringify(diagnostics), /旧的瞬时错误|GROK_RESPONSES_STREAM_INCOMPATIBLE|CLI 无法读取配置/u);
  assert.equal(env.messages.some(message => message.includes("定时检查")), false);
});

test("经典 Loop 保留同路由失败历史，兄弟成员继续结算，路由变化后恢复原成员", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  let apiBackend = "responses";
  let credential = "initial-fixture-key";
  const activeConfig = "grok-profile";
  const results = new Map<string, TaskRunRecord>();
  const reported: string[] = [];
  installVscodeMock();
  const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
  const runtime = createPromptRunRuntimeHost({
    getActiveWorkspaceKey: () => "workspace",
    appendLoopMainSubChatSubtaskFinished: (_task, member) => { reported.push(member.id); },
    closeConversationTabAndRefreshPanel: async () => undefined,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
  } as Partial<Parameters<typeof createPromptRunRuntimeHost>[0]> as Parameters<typeof createPromptRunRuntimeHost>[0]);
  const env = classicHarness(t, undefined, true, {
    getLatestLoopRoundRunRecord: (_task, _round, _role, _member, attempt) => results.get(attempt ?? "") ?? null,
    appendLoopRound: (_task, round) => env.setTask({ rounds: [...env.task().rounds, round] }),
    finalizeLoopSubtaskRun: runtime.finalizeLoopSubtaskRun,
    getActiveConfigIdForCli: () => activeConfig,
    readClassicGrokConfig: () => [
      "[models]", 'default = "alias"', "[model.alias]", 'model = "grok-test"',
      'api_backend = "' + apiBackend + '"', 'api_key = "' + credential + '"',
    ].join("\n"),
  });
  t.mock.method(taskStore, "readLoopTaskRecord", () => env.task());
  const updateTask: typeof taskStore.updateLoopTaskRecord = (_taskId, patch, options) => {
    if (options?.expectedOrdinaryRun && options.expectedOrdinaryRun.updatedAt !== env.task().updatedAt) return null;
    env.setTask(patch);
    return env.task();
  };
  t.mock.method(taskStore, "updateLoopTaskRecord", updateTask);
  const input = { displayPrompt: "继续", modelPrompt: "继续", contextTags: [] };
  const target = { tabId: "main", cli: "codex" as const, sessionId: "parent" };
  const route = { cli: "grok" as const, configId: "grok-profile", model: "alias" };
  env.setTask({
    modelRouting: { main: {}, subtask: route },
    subTasks: [...env.task().subTasks, { id: "C", title: "C", prompt: "C", status: "pending", writeFiles: ["src/A.ts"] }],
  });
  const finish = (index: number, status: "error" | "end") => {
    const call = env.calls[index];
    const attemptId = call.input.loopAttemptId!;
    results.set(attemptId, {
      id: String(index), cli: "grok", prompt: "fixture", sessionId: null,
      startedAt: 1, endedAt: 2, durationMs: 1,
      status, loopAttemptId: attemptId,
      ...(status === "error" ? { failure: createLoopSubtaskFailure({
        code: "GROK_RESPONSES_STREAM_INCOMPATIBLE", message: "unsupported event",
      }) } : {}),
    });
    call.finish();
  };
  const pending = env.run(env.task().subTasks);
  await flush();
  const first = env.calls[0];
  assert.ok(await first.admit(first.input, activeConfig));
  first.start();
  t.mock.timers.tick(LOOP_SUBTASK_LAUNCH_INTERVAL_MS);
  await flush();
  const sibling = env.calls[1];
  assert.ok(await sibling.admit(sibling.input, activeConfig));
  sibling.start();

  finish(0, "error");
  await flush();
  const hold = env.task().routeCapabilityHold!;
  assert.equal(hold.reason, "awaiting_route_change");
  assert.equal(hold.sourceAttemptId, first.input.loopAttemptId);
  assert.equal(env.task().subTasks[1].status, "running");
  assert.equal(sibling.isAborted(), false);
  assert.equal((await env.host.runClassicLoopMainDecision({ input, target, task: env.task(), round: 2 })).status, "awaiting-route-change");
  assert.equal(env.calls.length, 2);

  // The already-running sibling can report the same structured error.
  finish(1, "error");
  await flush();
  t.mock.timers.tick(LOOP_SUBTASK_LAUNCH_INTERVAL_MS);
  assert.deepEqual((await pending).map(result => [result.subtask.id, result.routeHeld]), [["A", true], ["B", true], ["C", true]]);
  assert.equal(env.calls.length, 2);
  assert.deepEqual(reported, ["A", "B"]);
  assert.equal(env.task().subTasks[2].status, "pending");
  assert.equal(env.task().subTasks[2].classicAttemptId, undefined);
  assert.equal(env.task().subTasks[2].progressReportedAt, undefined);
  assert.deepEqual(env.task().routeCapabilityBlocks, [{
    code: hold.code, routeFingerprint: hold.routeFingerprint, sourceAttemptId: hold.sourceAttemptId, hitCount: 2,
  }]);
  assert.equal(runtime.markLoopSubtaskRunFinished(env.task().id, "B", "error", null, undefined,
    sibling.input.loopAttemptId, env.task().subTasks[1].failure), "committed");
  assert.equal(env.task().routeCapabilityBlocks?.[0].hitCount, 2);
  assert.equal(isLoopTaskRunOrphaned(env.task(), new Set()), false);
  const controls = resolveLoopTaskRunControlState(env.task(), new Set());
  assert.equal(controls.canContinue, true);
  assert.equal(controls.canStop, true);
  assert.equal(resolveLoopTaskRunControlState(env.task(), new Set([env.task().id])).canContinue, false);

  credential = "rotated-fixture-key";
  assert.equal(env.host.checkClassicSubtaskResumeRoute(env.task(), input, target.cli)?.routeFingerprint, hold.routeFingerprint);
  assert.equal((await env.run([env.task().subTasks[2]]))[0].routeHeld, true);
  assert.equal(env.calls.length, 2);
  assert.deepEqual(reported, ["A", "B"]);

  // An updated API protocol changes the effective route within the same profile.
  apiBackend = "chat_completions";
  assert.equal(env.host.checkClassicSubtaskResumeRoute(env.task(), input, target.cli), undefined);
  const resumed = env.run(env.task().subTasks);
  for (let index = 2; index < 5; index++) {
    await flush();
    const call = env.calls[index];
    assert.ok(call);
    assert.ok(await call.admit(call.input, activeConfig));
    call.start();
    finish(index, "end");
    await flush();
    if (index < 4) t.mock.timers.tick(LOOP_SUBTASK_LAUNCH_INTERVAL_MS);
  }
  assert.deepEqual((await resumed).map(result => result.status), ["end", "end", "end"]);
  assert.equal(env.task().routeCapabilityHold, undefined);
  assert.ok(env.task().subTasks.every(item => item.status === "completed"));
  assert.equal(env.task().routeCapabilityBlocks?.[0].hitCount, 2);

  // Going back to the original capability still prevents a new candidate.
  apiBackend = "responses";
  assert.equal(await env.host.admitClassicSubtaskContinuation(
    env.task(), { ...input, loopSubtaskId: "A" }, "grok", activeConfig, () => false,
  ), true);
  env.setTask({ subTasks: [...env.task().subTasks, { id: "D", title: "D", status: "pending" }] });
  assert.equal((await env.run([env.task().subTasks[3]]))[0].routeHeld, true);
  assert.equal(env.calls.length, 5);
  assert.equal(env.task().routeCapabilityHold?.sourceAttemptId, first.input.loopAttemptId);
  // A late switch back after a batch has queued still cannot enter the runner.
  apiBackend = "chat_completions";
  const later = env.run([env.task().subTasks[3]]);
  await flush();
  assert.equal(env.calls.length, 6);
  apiBackend = "responses";
  const late = env.calls[5];
  assert.equal(await late.admit(late.input, activeConfig), false);
  late.finish();
  assert.equal((await later)[0].routeHeld, true);
  assert.equal(env.task().subTasks[3].classicAttemptId, undefined);
  assert.equal(env.task().subTasks[3].progressReportedAt, undefined);
  assert.equal(env.task().rounds.length, 5);
});

test("经典 Loop 自动重试使用新 attempt 并以成功调用的身份收尾", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const completed: Array<string | undefined> = [];
  let status: "error" | "end" = "error";
  const env = classicHarness(t, undefined, false, {
    getLoopRoundRunStatus: () => status,
    finalizeLoopSubtaskRun: async (result) => { completed.push(result.attemptId); },
  });
  const pending = env.run();
  await flush();
  const first = env.calls[0];
  assert.ok(first.input.loopAttemptId);
  first.start();
  first.finish();
  await flush();
  assert.deepEqual(completed, []);
  t.mock.timers.tick(LOOP_SUBTASK_RETRY_DELAY_MS);
  await flush();
  const retry = env.calls[1];
  assert.ok(retry.input.loopAttemptId);
  assert.notEqual(retry.input.loopAttemptId, first.input.loopAttemptId);
  assert.equal(env.task().subTasks[0].classicAttemptId, retry.input.loopAttemptId);
  status = "end";
  retry.start();
  retry.finish();
  assert.equal((await pending)[0].status, "end");
  assert.deepEqual(completed, [retry.input.loopAttemptId]);
});

const startupLogTest = "经典 Loop 启动诊断落盘关联重试并过滤敏感数据";
test(startupLogTest, { timeout: 15_000 }, async (t) => {
  const childHome = process.env.SINITEK_TEST_CLASSIC_STARTUP_LOG_HOME;
  if (!childHome) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "classic-startup-log-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: home, USERPROFILE: home, SINITEK_TEST_CLASSIC_STARTUP_LOG_HOME: home,
    };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", "--test-name-pattern", startupLogTest, __filename],
      { env, encoding: "utf8", timeout: 12_000 });
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
    return;
  }

  assert.equal(os.homedir(), childHome);
  await logger.initLogger();
  logger.setDebugLogging(false);
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const { host, calls, task, setTask } = classicHarness(t, undefined, false, {
    getLoopRoundRunStatus: () => "end",
  });
  const subtask = {
    id: "PRIVATE_MEMBER_TOKEN", title: "PRIVATE_TITLE", prompt: "PRIVATE_PROMPT", status: "pending" as const,
  };
  setTask({ subTasks: [subtask] });
  const pending = host.runLoopSubtaskWithRetry({
    input: { displayPrompt: "PRIVATE_COMMAND", modelPrompt: "PRIVATE_PROMPT", contextTags: [] },
    task: task(), subtask, round: 4, target: { tabId: "main", cli: "codex", sessionId: "PRIVATE_SESSION" },
  });

  await flush();
  const first = calls[0];
  assert.ok(first);
  first.fail();
  await flush();
  first.observe("interactive-runner-registered");
  t.mock.timers.tick(LOOP_SUBTASK_RETRY_DELAY_MS);
  await flush();
  const retry = calls[1];
  assert.ok(retry);
  assert.notEqual(first.input.loopAttemptId, retry.input.loopAttemptId);
  retry.observe("interactive-runner-registered");
  retry.observe("interactive-runner-registered");
  retry.start();
  retry.finish();
  assert.equal(await pending, "end");

  await logger.logError("flush-classic-startup-log");
  const logDir = logger.resolveLogsDir();
  const log = fs.readdirSync(logDir).map(file => fs.readFileSync(path.join(logDir, file), "utf8")).join("\n");
  assert.doesNotMatch(log, /PRIVATE_|迟到失败|loop-wait-classic-/u);
  const rows = log.split("\n").filter(line => line.includes("loop-subtask-tab | "))
    .map(line => JSON.parse(line.split(" | ")[1]));
  const key = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 24);
  assert.deepEqual(rows.map(row => row.stage), [
    "preparing", "tab-ready", "waiting-lease", "lease-acquired", "attempt-reserved", "exited-before-confirmation",
    "preparing", "waiting-lease", "lease-acquired", "attempt-reserved", "interactive-runner-registered",
  ]);
  for (const row of rows) {
    assert.equal(row.phase, "classic-attempt-startup");
    assert.equal(row.taskKey, key(task().id));
    assert.equal(row.subtaskKey, key(subtask.id));
    assert.equal(row.round, 4);
  }
  assert.deepEqual(rows.slice(0, 6).map(row => row.attemptId),
    [undefined, undefined, ...Array(4).fill(first.input.loopAttemptId)]);
  assert.deepEqual(rows.slice(6).map(row => row.attemptId),
    [undefined, ...Array(4).fill(retry.input.loopAttemptId)]);
  assert.equal(rows[5].outcome, "exception");
  assert.equal(rows[10].tabId, rows[1].tabId);
});

const multiMemberStartupLogTest = "经典 Loop 同批成员的启动日志按成员和 attempt 分别落盘";
test(multiMemberStartupLogTest, { timeout: 15_000 }, async (t) => {
  const childHome = process.env.SINITEK_TEST_CLASSIC_MULTI_MEMBER_LOG_HOME;
  if (!childHome) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "classic-startup-multi-member-log-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: home, USERPROFILE: home, SINITEK_TEST_CLASSIC_MULTI_MEMBER_LOG_HOME: home,
    };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", "--test-name-pattern", multiMemberStartupLogTest, __filename],
      { env, encoding: "utf8", timeout: 12_000 });
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
    return;
  }

  assert.equal(os.homedir(), childHome);
  await logger.initLogger();
  logger.setDebugLogging(false);
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const finalized: Array<{ subtaskId: string; attemptId?: string }> = [];
  const { host, calls, task, run, setTask } = classicHarness(t, undefined, true, {
    getLoopRoundRunStatus: () => "end",
    finalizeLoopSubtaskRun: async (result) => {
      finalized.push({ subtaskId: result.subtaskId, attemptId: result.attemptId });
    },
  });
  const members = task().subTasks.map(member => ({ ...member, id: `PRIVATE_${member.id}`, title: `PRIVATE_${member.title}` }));
  setTask({ subTasks: members });
  const pending = run(members);

  await flush();
  const firstMemberAttempt = calls[0];
  assert.ok(firstMemberAttempt);
  t.mock.timers.tick(LOOP_SUBTASK_LAUNCH_INTERVAL_MS);
  await flush();
  const secondMemberAttempt = calls[1];
  assert.ok(secondMemberAttempt);
  assert.notEqual(firstMemberAttempt.input.loopSubtaskId, secondMemberAttempt.input.loopSubtaskId);
  assert.deepEqual([firstMemberAttempt.input.loopSubtaskId, secondMemberAttempt.input.loopSubtaskId], members.map(member => member.id));

  firstMemberAttempt.observe("interactive-runner-registered");
  secondMemberAttempt.observe("interactive-runner-registered");
  firstMemberAttempt.fail();
  await flush();
  t.mock.timers.tick(LOOP_SUBTASK_RETRY_DELAY_MS);
  await flush();
  const retry = calls[2];
  assert.ok(retry);
  assert.equal(retry.input.loopSubtaskId, firstMemberAttempt.input.loopSubtaskId);
  assert.notEqual(retry.input.loopAttemptId, firstMemberAttempt.input.loopAttemptId);
  retry.observe("interactive-runner-registered");
  retry.start();
  retry.finish();
  await flush();
  assert.deepEqual(finalized, [{ subtaskId: retry.input.loopSubtaskId!, attemptId: retry.input.loopAttemptId }]);

  secondMemberAttempt.start();
  secondMemberAttempt.finish();
  assert.deepEqual((await pending).map(result => result.status), ["end", "end"]);
  assert.deepEqual(finalized.map(result => result.subtaskId), members.map(member => member.id));
  assert.equal(finalized[0]?.attemptId, retry.input.loopAttemptId);
  assert.equal(finalized[1]?.attemptId, secondMemberAttempt.input.loopAttemptId);

  await logger.logError("flush-classic-multi-member-startup-log");
  const logDir = logger.resolveLogsDir();
  const log = fs.readdirSync(logDir).map(file => fs.readFileSync(path.join(logDir, file), "utf8")).join("\n");
  assert.doesNotMatch(log, /PRIVATE_|实现功能|迟到失败/u);
  const rows = log.split("\n").filter(line => line.includes("loop-subtask-tab | "))
    .map(line => JSON.parse(line.split(" | ")[1]))
    .filter(row => row.phase === "classic-attempt-startup");
  const key = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 24);
  assert.ok(rows.length > 0, "生产 logger 应写出经典启动诊断事件");
  assert.ok(rows.every(row => row.taskKey === key(task().id) && row.round === 1));
  assert.equal(new Set(rows.map(row => row.subtaskKey)).size, 2);
  for (const member of members) {
    const memberRows = rows.filter(row => row.subtaskKey === key(member.id));
    assert.ok(memberRows.length > 0, `成员 ${key(member.id)} 应有落盘事件`);
    assert.equal(new Set(memberRows.map(row => row.attemptId).filter(Boolean)).size, member.id === members[0].id ? 2 : 1);
    assert.ok(memberRows.some(row => row.stage === "attempt-reserved"));
    assert.ok(memberRows.some(row => row.stage === "interactive-runner-registered"));
  }
  assert.ok(rows.some(row => row.attemptId === firstMemberAttempt.input.loopAttemptId && row.stage === "exception-after-confirmation"));
  for (const attemptId of [firstMemberAttempt.input.loopAttemptId, retry.input.loopAttemptId, secondMemberAttempt.input.loopAttemptId]) {
    const attemptRows = rows.filter(row => row.attemptId === attemptId);
    for (const stage of ["waiting-lease", "lease-acquired", "attempt-reserved", "interactive-runner-registered"]) {
      assert.ok(attemptRows.some(row => row.stage === stage), `${attemptId} 应记录 ${stage}`);
    }
  }
  assert.equal(finalized.some(result => result.attemptId === firstMemberAttempt.input.loopAttemptId), false);
  for (const attemptId of [retry.input.loopAttemptId, secondMemberAttempt.input.loopAttemptId]) {
    assert.ok(finalized.some(result => result.attemptId === attemptId));
  }
  assert.ok(finalized.findIndex(result => result.attemptId === retry.input.loopAttemptId)
    < finalized.findIndex(result => result.attemptId === secondMemberAttempt.input.loopAttemptId),
  "第一个成员快速结束应先于较晚结束的兄弟成员");
});

test("经典 Loop 启动诊断区分租约等待取消与回调前返回", async (t) => {
  const events: Array<Record<string, unknown>> = [];
  t.mock.method(logger, "logSubtaskTabDiagnostic", (_phase: string, row: Record<string, unknown>) => {
    events.push(row);
    return Promise.reject(new Error("synthetic log write failure"));
  });
  const { host, calls, task } = classicHarness(t);
  const abort = new AbortController();
  const runOptions: Parameters<typeof host.runLoopSubtaskWithRetry>[0] = {
    input: { displayPrompt: "fixture", modelPrompt: "fixture", contextTags: [] },
    task: task(), subtask: task().subTasks[0], round: 1,
    target: { tabId: "main", cli: "codex", sessionId: null },
  };
  let release!: () => void;
  const holdLease = new Promise<void>(resolve => { release = resolve; });
  const owner = withLoopSubtaskSession("codex", null, () => holdLease,
    { taskId: task().id, subtaskId: runOptions.subtask.id });
  try {
    await flush();
    const waiting = host.runLoopSubtaskWithRetry({ ...runOptions, signal: abort.signal });
    await flush();
    assert.deepEqual(events.map(event => event.stage), ["preparing", "tab-ready", "waiting-lease"]);
    abort.abort(new Error("synthetic abort reason"));
    assert.equal(await waiting, "stopped");
    assert.equal(calls.length, 0);
    assert.equal(events.at(-1)?.outcome, "cancelled");
  } finally {
    release();
    await owner;
  }

  const returned = host.runLoopSubtaskWithRetry(runOptions);
  await flush();
  assert.ok(calls[0]);
  // Even if the legacy callback ran, it supplies no independent diagnostic evidence.
  calls[0].start();
  calls[0].finish();
  assert.equal(await returned, "stopped");
  assert.deepEqual(events.slice(-6).map(event => event.stage),
    ["preparing", "tab-ready", "waiting-lease", "lease-acquired", "attempt-reserved", "exited-before-confirmation"]);
  assert.equal(events.at(-1)?.outcome, "returned");
  assert.notEqual(events[2].attemptId, events.at(-1)?.attemptId);
});

test("经典 Loop 启动诊断只记录已保存的 attempt 预留", async (t) => {
  const events: Array<Record<string, unknown>> = [];
  t.mock.method(logger, "logSubtaskTabDiagnostic", async (_phase: string, row: Record<string, unknown>) => {
    events.push(row);
  });
  const { host, calls, task } = classicHarness(t, undefined, false, { updateLoopTaskRecord: () => null });
  const status = await host.runLoopSubtaskWithRetry({
    input: { displayPrompt: "fixture", modelPrompt: "fixture", contextTags: [] },
    task: task(), subtask: task().subTasks[0], round: 1,
    target: { tabId: "main", cli: "codex", sessionId: null },
  });
  assert.equal(status, "stopped");
  assert.deepEqual(calls, []);
  assert.deepEqual(events.map(event => event.stage),
    ["preparing", "tab-ready", "waiting-lease", "lease-acquired", "exited-before-confirmation"]);
  assert.equal(events.at(-1)?.outcome, "returned");
});

test("同批成员停止并提交 blocked 后立即唤醒主任务，保留活动兄弟和原批次回执", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const env = classicHarness(t, undefined, true);
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const batch = env.run(env.task().subTasks);
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(env.calls.length, 2);
  env.calls.forEach(call => call.start());
  // Match the production finalizer's persisted stopped receipt before the invocation returns.
  env.setTask({ subTasks: env.task().subTasks.map(item => item.id === "A" ? { ...item, status: "blocked" } : item) });
  env.active.add("child-1");
  env.calls[0].finish();
  await flush();
  assert.equal(observer.revision(), 1);
  env.host.checkWaitingTasks();
  assert.equal(env.task().status, "running");
  assert.equal(env.host.isSubtaskRunning(env.task().id, "A"), false);
  assert.equal(env.host.isSubtaskRunning(env.task().id, "B"), true);
  // A later attempt has already started before the first batch returns.
  env.setTask({ subTasks: env.task().subTasks.map(item => ({ ...item, status: item.id === "A" ? "running" : "blocked" })) });
  env.active.clear();
  env.calls[1].finish();
  const results = await batch;
  assert.deepEqual(results.map(item => [item.status, item.interruptionReported, !!item.skipped]),
    [["stopped", true, false], ["stopped", true, false]]);
  assert.equal(env.task().subTasks[0].status, "running");
});

test("经典 Loop 在分钟边界解除失联等待并唤醒原主任务", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const env = classicHarness(t);
  // 显式续跑原成员可以直接进入执行入口，不一定经过新的主任务派发。
  env.setTask({ subTasks: [
    { ...env.task().subTasks[0], status: "blocked", executionFailure: "旧调用失败", progressReportedAt: 900 },
    env.task().subTasks[1],
  ] });
  const pending = env.run();
  await flush();
  assert.equal(env.calls.length, 1);
  assert.equal(env.task().subTasks[0].status, "pending");
  assert.equal(env.task().subTasks[0].executionFailure, undefined);
  assert.equal(env.task().subTasks[0].progressReportedAt, undefined);
  env.host.checkWaitingTasks(); // 尚在准备，不误判。
  assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
  env.calls[0].start();
  assert.equal(env.task().subTasks[0].status, "running");
  env.active.add("child-0");
  env.host.checkWaitingTasks();
  assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
  env.active.clear();
  env.host.checkWaitingTasks(); // 启动瞬间没有 runner 的短暂交接也不能误判。
  assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
  now += 299_999;
  env.host.checkWaitingTasks();
  assert.equal(env.calls[0].isAborted(), false);
  assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
  now += 1;
  env.host.checkWaitingTasks();
  env.host.checkWaitingTasks();
  const results = await pending;
  await flush();
  assert.equal(env.task().status, "running");
  assert.equal(env.task().runtimeInterrupted, undefined);
  assert.equal(env.calls[0].isAborted(), true);
  assert.equal(env.task().subTasks[0].status, "blocked");
  assert.equal(env.task().subTasks[1].status, "pending");
  assert.deepEqual(env.task().activeSubtaskIds, []);
  assert.equal(env.host.isSubtaskRunning(env.task().id, "A"), false);
  assert.equal(results[0].watchdogRecovered, true);
  assert.equal(results[0].status, "stopped");
  assert.equal(env.host.resumeWaitingBatch(env.task().id), false);
  const counts = env.counts();
  env.calls[0].fail();
  await flush();
  assert.deepEqual(env.counts(), counts);
  assert.equal(env.messages.filter((message) => message.includes("定时检查")).length, 1);
});

test("经典 Loop 只回收同批失联子任务并保留仍运行的兄弟", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const env = classicHarness(t, undefined, true);
  const pending = env.host.runLoopSubtasksBatchWithRetry({
    input: { displayPrompt: env.task().rootPrompt, modelPrompt: env.task().rootPrompt, contextTags: [] },
    target: { tabId: "main", cli: "codex", sessionId: "parent" },
    task: env.task(), round: 1, subtasks: env.task().subTasks,
  });
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await flush();
  assert.equal(env.calls.length, 2);
  env.calls.forEach((call) => call.start());
  env.active.add("child-1");
  now += 300_000;
  env.host.checkWaitingTasks();
  assert.equal(env.calls[0].isAborted(), true);
  assert.equal(env.calls[1].isAborted(), false);
  assert.deepEqual(env.task().activeSubtaskIds, ["B"]);
  assert.equal(env.task().subTasks.find((item) => item.id === "A")?.status, "blocked");
  assert.equal(env.messages.filter((message) => message.includes("定时检查")).length, 1);
  env.active.clear();
  env.calls[1].finish();
  await flush();
  env.host.checkWaitingTasks();
  const results = await pending;
  assert.equal(results.find((item) => item.subtask.id === "A")?.watchdogRecovered, true);
  assert.equal(env.task().status, "running");
});

test("经典 Loop 改派等待会话的成员时清除宿主启动标记，不等待前驱或误停兄弟", async t => {
  const tracker = createLoopSubtaskTabStartupTracker();
  const closed: string[] = [];
  const env = classicHarness(t, undefined, false, {
    createLoopSubtaskRunTarget: (cli, options) => {
      tracker.markStarting("waiting", { taskId: options!.loopTaskId!, subtaskId: options!.loopSubtaskId! });
      return { cli, tabId: "waiting", sessionId: null };
    },
    isTabRunActive: tabId => tracker.isStarting(tabId),
    sendRunStatusForTab: (tabId, status) => {
      assert.equal(status, "stopped");
      tracker.clear(tabId);
    },
    closeControlledSubtaskTab: async (_task, _child, tabId) => { closed.push(tabId); },
  });
  env.setTask({ activeSubtaskIds: ["A", "B"], activeSubtaskId: "A" });
  const task = env.task();
  const subtask = task.subTasks[0];
  let release!: () => void;
  const owner = withLoopSubtaskSession("codex", null, () => new Promise<void>(resolve => { release = resolve; }),
    { taskId: task.id, subtaskId: subtask.id });
  await flush();
  try {
    const batch = env.run();
    await flush();
    assert.ok(tracker.isStarting("waiting"));
    const control = env.host.cancelClassicSubtask(task.id, subtask.id, {
      control: { id: subtask.id, action: "reprompt", title: "新标题", prompt: "新指令" },
      expected: subtask, isCurrent: () => true,
    });
    await flush();
    assert.equal(tracker.isStarting("waiting"), false);
    assert.equal(await control, true);
    assert.equal((await batch)[0].skipped, true);
    assert.equal(env.calls.length, 0);
    assert.equal(env.task().subTasks[0].prompt, "新指令");
    assert.deepEqual(env.task().activeSubtaskIds, ["A", "B"]);
    assert.deepEqual(closed, ["waiting"]);
  } finally {
    tracker.clear("waiting");
    release();
    await owner;
  }
});

test("经典 Loop 取消后仍等待真实进程退出，并清理迟到的压缩登记", async t => {
  const env = classicHarness(t);
  const taskId = env.task().id;
  env.setTask({ activeSubtaskId: "A", activeSubtaskIds: ["A"] });
  const batch = env.run();
  await flush();
  const call = env.calls[0];
  call.start();
  const target = { cli: "codex" as const, sessionId: "late-session", tabId: "child-0" };
  env.active.add(target.tabId);
  let compressed = false;
  const cancel = env.host.cancelClassicSubtask(taskId, "A");
  try {
    await flush();
    assert.ok(call.isAborted());
    assert.notEqual(env.task().subTasks[0].status, "skipped");
    assert.ok(loopSubtaskAutoCompactions.defer(call.input, target, async () => { compressed = true; }));
    call.finish();
    await flush();
    assert.equal(loopSubtaskAutoCompactions.has(target.cli, target.sessionId), false);
    assert.equal(compressed, false);
    assert.notEqual(env.task().subTasks[0].status, "skipped");
  } finally {
    env.active.delete(target.tabId);
    call.finish();
    loopSubtaskAutoCompactions.notify(taskId, "A", false, undefined, call.input.loopAttemptId);
  }
  assert.ok(await cancel);
  assert.equal((await batch)[0].skipped, true);
  assert.equal(env.task().subTasks[0].status, "skipped");
});

test("经典 Loop 巡检暂时读不到任务时保留活动批次，确认任务删除后再释放", async t => {
  let unavailable: "identity-lock-present" | "store-read-rejected" | "task-not-found" | undefined;
  const env = classicHarness(t, undefined, false, {
    readLoopTaskRecord: (_id, options): LoopTaskRecord | null => {
      if (!unavailable) return env.task();
      options?.onUnavailable?.(unavailable);
      return null;
    },
  });
  const batch = env.run();
  await flush();
  const call = env.calls[0];
  call.start();
  try {
    for (unavailable of ["identity-lock-present", "store-read-rejected"] as const) {
      env.host.checkWaitingTasks();
      await flush();
      assert.equal(call.isAborted(), false);
    }
    unavailable = "task-not-found";
    env.host.checkWaitingTasks();
    await batch;
    assert.equal(call.isAborted(), true);
  } finally {
    call.finish();
    await flush();
  }
});

test("经典 Loop 在 CLI 启动前停止会清除派发时的运行状态", async (t) => {
  const env = classicHarness(t);
  const pending = env.run();
  await flush();
  assert.equal(env.calls.length, 1);
  env.setTask({ status: "stopped" });
  env.host.checkWaitingTasks();
  await pending;
  await flush();
  assert.deepEqual(env.statuses, [{ type: "runStatus", tabId: "child-0", status: "stopped" }]);
  env.calls[0].finish();
  await flush();
  assert.equal(env.statuses.length, 1);
});

test("经典 Loop 已主动停止的批次等待其它活动子任务，随后保留续跑入口", async (t) => {
  const env = classicHarness(t);
  const pending = env.run();
  await flush();
  env.calls[0].start();
  env.calls[0].finish();
  await flush();
  env.setManualActive(true);
  env.host.checkWaitingTasks();
  assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
  env.setManualActive(false);
  env.host.checkWaitingTasks();
  const results = await pending;
  assert.equal(results[0].watchdogRecovered, undefined);
  assert.equal(results[0].status, "stopped");
  assert.equal(env.task().runtimeInterrupted, true);
  assert.equal(env.task().subTasks[0].status, "blocked");
  assert.equal(env.counts().finalized, 1);
});

test("经典 Loop 巡检不会复活停止、暂停、完成和澄清中的父任务", async (t) => {
  for (const state of ["stopped", "needs-review", "completed", "clarification", "failure-limit"] as const) {
    const env = classicHarness(t);
    const pending = env.run();
    await flush();
    env.calls[0].start();
    if (state === "clarification") env.setTask({ pendingClarification: { interactionId: "pending" } as never });
    else if (state === "failure-limit") env.setTask({ mainAiFailureLimitReached: true });
    else env.setTask({ status: state });
    env.host.checkWaitingTasks();
    if (state === "clarification") {
      assert.equal(env.calls[0].isAborted(), false);
      assert.equal(env.task().status, "running");
      assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
      env.setTask({ status: "stopped", pendingClarification: undefined });
      env.host.checkWaitingTasks();
    }
    const results = await pending;
    assert.equal(results[0].watchdogRecovered, undefined, state);
    assert.equal(env.messages.some((message) => message.includes("定时检查")), false, state);
    env.calls[0].finish();
    await flush();
  }
});

test("经典 Loop 巡检唤醒合格熔断任务并保留主 Tab 和活动子任务门禁", (t) => {
  const recoveries: string[] = [];
  let busy = false;
  let subtasksActive = false;
  let env!: ReturnType<typeof classicHarness>;
  env = classicHarness(t, undefined, false, {
    listPersistedTasks: () => [env.task()],
    canInspectPersistedTask: () => true,
    isTabRunActive: () => busy,
    hasActiveSubtasks: () => subtasksActive,
    recoverClassicNeedsReviewTask: task => { recoveries.push(task.id); },
  });
  env.setPersistedPatrol(true);
  env.setTask({ status: "needs-review", finalSummary: "### 当前结论\n仍有未完成工作" });
  env.host.checkWaitingTasks();
  assert.deepEqual(recoveries, [env.task().id]);

  busy = true;
  env.host.checkWaitingTasks();
  assert.deepEqual(recoveries, [env.task().id]);
  busy = false;
  subtasksActive = true;
  env.host.checkWaitingTasks();
  assert.deepEqual(recoveries, [env.task().id]);

  subtasksActive = false;
  env.setTask({ loopExternalPrerequisite: {
    kind: "environment", check: "在原测试环境读取联验接口。", observed: "目标服务返回 403。",
  } });
  env.host.checkWaitingTasks();
  env.host.checkWaitingTasks();
  assert.deepEqual(recoveries, [env.task().id], "确认外部前置缺失后保留等待");
});

test("经典 Loop 手动续跑成功后立即唤醒原批次，不等待下一次巡检", async (t) => {
  const env = classicHarness(t);
  const pending = env.run();
  await flush();
  env.calls[0].start();
  env.calls[0].finish();
  await flush();
  assert.equal(env.host.resumeWaitingBatch(env.task().id), false);
  env.setTask({
    activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: env.task().subTasks.map((item) => item.id === "A" ? { ...item, status: "completed" } : item),
  });
  assert.equal(env.host.resumeWaitingBatch(env.task().id), true);
  assert.equal(env.host.resumeWaitingBatch(env.task().id), false);
  const results = await pending;
  assert.equal(results[0].status, "end");
  assert.equal(env.messages.some((message) => message.includes("定时检查")), false);
});

test("经典 Loop 冲突队列等待前置子任务并在完成后自动派发", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const env = classicHarness(t, undefined, true, { getLoopRoundRunStatus: () => "end" });
  const subtasks = env.task().subTasks.map(item => ({ ...item, writeFiles: ["src/shared.ts"] }));
  const pending = env.run(subtasks);
  await flush();

  assert.equal(env.calls.length, 1);
  assert.deepEqual(env.host.getClassicLaunchDependencies(env.task().id).get("B"), ["A"]);
  assert.equal(env.task().subTasks.find(item => item.id === "A")?.status, "pending");
  assert.equal(env.task().subTasks.find(item => item.id === "B")?.status, "pending");

  env.calls[0].start();
  assert.equal(env.task().subTasks.find(item => item.id === "A")?.status, "running");
  env.calls[0].finish();
  await flush();
  t.mock.timers.tick(1000);
  await flush();

  assert.equal(env.calls.length, 2);
  assert.equal(env.task().subTasks.find(item => item.id === "B")?.status, "pending");
  env.calls[1].start();
  assert.equal(env.task().subTasks.find(item => item.id === "B")?.status, "running");
  env.calls[1].finish();
  assert.deepEqual((await pending).map(item => item.status), ["end", "end"]);
});

test("经典 Loop 十分钟巡检保留冲突等待项及依赖，并在前置完成后自动启动", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] } as never);
  const runningTabs = new Map<string, string>();
  const env = classicHarness(t, undefined, true, {
    getLoopRoundRunStatus: () => "end",
    resolveRunningSubtaskTabId: (_task, subtaskId) => runningTabs.get(subtaskId) ?? null,
  });
  env.setPersistedPatrol(true);
  const subtasks = env.task().subTasks.map(item => ({ ...item, writeFiles: ["src/shared.ts"] }));
  const pending = env.run(subtasks);
  await flush();

  assert.equal(env.calls.length, 1);
  env.calls[0].start();
  env.active.add("child-0");
  runningTabs.set("A", "child-0");
  assert.equal(env.task().subTasks.find(item => item.id === "A")?.status, "running");
  assert.equal(env.task().subTasks.find(item => item.id === "B")?.status, "pending");
  assert.deepEqual(env.host.getClassicLaunchDependencies(env.task().id).get("B"), ["A"]);

  const stop = startLoopWaitWatchdog([env.host.checkWaitingTasks], failOnWatchdogError);
  t.after(stop);
  now += LOOP_WAIT_WATCHDOG_INTERVAL_MS;
  t.mock.timers.tick(LOOP_WAIT_WATCHDOG_INTERVAL_MS);
  await flush();

  const afterPatrol = env.task();
  assert.equal(afterPatrol.subTasks.find(item => item.id === "A")?.status, "running");
  assert.equal(afterPatrol.subTasks.find(item => item.id === "B")?.status, "pending");
  assert.deepEqual(env.host.getClassicLaunchDependencies(env.task().id).get("B"), ["A"]);
  assert.equal(afterPatrol.loopOrphanNotices?.length ?? 0, 0);
  assert.equal(env.messages.some(message => message.includes("定时检查")), false);

  env.active.delete("child-0");
  runningTabs.delete("A");
  env.calls[0].finish();
  await flush();
  t.mock.timers.tick(1_000);
  await flush();

  assert.equal(env.calls.length, 2);
  assert.equal(env.task().subTasks.find(item => item.id === "B")?.status, "pending");
  env.calls[1].start();
  env.active.add("child-1");
  runningTabs.set("B", "child-1");
  assert.equal(env.task().subTasks.find(item => item.id === "B")?.status, "running");
  env.calls[1].finish();
  assert.deepEqual((await pending).map(item => item.status), ["end", "end"]);
});

test("经典 Loop 手动完成一个成员即唤醒；旧批次结算保留已交回和已取消的结果", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const env = classicHarness(t, undefined, true);
  env.setTask({ activeSubtaskId: "A", activeSubtaskIds: ["A", "B"],
    subTasks: env.task().subTasks.map(item => ({ ...item, status: "running" })) });
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const revision = observer.revision();
  const batch = env.run(env.task().subTasks);
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(env.calls.length, 2);
  env.calls.forEach(call => call.start());
  env.calls[0].finish();
  await flush();
  assert.equal(observer.revision(), revision, "中断不能当作成功完成");
  env.setTask({ activeSubtaskId: "B", activeSubtaskIds: ["B"],
    subTasks: env.task().subTasks.map(item => item.id === "A" ? { ...item, status: "completed" } : item) });
  env.host.notifyClassicSubtaskSettled(env.task().id, "A", "end");
  assert.equal(observer.revision(), revision + 1);
  // 同一逻辑 ID 已经获得新的工作，旧批次只消费本次执行的结果。
  env.setTask({ activeSubtaskId: "B", activeSubtaskIds: ["B", "A"],
    subTasks: env.task().subTasks.map(item => item.id === "A" ? { ...item, status: "running" } : item) });
  env.calls[1].finish();
  await flush();
  assert.equal(await env.host.cancelClassicSubtask(env.task().id, "B"), true);
  const results = await batch;
  assert.deepEqual(results.map(item => [item.subtask.id, item.status, Boolean(item.skipped)]),
    [["A", "end", false], ["B", "stopped", true]]);
  assert.deepEqual(env.task().activeSubtaskIds, ["A"]);
});

// Disk snapshots and the production receiver exercise the commit/delivery gap;
// no user task store or external CLI is used by this fixture.
function persistedClassic(t: TestContext, allowUnstartedSubtask = false) {
  const base = path.join(os.homedir(), "work/tmp/20261210");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "orphan-watchdog-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "task.json");
  const inbox = path.join(dir, "parent-messages.json");
  fs.writeFileSync(inbox, "[]");
  let authority = true;
  let cliActive: boolean | undefined = false;
  let tabAttempt: string | undefined;
  let parentBusy = false;
  let deliveryAvailable = false;
  let wakeAvailable = false;
  let writesAvailable = true;
  let conflict = false;
  let ackAvailable = true;
  let receipt: TaskRunRecord | null = null;
  let wakes = 0;
  let classicWakes = 0;
  const read = () => normalizeLoopTaskRecord(JSON.parse(fs.readFileSync(file, "utf8")))!;
  const save = (task: LoopTaskRecord) => fs.writeFileSync(file, JSON.stringify(task));
  const eligible = (task: LoopTaskRecord) => authority && task.workspaceKey === "workspace"
    && task.cli === "codex" && task.sessionId === "parent";
  const receiver = createLoopOrphanNoticeReceiver({
    eligible,
    readMessages: () => JSON.parse(fs.readFileSync(inbox, "utf8")) as ChatMessage[],
    persistMessages: (_task, messages) => { if (deliveryAvailable) fs.writeFileSync(inbox, JSON.stringify(messages)); },
    wake: () => { if (!wakeAvailable || parentBusy) return false; wakes++; return true; },
  });
  const createHost = () => classicHarness(t, undefined, false, {
    listPersistedTasks: () => [read()],
    readLoopTaskRecord: () => read(),
    canInspectPersistedTask: eligible,
    isTabRunActive: () => parentBusy,
    isSubtaskRunActive: (_taskId, subtaskId, attemptId) => {
      assert.equal(subtaskId, "A");
      assert.equal(attemptId, allowUnstartedSubtask ? undefined : "attempt-current");
      return cliActive as boolean;
    },
    resolveRunningSubtaskTabId: (_task, _subtask, attempt) => attempt && tabAttempt === attempt ? "background-tab" : null,
    getLatestLoopRoundRunRecord: (_task, _round, _role, _subtask, attempt) => {
      assert.equal(attempt, allowUnstartedSubtask ? undefined : "attempt-current");
      return receipt;
    },
    onClassicTaskWake: () => { classicWakes++; },
    markLoopSubtaskRunFinished: (_taskId, subtaskId, status) => {
      if (!writesAvailable) return "unconfirmed";
      const current = read();
      const activeSubtaskIds = (current.activeSubtaskIds ?? []).filter(id => id !== subtaskId);
      save({ ...current, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
        subTasks: current.subTasks.map(item => item.id === subtaskId
          ? { ...item, status: status === "end" ? "completed" : "blocked", classicAttemptId: undefined,
            classicAttemptPhase: undefined, updatedAt: Date.now() } : item),
        updatedAt: Date.now() });
      return "committed";
    },
    deliverOrphanNotice: receiver,
    updateLoopTaskRecord: (_id, patch, options) => {
      const current = read();
      if (conflict) { save({ ...current, updatedAt: current.updatedAt + 1, finalSummary: "concurrent write" }); return null; }
      if (!writesAvailable || (!ackAvailable && !patch.subTasks)
        || options?.expectedOrdinaryRun?.updatedAt !== current.updatedAt) return null;
      const next = { ...current, ...patch, updatedAt: current.updatedAt + 1 }; save(next); return read();
    },
  }).host;
  const seed = classicHarness(t).task();
  save({ ...seed, taskStoreFile: file, activeSubtaskId: "A", activeSubtaskIds: ["A"],
    subTasks: [{ ...seed.subTasks[0], status: "running", classicAttemptId: "attempt-current",
      classicAttemptPhase: "running", lastStartedAt: 1_000 }] });
  return { read, save, createHost, inbox: () => JSON.parse(fs.readFileSync(inbox, "utf8")) as ChatMessage[],
    wakes: () => wakes,
    classicWakes: () => classicWakes,
    controls: (patch: { authority?: boolean; cliActive?: boolean | null; tabAttempt?: string; parentBusy?: boolean;
      deliveryAvailable?: boolean; wakeAvailable?: boolean; writesAvailable?: boolean; conflict?: boolean; ackAvailable?: boolean;
      receipt?: TaskRunRecord }) => {
      if (patch.authority !== undefined) authority = patch.authority;
      if (patch.cliActive !== undefined) cliActive = patch.cliActive === null ? undefined : patch.cliActive;
      if (patch.tabAttempt !== undefined) tabAttempt = patch.tabAttempt;
      if (patch.parentBusy !== undefined) parentBusy = patch.parentBusy;
      if (patch.deliveryAvailable !== undefined) deliveryAvailable = patch.deliveryAvailable;
      if (patch.wakeAvailable !== undefined) wakeAvailable = patch.wakeAvailable;
      if (patch.writesAvailable !== undefined) writesAvailable = patch.writesAvailable;
      if (patch.conflict !== undefined) conflict = patch.conflict;
      if (patch.ackAvailable !== undefined) ackAvailable = patch.ackAvailable;
      if (patch.receipt !== undefined) receipt = patch.receipt;
    },
  };
}

test("需求12 classic: 五分钟启动宽限、旧 attempt 标签、主任务修复通知投递失败及重建宿主重试", async t => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const clock = mockWatchdogClock(t);
  const env = persistedClassic(t);
  env.controls({ tabAttempt: "attempt-old" });
  const first = env.createHost();
  first.checkWaitingTasks();
  now += 299_999;
  first.checkWaitingTasks();
  assert.equal(env.read().subTasks[0].status, "running");
  const stop = startLoopWaitWatchdog([first.checkWaitingTasks], failOnWatchdogError);
  now += LOOP_WAIT_WATCHDOG_INTERVAL_MS;
  clock.tick(LOOP_WAIT_WATCHDOG_INTERVAL_MS);
  await flush();
  stop();
  const settled = env.read();
  assert.equal(settled.status, "running");
  assert.equal(settled.subTasks[0].status, "blocked");
  assert.equal(settled.subTasks[0].summary, undefined);
  assert.equal(settled.rounds.length, 0, "没有伪造完成证据");
  assert.equal(settled.loopOrphanNotices?.length, 1);
  assert.equal(settled.loopOrphanNotices?.[0].delivered, undefined);
  assert.equal(env.inbox().length, 0);
  // New host, same disk, completed child: receiver persists once even when wake
  // and acknowledgement each fail once. Original session remains authoritative.
  const restarted = env.createHost();
  env.controls({ deliveryAvailable: true });
  restarted.checkWaitingTasks(); await flush();
  assert.equal(env.inbox().length, 1);
  assert.equal(env.wakes(), 0);
  env.controls({ wakeAvailable: true, ackAvailable: false });
  restarted.checkWaitingTasks(); await flush();
  assert.equal(env.read().loopOrphanNotices?.[0].delivered, undefined);
  env.controls({ ackAvailable: true });
  restarted.checkWaitingTasks(); await flush();
  const accepted = env.wakes();
  restarted.checkWaitingTasks(); await flush();
  assert.equal(env.wakes(), accepted, "确认后不再重复唤醒");
  assert.equal(env.inbox().length, 1);
  assert.equal(env.inbox()[0].id, settled.loopOrphanNotices![0].key);
  assert.equal(env.inbox()[0].loopTaskId, settled.id);
  assert.match(env.inbox()[0].content, /taskId: classic-task\nsubtaskId: A\nattemptId: attempt-current/);
  assert.match(env.inbox()[0].content, /结果未知[\s\S]*报告和产物/);
  assert.equal(env.read().supplementalRequirements?.length, 1);
  assert.equal(env.read().loopOrphanNotices?.[0].delivered, true);
});

test("经典 Loop 巡检补报只放行对应 attempt 的压缩，续接需等压缩结束", async t => {
  const env = persistedClassic(t);
  const host = env.createHost();
  const target = { tabId: "tab-A", cli: "codex" as const, sessionId: "session-A" };
  const taskId = env.read().id;
  const attempt = "attempt-current";
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const steps: string[] = [];
  loopSubtaskAutoCompactions.defer({
    displayPrompt: "A", modelPrompt: "A", contextTags: [], taskRole: "subtask",
    loopTaskId: taskId, loopSubtaskId: "A", loopAttemptId: attempt,
  }, target, async () => { steps.push("compress"); await gate; });
  const next = withLoopSubtaskSession(target.cli, target.sessionId, async () => { steps.push("resume"); });
  const receipt: TaskRunRecord = {
    id: "done", cli: "codex", prompt: "A", sessionId: target.sessionId,
    startedAt: 1_000, endedAt: 2_000, durationMs: 1_000, status: "end",
    loopTaskId: taskId, loopRound: 1, taskRole: "subtask", loopSubtaskId: "A", loopAttemptId: attempt,
  };
  try {
    env.controls({ receipt: { ...receipt, loopAttemptId: "old" } });
    host.checkWaitingTasks();
    await flush();
    assert.deepEqual(steps, []);
    assert.ok(loopSubtaskAutoCompactions.getPendingFlight(taskId, "A", attempt));
    env.controls({ receipt, writesAvailable: false });
    host.checkWaitingTasks();
    await flush();
    assert.equal(env.read().subTasks[0].status, "running");
    assert.ok(loopSubtaskAutoCompactions.getPendingFlight(taskId, "A", attempt));
    env.controls({ writesAvailable: true });
    host.checkWaitingTasks();
    host.checkWaitingTasks();
    await flush();
    assert.equal(env.read().subTasks[0].status, "completed");
    assert.deepEqual(steps, ["compress"]);
    release();
    await next;
    assert.deepEqual(steps, ["compress", "resume"]);
    assert.equal(env.classicWakes(), 1);
  } finally {
    release();
    loopSubtaskAutoCompactions.notify(taskId, "A", false, undefined, attempt);
    await next;
  }
});

test("需求12 classic: 宿主重建消费成功回执并唤醒主任务", async t => {
  t.mock.method(Date, "now", () => 601_001);
  const env = persistedClassic(t);
  env.controls({ receipt: {
    id: "completed-run", cli: "codex", prompt: "A", sessionId: "child-session",
    startedAt: 1_000, endedAt: 2_000, durationMs: 1_000, status: "end",
    loopTaskId: "classic-task", loopRound: 1, taskRole: "subtask", loopSubtaskId: "A",
    loopAttemptId: "attempt-current",
  } });
  env.createHost().checkWaitingTasks();
  await flush();
  assert.equal(env.read().subTasks[0].status, "completed");
  assert.deepEqual(env.read().activeSubtaskIds, []);
  assert.equal(env.classicWakes(), 1);
});

for (const gate of ["current-tab", "cli", "unknown-cli", "launching", "finishing", "launch-reservation", "receipt", "run-receipt",
  "stopped", "paused", "completed", "user-stop", "interrupted", "clarification", "foreign-owner", "parent-session", "workspace",
  "old-record", "write-unconfirmed", "version-conflict"] as const) {
  test(`需求12 classic: ${gate} 保留子任务与补充队列`, async t => {
    t.mock.method(Date, "now", () => 601_001);
    const env = persistedClassic(t);
    const task = env.read();
    if (gate === "current-tab") env.controls({ tabAttempt: "attempt-current" });
    if (gate === "cli") env.controls({ cliActive: true });
    if (gate === "unknown-cli") env.controls({ cliActive: null });
    if (gate === "launching" || gate === "finishing") task.subTasks[0].classicAttemptPhase = gate;
    if (gate === "launch-reservation") task.subTasks[0].launchReservation = { attemptId: "attempt-current", state: "waiting" } as never;
    if (gate === "receipt") task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "A", attemptId: "attempt-current", detail: "real" }];
    if (gate === "run-receipt") env.controls({ receipt: { id: "real-receipt" } as TaskRunRecord });
    if (gate === "stopped" || gate === "completed") task.status = gate;
    if (gate === "paused") task.status = "needs-review";
    if (gate === "user-stop") task.userStopSource = "ai-panel";
    if (gate === "interrupted") task.runtimeInterrupted = true;
    if (gate === "clarification") task.pendingClarification = { interactionId: "pending", question: "确认范围？", formFields: [{ id: "answer", label: "范围", type: "text" }] } as never;
    if (gate === "foreign-owner") env.controls({ authority: false });
    if (gate === "parent-session") task.sessionId = "other-session";
    if (gate === "workspace") task.workspaceKey = "other-workspace";
    if (gate === "old-record") task.subTasks[0].classicAttemptId = undefined;
    if (gate === "write-unconfirmed") env.controls({ writesAvailable: false });
    if (gate === "version-conflict") env.controls({ conflict: true });
    env.save(task);
    env.createHost().checkWaitingTasks(); await flush();
    assert.equal(env.read().subTasks[0].status, "running");
    assert.equal(env.read().loopOrphanNotices?.length ?? 0, 0);
    assert.equal(env.inbox().length, 0);
    assert.equal(env.wakes(), 0);
    if (gate === "version-conflict") assert.equal(env.read().finalSummary, "concurrent write");
  });
}

test("需求12 classic: 主任务忙碌时巡检失联 attempt 并重试通知", async t => {
  t.mock.method(Date, "now", () => 601_001);
  const env = persistedClassic(t);
  env.controls({ parentBusy: true, deliveryAvailable: true, wakeAvailable: true });
  env.createHost().checkWaitingTasks(); await flush();

  assert.equal(env.read().status, "running");
  assert.equal(env.read().subTasks[0].status, "blocked");
  assert.equal(env.read().loopOrphanNotices?.length, 1);
  assert.equal(env.read().loopOrphanNotices?.[0].delivered, undefined);
  assert.equal(env.inbox().length, 1);
  assert.equal(env.wakes(), 0);

  env.controls({ parentBusy: false });
  env.createHost().checkWaitingTasks(); await flush();
  assert.equal(env.inbox().length, 1, "重复巡检复用已有消息");
  assert.equal(env.wakes(), 1);
  assert.equal(env.read().loopOrphanNotices?.[0].delivered, true);
});

test("需求12 classic: 脱离内存批次的未启动子任务恢复 pending 并可靠唤醒主任务", async t => {
  t.mock.method(Date, "now", () => 601_001);
  const env = persistedClassic(t, true);
  const task = env.read();
  task.activeSubtaskId = "A";
  task.activeSubtaskIds = ["A"];
  task.subTasks[0] = { ...task.subTasks[0], status: "running", classicAttemptId: undefined,
    classicAttemptPhase: undefined, lastStartedAt: undefined, updatedAt: 1_000 };
  env.save(task);
  env.controls({ parentBusy: true, deliveryAvailable: true, wakeAvailable: true });
  env.createHost().checkWaitingTasks(); await flush();

  const recovered = env.read();
  assert.equal(recovered.subTasks[0].status, "pending");
  assert.equal(recovered.subTasks[0].executionFailure, undefined);
  assert.deepEqual(recovered.activeSubtaskIds, []);
  assert.equal(recovered.activeSubtaskId, null);
  assert.equal(recovered.loopOrphanNotices?.[0].state, "not-started");
  assert.match(recovered.loopOrphanNotices?.[0].text ?? "", /待启动状态/);
  assert.doesNotMatch(recovered.loopOrphanNotices?.[0].text ?? "", /结果未知/);
  assert.equal(recovered.loopOrphanNotices?.[0].delivered, undefined);
  assert.equal(env.inbox().length, 1);
  assert.equal(env.wakes(), 0);

  env.controls({ parentBusy: false });
  const restarted = env.createHost();
  restarted.checkWaitingTasks(); await flush();
  assert.equal(env.inbox().length, 1, "重建宿主不重复追加同一恢复消息");
  assert.equal(env.wakes(), 1, "待启动恢复通知唤醒原主任务");
  assert.equal(env.read().loopOrphanNotices?.[0].delivered, true);
});
