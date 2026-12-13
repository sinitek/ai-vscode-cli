import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import type { TestContext } from "node:test";
import { createLoopOrchestrationHost, LOOP_SUBTASK_RETRY_DELAY_MS, LOOP_SUBTASK_RETRY_MAX_RETRIES } from "../../extensionHost/loopOrchestration";
import type { TaskRunRecord } from "../../promptRunState";
import { startLoopWaitWatchdog, waitForLoopInvocation } from "../../loopWaitWatchdog";
import { buildLoopSubtaskExecutionPlan } from "../../loopParallel";
import { isLoopSubtaskProcessLost, observeLoopSubtaskProcess, recordLoopSubtaskProcessResult } from "../../loopSubtaskProcessActivity";
import type { RunProcess } from "../../cli/commandRunner";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { createLoopOrphanNoticeReceiver } from "../../extensionHost/loopOrphanNoticeReceiver";
import { getActiveLoopSubtaskIds as readActiveLoopSubtaskIds } from "../../extensionHost/loopTaskStateMachine";
import { normalizeLoopTaskRecord } from "../../loopTaskStore";
import type { ChatMessage } from "../../webview/types";
import type { PromptRunInput } from "../../promptRunTypes";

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

test("全部 Loop/Loop+ 巡检共用五分钟周期，释放后均停止", (t) => {
  const clock = mockWatchdogClock(t);
  const counts = { main: 0, classic: 0, plus: 0 };
  const stop = startLoopWaitWatchdog([
    () => { counts.main++; },
    () => { counts.classic++; },
    () => { counts.plus++; },
  ], failOnWatchdogError);
  assert.deepEqual(counts, { main: 0, classic: 0, plus: 0 });
  clock.tick(299_999);
  assert.deepEqual(counts, { main: 0, classic: 0, plus: 0 });
  clock.tick(1);
  assert.deepEqual(counts, { main: 1, classic: 1, plus: 1 });
  for (let minute = 0; minute < 4; minute++) clock.tick(300_000);
  assert.deepEqual(counts, { main: 5, classic: 5, plus: 5 });
  stop();
  clock.tick(300_000);
  assert.deepEqual(counts, { main: 5, classic: 5, plus: 5 });
});

test("长时间漏拍后只补一次全量巡检，并恢复五分钟周期", (t) => {
  const clock = mockWatchdogClock(t);
  const counts = { main: 0, wait: 0 };
  const stop = startLoopWaitWatchdog([
    () => { counts.main++; },
    () => { counts.wait++; },
  ], failOnWatchdogError);
  t.after(stop);
  clock.tick(300_000);
  assert.deepEqual(counts, { main: 1, wait: 1 });
  clock.tick(1_020_500, 300_000);
  assert.deepEqual(counts, { main: 2, wait: 2 });
  for (let minute = 0; minute < 4; minute++) {
    clock.tick(300_000);
    assert.deepEqual(counts, { main: 3 + minute, wait: 3 + minute });
  }
  clock.tick(299_999);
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
  for (let minute = 0; minute < 5; minute++) clock.tick(300_000);
  assert.equal(errors.length, 6);
  assert.ok(errors.includes(mainError));
  assert.ok(errors.includes(classicError));
  assert.equal(reviews, 5);
  assert.equal(plus, 5);
  clock.tick(300_000);
  assert.equal(main, 6);
  assert.equal(errors.length, 7);
  assert.equal(plus, 6);
});

test("宿主只注册一个五分钟 interval 并调用 unref", (t) => {
  const interval = t.mock.method(globalThis, "setInterval");
  const stop = startLoopWaitWatchdog([assert.fail], failOnWatchdogError);
  try {
    assert.equal(interval.mock.callCount(), 1);
    const [call] = interval.mock.calls;
    assert.equal(call.arguments[1], 300_000);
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
  for (let minute = 0; minute < 5; minute++) clock.tick(300_000);
  clock.tick(300_000);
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
  now += 299_999;
  assert.equal(isLoopSubtaskProcessLost(process), false);
  now += 1;
  assert.equal(isLoopSubtaskProcessLost(process), true);
  recordLoopSubtaskProcessResult(process);
  assert.equal(isLoopSubtaskProcessLost(process), false);
});

function classicHarness(t: TestContext, readRun?: () => TaskRunRecord | null, includeExecutionPlan = false, overrides: Partial<Parameters<typeof createLoopOrchestrationHost>[0]> = {}) {
  const tempRoot = path.join(os.homedir(), "work/tmp/20261213");
  fs.mkdirSync(tempRoot, { recursive: true });
  const rootDir = fs.mkdtempSync(path.join(tempRoot, "loop-wait-classic-"));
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
  const calls: Array<{ input: PromptRunInput; start: () => void; finish: () => void; fail: () => void; isAborted: () => boolean }> = [];
  let taskReadUnavailable = false;
  const messages: string[] = [];
  const wakes: string[] = [];
  const statuses: Array<{ tabId?: string; status?: string }> = [];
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
    readLoopTaskRecord: (_taskId, options) => {
      if (taskReadUnavailable) {
        options?.onUnavailable?.("store-read-rejected");
        return null;
      }
      return task;
    },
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
    sendPanelMessage: (message) => { if (message.type === "runStatus") statuses.push(message); },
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
      calls.push({ input, start: () => options?.onStarted?.(), finish: resolve, fail: () => reject(new Error("迟到失败")), isAborted: options?.isAborted ?? (() => false) });
    }),
    getLoopRoundRunStatus: () => "stopped",
    getLatestLoopRoundRunRecord: readRun,
    appendLoopRound: () => { roundReports++; },
    buildLoopRoundSummary: () => "异常结果",
    getLastLoopAssistantContent: () => null,
    mapLoopRunStatusToSubagentStatus: () => "interrupted",
    finalizeLoopSubtaskRun: async (result) => {
      finalized++;
      const activeSubtaskIds = (task.activeSubtaskIds ?? []).filter(id => result.runStatus !== "end" || id !== result.subtaskId);
      if (result.runStatus !== "end") {
        task = { ...task, subTasks: task.subTasks.map((item) => item.id === result.subtaskId
          ? { ...item, status: "blocked", executionFailure: result.failureDetail, classicAttemptId: result.attemptId } : item) };
      } else {
        task = { ...task, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
          subTasks: task.subTasks.map(item => item.id === result.subtaskId
            ? { ...item, status: "completed", classicAttemptId: result.attemptId } : item) };
      }
      return "committed";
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
    setTaskReadUnavailable: (unavailable: boolean) => { taskReadUnavailable = unavailable; },
    setManualActive: (value: boolean) => { manualActive = value; },
    setPersistedPatrol: (value: boolean) => { includePersistedPatrol = value; },
    counts: () => ({ finalized, roundReports }),
  };
}

test("经典子任务交接只由仍绑定当前父任务轮次和成员版本的等待批次接手", async t => {
  const env = classicHarness(t);
  const task = env.task();
  const observer = env.host.observeClassicLoop(task.id);
  t.after(observer.dispose);
  env.setTask({ activeSubtaskId: null, activeSubtaskIds: [], subTasks: task.subTasks.map(item => item.id === "A"
    ? { ...item, status: "completed", classicAttemptId: "attempt-current", updatedAt: 20 }
    : item) });

  assert.equal(env.host.notifyClassicSubtaskSettled(task.id, "A", "end", "attempt-current"), false);
  assert.equal(env.wakes.length, 0);
  assert.equal(observer.revision(), 0);
  assert.equal(env.host.notifyClassicSubtaskSettled(task.id, "A", "end", undefined, false, { round: 1, updatedAt: 20 }), false);
  assert.equal(env.wakes.length, 0);
  assert.equal(observer.revision(), 0);
});

test("匹配的经典等待批次接收现代成员回执且重复回报不重复唤醒", async t => {
  const env = classicHarness(t);
  env.active.add("main");
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const pending = env.run();
  await flush();
  assert.equal(env.calls.length, 1);
  env.calls[0].start();
  const running = env.task();
  const member = running.subTasks.find(item => item.id === "A")!;
  assert.ok(member.classicAttemptId);
  env.setTask({ currentRound: 2, activeSubtaskId: null, activeSubtaskIds: [], subTasks: running.subTasks.map(item => item.id === "A"
    ? { ...item, status: "completed", updatedAt: (item.updatedAt ?? 0) + 1 }
    : item) });

  assert.equal(env.host.notifyClassicSubtaskSettled(running.id, "A", "end", "wrong-attempt"), false);
  assert.equal(env.wakes.length, 0);
  assert.equal(observer.revision(), 0);
  assert.equal(env.host.notifyClassicSubtaskSettled(running.id, "A", "end", member.classicAttemptId), true);
  assert.equal(env.host.notifyClassicSubtaskSettled(running.id, "A", "end", member.classicAttemptId), true);
  assert.equal(env.wakes.length, 1);
  assert.equal(observer.revision(), 1);

  env.calls[0].finish();
  await pending;
});

test("旧成员凭轮次和提交版本只交回对应的经典等待批次", async t => {
  let env!: ReturnType<typeof classicHarness>;
  const handoffs: boolean[] = [];
  env = classicHarness(t, undefined, false, {
    getLoopRoundRunStatus: () => "end",
    runPrompt: async () => undefined,
    updateLoopTaskRecord: (_taskId, patch) => {
      const launching = patch.subTasks?.find(item => item.id === "A" && item.classicAttemptPhase === "launching");
      if (launching) {
        const current = env.task();
        env.setTask({ currentRound: 2, activeSubtaskId: null, activeSubtaskIds: [], subTasks: current.subTasks.map(item => item.id === "A"
          ? { ...item, status: "completed", classicAttemptId: undefined, classicAttemptPhase: undefined, updatedAt: 20 }
          : item), updatedAt: 20 });
        handoffs.push(env.host.notifyClassicSubtaskSettled(current.id, "A", "end", undefined, false, { round: 2, updatedAt: 20 }));
        handoffs.push(env.host.notifyClassicSubtaskSettled(current.id, "A", "end", undefined, false, { round: 1, updatedAt: 19 }));
        handoffs.push(env.host.notifyClassicSubtaskSettled(current.id, "A", "end", undefined, false, { round: 1, updatedAt: 20 }));
        return env.task();
      }
      env.setTask({ ...patch, updatedAt: env.task().updatedAt + 1 });
      return env.task();
    },
  });
  env.setTask({ subTasks: env.task().subTasks.map(item => item.id === "A" ? { ...item, updatedAt: 10 } : item) });
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const pending = env.run();
  const results = await pending;

  assert.deepEqual(handoffs, [false, false, true]);
  assert.equal(observer.revision(), 1);
  assert.equal(results[0]?.status, "end");
});

test("父轮次推进后受控取消只交回原 attempt 的等待批次一次", async t => {
  const env = classicHarness(t, undefined, true, { finalizeLoopSubtaskRun: async () => "unconfirmed" });
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const batch = env.run([env.task().subTasks[0]]);
  await flush();
  assert.equal(env.calls.length, 1);
  env.calls[0].start();
  const original = env.task().subTasks.find(item => item.id === "A")!;
  assert.ok(original.classicAttemptId);
  env.setTask({ currentRound: 2 });

  const canceling = env.host.cancelClassicSubtask(env.task().id, "A", {
    control: { id: "A", action: "close", reason: "不再需要" },
    expected: original,
    isCurrent: () => true,
  });
  await flush();
  env.calls[0].finish();

  assert.equal(await canceling, true);
  assert.equal(env.task().subTasks.find(item => item.id === "A")?.status, "skipped");
  assert.equal(env.wakes.length, 1);
  assert.equal(observer.revision(), 1);
  assert.deepEqual((await batch).map(item => item.status), ["stopped"]);
});

test("换代成员的受控取消不由仍等待兄弟的旧批次消费", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const env = classicHarness(t, undefined, true, { getLoopRoundRunStatus: () => "end" });
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const batch = env.run(env.task().subTasks);
  await flush();
  assert.equal(env.calls.length, 1);
  env.calls[0].start();
  env.calls[0].finish();
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(env.calls.length, 2);
  env.calls[1].start();
  const wakesBeforeReplacementCancel = env.wakes.length;
  const revisionBeforeReplacementCancel = observer.revision();
  const original = env.task().subTasks.find(item => item.id === "A")!;
  env.setTask({ activeSubtaskId: "A", activeSubtaskIds: ["A", "B"], subTasks: env.task().subTasks.map(item => item.id === "A"
    ? { ...item, classicAttemptId: "replacement-attempt", updatedAt: (item.updatedAt ?? 0) + 1 }
    : item) });
  const replacement = env.task().subTasks.find(item => item.id === "A")!;
  assert.ok(original.classicAttemptId);
  env.setTask({ activeSubtaskId: "A", activeSubtaskIds: ["A", "B"], subTasks: env.task().subTasks.map(item => item.id === "A"
    ? { ...item, status: "running" }
    : item) });
  const replacementCancellation = env.host.cancelClassicSubtask(env.task().id, "A", {
    control: { id: "A", action: "close", reason: "取消新 attempt" },
    expected: replacement,
    isCurrent: () => true,
  });
  assert.equal(await replacementCancellation, true);
  assert.equal(env.task().subTasks.find(item => item.id === "A")?.status, "skipped");
  const committedUpdatedAt = env.task().subTasks.find(item => item.id === "A")?.updatedAt ?? -1;
  assert.equal(env.host.notifyClassicSubtaskSettled(env.task().id, "A", "stopped", undefined, true, undefined, {
    round: 1, attemptId: original.classicAttemptId, originalUpdatedAt: original.updatedAt,
    committedUpdatedAt,
  }), false, "旧 attempt 身份不能认领新成员的取消提交版本");
  assert.equal((env.task().activeSubtaskIds ?? []).includes("B"), true);
  assert.equal(env.wakes.length, wakesBeforeReplacementCancel);
  assert.equal(observer.revision(), revisionBeforeReplacementCancel);
  env.calls[1].finish();
  const results = await batch;
  assert.deepEqual(results.map(item => item.status), ["end", "end"]);
  assert.ok(original.classicAttemptId);
});


test("经典 Loop 重试耗尽后将最后一次 CLI 错误交给主任务", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  let latestRun: TaskRunRecord | null = null;
  const env = classicHarness(t, () => latestRun);
  const pending = env.run();
  for (let index = 0; index <= LOOP_SUBTASK_RETRY_MAX_RETRIES; index++) {
    await flush();
    const call = env.calls[index];
    assert.ok(call);
    call.start();
    latestRun = {
      id: `run-${index}`, cli: "codex", prompt: call.input.displayPrompt, sessionId: null,
      startedAt: index, endedAt: index + 1, durationMs: 1, status: "error",
      failureDetail: index === LOOP_SUBTASK_RETRY_MAX_RETRIES ? "EACCES: CLI 无法读取配置" : "旧的瞬时错误",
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
  assert.equal(env.messages.some(message => message.includes("定时检查")), false);
});

test("经典 Loop 自动重试使用新 attempt 并以成功调用的身份收尾", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const completed: Array<string | undefined> = [];
  let status: "error" | "end" = "error";
  const env = classicHarness(t, undefined, false, {
    getLoopRoundRunStatus: () => status,
    finalizeLoopSubtaskRun: async (result) => { completed.push(result.attemptId); return "committed"; },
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

test("旧执行的未确认或已换代结果不结算同 ID 的新 blocked attempt", async t => {
  for (const report of ["unconfirmed", "replaced"] as const) {
    let currentTask: LoopTaskRecord | null = null;
    let wakeCount = 0;
    const env = classicHarness(t, undefined, false, {
      isTabRunActive: undefined,
      readLoopTaskRecord: () => currentTask,
      updateLoopTaskRecord: (_id, patch) => {
        assert.ok(currentTask);
        currentTask = { ...currentTask, ...patch, updatedAt: currentTask.updatedAt + 1 };
        return currentTask;
      },
      getLoopRoundRunStatus: () => "end",
      onClassicTaskWake: () => { wakeCount += 1; },
      finalizeLoopSubtaskRun: async options => {
        assert.ok(options.attemptId);
        assert.ok(currentTask);
        currentTask = { ...currentTask, updatedAt: currentTask.updatedAt + 1,
          subTasks: currentTask.subTasks.map(item => item.id === options.subtaskId
            ? { ...item, status: "blocked", classicAttemptId: "replacement-attempt", classicAttemptPhase: undefined } : item) };
        return report;
      },
    });
    currentTask = env.task();
    const pending = env.run([currentTask.subTasks[0]]);
    await flush();
    const call = env.calls[0];
    assert.ok(call);
    call.start();
    call.finish();
    const results = await pending;
    assert.equal(results[0]?.status, "stopped");
    assert.equal(results[0]?.completionReport?.result, report);
    assert.equal(results[0]?.interruptionReported, undefined);
    assert.equal(currentTask.subTasks[0]?.classicAttemptId, "replacement-attempt");
    assert.equal(currentTask.subTasks[0]?.status, "blocked");
    assert.equal(wakeCount, 0);
  }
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

test("经典 Loop 在 runner 注册前失败仍以 launching attempt 提交失败诊断", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  let invocations = 0;
  let observedFailure: { status: string; phase?: string; attemptId?: string } | undefined;
  const env = classicHarness(t, undefined, false, {
    runPrompt: async () => { invocations++; throw new Error("runner admission failed"); },
    getLoopRoundRunStatus: () => "error",
    finalizeLoopSubtaskRun: async result => {
      const current = env.task().subTasks.find(item => item.id === result.subtaskId);
      observedFailure = { status: current?.status ?? "missing", phase: current?.classicAttemptPhase,
        attemptId: current?.classicAttemptId };
      assert.equal(result.runStatus, "error");
      assert.match(result.failureDetail ?? "", /runner admission failed/u);
      env.setTask({ subTasks: env.task().subTasks.map(item => item.id === result.subtaskId
        ? { ...item, status: "blocked", executionFailure: result.failureDetail, classicAttemptPhase: undefined } : item) });
      return "committed";
    },
  });

  const pending = env.run([env.task().subTasks[0]]);
  for (let retry = 0; retry <= LOOP_SUBTASK_RETRY_MAX_RETRIES; retry++) {
    await flush();
    assert.equal(invocations, retry + 1);
    if (retry < LOOP_SUBTASK_RETRY_MAX_RETRIES) t.mock.timers.tick(LOOP_SUBTASK_RETRY_DELAY_MS);
  }
  const results = await pending;

  assert.equal(observedFailure?.status, "pending");
  assert.equal(observedFailure?.phase, "launching");
  assert.ok(observedFailure?.attemptId);
  assert.equal(results[0]?.status, "error");
  assert.match(env.task().subTasks[0]?.executionFailure ?? "", /runner admission failed/u);
});

test("经典 Loop 已主动停止的批次等待其它活动子任务，随后保留续跑入口", async (t) => {
  const env = classicHarness(t, undefined, false, {
    finalizeLoopSubtaskRun: async () => "unconfirmed",
  });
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
  assert.equal(env.counts().finalized, 0);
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
});

test("经典 Loop 手动续跑成功后立即唤醒原批次，不等待下一次巡检", async (t) => {
  const env = classicHarness(t, undefined, false, { getLoopRoundRunStatus: () => "end" });
  const pending = env.run();
  await flush();
  env.calls[0].start();
  env.calls[0].finish();
  await flush();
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

test("经典 Loop 五分钟巡检保留冲突等待项及依赖，并在前置完成后自动启动", async (t) => {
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
  now += 300_000;
  t.mock.timers.tick(300_000);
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

test("经典 Loop 手动完成一个成员即唤醒；批次只按确认的执行身份交回", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const env = classicHarness(t, undefined, true, { getLoopRoundRunStatus: () => "end" });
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
  assert.equal(observer.revision(), revision + 1, "成功的当前 attempt 交回原批次");
  // 同一逻辑 ID 已经获得新的工作，旧批次只消费本次执行的结果。
  env.setTask({ activeSubtaskId: "B", activeSubtaskIds: ["B", "A"],
    subTasks: env.task().subTasks.map(item => item.id === "A" ? { ...item, status: "running" } : item) });
  env.calls[1].finish();
  await flush();
  const results = await batch;
  assert.deepEqual(results.map(item => [item.subtask.id, item.status, Boolean(item.skipped)]),
    [["A", "end", false], ["B", "end", false]]);
  assert.deepEqual(env.task().activeSubtaskIds, ["A"]);
});

test("旧 waiting batch 巡检不释放同 ID 的新 blocked attempt", async t => {
  const env = classicHarness(t, undefined, false, {
    getLoopRoundRunStatus: () => "end",
    finalizeLoopSubtaskRun: async result => {
      env.setTask({ activeSubtaskId: result.subtaskId, activeSubtaskIds: [result.subtaskId],
        subTasks: env.task().subTasks.map(item => item.id === result.subtaskId
          ? { ...item, status: "blocked", classicAttemptId: "replacement-attempt", classicAttemptPhase: undefined,
            executionFailure: "新 attempt 失败" } : item) });
      return "replaced";
    },
  });
  const oldBatch = env.run([env.task().subTasks[0]]);
  await flush();
  env.calls[0].start();
  env.calls[0].finish();
  const original = await Promise.race([oldBatch, new Promise<"pending">(resolve => setTimeout(() => resolve("pending"), 10))]);
  assert.equal(original, "pending", "旧批次保持等待，直至巡检确认归属");
  const before = env.task();

  env.host.checkWaitingTasks();

  assert.equal(env.task().subTasks[0]?.status, "blocked");
  assert.equal(env.task().subTasks[0]?.classicAttemptId, "replacement-attempt");
  assert.deepEqual(env.task().activeSubtaskIds, ["A"]);
  assert.equal(env.task().status, "running");
  assert.deepEqual(env.wakes, []);
  assert.equal(env.task().subTasks[0]?.executionFailure, before.subTasks[0]?.executionFailure);
});

test("旧批次结束时不借用同 ID 后来 completed attempt 的状态", async t => {
  const env = classicHarness(t, undefined, false, {
    getLoopRoundRunStatus: () => "end",
    finalizeLoopSubtaskRun: async result => {
      env.setTask({ subTasks: env.task().subTasks.map(item => item.id === result.subtaskId
        ? { ...item, status: "blocked", classicAttemptId: "replacement-attempt" } : item) });
      return "replaced";
    },
  });
  const oldBatch = env.run([env.task().subTasks[0]]);
  await flush();
  env.calls[0].start();
  env.calls[0].finish();
  await flush();
  env.setTask({ status: "stopped", subTasks: env.task().subTasks.map(item => ({
    ...item, status: "completed", classicAttemptId: "later-completed-attempt",
  })) });

  env.host.checkWaitingTasks();

  const results = await oldBatch;
  assert.equal(results[0]?.status, "stopped");
});

// Disk snapshots and the production receiver exercise the commit/delivery gap;
// no user task store or external CLI is used by this fixture.
function persistedClassic(t: TestContext, allowUnstartedSubtask = false) {
  const base = path.join(os.homedir(), "work/tmp/20261213");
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
  let completedTabId: string | null = null;
  let wakes = 0;
  let classicWakes = 0;
  const closedTabs: string[] = [];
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
  const createHarness = (hostOverrides: Partial<Parameters<typeof createLoopOrchestrationHost>[0]> = {}) => classicHarness(t, undefined, false, {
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
    resolveSubtaskTabId: () => completedTabId,
    closeControlledSubtaskTab: async (_taskId, _subtaskId, tabId) => { closedTabs.push(tabId); },
    getLatestLoopRoundRunRecord: (_task, _round, _role, _subtask, attempt) => {
      assert.equal(attempt, allowUnstartedSubtask ? undefined : "attempt-current");
      return receipt;
    },
    onClassicTaskWake: () => { classicWakes++; },
    markLoopSubtaskRunFinished: (_taskId, subtaskId, status, _content, _failure, identity) => {
      const current = read();
      const activeSubtaskIds = (current.activeSubtaskIds ?? []).filter(id => id !== subtaskId);
      save({ ...current, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
        subTasks: current.subTasks.map(item => item.id === subtaskId
          ? { ...item, status: status === "end" ? "completed" : "blocked",
            classicAttemptId: identity?.attemptId ?? item.classicAttemptId, classicAttemptPhase: undefined,
            updatedAt: Date.now() } : item),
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
    ...hostOverrides,
  });
  const createHost = (hostOverrides: Partial<Parameters<typeof createLoopOrchestrationHost>[0]> = {}) => createHarness(hostOverrides).host;
  const seed = classicHarness(t).task();
  save({ ...seed, taskStoreFile: file, activeSubtaskId: "A", activeSubtaskIds: ["A"],
    subTasks: [{ ...seed.subTasks[0], status: "running", classicAttemptId: "attempt-current",
      classicAttemptPhase: "running", lastStartedAt: 1_000 }] });
  return { read, save, createHost, inbox: () => JSON.parse(fs.readFileSync(inbox, "utf8")) as ChatMessage[],
    wakes: () => wakes,
    classicWakes: () => classicWakes,
    createHarness,
    controls: (patch: { authority?: boolean; cliActive?: boolean | null; tabAttempt?: string; parentBusy?: boolean;
      deliveryAvailable?: boolean; wakeAvailable?: boolean; writesAvailable?: boolean; conflict?: boolean; ackAvailable?: boolean;
      receipt?: TaskRunRecord; completedTabId?: string | null }) => {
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
      if ("completedTabId" in patch) completedTabId = patch.completedTabId ?? null;
    },
    closedTabs: () => closedTabs,
  };
}

function attachPersistedClassicReport(
  env: ReturnType<typeof persistedClassic>,
  body = "### 完成情况\n当前子任务工作已完成并记录结果。",
): void {
  const task = env.read();
  const reportFile = path.join(path.dirname(task.taskStoreFile), "subtask-report.md");
  fs.writeFileSync(reportFile, `# 子任务沟通文件\n## 执行报告\n\n${body}\n## 待主任务确认\n- 当前状态：无\n`);
  env.save({ ...task, subTasks: task.subTasks.map(item => ({ ...item, communicationFile: reportFile })) });
}

test("需求12 classic: 无当前报告的收尾 attempt 在五分钟边界恢复执行并唤醒主任务", async t => {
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
  now++;
  clock.tick(300_000);
  await flush();
  stop();
  const settled = env.read();
  assert.equal(settled.status, "running");
  assert.equal(settled.subTasks[0].status, "pending");
  assert.equal(settled.subTasks[0].classicAttemptId, undefined);
  assert.equal(settled.subTasks[0].summary, undefined);
  assert.equal(settled.rounds.length, 0, "没有伪造完成证据");
  assert.equal(settled.loopOrphanNotices?.length ?? 0, 0);
  assert.equal(env.inbox().length, 0);
  assert.equal(env.classicWakes(), 1, "无报告时唤醒主任务沿原 ID 续跑");
});

test("需求12 classic: 宿主重建消费成功回执并唤醒主任务", async t => {
  t.mock.method(Date, "now", () => 301_000);
  const env = persistedClassic(t);
  attachPersistedClassicReport(env);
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

test("需求12 classic: 收尾阶段的成功回执即使启动时间略早，也结算、关闭空闲标签并唤醒主任务", async t => {
  t.mock.method(Date, "now", () => 2_000);
  const env = persistedClassic(t);
  const task = env.read();
  attachPersistedClassicReport(env);
  env.save({ ...env.read(), subTasks: task.subTasks.map(item => ({ ...item, communicationFile: env.read().subTasks[0].communicationFile,
    classicAttemptPhase: "finishing" })) });
  env.controls({
    completedTabId: "completed-tab",
    receipt: {
      id: "completed-run", cli: "codex", prompt: "A", sessionId: "child-session",
      startedAt: 999, endedAt: 2_000, durationMs: 1_001, status: "end",
      loopTaskId: "classic-task", loopRound: 1, taskRole: "subtask", loopSubtaskId: "A",
      loopAttemptId: "attempt-current",
    },
  });

  env.createHost().checkWaitingTasks();
  await flush();

  assert.equal(env.read().subTasks[0].status, "completed");
  assert.deepEqual(env.read().activeSubtaskIds, []);
  assert.deepEqual(env.closedTabs(), ["completed-tab"]);
  assert.equal(env.classicWakes(), 1);
});

test("经典 Loop 收尾成员有当前沟通报告时按完成结算并唤醒主任务", async t => {
  t.mock.method(Date, "now", () => 2_000);
  const env = persistedClassic(t);
  const task = env.read();
  const reportFile = path.join(path.dirname(task.taskStoreFile), "subtask-report.md");
  fs.writeFileSync(reportFile, "# 子任务沟通文件\n## 执行报告\n\n### 完成情况\n当前执行已完成，结果已记录。\n## 待主任务确认\n- 当前状态：无\n");
  env.save({ ...task, subTasks: task.subTasks.map(item => ({ ...item,
    communicationFile: reportFile, classicAttemptPhase: "finishing" })) });

  env.createHost().checkWaitingTasks();
  await flush();

  assert.equal(env.read().subTasks[0].status, "completed");
  assert.deepEqual(env.read().activeSubtaskIds, []);
  assert.equal(env.read().loopOrphanNotices?.length ?? 0, 0);
  assert.equal(env.classicWakes(), 1);
});

test("经典 Loop 收尾成员没有当前报告时恢复待启动并唤醒主任务续跑", async t => {
  t.mock.method(Date, "now", () => 2_000);
  const env = persistedClassic(t);
  const task = env.read();
  const reportFile = path.join(path.dirname(task.taskStoreFile), "subtask-template.md");
  fs.writeFileSync(reportFile, "# 子任务沟通文件\n## 执行报告\n请在本节写清：完成情况、实际修改/操作、结果和遗留问题。\n## 待主任务确认\n- 当前状态：无\n");
  env.save({ ...task, subTasks: task.subTasks.map(item => ({ ...item,
    communicationFile: reportFile, classicAttemptPhase: "finishing" })) });
  env.controls({ receipt: {
    id: "finished-without-report", cli: "codex", prompt: "A", sessionId: "child-session",
    startedAt: 1_000, endedAt: 1_500, durationMs: 500, status: "end",
    loopTaskId: "classic-task", loopRound: 1, taskRole: "subtask", loopSubtaskId: "A",
    loopAttemptId: "attempt-current",
  } });

  env.createHost().checkWaitingTasks();
  await flush();

  assert.equal(env.read().subTasks[0].status, "pending");
  assert.equal(env.read().subTasks[0].classicAttemptId, undefined);
  assert.equal(env.read().subTasks[0].classicAttemptPhase, undefined);
  assert.equal(env.read().subTasks[0].executionFailure, undefined);
  assert.deepEqual(env.read().activeSubtaskIds, []);
  assert.equal(env.read().loopOrphanNotices?.length ?? 0, 0);
  assert.equal(env.classicWakes(), 1);
});

test("经典 Loop 没有结束回执或报告的收尾成员立即恢复待启动", async t => {
  t.mock.method(Date, "now", () => 1_000);
  const env = persistedClassic(t);
  const task = env.read();
  env.save({ ...task, subTasks: task.subTasks.map(item => ({ ...item, classicAttemptPhase: "finishing" })) });
  const host = env.createHost();
  host.checkWaitingTasks();
  await flush();

  assert.equal(env.read().subTasks[0].status, "pending");
  assert.equal(env.read().subTasks[0].classicAttemptId, undefined);
  assert.equal(env.read().subTasks[0].classicAttemptPhase, undefined);
  assert.deepEqual(env.read().activeSubtaskIds, []);
  assert.equal(env.read().loopOrphanNotices?.length ?? 0, 0);
  assert.equal(env.classicWakes(), 1);
});

test("经典 Loop 实时子任务完成即唤醒当前主循环，不等待巡检", async t => {
  const env = classicHarness(t, undefined, false, { getLoopRoundRunStatus: () => "end" });
  const observer = env.host.observeClassicLoop(env.task().id);
  t.after(observer.dispose);
  const subtask = env.task().subTasks[0];
  const pending = env.host.runLoopSubtaskWithRetry({
    input: { displayPrompt: env.task().rootPrompt, modelPrompt: env.task().rootPrompt, contextTags: [] },
    target: { tabId: "main", cli: "codex", sessionId: "parent" },
    task: env.task(), round: 1, subtask, switchVisible: false,
  });
  await flush();
  assert.equal(env.calls.length, 1);
  env.calls[0].start();
  env.calls[0].finish();

  assert.equal(await pending, "end");
  assert.equal(env.task().subTasks[0].status, "completed");
  assert.equal(observer.revision(), 1);
  assert.deepEqual(env.wakes, [env.task().id]);
});

test("经典 Loop 会从已完成但未消费的最新报告唤醒主任务", t => {
  const env = persistedClassic(t);
  const task = env.read();
  env.save({ ...task, activeSubtaskId: null, activeSubtaskIds: [], loopProgressReportAt: 1_000,
    subTasks: task.subTasks.map(item => ({ ...item, status: "completed", progressReportedAt: 1_001 })) });

  env.createHost().checkWaitingTasks();

  assert.equal(env.classicWakes(), 1);
});

test("成功回执巡检提交后若成员已换 attempt，不交回批次、不关页也不唤醒", async t => {
  t.mock.method(Date, "now", () => 2_000);
  const env = persistedClassic(t);
  const task = env.read();
  attachPersistedClassicReport(env);
  env.save({ ...env.read(), subTasks: task.subTasks.map(item => ({ ...item,
    communicationFile: env.read().subTasks[0].communicationFile, classicAttemptPhase: "finishing" })) });
  env.controls({
    completedTabId: "stale-completed-tab",
    receipt: {
      id: "completed-run", cli: "codex", prompt: "A", sessionId: null,
      startedAt: 999, endedAt: 2_000, durationMs: 1_001, status: "end",
      loopTaskId: "classic-task", loopRound: 1, taskRole: "subtask", loopSubtaskId: "A",
      loopAttemptId: "attempt-current",
    },
  });
  const host = env.createHost({
    markLoopSubtaskRunFinished: (_taskId, subtaskId) => {
      const current = env.read();
      env.save({ ...current, updatedAt: current.updatedAt + 1,
        activeSubtaskId: subtaskId, activeSubtaskIds: [subtaskId],
        subTasks: current.subTasks.map(item => item.id === subtaskId
          ? { ...item, status: "blocked", classicAttemptId: "replacement-attempt", classicAttemptPhase: undefined,
            executionFailure: "新 attempt 失败", updatedAt: current.updatedAt + 1 } : item) });
      return "committed";
    },
  });

  host.checkWaitingTasks();
  await flush();

  assert.equal(env.read().subTasks[0]?.status, "blocked");
  assert.equal(env.read().subTasks[0]?.classicAttemptId, "replacement-attempt");
  assert.deepEqual(env.read().activeSubtaskIds, ["A"]);
  assert.deepEqual(env.closedTabs(), []);
  assert.equal(env.classicWakes(), 0);
});

test("经典 Loop 等待巡检的单次任务读取失败不会取消仍在运行的子任务", async t => {
  t.mock.method(Date, "now", () => 1_000);
  const harness = classicHarness(t, undefined, false, { getLoopRoundRunStatus: () => "end" });
  const run = harness.run();
  await flush();
  assert.equal(harness.calls.length, 1);
  harness.setTaskReadUnavailable(true);

  harness.host.checkWaitingTasks();

  assert.equal(harness.calls[0].isAborted(), false);
  harness.setTaskReadUnavailable(false);
  harness.calls[0].finish();
  await run;
});

for (const gate of ["current-tab", "cli", "unknown-cli", "launching", "finishing", "launch-reservation", "receipt", "run-receipt",
  "stopped", "paused", "completed", "user-stop", "interrupted", "clarification", "foreign-owner", "parent-session", "workspace",
  "old-record", "write-unconfirmed", "version-conflict"] as const) {
  test(`需求12 classic: ${gate} 保留子任务与补充队列`, async t => {
    t.mock.method(Date, "now", () => 301_000);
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
    const resumeWithoutReport = gate === "finishing";
    assert.equal(env.read().subTasks[0].status, resumeWithoutReport ? "pending" : "running");
    assert.equal(env.read().loopOrphanNotices?.length ?? 0, 0);
    assert.equal(env.inbox().length, 0);
    assert.equal(env.classicWakes(), resumeWithoutReport ? 1 : 0);
    if (gate === "version-conflict") assert.equal(env.read().finalSummary, "concurrent write");
  });
}

test("经典 Loop 主任务忙碌时也接收无报告 attempt 的续跑唤醒", async t => {
  t.mock.method(Date, "now", () => 301_000);
  const env = persistedClassic(t);
  env.controls({ parentBusy: true, deliveryAvailable: true, wakeAvailable: true });
  env.createHost().checkWaitingTasks(); await flush();

  assert.equal(env.read().status, "running");
  assert.equal(env.read().subTasks[0].status, "pending");
  assert.equal(env.read().loopOrphanNotices?.length ?? 0, 0);
  assert.equal(env.inbox().length, 0);
  assert.equal(env.classicWakes(), 1);
});

test("需求12 classic: 脱离内存批次的未启动子任务恢复 pending 并可靠唤醒主任务", async t => {
  t.mock.method(Date, "now", () => 301_000);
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
