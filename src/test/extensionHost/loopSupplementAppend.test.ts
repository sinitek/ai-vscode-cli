import test = require("node:test");
import assert = require("node:assert/strict");
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { ConversationTabRecord } from "../../sessionTabs";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import { createLoopSupplementAppender, type LoopSupplementAppendRequest } from "../../extensionHost/loopSupplementAppend";
import { createLoopOrchestrationHost } from "../../extensionHost/loopOrchestration";
import type { PromptRunInput } from "../../promptRunTypes";
import { installVscodeMock } from "../vscodeMock";
import { createLoopPlusRuntimeFixture, waitForLoopPlus } from "./fixtures/loopPlusRuntimeFixture";
import { createLoopPlusScheduler } from "../../loopPlusScheduler";

installVscodeMock();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(cli: InteractiveTabRun["cli"] = "codex") {
  let task = { id: "task", cli, workspaceKey: "workspace", sessionId: "session", status: "running", currentRound: 1,
    rootPrompt: "交付", schedulingMode: "classic", subTasks: [], rounds: [], supplementalRequirements: ["补充"],
    activeSubtaskIds: [], maxRounds: 20, communicationDir: "/comm", mainCommunicationFile: "/comm/main.md" } as unknown as LoopTaskRecord;
  const tab = { id: "main", cli, sessionId: "session", loopTaskId: task.id } as ConversationTabRecord;
  const received: Array<{ input: PromptRunInput; id: string }> = [];
  const receipt = deferred<void>();
  const run: InteractiveTabRun = { runId: "run-1", tabId: tab.id, cli, sessionId: tab.sessionId, prompt: "original",
    startedAt: 100, stop: () => assert.fail("append must never stop"), messageTarget: [], stopped: false,
    taskRole: "main", loopTaskId: task.id, loopRound: 1, appendPromptReady: true,
    appendPrompt: (input, id) => { received.push({ input, id }); return receipt.promise; } };
  const runs = new Map([[tab.id, run]]);
  let current = true;
  const request = (): LoopSupplementAppendRequest => ({ task, target: { tabId: tab.id, cli, sessionId: "session" },
    text: "补充", isCurrent: () => current });
  const append = createLoopSupplementAppender({ runs, getTab: () => tab, readTask: () => task,
    workspaceKey: () => "workspace", timeoutMs: 15 });
  return { run, tab, runs, received, receipt, append, request, task: () => task,
    update: (patch: Partial<LoopTaskRecord>) => (task = { ...task, ...patch }), invalidate: () => { current = false; } };
}

/** The adapter/host create every task and prompt; only the native runner is synthetic. */
function adapterFixture() {
  const runtime = createLoopPlusRuntimeFixture();
  const runs = new Map<string, InteractiveTabRun>();
  const calls: Array<{ input: PromptRunInput; run: InteractiveTabRun; finish: (content: string | null) => void }> = [];
  const received: Array<{ runId: string; text: string }> = [];
  let send: (run: InteractiveTabRun, input: PromptRunInput) => Promise<void> = async () => undefined;
  let running: Promise<boolean> | undefined;
  let taskId = "";
  const append = createLoopSupplementAppender({ runs, getTab: tabId => ({ id: tabId,
    cli: runtime.target.cli, sessionId: runtime.target.sessionId, loopTaskId: taskId,
    sessionIdByCli: {}, createdAt: 1 }), readTask: runtime.readTask, workspaceKey: () => "workspace", timeoutMs: 20 });
  const queueMain = () => runtime.queueMain(async (input, tabId) => {
    const end = deferred<string | null>();
    const run: InteractiveTabRun = { runId: `adapter-run-${calls.length + 1}`, tabId,
      cli: runtime.target.cli, sessionId: runtime.target.sessionId, startedAt: Date.now(),
      prompt: input.displayPrompt, messageTarget: [], stopped: false,
      taskRole: input.taskRole, loopTaskId: input.loopTaskId, loopRound: input.loopRound,
      loopSubtaskId: input.loopSubtaskId, loopAttemptId: input.loopAttemptId,
      // The test runner declares readiness; production registration is unchanged.
      appendPromptReady: true, stop: () => assert.fail("supplement must not stop the runner"),
      appendPrompt: async addition => { received.push({ runId: run.runId, text: addition.displayPrompt }); await send(run, addition); } };
    taskId = input.loopTaskId!;
    runs.set(tabId, run);
    calls.push({ input, run, finish: content => end.resolve(content) });
    try {
      const content = await end.promise;
      runtime.publish(input, tabId, { status: content === null ? "stopped" : "end", content, runId: run.runId });
    } finally {
      run.terminal = true;
      run.appendPromptReady = false;
      if (runs.get(tabId) === run) runs.delete(tabId);
    }
  });
  runtime.setCancelInvocation(tabId => {
    const run = runs.get(tabId);
    calls.find(call => call.run === run)?.finish(null);
    for (const attempt of runtime.parkedAttempts()) {
      if (attempt.tabId === tabId) runtime.releaseParkedIfPresent(attempt.subtaskId);
    }
  });
  const start = async () => {
    queueMain();
    running = runtime.adapter.runEventDriven({ displayPrompt: "实际初始任务", modelPrompt: "实际初始任务", contextTags: [] },
      { schedulingMode: "event_driven" }, runtime.target);
    await waitForLoopPlus(() => calls.length === 1, "adapter-created initial invocation");
    return taskId;
  };
  const supplement = async (text: string) => {
    assert.equal(runtime.adapter.host().submitSupplementalRequirement(taskId, text), "live");
    return runtime.adapter.host().appendSupplementToCurrentMain(taskId, text, append);
  };
  return { runtime, runs, calls, received, append, start, queueMain, supplement,
    queue: () => createLoopPlusScheduler({ snapshot: runtime.readTask(taskId)?.loopPlus }).snapshot().userMessageQueue,
    setSend: (next: typeof send) => { send = next; }, id: () => taskId,
    dispose: async () => {
      if (taskId) runtime.adapter.host().stopParent(taskId);
      for (const call of calls) call.finish(null);
      await running;
      runtime.dispose();
    } };
}

function adapterDispatch(): string {
  return JSON.stringify({ status: "dispatch", progressPercent: 0,
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 },
    subtasks: [{ id: "delivery", title: "交付", taskType: "backend", progressWeightPercent: 100,
      prompt: "实现明确的独立交付并记录完整结果和验证证据，保留父任务状态与调度快照。", writeFiles: ["src/delivery.ts"] }] });
}

test("adapter-created Loop+ initial currentRound zero appends once to the same active main turn", async () => {
  const env = adapterFixture();
  try {
    const id = await env.start();
    assert.equal(env.runtime.readTask(id)?.currentRound, 0, "use the actual new-task state");
    assert.equal(env.calls[0].input.loopRound, 1, "use the adapter's unmodified run input");
    const accepted = await env.supplement("初始工具期间补充");
    assert.deepEqual(env.received, [{ runId: env.calls[0].run.runId, text: "初始工具期间补充" }], "native call count must be one, not zero");
    assert.equal(accepted, true);
    assert.deepEqual(env.queue(), ["初始工具期间补充"]);
    assert.deepEqual(env.runtime.readTask(id)?.supplementalRequirements, ["初始工具期间补充"]);
    assert.equal(env.calls.length, 1);
    assert.deepEqual(env.runtime.cancelledTabs, []);
    env.calls[0].finish(adapterDispatch());
    await waitForLoopPlus(() => env.runtime.attemptCalls.length === 1, "original main continues and dispatches after native append");
    assert.equal(env.calls[0].run.terminal, true);
    assert.equal(env.runs.has(env.runtime.target.tabId), false, "finished registration is cleaned up");
    assert.deepEqual(env.queue(), [], "only the valid main decision consumes the frozen prefix");
    assert.equal(env.calls.length, 1, "no extra user turn after confirmed append");
    assert.deepEqual(env.runtime.cancelledTabs, []);
  } finally { await env.dispose(); }
});

test("adapter-created later main accepts its own run while rejecting wrong task and previous registration", async () => {
  const env = adapterFixture();
  try {
    const id = await env.start();
    const previous = env.calls[0].run;
    env.queueMain();
    assert.equal(env.runtime.adapter.host().submitUserMessage(id, "原队列消息"), true);
    env.calls[0].finish(adapterDispatch());
    await waitForLoopPlus(() => env.calls.length === 2, "next adapter main invocation");
    const current = env.calls[1].run;
    assert.equal(env.calls[1].input.loopRound, 1);
    assert.notEqual(previous.runId, current.runId);
    const count = env.received.length;
    assert.equal(await env.runtime.adapter.host().appendSupplementToCurrentMain("wrong-task", "错误目标", env.append), false);
    env.runs.set(current.tabId, previous);
    assert.equal(await env.supplement("不得发送至旧运行"), false);
    env.runs.set(current.tabId, current);
    assert.equal(env.received.length, count);
    assert.equal(await env.supplement("后续主判断补充"), true);
    assert.deepEqual(env.received, [{ runId: current.runId, text: "后续主判断补充" }]);
    assert.deepEqual(env.queue(), ["原队列消息", "不得发送至旧运行", "后续主判断补充"], "queue gap cannot be acknowledged");
    assert.deepEqual(env.runtime.cancelledTabs, []);
  } finally { await env.dispose(); }
});

test("adapter-created native recovery uses the logical slot and rejects a stale invocation callback", async () => {
  const env = adapterFixture();
  let recovery: ReturnType<typeof env.runtime.adapter.runMain> | undefined;
  try {
    const id = await env.start();
    env.calls[0].finish(adapterDispatch());
    await waitForLoopPlus(() => env.runtime.attemptCalls.length === 1, "initial main settled");
    const task = env.runtime.readTask(id)!;
    // A restored task's display round is independent of the logical invocation slot.
    env.runtime.saveTask({ ...task, currentRound: 4 });
    env.queueMain();
    let admitted = 0;
    recovery = env.runtime.adapter.runMain({ taskId: id, kind: "continue", prompt: "原生恢复", modelPrompt: "原生恢复",
      target: env.runtime.target, reviewEventId: null, interruptedNativeSessionId: "native-thread",
      canSendAutoResumedMain: () => { admitted++; return true; } });
    await waitForLoopPlus(() => env.calls.length === 2, "adapter-created native recovery invocation");
    const current = env.calls[1];
    assert.equal(current.input.loopRound, 1);
    assert.equal(env.runtime.readTask(id)?.currentRound, 4);
    assert.equal(current.input.loopPlusMainRuntime?.recovery?.canSend(), true);
    assert.equal(admitted, 1);
    let active = true;
    const request = { task: env.runtime.readTask(id)!, target: env.runtime.target, text: "恢复期间补充", isCurrent: () => active };
    assert.equal(await env.append(request), true);
    const late = deferred<void>();
    env.setSend(async () => late.promise);
    const pending = env.append({ ...request, text: "迟到回执" });
    active = false;
    late.resolve();
    assert.equal(await pending, false, "a receipt cannot revive a retired generation");
    const sent = env.received.length;
    assert.equal(await env.append(request), false);
    assert.equal(env.received.length, sent, "stale invocation is rejected before native send");
    current.finish("恢复主调用正常完成");
    assert.equal(await recovery.promise, "恢复主调用正常完成");
    assert.equal(current.run.terminal, true);
    assert.equal(await env.append({ ...request, isCurrent: () => true }), false);
  } finally {
    recovery?.abort();
    await env.dispose();
    await recovery?.promise;
  }
});

test("adapter-created replacement main cannot confirm or replay a previous main's late native receipt", async () => {
  const env = adapterFixture();
  const receipt = deferred<void>();
  try {
    const id = await env.start();
    env.setSend(async () => receipt.promise);
    const pending = env.supplement("上一调用未确认补充");
    env.queueMain();
    env.calls[0].finish(adapterDispatch());
    await waitForLoopPlus(() => env.calls.length === 2, "replacement main reads the durable queue");
    assert.notEqual(env.calls[0].run, env.calls[1].run);
    assert.equal(env.calls[0].input.loopRound, env.calls[1].input.loopRound, "logical slot is not a generation ID");
    receipt.resolve();
    assert.equal(await pending, false);
    assert.deepEqual(env.received, [{ runId: env.calls[0].run.runId, text: "上一调用未确认补充" }], "never retry native append on the replacement");
    assert.deepEqual(env.queue(), ["上一调用未确认补充"]);
    assert.deepEqual(env.runtime.readTask(id)?.supplementalRequirements, ["上一调用未确认补充"]);
    assert.match(env.calls[1].input.modelPrompt, /上一调用未确认补充/);
    assert.deepEqual(env.runtime.cancelledTabs, []);
  } finally { receipt.resolve(); await env.dispose(); }
});

for (const failure of ["rejected", "unsupported", "not-ready", "timeout"] as const) {
  test(`adapter-created initial main ${failure} automatically leaves one recoverable supplement`, async () => {
    const env = adapterFixture();
    const native = deferred<void>();
    try {
      const id = await env.start();
      if (failure === "rejected") env.setSend(async () => { throw new Error("explicit native rejection"); });
      if (failure === "unsupported") env.calls[0].run.appendPrompt = undefined;
      if (failure === "not-ready") env.calls[0].run.appendPromptReady = false;
      if (failure === "timeout") env.setSend(async () => native.promise);
      assert.equal(await env.supplement("原生失败补充"), false);
      assert.equal(env.received.length, failure === "unsupported" || failure === "not-ready" ? 0 : 1,
        "a supported native send must be attempted, not rejected by a round mismatch");
      env.queueMain();
      env.calls[0].finish(adapterDispatch());
      await waitForLoopPlus(() => env.calls.length === 2, "original queued fallback starts without user retry");
      assert.match(env.calls[1].input.modelPrompt, /原生失败补充/);
      assert.deepEqual(env.queue(), ["原生失败补充"]);
      assert.deepEqual(env.runtime.readTask(id)?.supplementalRequirements, ["原生失败补充"]);
      assert.deepEqual(env.runtime.cancelledTabs, []);
    } finally { native.resolve(); await env.dispose(); }
  });
}

test("a mismatched task returned by storage never reaches the native appender", async () => {
  const env = fixture();
  const request = env.request();
  env.update({ id: "wrong-task" });
  assert.equal(await env.append(request), false);
  assert.equal(env.received.length, 0);
});

for (const cli of ["codex", "claude", "opencode"] as const) {
  test(`shared ${cli} append contract delivers structured data to the same run only after native receipt`, async () => {
    const env = fixture(cli);
    const pending = env.append(env.request());
    assert.equal(env.received.length, 1);
    assert.equal(env.run.runId, "run-1");
    assert.equal(env.received[0].input.displayPrompt, "补充");
    assert.match(env.received[0].input.modelPrompt, /"taskId":"task"/);
    assert.match(env.received[0].input.modelPrompt, /冻结.*验收事件.*报告.*执行可见范围.*审批边界/);
    assert.equal(env.received[0].input.model, undefined);
    assert.equal(env.received[0].input.taskRole, undefined, "append does not change the existing role/configuration");
    env.receipt.resolve();
    assert.equal(await pending, true);
    assert.deepEqual(env.task().supplementalRequirements, ["补充"]);
    assert.deepEqual(env.run.messageTarget, [], "no duplicate conversation record");
  });
}

const exclusions: Array<[string, (env: ReturnType<typeof fixture>) => void]> = [
  ["unsupported", env => { env.run.appendPrompt = undefined; }],
  ["not ready", env => { env.run.appendPromptReady = false; }],
  ["independent question", env => { env.run.taskRole = undefined; }],
  ["subtask", env => { env.run.taskRole = "subtask"; env.run.loopSubtaskId = "child"; }],
  ["reviewer", env => { env.tab.loopReview = {} as never; }],
  ["other task", env => { env.run.loopTaskId = "other"; }],
  ["other CLI", env => { env.tab.cli = "claude"; }],
  ["approximate session", env => { env.run.sessionId = "session-near"; }],
  ["missing session", env => { env.tab.sessionId = null; }],
  ["other tab binding", env => { env.tab.loopTaskId = "other"; }],
  ["other pending task", env => { env.tab.pendingLoopMainTaskId = "other"; }],
  ["old round", env => { env.run.loopRound = 0; }],
  ["terminal run", env => { env.run.terminal = true; }],
  ["stopped run", env => { env.run.stopped = true; }],
  ["terminal task", env => { env.update({ status: "completed" }); }],
  ["administrator pause", env => { env.update({ loopPlusBlockerKind: "admin_required" }); }],
  ["workspace changed", env => { env.update({ workspaceKey: "other" }); }],
  ["decision replaced", env => { env.invalidate(); }],
];
for (const [reason, change] of exclusions) {
  test(`falls back without native send for ${reason}`, async () => {
    const env = fixture();
    change(env);
    assert.equal(await env.append(env.request()), false);
    assert.equal(env.received.length, 0);
    assert.deepEqual(env.task().supplementalRequirements, ["补充"]);
  });
}

test("a scheduling-mode change after capturing the invocation refuses native send", async () => {
  const env = fixture();
  const original = env.request();
  env.update({ schedulingMode: "event_driven" });
  assert.equal(await env.append(original), false);
  assert.equal(env.received.length, 0);
});

for (const currentRound of [0, 1, 4]) {
  test(`Loop+ logical main slot accepts persisted display round ${currentRound} without relaxing run identity`, async () => {
    const env = fixture();
    env.update({ schedulingMode: "event_driven", currentRound });
    const result = env.append(env.request());
    env.receipt.resolve();
    assert.equal(await result, true);
    assert.equal(env.received.length, 1);
    env.run.loopRound = 0;
    assert.equal(await env.append(env.request()), false);
    assert.equal(env.received.length, 1);
  });
}

for (const mode of ["classic", "event_driven"] as const) {
  test(`${mode} receipt obeys its round contract without ignoring scheduling-mode changes`, async () => {
    const env = fixture();
    env.update({ schedulingMode: mode, currentRound: mode === "classic" ? 1 : 0 });
    const pending = env.append(env.request());
    env.update({ currentRound: 4 });
    env.receipt.resolve();
    assert.equal(await pending, mode === "event_driven", "classic round advances invalidate receipts; Loop+ progress rounds do not identify turns");
    const receipt = deferred<void>();
    env.run.loopRound = mode === "classic" ? 4 : 1;
    env.run.appendPrompt = async () => receipt.promise;
    const changedMode = env.append(env.request());
    env.update({ schedulingMode: mode === "classic" ? "event_driven" : "classic" });
    receipt.resolve();
    assert.equal(await changedMode, false);
  });
}

test("timeout keeps one native request in flight; late receipt never confirms or retries", async () => {
  const env = fixture();
  const pending = env.append(env.request());
  assert.equal(await env.append(env.request()), false);
  assert.equal(await pending, false);
  assert.equal(await env.append(env.request()), false);
  assert.equal(env.received.length, 1);
  env.receipt.resolve();
  await Promise.resolve();
  assert.deepEqual(env.task().supplementalRequirements, ["补充"]);
});

for (const change of ["run", "attempt", "session", "terminal", "decision"] as const) {
  test(`a native receipt after ${change} changes preserves fallback`, async () => {
    const env = fixture();
    const pending = env.append(env.request());
    if (change === "run") env.runs.set("main", { ...env.run, runId: "replacement" });
    if (change === "attempt") env.run.loopAttemptId = "replacement";
    if (change === "session") env.tab.sessionId = "other";
    if (change === "terminal") env.run.terminal = true;
    if (change === "decision") env.invalidate();
    env.receipt.resolve();
    assert.equal(await pending, false);
    assert.equal(env.received.length, 1);
  });
}

test("native rejection and synchronous failure retain requirements without extra writes", async () => {
  const env = fixture();
  const pending = env.append(env.request());
  env.receipt.reject(new Error("disconnected"));
  assert.equal(await pending, false);
  env.run.appendPrompt = () => { throw new Error("unavailable"); };
  assert.equal(await env.append(env.request()), false);
  assert.deepEqual(env.task().supplementalRequirements, ["补充"]);
});

test("empty supplement never calls the native port", async () => {
  const env = fixture();
  assert.equal(await env.append({ ...env.request(), text: "  " }), false);
  assert.equal(env.received.length, 0);
});

test("ordinary main Tabs use the canonical active task context when no task ID is stored on the Tab", async () => {
  const env = fixture();
  delete env.tab.loopTaskId;
  const append = createLoopSupplementAppender({ runs: env.runs, getTab: () => env.tab,
    getMainTaskId: () => env.run.taskRole === "main" ? env.run.loopTaskId : null,
    readTask: env.task, workspaceKey: () => "workspace" });
  const result = append(env.request());
  env.receipt.resolve();
  assert.equal(await result, true);
  assert.equal(env.received.length, 1);
});

test("classic main receives supplement in the existing invocation and retains pending-requirements fence", async () => {
  const env = fixture();
  env.update({ supplementalRequirements: [] });
  const finished = deferred<void>();
  const started = deferred<void>();
  let starts = 0;
  let removed = 0;
  const host = createLoopOrchestrationHost({
    errorToMessage: String, logError: () => undefined,
    getLoopCommunicationPaths: () => ({ dir: "/comm", mainFile: "/comm/main.md", subtasksDir: "/comm/subtasks" }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: (task: LoopTaskRecord) => task.supplementalRequirements ?? [],
    buildLoopMainSubChatTranscriptFile: () => "/comm/chat.md", isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: env.task, updateLoopTaskRecord: (_id: string, patch: Partial<LoopTaskRecord>) => env.update(patch),
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined, resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async () => { starts++; started.resolve(); await finished.promise; },
    resolveLoopTaskSessionId: () => null, getLoopRoundRunStatus: () => "end", appendLoopRound: () => undefined,
    buildLoopRoundSummary: () => "完成", removeLoopMainDecisionMessage: () => { removed++; },
    getLastLoopAssistantContent: () => assert.fail("stale decision must not be read"),
    applyLoopMainDecision: () => assert.fail("stale completion must not be applied"),
  } as never);
  const task = env.task();
  const decision = host.runClassicLoopMainDecision({ task, round: 1, target: env.request().target,
    input: { displayPrompt: "原始", modelPrompt: "原始", contextTags: [] } });
  await started.promise;
  env.update({ supplementalRequirements: ["补充"] });
  const delivery = host.appendSupplementToCurrentMain(task.id, "补充", env.append);
  env.receipt.resolve();
  assert.equal(await delivery, true);
  assert.equal(starts, 1);
  assert.equal(env.received.length, 1);
  finished.resolve();
  assert.equal((await decision).status, "pending-requirements");
  assert.equal(removed, 1);
  assert.deepEqual(env.task().supplementalRequirements, ["补充"]);
  assert.equal(await host.appendSupplementToCurrentMain(task.id, "补充", env.append), false);
});
