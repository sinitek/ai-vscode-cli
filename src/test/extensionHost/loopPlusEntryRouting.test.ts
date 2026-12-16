import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import vm = require("node:vm");
import { hasRetiredDepartmentIdentity } from "../../retiredDepartmentIdentity";
import * as ts from "typescript";
import { installVscodeMock } from "../vscodeMock";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import { askLoopMainModelSession } from "../../loopMainQuestion";
import { runningSubtaskTabsPrompt } from "../../loopSubtaskActivity";
import { PromptRunHandoff } from "../../extensionHost/promptRunHandoff";
import { createLoopMainSessionActivityTracker } from "../../extensionHost/loopMainSessionIdle";
import { resolveCompletedLoopSubtaskTabBinding, usesCompletedLoopSubtaskTabCleanup } from "../../extensionHost/loopSubtaskTabs";

installVscodeMock();

const { resolveLoopPlusEntry } = require("../../extensionHost/loopPlusOrchestration") as typeof import("../../extensionHost/loopPlusOrchestration");
const { schedulingModeForInteractiveMode } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
const {
  resolveLoopPlusAttemptOutcome,
  shouldCloseLoopPlusParentGateBeforeAbort,
} = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");

function readSource(...relativePath: string[]): string {
  return fs.readFileSync(path.join(process.cwd(), ...relativePath), "utf8");
}

function functionBody(source: string, name: string): string {
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = file.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration?.body, `${name} should have a function body`);
  return declaration.body.getText(file);
}

function importedNames(source: string, modulePath: string): Set<string> {
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== modulePath) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) names.add(element.name.text);
  }
  return names;
}

function realCompletedLoopSubtaskTabBinding(source: string) {
  if (!importedNames(source, "./extensionHost/loopSubtaskTabs").has("resolveCompletedLoopSubtaskTabBinding")) {
    throw new Error("产品故障: extension.ts 未从 ./extensionHost/loopSubtaskTabs 导入 resolveCompletedLoopSubtaskTabBinding");
  }
  if (typeof resolveCompletedLoopSubtaskTabBinding !== "function") {
    throw new Error("产品故障: loopSubtaskTabs 未导出可用的 resolveCompletedLoopSubtaskTabBinding");
  }
  return resolveCompletedLoopSubtaskTabBinding;
}

function withRealCompletedLoopSubtaskTabBinding<T extends object>(source: string, sandbox: T): T & {
  resolveCompletedLoopSubtaskTabBinding: typeof resolveCompletedLoopSubtaskTabBinding;
} {
  const provided = (sandbox as { resolveCompletedLoopSubtaskTabBinding?: unknown }).resolveCompletedLoopSubtaskTabBinding;
  const real = realCompletedLoopSubtaskTabBinding(source);
  if (provided !== undefined && provided !== real) {
    throw new Error("夹具故障: resolveCompletedLoopSubtaskTabBinding 不能用恒定返回值替换真实依赖");
  }
  return { ...sandbox, resolveCompletedLoopSubtaskTabBinding: real };
}

test("production main watchdog checks the open original tab and its native thread", () => {
  const source = readSource("src", "extension.ts");
  const activation = functionBody(source, "activate");
  assert.match(activation, /startLoopWaitWatchdog\(\[[\s\S]*loopPlusRuntimeAdapter\?\.host\(\)\.checkWaitingTasks\(\)[\s\S]*checkInterruptedMainTasks\(\)[\s\S]*checkWaitingMainTasks\(\)[\s\S]*\],/);
  const sandbox = {
    isExtensionDeactivating: false,
    activeWorkspaceKey: "workspace",
    tab: { id: "tab-main", cli: "codex", sessionId: "local-session" } as object | null,
    role: "main",
    loopTaskId: "task",
    runningMainTaskId: null as string | null,
    thread: "thread-1",
    getConversationTabById: (tabId: string) => tabId === "tab-main" ? sandbox.tab : null,
    getConversationTabSessionIdForCli: (tab: { sessionId: string }) => tab.sessionId,
    loopPlusRuntimeAdapter: { host: () => ({
      findRunningOrdinaryMainTaskId: () => sandbox.runningMainTaskId,
    }) },
    resolveConversationTabLoopContext: () => ({ taskRole: sandbox.role, loopTaskId: sandbox.loopTaskId }),
    resolveInteractiveMappedId: () => sandbox.thread,
    isLocalSessionId: () => true,
    supportsLoopPlusCloneReview: () => false,
  };
  const check = vm.runInNewContext(`
    function resolveConversationTabRunContext(tab) ${functionBody(source, "resolveConversationTabRunContext")}
    (function (task, target, nativeSessionId) ${functionBody(source, "canAutoResumeLoopPlusMain")})
  `, sandbox);
  const task = { id: "task", workspaceKey: "workspace" };
  const target = { tabId: "tab-main", cli: "codex", sessionId: "local-session" };
  assert.equal(check(task, target, "thread-1"), true);
  assert.equal(check(task, target, undefined), false);
  assert.equal(check(task, { ...target, sessionId: "another-session" }, "thread-1"), false);
  assert.equal(check(task, target, "old-thread"), false);
  assert.equal(check({ ...task, workspaceKey: "another-workspace" }, target, "thread-1"), false);
  sandbox.role = "subtask";
  assert.equal(check(task, target, "thread-1"), false);
  sandbox.role = "main";
  sandbox.loopTaskId = "other-task";
  assert.equal(check(task, target, "thread-1"), false);
  sandbox.runningMainTaskId = task.id;
  assert.equal(check(task, target, "thread-1"), true);
  assert.equal(check(task, target, "old-thread"), false);
  sandbox.runningMainTaskId = "another-owner";
  sandbox.loopTaskId = "task";
  assert.equal(check(task, target, "thread-1"), false);
  sandbox.tab = null;
  assert.equal(check(task, target, "thread-1"), false);
});

function productionLoopMainEntries() {
  const source = readSource("src", "extension.ts");
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  const coordinator = file.statements.filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find((declaration) => declaration.name.getText(file) === "loopGroupChatChatPanelCoordinator");
  const initializer = coordinator?.initializer;
  assert.ok(initializer && ts.isCallExpression(initializer));
  const ports = initializer.arguments[0];
  assert.ok(ts.isObjectLiteralExpression(ports));
  const questionPort = ports.properties.find((property) => property.name?.getText(file) === "askMainModel");
  assert.ok(questionPort && ts.isPropertyAssignment(questionPort));
  return ts.transpileModule(`
    function assertPromptTargetAvailable(tabId, taskId) ${functionBody(source, "assertPromptTargetAvailable")}
    async function runPromptQueued(input, options = {}) ${functionBody(source, "runPromptQueued")}
    async function runPrompt(input, options = {}) ${functionBody(source, "runPrompt")}
    ({ ask: ${questionPort.initializer.getText(file)}, runPrompt });
  `, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
}

test("production ask uses Tab occupancy and shared FIFO (ordinary Loop+)", async () => {
  const task = { id: "task", cli: "codex", status: "running", sessionId: "original-session", schedulingMode: "event_driven",
    workspaceKey: "workspace", taskStoreFile: "/fixture/tasks.json", supplementalRequirements: ["待处理补充需求"] };
  const target = { tabId: "main-tab", cli: task.cli, sessionId: task.sessionId };
  let latestTask = task;
  const events: string[] = [];
  const modelPrompts: string[] = [];
  const runningSubtask = { subtaskId: "member", tabId: "member-tab", attemptId: "member-attempt" };
  const messages: Array<{ id: string; role: string; content: string; createdAt: number }> = [];
  let active = false;
  let taskReads = 0;
  let pendingReviewReads = 0;
  let contextTaskId: string | null = null;
  let releaseMain!: () => void;
  let mainGate = new Promise<void>((resolve) => { releaseMain = resolve; });
  const queue = createLoopMainQuestionQueue({ pollIntervalMs: 1 });
  const extensionSource = readSource("src", "extension.ts");
  const runtime = vm.runInNewContext(productionLoopMainEntries(), withRealCompletedLoopSubtaskTabBinding(extensionSource, {
    hasRetiredDepartmentIdentity,
    supportsLoopPlusCloneReview: () => false,
    usesCompletedLoopSubtaskTabCleanup,
    isExtensionDeactivating: false,
    activeWorkspaceKey: task.workspaceKey,
    completedLoopSubtaskTabs: { bindPrompt: () => undefined },
    loopMainSessionActivity: createLoopMainSessionActivityTracker(),
    readLoopTaskRecord: () => { taskReads += 1; return latestTask; },
    resolvePromptRunTarget: (tabId: string) => {
      assert.equal(tabId, target.tabId);
      return { ...target };
    },
    resolveLoopMainPromptTarget: () => ({ ...target }),
    resolveConversationTabLoopContext: () => ({ taskRole: "main", loopTaskId: contextTaskId }),
    isTabRunActive: () => active,
    loopMainQuestionQueue: queue,
    promptRunHandoff: new PromptRunHandoff(),
    getLoopPlusOrchestrationHost: () => ({ hasPendingMainWork: () => { pendingReviewReads += 1; return true; } }),
    askLoopMainModelSession,
    runningSubtaskTabsPrompt,
    getRunningSubtaskTabs: (taskId: string) => {
      assert.equal(taskId, task.id);
      return [runningSubtask];
    },
    getConversationTabById: () => ({ id: target.tabId, cli: target.cli }),
    getConversationTabSessionIdForCli: () => target.sessionId,
    loadSessionMessages: () => messages,
    getActiveConversationTabId: () => target.tabId,
    isRetiredDepartmentContinuation: () => false,
    isRetiredDepartmentTaskId: () => false,
    createPerformanceTrace: () => ({ start: () => () => undefined, measure: (_phase: string, work: () => unknown) => work() }),
    runPromptNow: async (input: { displayPrompt: string; modelPrompt: string }) => {
      events.push(input.displayPrompt);
      modelPrompts.push(input.modelPrompt);
      messages.push({ id: input.displayPrompt, role: "assistant", content: "已回答", createdAt: 1 });
    },
    t: (key: string, values?: { detail?: string }) => values?.detail ?? key,
  })) as {
    ask: (input: typeof task, question: string, hooks?: { isAborted: () => boolean }) => Promise<Awaited<ReturnType<typeof askLoopMainModelSession>>>;
  };

  const first = runtime.ask(task, "已有待验收，先提问");
  assert.deepEqual(await first, { status: "ready", answer: "已回答" });
  assert.deepEqual(events, ["已有待验收，先提问"]);
  assert.equal(modelPrompts.length, 1);
  assert.ok(modelPrompts[0].includes(JSON.stringify([runningSubtask])));
  assert.equal(pendingReviewReads, 0);

  const main = queue.runMain(target.tabId, async () => { events.push("先入队的验收"); await mainGate; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const second = runtime.ask(task, "后入队问题");
  assert.deepEqual(events, ["已有待验收，先提问", "先入队的验收"]);
  releaseMain();
  await main;
  assert.equal((await second).status, "ready");
  assert.deepEqual(events, ["已有待验收，先提问", "先入队的验收", "后入队问题"]);

  mainGate = new Promise<void>((resolve) => { releaseMain = resolve; });
  const resumeMain = queue.runMain(target.tabId, async () => { events.push("原标签合法续跑"); await mainGate; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const resumed = runtime.ask(task, "续跑后排队提问");
  await new Promise<void>((resolve) => setImmediate(resolve));
  target.sessionId = "resumed-session";
  task.sessionId = target.sessionId;
  task.taskStoreFile = "/fixture/resumed-session/tasks.json";
  latestTask = { ...task };
  contextTaskId = task.id;
  releaseMain();
  await resumeMain;
  assert.equal((await resumed).status, "ready");
  assert.deepEqual(events.slice(-2), ["原标签合法续跑", "续跑后排队提问"]);

  target.sessionId = task.sessionId;
  task.sessionId = "original-session";
  task.taskStoreFile = "/fixture/tasks.json";
  latestTask = task;
  contextTaskId = null;
  events.length = 0;
  active = true;
  const wrongSession = runtime.ask(task, "不同会话拒绝");
  await new Promise<void>((resolve) => setImmediate(resolve));
  target.sessionId = "unrelated-session";
  active = false;
  const unrelatedDrain = queue.runMain(target.tabId, async () => undefined);
  await assert.rejects(wrongSession, /loopGroupChatChat\.askUnavailable/u);
  await unrelatedDrain;
  assert.deepEqual(events, []);

  active = true;
  const wrongWorkspace = runtime.ask(task, "异工作区拒绝");
  await new Promise<void>((resolve) => setImmediate(resolve));
  latestTask = { ...task, workspaceKey: "another-workspace" };
  active = false;
  const workspaceDrain = queue.runMain(target.tabId, async () => undefined);
  await assert.rejects(wrongWorkspace, /loopGroupChatChat\.askUnavailable/u);
  await workspaceDrain;
  latestTask = task;

  active = true;
  const readsBefore = taskReads;
  const stale = runtime.ask(task, "过期会话的问题");
  assert.equal(queue.isBusy(target.tabId), true);
  target.sessionId = "replacement-session";
  const drained = queue.runMain(target.tabId, async () => undefined);
  assert.equal(taskReads, readsBefore);
  active = false;
  const tick = setTimeout(() => undefined, 20);
  await assert.rejects(stale, /loopGroupChatChat\.askUnavailable/u);
  clearTimeout(tick);
  await drained;
  assert.equal(events.length, 0);
});

test("calls Loop+ before classic initialization and the round loop", () => {
  const extensionSource = readSource("src", "extension.ts");
  const orchestration = functionBody(extensionSource, "runLoopPromptOrchestration");
  const call = orchestration.indexOf("await runEventDrivenLoopPrompt(");
  const classicInit = orchestration.indexOf("createLoopTaskRecord(");
  const roundLoop = orchestration.indexOf("while (true)");
  assert.equal(call >= 0, true);
  assert.equal(classicInit >= 0, true);
  assert.equal(roundLoop >= 0, true);
  assert.equal(call < classicInit, true);
  assert.equal(call < roundLoop, true);
  const openedGroupChat = orchestration.indexOf("void openLoopGroupChatPanel(task.id)");
  assert.equal(openedGroupChat > classicInit, true);
  assert.equal(openedGroupChat < roundLoop, true);
  assert.doesNotMatch(orchestration, /\.maxRounds\b/);
  assert.equal(orchestration.slice(call, classicInit).includes("return;"), true);

  const stopTab = functionBody(extensionSource, "stopRunForTab");
  const closeGate = stopTab.indexOf("shouldCloseLoopPlusParentGateBeforeAbort(");
  const stopRunner = stopTab.indexOf("stopLoopPlusInvocationRunner(");
  assert.equal(closeGate >= 0, true);
  assert.equal(stopRunner >= 0, true);
  assert.equal(closeGate < stopRunner, true);
  const runner = functionBody(extensionSource, "stopLoopPlusInvocationRunner");
  assert.equal(runner.includes("interactiveRun.stop()"), true);
  assert.equal(runner.includes("stopParallelRunForTab("), true);
  assert.equal(runner.includes("stopActiveRun()"), true);
  const cancel = functionBody(extensionSource, "cancelLoopPlusInvocation");
  assert.equal(cancel.includes("stopLoopPlusParent("), false);
  assert.equal(cancel.includes("markLoopTaskStoppedByUser("), false);
  const preempt = functionBody(extensionSource, "preemptActivePromptRun");
  assert.equal(preempt.includes("cancelLoopPlusInvocation("), true);
  assert.equal(preempt.indexOf("cancelLoopPlusInvocation(") < preempt.indexOf("stopRunForTab("), true);
  const promptRun = functionBody(extensionSource, "runPromptNow");
  assert.equal(promptRun.includes("preemptActivePromptRun("), true);
  assert.equal(promptRun.includes("stopRunForTab("), false);

  const adapterSource = readSource("src", "extensionHost", "loopPlusRuntimeAdapter.ts");
  assert.equal(adapterSource.includes("export function createLoopPlusRuntimeAdapter("), true);
  const tried = adapterSource.indexOf("result = host().tryRun(");
  const revealed = adapterSource.indexOf("revealStandaloneGroupChat(result.taskId)", tried);
  const awaited = adapterSource.indexOf("await lifecycle", revealed);
  assert.equal(tried >= 0 && revealed > tried && awaited > revealed, true);
  assert.equal(adapterSource.includes("withLoopPlusExecutionRoot("), true);
  assert.equal(adapterSource.includes("resolveLoopPlusAttemptOutcome("), true);
  assert.equal(adapterSource.includes("selectLoopPlusInvocationRun("), true);
  assert.equal(adapterSource.includes("deps.cancelInvocation("), true);
  assert.equal(adapterSource.includes("stopRunForTab"), false);

  const wiring = functionBody(extensionSource, "getLoopPlusRuntimeAdapter");
  assert.equal(wiring.includes("createLoopPlusRuntimeAdapter("), true);
  assert.equal(wiring.includes("runPrompt: (input, options) => runPrompt(input, options)"), true);
  assert.equal(wiring.includes("persistLoopPlusTaskUpdate(taskId, patch)"), true);
  assert.equal(wiring.includes("updateLoopTaskRecord(taskId, patch),"), false);
  assert.equal(wiring.includes("appendCompletionMessages: (target, task) => {"), true);
  assert.equal(wiring.includes("appendLoopAnswerConclusionMessage(target, task);"), true);
  assert.equal(wiring.includes("appendLoopFinalSummaryMessage(target, task);"), true);
  assert.equal(wiring.includes("cancelInvocation: (tabId) => {"), true);
  assert.equal(wiring.includes("cancelLoopPlusInvocation(tabId)"), true);
  assert.equal(wiring.includes("closeSubtaskTab: (tabId) => closeLoopSubtaskTabAndRefreshPanel(tabId)"), true);
  assert.equal(wiring.includes("closeSubtaskTabs: (taskId, subtaskId, attemptId) => closeLoopSubtaskTabs(taskId, subtaskId, undefined, attemptId)"), true);
  assert.equal(wiring.includes("stopRunForTab"), false);
  const eventDriven = functionBody(extensionSource, "runEventDrivenLoopPrompt");
  assert.equal(eventDriven.includes("getLoopPlusRuntimeAdapter().runEventDriven("), true);
  const orchestrationHost = functionBody(extensionSource, "getLoopPlusOrchestrationHost");
  assert.equal(orchestrationHost.includes("getLoopPlusRuntimeAdapter().host()"), true);
  const continuation = functionBody(extensionSource, "handleLoopPlusSubtaskContinuation");
  assert.equal(continuation.includes("selectLoopPlusContinuationDetail("), true);
  assert.equal(continuation.includes("getLastLoopAssistantContent("), false);
  const notifyCall = extensionSource.indexOf("host.notifySubtaskContinuation(context.taskId, context.subtaskId, \"completed\", summary,");
  const completionCallback = extensionSource.indexOf("undefined, () => closeLoopPlusSubtaskTab(tabId,", notifyCall);
  const attemptArgument = extensionSource.indexOf("}, closeTab), context.attemptId);", completionCallback);
  assert.equal(notifyCall >= 0, true);
  assert.equal(completionCallback > notifyCall, true);
  assert.equal(attemptArgument > completionCallback, true);
  assert.equal(continuation.includes("closeLoopPlusSubtaskTab(tabId,"), true);
  assert.equal(
    continuation.indexOf("selectLoopPlusContinuationDetail(") < continuation.indexOf("closeLoopPlusSubtaskTab(tabId,"),
    true,
  );
  assert.equal(
    continuation.indexOf("notifySubtaskContinuation(") < continuation.indexOf("closeLoopPlusSubtaskTab(tabId,"),
    true,
  );
  assert.equal(
    continuation.indexOf("() => closeLoopPlusSubtaskTab(tabId,") > continuation.indexOf("notifySubtaskContinuation("),
    true,
  );
});

test("classic Loop root creation uses the awaited host authority boundary", () => {
  const extensionSource = readSource("src", "extension.ts");
  const orchestration = functionBody(extensionSource, "runLoopPromptOrchestration");
  assert.match(orchestration, /await\s+resolveLoopTaskAtCreationBoundary<LoopTaskRecord>\(/u);
  assert.equal(orchestration.includes("configApplyQueue.waitForIdle(target.cli)"), true);
  assert.match(orchestration, /readTask:\s*\(taskId\)\s*=>\s*readLoopTaskRecord\(taskId,\s*\{\s*onUnavailable:\s*\(reason\)\s*=>\s*\{\s*resumeReadUnavailableReason\s*=\s*reason;\s*\},\s*\}\)/u);
  assert.match(orchestration, /return ownership === "ordinary" && \(!resumeReadUnavailableReason \|\| resumeReadUnavailableReason === "task-not-found"\);/u);
  assert.equal(orchestration.includes("readToolSettings(),"), true);
  assert.equal(orchestration.includes("createTask: () => {"), true);
});

test("maps only loop_plus to event_driven and resumes from the saved mode", () => {
  assert.equal(schedulingModeForInteractiveMode("loop_plus"), "event_driven");
  assert.equal(schedulingModeForInteractiveMode("loop"), undefined);
  assert.equal(schedulingModeForInteractiveMode("graph"), undefined);
  assert.equal(resolveLoopPlusEntry({ schedulingMode: "event_driven" }, undefined), "event_driven");
  assert.equal(resolveLoopPlusEntry({ schedulingMode: "classic" }, "event_driven"), "classic");
  assert.equal(resolveLoopPlusAttemptOutcome({
    aborted: false,
    thrown: false,
    runStatus: "stopped",
    hasFinalResponse: false,
  }), "stopped");
  assert.equal(shouldCloseLoopPlusParentGateBeforeAbort({
    schedulingMode: "event_driven",
    taskRole: "subtask",
    gateAlreadyClosing: false,
  }), false);
  assert.equal(shouldCloseLoopPlusParentGateBeforeAbort({
    schedulingMode: "event_driven",
    taskRole: "main",
    gateAlreadyClosing: false,
  }), true);
});
