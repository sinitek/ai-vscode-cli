import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import * as vm from "node:vm";
import * as ts from "typescript";
import type { CliName } from "../../cli/types";
import type { PromptRunInput, PromptRunTarget } from "../../promptRunTypes";
import { shouldUseClassicLoopProjectInstructions } from "../../extensionHost/promptExecutionShared";
import { createPromptAutoRepairController } from "../../extensionHost/promptAutoRepair";
import { isCliShellCommandNotFoundError } from "../../cli/cliCommandRepair";
import { CLI_LIST } from "../../cli/types";
import { planBoundSubtaskConfigApply } from "../../subtaskCliRoute";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import { createLoopMainSessionActivityTracker } from "../../extensionHost/loopMainSessionIdle";
import { applyLoopInvocationModelRouting } from "../../loopModelSwitch";
import type { LoopTaskModelRouting } from "../../loopTaskStore";
import type { PromptRunExecutionOptions } from "../../extensionHost/promptExecutionShared";
import { takeOverSessionTab } from "../../extensionHost/sessionTabOwnership";
import { PromptRunHandoff } from "../../extensionHost/promptRunHandoff";
import { hasRetiredDepartmentIdentity, RETIRED_DEPARTMENT_TASK_MESSAGE } from "../../retiredDepartmentIdentity";
import { createCompletedLoopSubtaskTabCleanup, createLoopSubtaskTabStartupTracker, resolveCompletedLoopSubtaskTabBinding } from "../../extensionHost/loopSubtaskTabs";
import { appendSubtaskWriteRule, appendWorkspaceWriteRule } from "../../worktreeTaskRule";
import { createSubtaskWorkspacePolicy } from "../../extensionHost/subtaskWorkspace";
import type { ConversationTabRecord } from "../../sessionTabs";
import type { ChatMessage } from "../../webview/types";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { buildVibeModeTransitionPrompt } = require("../../panelStateBuilder") as typeof import("../../panelStateBuilder");

const source = fs.readFileSync(path.join(process.cwd(), "src", "extension.ts"), "utf8");
const sourceFile = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.ES2020, true, ts.ScriptKind.TS);

function importedNames(modulePath: string): Set<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== modulePath) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) names.add(element.name.text);
  }
  return names;
}

function realCompletedLoopSubtaskTabBinding() {
  if (!importedNames("./extensionHost/loopSubtaskTabs").has("resolveCompletedLoopSubtaskTabBinding")) {
    throw new Error("产品故障: extension.ts 未从 ./extensionHost/loopSubtaskTabs 导入 resolveCompletedLoopSubtaskTabBinding");
  }
  if (typeof resolveCompletedLoopSubtaskTabBinding !== "function") {
    throw new Error("产品故障: loopSubtaskTabs 未导出可用的 resolveCompletedLoopSubtaskTabBinding");
  }
  return resolveCompletedLoopSubtaskTabBinding;
}
const runPromptDeclaration = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === "runPrompt");
const runPromptQueuedDeclaration = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === "runPromptQueued");
const runPromptNowDeclaration = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === "runPromptNow");
assert.ok(runPromptDeclaration);
assert.ok(runPromptQueuedDeclaration);
assert.ok(runPromptNowDeclaration);
const admissionDeclaration = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === "assertPromptTargetAvailable");
assert.ok(admissionDeclaration);
const runPromptScript = ts.transpileModule([
  admissionDeclaration.getText(sourceFile),
  runPromptDeclaration.getText(sourceFile),
  runPromptQueuedDeclaration.getText(sourceFile),
  runPromptNowDeclaration.getText(sourceFile),
].join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;

function createHarness(options: {
  cli: CliName;
  health: "normal" | "abnormal";
  runtime: "interactive" | "parallel" | "one-shot";
  worktreeEnabled?: boolean;
  workspaceCwd?: string;
  sessionIdAfterWait?: string | null;
  waitForSubtaskCompact?: (cli: CliName, sessionId: string | null) => Promise<void>;
  failures?: Error[];
  repairResult?: boolean;
  commandUnresolved?: boolean;
  activeConfigId?: string | null;
  fallbackConfigId?: string | null;
  loadedActiveConfigId?: string;
  waitForConfigApply?: () => Promise<boolean>;
  configExists?: boolean;
  preflightMessage?: string;
  loopSessionId?: string;
  loopModelRouting?: LoopTaskModelRouting;
  sessionMessages?: ChatMessage[];
  taskRecord?: object | null;
  retiredTaskId?: string;
}) {
  const tab: ConversationTabRecord = { id: "target-tab", cli: options.cli, sessionId: "previous-session",
    sessionIdByCli: { [options.cli]: "previous-session" }, createdAt: 1 };
  const tabs = [tab];
  const events: string[] = [];
  const systemMessages: string[] = [];
  const errorLogs: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const statuses: string[] = [];
  const boundConfigs: Array<{ cli: CliName; sessionId: string; configId: string | null }> = [];
  const questionQueue = createLoopMainQuestionQueue();
  let activeConfigId = options.activeConfigId === undefined ? "selected-config" : options.activeConfigId;
  const dispatched: Array<{ input: PromptRunInput; target: PromptRunTarget; executionOptions: PromptRunExecutionOptions }> = [];
  const terminalBindings: Array<{ context: unknown; provisional: boolean }> = [];
  const dispatch = async (input: PromptRunInput, target: PromptRunTarget, executionOptions: PromptRunExecutionOptions): Promise<void> => {
    events.push("dispatch");
    dispatched.push({ input, target: { ...target }, executionOptions });
    const failure = options.failures?.shift();
    if (failure) {
      throw failure;
    }
  };
  const completedLoopSubtaskTabs = createCompletedLoopSubtaskTabCleanup({
    getWorkspaceKey: () => "test-workspace",
    getTabs: () => tabs,
    isTabRunActive: () => false,
    closeTab: async () => assert.fail("binding a prompt must not close a tab"),
  });
  const bindCompletedLoopSubtaskTab = completedLoopSubtaskTabs.bindPrompt.bind(completedLoopSubtaskTabs);
  completedLoopSubtaskTabs.bindPrompt = (tab, context, options) => {
    terminalBindings.push({ context: context ?? null, provisional: options?.provisional === true });
    return bindCompletedLoopSubtaskTab(tab, context, options);
  };
  const workspaceSettings = { worktreeEnabled: options.worktreeEnabled ?? false };
  const runPrompt = vm.runInNewContext(`${runPromptScript}\nrunPrompt;`, {
    AbortController,
    RETIRED_DEPARTMENT_TASK_MESSAGE,
    hasRetiredDepartmentIdentity,
    isRetiredDepartmentContinuation: () => false,
    isRetiredDepartmentTaskId: (taskId: string) => taskId === options.retiredTaskId,
    isExtensionDeactivating: false,
    loopMainSessionActivity: createLoopMainSessionActivityTracker(),
    // The completed-tab binding is the product import, not a constant stub.
    resolveCompletedLoopSubtaskTabBinding: realCompletedLoopSubtaskTabBinding(),
    activeWorkspaceKey: "test-workspace",
    workspaceSettings,
    vscode: { workspace: { isTrusted: false } },
    prepareSubtaskWorkspace: createSubtaskWorkspacePolicy(),
    appendWorkspaceWriteRule,
    completedLoopSubtaskTabs,
    loopSubtaskTabStartupTracker: createLoopSubtaskTabStartupTracker(),
    createPerformanceTrace: () => ({
      start: () => () => undefined,
      measure: (_phase: string, operation: () => unknown) => operation(),
    }),
    rememberConversationTaskSummarySubmission: () => null,
    promptAutoRepairController: createPromptAutoRepairController(),
    isCliShellCommandNotFoundError,
    loopMainQuestionQueue: { ...questionQueue, getCompaction: (tabId: string) => {
      if (options.sessionIdAfterWait === undefined) return questionQueue.getCompaction(tabId);
      const done = Promise.resolve().then(() => {
        tab.sessionId = options.sessionIdAfterWait ?? null;
        if (tab.sessionId) tab.sessionIdByCli[tab.cli] = tab.sessionId;
        else delete tab.sessionIdByCli[tab.cli];
      });
      return { done };
    } },
    promptRunHandoff: new PromptRunHandoff(),
    applyLoopInvocationModelRouting,
    shouldUseClassicLoopProjectInstructions,
    readLoopTaskRecord: () => "taskRecord" in options
      ? options.taskRecord ?? null
      : options.loopSessionId
        ? { id: "parent-loop", cli: options.cli, status: "running", subTasks: [], modelRouting: options.loopModelRouting }
        : null,
    resolvePromptRunTargetSessionId: () => options.loopSessionId ?? null,
    bindLoopSubtaskSession: (subTasks: unknown[], _subtaskId: string,
      binding: { cli: CliName; sessionId: string; configId: string | null }) => {
      boundConfigs.push(binding);
      return subTasks;
    },
    updateLoopTaskRecord: () => undefined,
    getLatestLoopRoundRunRecord: () => null,
    getActiveConversationTabId: () => tab.id,
    resolvePromptRunTarget: () => ({ tabId: tab.id, cli: tab.cli, sessionId: tab.sessionId }),
    getConversationTabById: (tabId: string) => tabs.find((item) => item.id === tabId) ?? null,
    takeOverSessionForTab: (target: PromptRunTarget, isAborted?: () => boolean) => takeOverSessionTab(target, {
      getWorkspaceKey: () => "test-workspace",
      getTabs: () => tabs,
      getActiveRuns: () => [],
      isTabRunActive: () => false,
      stopTab: (tabId) => { events.push(`stop:${tabId}`); },
      closeTab: async (tabId) => {
        events.push(`close:${tabId}`);
        const index = tabs.findIndex((item) => item.id === tabId);
        if (index >= 0) tabs.splice(index, 1);
      },
    }, isAborted),
    getConversationTabSessionIdForCli: () => tab.sessionId,
    shouldAwaitCliCommandAutoRepair: () => false,
    getCliCommand: () => "cli",
    waitForCliCommandAutoRepair: async () => undefined,
    inspectUnresolvedCliCommands: () => options.commandUnresolved === false ? [] : [{ cli: options.cli }],
    locateCliExecutableForRepair: async () => options.repairResult === false ? null : "/tmp/repaired-cli",
    buildRepairedCliCommand: () => "/tmp/repaired-cli",
    persistCliCommand: async () => { events.push("persist-command"); },
    appendSystemMessageForPromptTarget: (_target: PromptRunTarget, message: string) => { systemMessages.push(message); },
    sendRunStatusForTab: (_tabId: string, status: string) => { statuses.push(status); },
    configApplyQueue: { waitForIdle: async (cli: CliName) => {
      assert.equal(cli, tab.cli);
      events.push("wait-config");
      return options.waitForConfigApply ? options.waitForConfigApply() : true;
    } },
    getActiveConfigIdForCli: () => activeConfigId,
    getSelectedCliModel: () => "current-model",
    getSelectedLoopCliModel: () => "current-loop-model",
    loadConfigState: async () => ({ activeConfigId, revision: `${activeConfigId ?? "native"}-revision`,
      configs: options.fallbackConfigId ? [{ id: options.fallbackConfigId }] : [] }),
    configService: {
      getConfigById: async () => options.configExists === false ? null : {},
    },
    planBoundSubtaskConfigApply,
    resolveWorkspaceCwd: () => options.workspaceCwd,
    t: (key: string) => key,
    logInfo: () => undefined,
    logError: (event: string, payload: Record<string, unknown>) => { errorLogs.push({ event, payload }); },
    getErrorInfo: (error: Error & { code?: string }) => ({ message: error.message, name: error.name, code: error.code }),
    isAbortErrorInfo: (info: { name?: string }) => info.name === "AbortError",
    loopSubtaskAutoCompactions: { wait: async (cli: CliName, sessionId: string | null) => {
      await options.waitForSubtaskCompact?.(cli, sessionId);
    } },
    isTabRunActive: () => false,
    sessionLifecycleController: { prepareSessionForPromptRun: (cli: CliName, sessionId: string | null, tabId: string, prepareOptions?: { forceNewSession?: boolean }) => {
      assert.equal(cli, tab.cli);
      assert.equal(sessionId, tab.sessionId);
      assert.equal(tabId, tab.id);
      events.push("health-check");
      if (options.health === "abnormal" || prepareOptions?.forceNewSession) {
        tab.sessionId = null;
        delete tab.sessionIdByCli[tab.cli];
      }
      return tab.sessionId;
    } },
    disposeInteractiveRunnerIfUnused: (binding: { cli: CliName; sessionId: string }) => {
      assert.equal(binding.cli, tab.cli);
      assert.equal(binding.sessionId, options.sessionIdAfterWait ?? "previous-session");
      events.push("dispose-old-runner");
    },
    postPanelState: async () => { events.push("panel-state"); },
    scheduleLogRetentionCleanup: () => undefined,
    buildVibeModeTransitionPrompt,
    loadSessionMessages: (cli: CliName, sessionId: string) => {
      assert.equal(cli, tab.cli);
      assert.equal(sessionId, tab.sessionId);
      return options.sessionMessages ?? [];
    },
    preloadUserMessageForPrompt: (input: PromptRunInput, target: PromptRunTarget) => {
      assert.equal(target.sessionId, tab.sessionId);
      events.push("preload");
      return input;
    },
    getOpenCodeConfigPreflightMessage: async () => { events.push("preflight"); return options.preflightMessage ?? null; },
    supportsInteractiveLaunch: () => options.runtime === "interactive",
    resolvePromptExecutionMode: (_cli: CliName, otherTabRunning: boolean) => {
      if (options.runtime === "interactive") return "interactive";
      return otherTabRunning ? "parallel" : "one-shot";
    },
    hasOtherTabRun: () => options.runtime === "parallel",
    runPromptInteractive: dispatch,
    runPromptParallel: dispatch,
    runPromptOneShot: dispatch,
  }) as (input: PromptRunInput, runOptions?: { isAborted?: () => boolean; onStarted?: () => void; isClassicMainParentInactive?: () => boolean; prepareModelPrompt?: () => Promise<string | null> }) => Promise<void>;
  return { runPrompt, events, dispatched, systemMessages, statuses, boundConfigs, tabs, errorLogs,
    questionQueue, terminalBindings, workspaceSettings,
    completedLoopSubtaskTabBinding: realCompletedLoopSubtaskTabBinding(),
    selectConfig: (configId: string) => { activeConfigId = configId; } };
}

test("rejects a retired task before preparing a session or dispatching a runner", async () => {
  const harness = createHarness({ cli: "codex", runtime: "one-shot", health: "normal", retiredTaskId: "retired" });
  await assert.rejects(harness.runPrompt({ displayPrompt: "继续", modelPrompt: "继续", contextTags: [], loopTaskId: "retired" }),
    { message: RETIRED_DEPARTMENT_TASK_MESSAGE });
  assert.deepEqual(harness.events, []);
});

for (const runtime of ["interactive", "parallel", "one-shot"] as const) {
  test(`prepares the model prompt after compaction and configuration waits for ${runtime}`, async () => {
    const requirements = ["启动包使用 java_home"];
    let prepared = 0;
    let releaseCompaction!: () => void;
    const compactionGate = new Promise<void>(resolve => { releaseCompaction = resolve; });
    let enteredConfig!: () => void;
    const configEntered = new Promise<void>(resolve => { enteredConfig = resolve; });
    let releaseConfig!: () => void;
    const configGate = new Promise<boolean>(resolve => { releaseConfig = () => resolve(true); });
    const harness = createHarness({
      cli: runtime === "interactive" ? "codex" : "opencode", runtime, health: "normal", loopSessionId: "main-session",
      waitForConfigApply: () => { enteredConfig(); return configGate; },
    });
    const compact = harness.questionQueue.runCompaction("target-tab", () => compactionGate);
    const run = harness.runPrompt({ displayPrompt: "继续", modelPrompt: "旧提示", contextTags: [], taskRole: "main", loopTaskId: "parent-loop" }, {
      prepareModelPrompt: async () => { prepared++; return requirements.join("\n"); },
    });
    requirements.push("压缩期间更正为大写 JAVA_HOME");
    assert.equal(prepared, 0);
    assert.equal(harness.dispatched.length, 0);
    releaseCompaction();
    await compact;
    await configEntered;
    requirements.push("配置等待期间新增要求");
    assert.equal(prepared, 0);
    releaseConfig();
    await run;
    assert.equal(prepared, 1);
    assert.equal(harness.dispatched.length, 1);
    assert.equal(harness.dispatched[0].input.modelPrompt, requirements.join("\n"));
  });
}

test("a rejected model prompt preparation prevents runner dispatch and start notification", async () => {
  const harness = createHarness({ cli: "opencode", runtime: "one-shot", health: "normal" });
  let starts = 0;
  await harness.runPrompt({ displayPrompt: "继续", modelPrompt: "旧提示", contextTags: [] }, {
    prepareModelPrompt: async () => null,
    onStarted: () => { starts++; },
  });
  assert.equal(harness.dispatched.length, 0);
  assert.equal(starts, 0);
});

test("runPrompt forwards a fresh Grok child to the interactive adapter without a workspace-write prompt", async () => {
  const harness = createHarness({ cli: "grok", runtime: "interactive", health: "normal",
    worktreeEnabled: true, workspaceCwd: process.cwd() });
  const tab = harness.tabs[0];
  tab.sessionId = null;
  tab.sessionIdByCli = {};
  const verifyBeforeSend = async () => undefined;
  const vibeChild: NonNullable<PromptRunInput["vibeChild"]> = {
    workspaceKey: "test-workspace", configId: "selected-config", permission: "read",
    boundary: { kind: "read-only" }, requiresSessionVerification: true,
    recheckGrant: async () => undefined, verifyBeforeSend,
    onWaitingUser: () => undefined, onStarted: () => undefined,
  };
  const input: PromptRunInput = {
    displayPrompt: "独立 Grok 任务", modelPrompt: "仅核对所选例子", contextTags: [],
    vibeChild, thinkingModeOverride: "high", model: "grok-model", throwOnError: true,
  };

  await harness.runPrompt(input);
  assert.equal(harness.dispatched.length, 1);
  const [dispatched] = harness.dispatched;
  assert.deepEqual(dispatched.target, { tabId: "target-tab", cli: "grok", sessionId: null });
  assert.equal(dispatched.input.modelPrompt, input.modelPrompt);
  assert.equal(dispatched.input.model, "grok-model");
  assert.equal(dispatched.input.thinkingModeOverride, "high");
  assert.equal(dispatched.input.vibeChild, vibeChild);

  harness.selectConfig("different-config");
  await assert.rejects(harness.runPrompt(input), { code: "STALE_OPTIONS" });
  assert.equal(harness.dispatched.length, 1);

  const oneShot = createHarness({ cli: "opencode", runtime: "one-shot", health: "normal" });
  oneShot.tabs[0].sessionId = null;
  oneShot.tabs[0].sessionIdByCli = {};
  await assert.rejects(oneShot.runPrompt(input), { code: "PERMISSION_UNAVAILABLE" });
  assert.equal(oneShot.dispatched.length, 0);
});

test("dispatches a Vibe mode transition in the model prompt for every runtime reusing an orchestrated session", async () => {
  const input = { displayPrompt: "继续完成", modelPrompt: "继续完成并检查附加上下文", contextTags: [], preloadedUserMessageId: "current" };
  const workspaceCwd = path.resolve("test-workspace");
  const sessionMessages: ChatMessage[] = [
    { id: "previous", role: "assistant", content: '{"action":"done"}', taskRole: "main", loopTaskId: "previous-task" },
    { id: "current", role: "user", content: input.displayPrompt },
  ];
  for (const runtime of ["interactive", "parallel", "one-shot"] as const) {
    const harness = createHarness({ cli: runtime === "interactive" ? "codex" : "opencode", health: "normal", runtime, sessionMessages,
      worktreeEnabled: true, workspaceCwd });
    await harness.runPrompt(input);

    assert.equal(harness.dispatched.length, 1);
    assert.equal(harness.dispatched[0].target.sessionId, "previous-session");
    assert.equal(harness.dispatched[0].input.displayPrompt, input.displayPrompt);
    assert.ok(harness.dispatched[0].input.modelPrompt.startsWith(appendWorkspaceWriteRule(input.modelPrompt, true, workspaceCwd)));
    assert.match(harness.dispatched[0].input.modelPrompt, /当前执行模式是 Vibe/);
  }
});

test("adds only the write rule for replacement Vibe sessions and preserves the original prompt for Loop questions", async () => {
  const input = { displayPrompt: "继续", modelPrompt: "继续", contextTags: [] };
  const workspaceCwd = path.resolve("test-workspace");
  const sessionMessages: ChatMessage[] = [
    { id: "previous", role: "assistant", content: "编排结果", taskRole: "main", loopTaskId: "previous-task" },
  ];
  const replacement = createHarness({ cli: "codex", health: "abnormal", runtime: "interactive", sessionMessages, workspaceCwd });
  await replacement.runPrompt(input);
  assert.equal(replacement.dispatched[0]?.target.sessionId, null);
  assert.equal(replacement.dispatched[0]?.input.modelPrompt, appendWorkspaceWriteRule(input.modelPrompt, false, workspaceCwd));

  const question = createHarness({ cli: "codex", health: "normal", runtime: "interactive", sessionMessages, workspaceCwd });
  await question.runPrompt({ ...input, loopAsk: true });
  assert.equal(question.dispatched[0]?.input.modelPrompt, input.modelPrompt);
});

test("Loop+ 交互子任务只在运行登记时通知编排器已启动", async () => {
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive" });
  let starts = 0;
  await harness.runPrompt({
    displayPrompt: "执行", modelPrompt: "执行", contextTags: [], taskRole: "subtask",
    loopTaskId: "parent", loopSubtaskId: "worker", loopAttemptId: "lp1-worker", executionCwd: "/work",
  }, { onStarted: () => { starts++; } });
  assert.equal(harness.dispatched.length, 1);
  assert.equal(starts, 0);
  harness.dispatched[0].executionOptions.onRunRegistered?.();
  assert.equal(starts, 1);
});

test("经典主任务排队使用本轮的父任务门禁，允许因事务锁而延期", async () => {
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", taskRecord: null });
  const input = { displayPrompt: "继续", modelPrompt: "继续", contextTags: [], taskRole: "main" as const, loopTaskId: "classic-parent" };
  let busy = true;
  const options = { isClassicMainParentInactive: () => busy };
  await harness.runPrompt(input, options);
  assert.equal(harness.dispatched.length, 0);
  busy = false;
  await harness.runPrompt(input, options);
  assert.equal(harness.dispatched.length, 1);
});

test("cancelling main work queued behind a question prevents a late CLI start", async () => {
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", loopSessionId: "main-session" });
  let releaseQuestion: () => void = () => undefined;
  const question = harness.questionQueue.runQuestion("target-tab", { canRun: () => true }, () => (
    new Promise<void>((resolve) => { releaseQuestion = resolve; })
  ));
  let aborted = false;
  let started = false;
  const main = harness.runPrompt({ displayPrompt: "验收", modelPrompt: "验收", contextTags: [], taskRole: "main", loopTaskId: "parent-loop" }, {
    isAborted: () => aborted,
    onStarted: () => { started = true; },
  });
  assert.equal(harness.dispatched.length, 0);
  aborted = true;
  releaseQuestion();
  await Promise.all([main, question]);
  assert.equal(harness.dispatched.length, 0);
  assert.equal(started, false);
});

test("Loop question cancellation reaches every dispatched runtime", async () => {
  for (const runtime of ["interactive", "parallel", "one-shot"] as const) {
    const harness = createHarness({ cli: runtime === "interactive" ? "codex" : "opencode", health: "normal", runtime });
    let aborted = false;
    await harness.runPrompt({ displayPrompt: "提问", modelPrompt: "提问", contextTags: [], loopAsk: true }, {
      isAborted: () => aborted,
    });
    assert.equal(harness.dispatched.length, 1);
    const executionOptions = harness.dispatched[0].executionOptions;
    assert.equal(executionOptions.isAborted?.(), false);
    aborted = true;
    assert.equal(executionOptions.isAborted?.(), true);
  }
});

test("every public runtime takes over duplicate tabs before health checks and rejects a later closed target", async () => {
  for (const runtime of ["interactive", "parallel", "one-shot"] as const) {
    const h = createHarness({ cli: runtime === "interactive" ? "codex" : "opencode", health: "normal", runtime });
    h.tabs.unshift({ ...h.tabs[0], id: "old-tab" });
    await h.runPrompt({ displayPrompt: "继续会话", modelPrompt: "继续会话", contextTags: [] });
    assert.deepEqual(h.events.slice(0, 2), ["stop:old-tab", "close:old-tab"]);
    assert.equal(h.dispatched.length, 1);
    assert.deepEqual(h.tabs.map((item) => item.id), ["target-tab"]);
    assert.equal(h.dispatched[0].executionOptions.isAborted?.(), false);
    h.tabs.splice(0);
    assert.equal(h.dispatched[0].executionOptions.isAborted?.(), true);
  }
});

test("a model switch during config wait reaches the next main CLI invocation", async () => {
  let releaseWait = () => undefined as void;
  let enteredWait = () => undefined as void;
  const waiting = new Promise<void>((resolve) => { enteredWait = resolve; });
  const gate = new Promise<boolean>((resolve) => { releaseWait = () => resolve(true); });
  const routing: LoopTaskModelRouting = {
    main: { configId: "selected-config", model: "old-main" }, subtask: { model: "old-child" },
  };
  const harness = createHarness({
    cli: "codex", health: "normal", runtime: "interactive", loopSessionId: "main-session",
    loopModelRouting: routing, waitForConfigApply: () => { enteredWait(); return gate; },
  });
  const run = harness.runPrompt({
    displayPrompt: "继续", modelPrompt: "继续", contextTags: [], taskRole: "main", loopTaskId: "parent-loop",
    model: "old-main", loopMainModel: "old-main", loopSubtaskModel: "old-child",
  });
  await waiting;
  routing.main.model = "new-main";
  routing.subtask.model = "new-child";
  releaseWait();
  await run;
  assert.equal(harness.dispatched.length, 1);
  assert.equal(harness.dispatched[0].input.model, "new-main");
  assert.equal(harness.dispatched[0].input.loopMainModel, "new-main");
  assert.equal(harness.dispatched[0].input.loopSubtaskModel, "new-child");
});

test("a question cancelled while waiting for compaction never dispatches", async () => {
  let aborted = false;
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive",
    waitForSubtaskCompact: async () => { aborted = true; } });
  await harness.runPrompt({ displayPrompt: "提问", modelPrompt: "提问", contextTags: [], loopAsk: true }, { isAborted: () => aborted });
  assert.equal(harness.dispatched.length, 0);
});

test("Kimi model editing never reapplies or reactivates a stale profile after the coordinated save", async () => {
  const declaration = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === "manageKimiCodeModelList");
  assert.ok(declaration);
  const script = ts.transpileModule(declaration.getText(sourceFile), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const calls: string[] = [];
  const manage = vm.runInNewContext(`${script}\nmanageKimiCodeModelList;`, {
    configApplyQueue: { request: async (cli: string, operation: { apply: () => Promise<void>; commit: () => void }) => {
      assert.equal(cli, "kimi-code");
      await operation.apply();
      operation.commit();
      return "applied";
    } },
    modelSettingsHost: { manageKimiCodeModelList: async (_change: unknown, configId: string) => {
      calls.push(configId);
      return { applied: true, model: "new-model", config: {} };
    } },
    configService: { applyConfig: () => { assert.fail("编辑后不应再次激活旧档案"); } },
    setWorkspaceActiveConfigId: () => { assert.fail("编辑不应切换所选档案"); },
  }) as (change: unknown, configId: string) => Promise<{ applied: boolean; model: string }>;
  const result = await manage({ type: "add", model: "new-model" }, "stale-profile");
  assert.deepEqual(calls, ["stale-profile"]);
  assert.equal(result.applied, true);
  assert.equal(result.model, "new-model");
});

test("continues normal sessions without disposing their runners", async () => {
  for (const cli of ["codex", "claude", "opencode", "grok"] as const) {
    const harness = createHarness({ cli, health: "normal", runtime: cli === "opencode" ? "one-shot" : "interactive" });
    await harness.runPrompt({ displayPrompt: "继续", modelPrompt: "继续", contextTags: [] });
    assert.equal(harness.dispatched[0].target.sessionId, "previous-session");
    assert.deepEqual(harness.events.filter((event) => ["health-check", "dispose-old-runner", "dispatch"].includes(event)),
      ["health-check", "dispatch"]);
  }
});

test("rejects a rebound tab before its health check after waiting for compaction", async () => {
  const harness = createHarness({ cli: "grok", health: "abnormal", runtime: "interactive", sessionIdAfterWait: "newly-adopted-session" });
  await harness.runPrompt({ displayPrompt: "重试", modelPrompt: "重试", contextTags: [] });
  assert.equal(harness.dispatched.length, 0);
  assert.equal(harness.events.includes("health-check"), false);
  assert.equal(harness.events.includes("dispose-old-runner"), false);
});

test("does not restore an old session ID when the target was cleared while waiting", async () => {
  const harness = createHarness({ cli: "grok", health: "normal", runtime: "interactive", sessionIdAfterWait: null });
  await harness.runPrompt({ displayPrompt: "新任务", modelPrompt: "新任务", contextTags: [] });
  assert.equal(harness.dispatched.length, 0);
  assert.equal(harness.events.includes("dispose-old-runner"), false);
});

test("the unified entry waits for the current subtask session before acquiring config or dispatching", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sessions: Array<string | null> = [];
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", waitForSubtaskCompact: async (cli, sessionId) => {
    assert.equal(cli, "codex");
    sessions.push(sessionId);
    await gate;
  } });
  const run = harness.runPrompt({ displayPrompt: "续接", modelPrompt: "续接", contextTags: [] });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(sessions, ["previous-session"]);
  assert.equal(harness.dispatched.length, 0);
  release();
  await run;
  assert.equal(harness.dispatched[0].target.sessionId, "previous-session");
});

test("the unified entry repairs ENOENT and uses a fresh session across all execution routes", async () => {
  for (const runtime of ["interactive", "one-shot", "parallel"] as const) {
    const failure = Object.assign(new Error("spawn cli ENOENT"), { code: "ENOENT" });
    const harness = createHarness({ cli: runtime === "interactive" ? "codex" : "opencode", health: "normal", runtime, failures: [failure] });
    await harness.runPrompt({ displayPrompt: "执行", modelPrompt: "原始指令", contextTags: [], preloadedUserMessageId: "old-message", thinkingModeOverride: "high" });
    assert.equal(harness.dispatched.length, 2);
    assert.equal(harness.dispatched[0].target.sessionId, "previous-session");
    assert.equal(harness.dispatched[1].target.sessionId, null);
    assert.equal(harness.dispatched[1].input.preloadedUserMessageId, undefined);
    assert.equal(harness.dispatched[1].input.cliCommandRepairAttempted, true);
    assert.equal(harness.dispatched[1].input.thinkingModeOverride, "high");
    assert.equal(harness.events.filter((event) => event === "persist-command").length, 1);
    assert.deepEqual(harness.events.filter((event) => event === "dispatch" || event === "dispose-old-runner"),
      ["dispatch", "dispose-old-runner", "dispatch"]);
  }
});

test("the unified entry stops when repair is unavailable or its single retry fails", async () => {
  for (const repairResult of [false, true]) {
    const failure = Object.assign(new Error("spawn cli ENOENT"), { code: "ENOENT" });
    const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", failures: [failure, failure], repairResult });
    await assert.rejects(harness.runPrompt({ displayPrompt: "执行", modelPrompt: "执行", contextTags: [], throwOnError: true }), (error) => error === failure);
    assert.equal(harness.dispatched.length, repairResult ? 2 : 1);
    assert.equal(harness.events.filter((event) => event === "persist-command").length, repairResult ? 1 : 0);
  }
});

test("an ENOENT with a usable CLI command does not repair a missing cwd or unrelated file", async () => {
  const failure = Object.assign(new Error("spawn cli ENOENT"), { code: "ENOENT" });
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", failures: [failure], commandUnresolved: false });
  await assert.rejects(harness.runPrompt({ displayPrompt: "执行", modelPrompt: "执行", contextTags: [], throwOnError: true }), (error) => error === failure);
  assert.equal(harness.dispatched.length, 1);
  assert.equal(harness.events.includes("persist-command"), false);
});

test("宿主 PATH 可解析但登录 shell 找不到 Codex 时固定绝对路径并仅重试一次", async () => {
  const failure = new Error("Codex app-server 异常退出（code 127）：zsh:1: command not found: codex");
  const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", failures: [failure], commandUnresolved: false });
  await harness.runPrompt({ displayPrompt: "继续原任务", modelPrompt: "原始指令", contextTags: [], throwOnError: true });
  assert.equal(harness.dispatched.length, 2);
  assert.equal(harness.dispatched[1].input.cliCommandRepairAttempted, true);
  assert.equal(harness.dispatched[1].target.sessionId, null);
  assert.equal(harness.events.filter((event) => event === "persist-command").length, 1);
});

for (const cli of CLI_LIST) {
}

test("startup never activates the first profile when using unmanaged native config", async () => {
  for (const fallbackConfigId of ["first-profile", null]) {
    const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", activeConfigId: null, fallbackConfigId });
    await harness.runPrompt({ displayPrompt: "执行", modelPrompt: "执行", contextTags: [] });
    assert.equal(harness.dispatched.length, 1);
  }
});

test("startup does not adopt a native matched profile when no user selection exists", async () => {
  const harness = createHarness({ cli: "claude", health: "normal", runtime: "interactive", activeConfigId: null,
    loadedActiveConfigId: "native-matched-profile", fallbackConfigId: "first-profile" });
  await harness.runPrompt({ displayPrompt: "执行", modelPrompt: "执行", contextTags: [] });
});


test("the current config dispatches across every CLI runtime", async () => {
  for (const cli of CLI_LIST) {
    for (const runtime of ["interactive", "parallel", "one-shot"] as const) {
      const harness = createHarness({ cli, health: "normal", runtime });
      await harness.runPrompt({ displayPrompt: "读取当前配置", modelPrompt: "读取当前配置", contextTags: [] });
      assert.equal(harness.dispatched.length, 1);
    }
  }
});

test("completed subtask tab binding follows ordinary, provisional, and invalid records", async () => {
  const prompt: PromptRunInput = {
    displayPrompt: "执行子任务", modelPrompt: "执行子任务", contextTags: [],
    taskRole: "subtask", loopTaskId: "parent-loop", loopSubtaskId: "child", loopRound: 2, loopAttemptId: "attempt-1",
  };
  const context = { taskId: "parent-loop", subtaskId: "child", round: 2, attemptId: "attempt-1" };
  const ordinary = { id: "parent-loop", workspaceKey: "test-workspace", status: "running", schedulingMode: "event_driven" };
  const cases: Array<{
    name: string;
    taskRecord: object | null;
    input: PromptRunInput;
    binding: { context: unknown; provisional: boolean };
  }> = [
    { name: "ordinary", taskRecord: ordinary, input: prompt, binding: { context, provisional: false } },
    { name: "missing-record", taskRecord: null, input: prompt, binding: { context, provisional: true } },
    { name: "workspace-mismatch", taskRecord: { ...ordinary, workspaceKey: "other-workspace" }, input: prompt, binding: { context: null, provisional: false } },
    { name: "main-role", taskRecord: ordinary, input: { ...prompt, taskRole: "main" }, binding: { context: null, provisional: false } },
    { name: "missing-round", taskRecord: ordinary, input: { ...prompt, loopRound: 0 }, binding: { context: null, provisional: false } },
  ];
  const seen: string[] = [];
  for (const item of cases) {
    const harness = createHarness({ cli: "codex", health: "normal", runtime: "interactive", taskRecord: item.taskRecord });
    assert.equal(harness.completedLoopSubtaskTabBinding, resolveCompletedLoopSubtaskTabBinding, "夹具故障: 终态标签必须接入真实 resolveCompletedLoopSubtaskTabBinding");
    await harness.runPrompt(item.input);
    assert.equal(harness.dispatched.length, 1, item.name);
    assert.deepEqual(harness.terminalBindings, [item.binding], item.name);
    seen.push(JSON.stringify(item.binding));
  }
  assert.equal(new Set(seen).size >= 3, true);
});

for (const schedulingMode of ["classic", "event_driven"]) {
  test(`${schedulingMode} 以派发时的设置和写入冲突为准，保留原消息和执行根`, async () => {
    const cwd = "/workspace/project";
    const member = { id: "child", status: "running", writeFiles: ["src/main.ts"] };
    const peer = { id: "peer", status: "pending", writeFiles: [".\\SRC"] };
    const taskRecord = { id: "parent", workspaceKey: "test-workspace", status: "running", schedulingMode,
      worktreeEnabled: false, subTasks: [member, peer] };
    const harness = createHarness({ cli: "codex", runtime: "interactive", health: "normal",
      taskRecord, workspaceCwd: cwd, worktreeEnabled: true });
    const input: PromptRunInput = {
      displayPrompt: "只改一行", modelPrompt: "原始任务", contextTags: [], taskRole: "subtask",
      loopTaskId: "parent", loopSubtaskId: member.id, loopRound: 1, executionCwd: "/temporary-root",
    };
    await harness.runPrompt(input);
    peer.status = "completed";
    member.writeFiles = Array.from({ length: 20 }, (_, i) => `src/many/${i}.ts`);
    await harness.runPrompt(input, { prepareModelPrompt: async () => "复杂重构" });
    taskRecord.worktreeEnabled = true;
    peer.status = "running";
    harness.workspaceSettings.worktreeEnabled = false;
    await harness.runPrompt(input);
    assert.deepEqual(harness.dispatched.map(item => item.input.modelPrompt), [
      appendSubtaskWriteRule("原始任务", true, cwd),
      appendSubtaskWriteRule("复杂重构", false, cwd),
      appendWorkspaceWriteRule("原始任务", false, cwd),
    ]);
    for (const { input: actual, executionOptions } of harness.dispatched) {
      assert.equal(actual.displayPrompt, input.displayPrompt);
      assert.equal(executionOptions.cwd, schedulingMode === "classic" ? cwd : input.executionCwd);
    }
  });

  test(`${schedulingMode} 旧任务沿用当前开关，缺失、跨工作区和主任务不注入子任务提示`, async () => {
    const task = { id: "parent", workspaceKey: "test-workspace", status: "running", schedulingMode, subTasks: [] };
    for (const taskRecord of [task, null, { ...task, workspaceKey: "other" }]) {
      const harness = createHarness({ cli: "codex", runtime: "interactive", health: "normal",
        taskRecord, worktreeEnabled: true });
      const input: PromptRunInput = { displayPrompt: "执行", modelPrompt: "执行", contextTags: [],
        loopTaskId: "parent", loopSubtaskId: "child", executionCwd: "/work", taskRole: "subtask" };
      await harness.runPrompt(input);
      assert.equal(harness.dispatched[0]?.input.modelPrompt, taskRecord === task ? appendSubtaskWriteRule("执行", false) : "执行");
      if (taskRecord === task) {
        await harness.runPrompt({ ...input, taskRole: "main", loopSubtaskId: undefined });
        assert.equal(harness.dispatched[1]?.input.modelPrompt, "执行");
      }
    }
  });
}

test("Vibe 写委派使用宿主结论，保留显示原文及已有权限", async () => {
  const cwd = "/workspace/project";
  for (const [enabled, conflict] of [[true, true], [true, false], [false, true]]) {
    const harness = createHarness({ cli: "codex", runtime: "interactive", health: "normal",
      workspaceCwd: cwd, worktreeEnabled: enabled });
    harness.tabs[0].sessionId = null;
    harness.tabs[0].sessionIdByCli = {};
    const vibeChild: NonNullable<PromptRunInput["vibeChild"]> = {
      workspaceKey: "test-workspace", configId: "selected-config", permission: "write",
      boundary: { kind: "workspace-write", writableRoots: [cwd] }, requiresSessionVerification: true,
      siblingWriteConflict: conflict, recheckGrant: async () => undefined, verifyBeforeSend: async () => undefined,
      onWaitingUser: () => undefined, onStarted: () => undefined,
    };
    await harness.runPrompt({ displayPrompt: "委派原文", modelPrompt: "继续本任务", vibeChild, contextTags: [] });
    const sent = harness.dispatched[0].input;
    assert.equal(sent.displayPrompt, "委派原文");
    assert.equal(sent.vibeChild, vibeChild);
    assert.equal(sent.modelPrompt, enabled
      ? appendSubtaskWriteRule("继续本任务", conflict, cwd)
      : appendWorkspaceWriteRule("继续本任务", false, cwd));
  }
});
