import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  handlePanelMessageWithDeps,
} = require("../../sessionMessageHandlers") as typeof import("../../sessionMessageHandlers");
const {
  buildOpenCodeRunFailureMessage,
  parseOpenCodeRunOutput,
} = require("../../cli/commandRunner") as typeof import("../../cli/commandRunner");
const {
  buildHiddenRetryFailureMessage,
} = require("../../hiddenRetry") as typeof import("../../hiddenRetry");
const {
  hasAssistantFinalConclusionAfterMessage,
} = require("../../finalConclusion") as typeof import("../../finalConclusion");

import type {
  ConversationTabRecordForPanel,
  PanelMessageHandlerDeps,
  PromptRunInputForPanel,
} from "../../sessionMessageHandlers";
import { CLI_LIST, type CliName, type InteractiveMode, type MacTaskShell, type ThinkingMode } from "../../cli/types";
import type { CliEnabledByName, ToolSettingsState } from "../../toolSettings";
import type { ChatMessage, PanelMessage } from "../../webview/types";
import type { WorkspaceSettings } from "../../workspaceSettingsStore";
import { buildSystemLoopPlusAcceptancePlanSnapshot } from "../../loopPlusAcceptancePlan";

type SentPromptRun = {
  input: PromptRunInputForPanel;
  options?: { targetTabId?: string | null };
};

type SentLoopPromptRun = {
  input: PromptRunInputForPanel;
  options: Parameters<PanelMessageHandlerDeps["runLoopPrompt"]>[1];
};

type WakeLoopMainCall = {
  context: Parameters<PanelMessageHandlerDeps["maybeWakeLoopMainAfterSubtaskContinuation"]>[0];
  options: Parameters<PanelMessageHandlerDeps["maybeWakeLoopMainAfterSubtaskContinuation"]>[1];
};

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (error: Error) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

type SendPromptHarness = {
  deps: PanelMessageHandlerDeps;
  calls: {
    ensured: number;
    postPanelState: number;
    savedSettings: WorkspaceSettings[];
    statusUpdates: number;
    activeTabSwitches: string[];
    interactiveModes: Array<{ cli: CliName; mode: InteractiveMode }>;
    promptHistory: Array<{ prompt: string; cli: CliName }>;
    promptTargets: Array<string | null>;
    preloaded: Array<{ input: PromptRunInputForPanel; target: { tabId: string; cli: CliName; sessionId: string | null } }>;
    runPrompt: SentPromptRun[];
    runLoopPrompt: SentLoopPromptRun[];
    wakeMain: WakeLoopMainCall[];
    stoppedTabs: Array<string | null>;
    toolSettingsPatches: Array<Partial<ToolSettingsState>>;
    configApplyWaits: CliName[];
    configSyncRetryDelays: number[];
    webviewErrors: string[];
  };
  state: {
    currentCli: CliName;
    workspaceSettings: WorkspaceSettings;
    waitForConfigApply: ((cli: CliName) => Promise<boolean>) | null;
  };
};

function buildOpenCodeSmokeError(output: ReturnType<typeof parseOpenCodeRunOutput>): string {
  return buildOpenCodeRunFailureMessage(
    output,
    "OpenCode exited successfully, but did not return an assistant answer. Check the OpenCode provider/model config or run `opencode run --format json` to verify it.",
  );
}

function appendOpenCodeSmokeResult(
  messages: ChatMessage[],
  stdout: string,
  stderr: string,
): void {
  const userMessageId = "user-preloaded";
  const output = parseOpenCodeRunOutput(stdout, stderr);
  if (output.finalText) {
    messages.push({
      id: "assistant-final",
      role: "assistant",
      content: output.finalText,
      createdAt: 200,
    });
  }
  if (!hasAssistantFinalConclusionAfterMessage(messages, userMessageId, { fallbackCreatedAt: 100 })) {
    messages.push({
      id: "system-opencode-empty-output",
      role: "system",
      content: buildOpenCodeSmokeError(output),
      createdAt: 200,
    });
  }
}

function createSendPromptHarness(cli: CliName = "opencode"): SendPromptHarness {
  const tab: ConversationTabRecordForPanel = {
    id: "tab-opencode-smoke",
    cli,
    sessionId: null,
    sessionIdByCli: {},
    createdAt: 100,
  };
  const calls: SendPromptHarness["calls"] = {
    ensured: 0,
    postPanelState: 0,
    savedSettings: [],
    statusUpdates: 0,
    activeTabSwitches: [],
    interactiveModes: [],
    promptHistory: [],
    promptTargets: [],
    preloaded: [],
    runPrompt: [],
    runLoopPrompt: [],
    wakeMain: [],
    stoppedTabs: [],
    toolSettingsPatches: [],
    configApplyWaits: [],
    configSyncRetryDelays: [],
    webviewErrors: [],
  };
  const state: SendPromptHarness["state"] = {
    currentCli: "codex",
    workspaceSettings: {},
    waitForConfigApply: null,
  };
  const persistWorkspaceSettings = (settings: WorkspaceSettings): void => {
    const snapshot: WorkspaceSettings = { ...settings };
    if (settings.interactiveModeByCli) {
      snapshot.interactiveModeByCli = { ...settings.interactiveModeByCli };
    }
    calls.savedSettings.push(snapshot);
    state.workspaceSettings = settings;
  };

  const deps: PanelMessageHandlerDeps = {
    readStoredToolSettings: () => ({}),
    ensureWorkspaceSessionStore: () => {
      calls.ensured += 1;
    },
    postPanelState: async () => {
      calls.postPanelState += 1;
    },
    sendSessionMessagesToPanel: () => undefined,
    getCurrentCli: () => state.currentCli,
    setCurrentCliValue: (cli) => {
      state.currentCli = cli;
    },
    getCurrentSessionId: () => null,
    showWebviewError: (_title, detail) => {
      calls.webviewErrors.push(String(detail));
    },
    inspectModelManagerState: async () => undefined,
    getActiveConversationTabBinding: () => null,
    setCurrentCli: async (cli) => {
      state.currentCli = cli;
    },
    setCurrentCliFromPanelSelection: async (cli) => {
      state.currentCli = cli;
    },
    getWorkspaceInteractiveMode: (cli) => state.workspaceSettings.interactiveModeByCli?.[cli] ?? "coding",
    disposeInteractiveRunnerIfUnused: () => undefined,
    syncCurrentSessionWithActiveTab: () => null,
    getActiveConfigIdForCli: () => "config-opencode",
    selectCliModel: () => undefined,
    addCliModel: () => null,
    renameCliModel: () => null,
    deleteCliModel: () => undefined,
    moveCliModel: () => null,
    repairSupersededLocalSession: (_cli, sessionId) => sessionId,
    findConversationTabIdBySession: () => null,
    setActiveConversationTab: (tabId) => {
      calls.activeTabSwitches.push(tabId);
      return tabId === tab.id ? { cli: tab.cli, sessionId: tab.sessionId } : null;
    },
    updateStatusBar: () => {
      calls.statusUpdates += 1;
    },
    getWorkspaceSettings: () => state.workspaceSettings,
    saveWorkspaceSettings: persistWorkspaceSettings,
    addConversationTab: () => null,
    startNewSession: () => undefined,
    getConversationTabById: (tabId) => (tabId === tab.id ? tab : null),
    hasAnyTaskRunning: () => false,
    disposeAllInteractiveRunners: () => undefined,
    maybePromptInstallOnCliGroupSwitch: async () => undefined,
    closeConversationTabAndRefreshPanel: async () => undefined,
    confirm: async () => true,
    disposeInteractiveRunnerSession: () => undefined,
    deleteSession: () => undefined,
    detachConversationTabsFromSession: () => undefined,
    loadSessionMessages: () => [],
    getSessionLoadError: () => undefined,
    postWebviewMessage: () => undefined,
    clearAllSessions: () => undefined,
    clearPromptHistory: () => undefined,
    setPromptHistoryFavorite: () => undefined,
    setPromptHistoryGlobal: () => undefined,
    setWorkspaceInteractiveModeForCli: (cli, mode) => {
      calls.interactiveModes.push({ cli, mode });
      state.workspaceSettings.interactiveModeByCli = {
        ...(state.workspaceSettings.interactiveModeByCli ?? {}),
        [cli]: mode,
      };
      persistWorkspaceSettings(state.workspaceSettings);
    },
    resetConversationTabSession: async () => undefined,
    getConfigManagerPanel: () => undefined,
    applyConfigById: async () => "applied",
    waitForConfigApply: (cli) => {
      calls.configApplyWaits.push(cli);
      return state.waitForConfigApply ? state.waitForConfigApply(cli) : Promise.resolve(true);
    },
    waitForConfigRetryDelay: async (milliseconds) => {
      calls.configSyncRetryDelays.push(milliseconds);
    },
    readCliRules: async () => "",
    writeCliRules: async () => undefined,
    normalizeRuleTargets: (targets) => targets ?? [],
    isThinkingMode: (value: unknown): value is ThinkingMode => (
      value === "off" || value === "on" || value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "ultra" || value === "max"
    ),
    normalizeThinkingModeForCli: (_cli, mode) => mode,
    setCliModelThinkingMode: () => undefined,
    getSelectedCliModel: () => null,
    getSelectedLoopCliModel: () => null,
    isInteractiveMode: (value: unknown): value is InteractiveMode => (
      value === "coding" || value === "plan" || value === "loop" || value === "loop_plus"
    ),
    normalizeVisibleInteractiveMode: (mode) => mode,
    loadModelStore: () => undefined,
    isCliName: (value: string): value is CliName => (
      value === "codex" || value === "claude" || value === "opencode"
    ),
    reloadStoredToolSettings: () => undefined,
    updateStoredToolSettings: (patch) => {
      calls.toolSettingsPatches.push(patch);
      return true;
    },
    isMacTaskShell: (value: unknown): value is MacTaskShell => value === "zsh" || value === "bash",
    confirmAndInitializeWorkspaceHarness: async () => true,
    installCodeGraphForWorkspace: async () => undefined,
    resolveWorkspaceDropPaths: (uris) => uris,
    hasWorkspaceFolder: () => false,
    pickWorkspacePaths: async () => undefined,
    persistCliCommand: async () => undefined,
    appendUserMessageForCli: () => undefined,
    runContextCompactionCommand: async () => undefined,
    openLoopGroupChatPanel: async () => undefined,
    getActiveConversationTabId: () => tab.id,
    getActiveConversationTab: () => tab,
    resolveLoopSubtaskConversationContext: () => null,
    buildPromptWithAutoContext: (prompt) => ({ modelPrompt: prompt, contextTags: [] }),
    maybeInjectLongTermMemoryForPrompt: (_displayPrompt, modelPrompt) => modelPrompt,
    resolveCodexImagePathsForPrompt: async () => [],
    getLatestLoopRoundRunRecord: () => null,
    recordPromptHistory: (prompt, cli) => {
      calls.promptHistory.push({ prompt, cli });
    },
    resolvePromptRunTarget: (tabId) => {
      calls.promptTargets.push(tabId);
      return tabId === tab.id ? { tabId: tab.id, cli: tab.cli, sessionId: tab.sessionId } : null;
    },
    preloadUserMessageForPrompt: (input, target) => {
      calls.preloaded.push({ input, target });
      return { ...input, preloadedUserMessageId: "user-preloaded" };
    },
    runLoopPrompt: async (input, options) => {
      calls.runLoopPrompt.push({ input, options });
    },
    runPrompt: async (input, options) => {
      calls.runPrompt.push({ input, options });
    },
    maybeWakeLoopMainAfterSubtaskContinuation: async (context, options) => {
      calls.wakeMain.push({ context, options });
    },
    resolveLoopResumeTaskFromPrompt: () => null,
    isLoopResumePrompt: () => false,
    stopRunForTab: (tabId) => {
      calls.stoppedTabs.push(tabId);
    },
  };

  return { deps, calls, state };
}

test("department prompts never fall through when explicit or inherited on the target CLI", async () => {
  for (const explicit of [false, true]) {
    const h = createSendPromptHarness("opencode");
    h.state.workspaceSettings.interactiveModeByCli = { opencode: "department" };
    h.deps.isInteractiveMode = (value): value is InteractiveMode => ["coding", "loop", "loop_plus", "department"].includes(String(value));
    await handlePanelMessageWithDeps({ type: "sendPrompt", prompt: "部门目标", ...(explicit ? { interactiveMode: "department" as const } : {}) }, h.deps);
    assert.equal(h.calls.runPrompt.length, 0); assert.equal(h.calls.runLoopPrompt.length, 0);
    assert.equal(h.calls.preloaded.length, 0); assert.match(h.calls.webviewErrors[0], /模式已退役/);
  }
});

test("routes AI-dialogue OpenCode sendPrompt payload through coding runPrompt", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  const message: Extract<PanelMessage, { type: "sendPrompt" }> = {
    type: "sendPrompt",
    prompt: "hi",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
    model: undefined,
    preserveActiveTab: false,
  };

  await handlePanelMessageWithDeps(message, deps);

  assert.equal(calls.ensured, 1);
  assert.deepEqual(calls.activeTabSwitches, [], "sending in the active tab must preserve its selected mode");
  assert.equal(state.currentCli, "opencode");
  assert.deepEqual(calls.savedSettings, [
    { currentCli: "opencode" },
    {
      currentCli: "opencode",
      interactiveModeByCli: { opencode: "coding" },
    },
  ]);
  assert.deepEqual(calls.interactiveModes, [{ cli: "opencode", mode: "coding" }]);
  assert.deepEqual(calls.promptHistory, [{ prompt: "hi", cli: "opencode" }]);
  assert.deepEqual(calls.promptTargets, ["tab-opencode-smoke"]);
  assert.equal(calls.postPanelState, 1);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(calls.wakeMain.length, 0);
  assert.equal(calls.runPrompt.length, 1);
  assert.deepEqual(calls.runPrompt[0].options, { targetTabId: "tab-opencode-smoke", performanceMode: "vibe" });
  assert.deepEqual(calls.runPrompt[0].input, {
    displayPrompt: "hi",
    modelPrompt: "hi",
    contextTags: [],
    model: undefined,
    imagePaths: undefined,
    preloadedUserMessageId: "user-preloaded",
  });
  assert.equal(calls.preloaded.length, 1);
  assert.equal(calls.preloaded[0].target.cli, "opencode");
});

test("rejects retired mode and configuration-scope payloads without dispatch", async () => {
  const cases: Array<Extract<PanelMessage, { type: "sendPrompt" }>> = [
    { type: "sendPrompt", prompt: "legacy mode", interactiveMode: "department" as InteractiveMode },
    { type: "sendPrompt", prompt: "legacy configuration", departmentConfigurationScope: "workspace:1" } as Extract<PanelMessage, { type: "sendPrompt" }>,
  ];
  for (const message of cases) {
    const { deps, calls } = createSendPromptHarness();
    await handlePanelMessageWithDeps(message, deps);
    assert.equal(calls.runPrompt.length + calls.runLoopPrompt.length, 0);
    assert.equal(calls.preloaded.length, 0);
    assert.match(calls.webviewErrors[0] ?? "", /已退役/);
  }

  const { deps, calls, state } = createSendPromptHarness();
  state.workspaceSettings.interactiveModeByCli = { opencode: "department" as InteractiveMode };
  await handlePanelMessageWithDeps({ type: "sendPrompt", prompt: "legacy saved mode" }, deps);
  assert.equal(calls.runPrompt.length + calls.runLoopPrompt.length, 0);
  assert.equal(calls.preloaded.length, 0);
  assert.match(calls.webviewErrors[0] ?? "", /已退役/);
});

test("ignores stale cross-CLI subtask routing in Vibe mode", async () => {
  const { deps, calls } = createSendPromptHarness();
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "normal vibe prompt",
    interactiveMode: "coding",
    loopSubtaskCli: "claude",
  }, deps);

  assert.deepEqual(calls.webviewErrors, []);
  assert.equal(calls.runPrompt.length, 1);
  assert.equal(calls.runPrompt[0].input.loopSubtaskCli, undefined);
  assert.equal(calls.runPrompt[0].input.loopSubtaskConfigId, undefined);
  assert.deepEqual(calls.configSyncRetryDelays, []);
});

test("sends the displayed Codex tab effort with the next Vibe execution", async () => {
  const { deps, calls } = createSendPromptHarness("codex");
  deps.getActiveConfigIdForCli = () => "codex-config";
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "use the saved tab configuration",
    interactiveMode: "coding",
    model: "executed-model",
    thinkingModeOverride: "xhigh",
  }, deps);

  assert.equal(calls.runPrompt.length, 1);
  assert.equal(calls.runPrompt[0].input.model, "executed-model");
  assert.equal(calls.runPrompt[0].input.thinkingModeOverride, "xhigh");
});

test("retries cross-CLI config synchronization before dispatching Loop", async () => {
  const { deps, calls } = createSendPromptHarness();
  let activeClaudeConfigId: string | null = null;
  deps.getActiveConfigIdForCli = (cli) => cli === "claude" ? activeClaudeConfigId : "config-opencode";
  deps.waitForConfigRetryDelay = async (milliseconds) => {
    calls.configSyncRetryDelays.push(milliseconds);
    activeClaudeConfigId = "claude-live-config";
  };

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run the subtask",
    interactiveMode: "loop",
    loopSubtaskCli: "claude",
  }, deps);

  assert.deepEqual(calls.webviewErrors, []);
  assert.deepEqual(calls.configSyncRetryDelays, [3000]);
  assert.equal(calls.runLoopPrompt.length, 1);
  assert.equal(calls.runLoopPrompt[0].input.loopSubtaskConfigId, "claude-live-config");
  assert.equal(calls.postPanelState, 2);
});

test("does not dispatch Loop when cross-CLI config synchronization exhausts retries", async () => {
  const { deps, calls } = createSendPromptHarness();
  deps.getActiveConfigIdForCli = (cli) => cli === "claude" ? null : "config-opencode";

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run the subtask",
    interactiveMode: "loop",
    loopSubtaskCli: "claude",
  }, deps);

  assert.deepEqual(calls.configSyncRetryDelays, [3000, 3000, 3000]);
  assert.equal(calls.postPanelState, 3);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.deepEqual(calls.webviewErrors, [
    "目标 CLI 配置同步失败（已重试 3 次），暂不能派发子任务；请确认配置可用后重试。",
  ]);
});

test("waits for pending config apply before sending a prompt", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  const configApplyReady = createDeferred<boolean>();
  state.waitForConfigApply = async () => configApplyReady.promise;

  const sendPromptPromise = handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "wait for config",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  await Promise.resolve();
  assert.equal(calls.configApplyWaits.length, 1);
  assert.equal(calls.runPrompt.length, 0);

  configApplyReady.resolve(true);
  await sendPromptPromise;

  assert.deepEqual(calls.configApplyWaits, ["opencode"]);
  assert.equal(calls.runPrompt.length, 1);
  assert.deepEqual(calls.runPrompt[0].options, { targetTabId: "tab-opencode-smoke", performanceMode: "vibe" });
});

test("rechecks a Loop+ resume candidate after config apply before allowing new-root fallback", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  const configApplyReady = createDeferred<boolean>();
  state.waitForConfigApply = async () => configApplyReady.promise;
  let candidateReads = 0;
  deps.resolveLoopResumeTaskFromPrompt = () => {
    candidateReads += 1;
    return candidateReads === 1 ? ({ id: "stale-loop-plus" } as NonNullable<ReturnType<PanelMessageHandlerDeps["resolveLoopResumeTaskFromPrompt"]>>) : null;
  };
  deps.isLoopResumePrompt = () => true;
  let loopPlusEnabled = true;
  deps.readStoredToolSettings = () => ({ loopPlusEnabled });

  const sending = handlePanelMessageWithDeps({ type: "sendPrompt", requestId: "stale-loop-plus",
    prompt: "继续 Loop+", interactiveMode: "loop_plus", tabId: "tab-opencode-smoke", cli: "opencode" }, deps);
  loopPlusEnabled = false;
  configApplyReady.resolve(true);
  await sending;

  assert.equal(candidateReads, 2);
  assert.equal(calls.preloaded.length, 0);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.match(calls.webviewErrors.at(-1) ?? "", /Loop\+已在工具设置中关闭/);
});

test("Loop+ starts without waiting for the full panel refresh and settles its submission", async () => {
  const { deps, calls } = createSendPromptHarness();
  const panelReady = createDeferred();
  const executionDone = createDeferred();
  const receipts: Record<string, unknown>[] = [];
  deps.postPanelState = () => panelReady.promise;
  deps.postWebviewMessage = (message) => { receipts.push(message); };
  const runLoopPrompt = deps.runLoopPrompt;
  deps.runLoopPrompt = async (...args) => {
    await runLoopPrompt(...args);
    await executionDone.promise;
  };
  const submission = handlePanelMessageWithDeps({
    type: "sendPrompt", requestId: "submit-loop-plus", prompt: "立即开始任务",
    interactiveMode: "loop_plus", tabId: "tab-opencode-smoke", cli: "opencode",
  }, deps);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(calls.preloaded.length, 1);
    assert.equal(calls.runLoopPrompt.length, 1, "display refresh must not gate execution");
    assert.deepEqual(receipts, []);
  } finally {
    panelReady.resolve();
    executionDone.resolve();
    await submission;
  }
  assert.deepEqual(receipts, [{
    type: "promptSubmissionSettled", requestId: "submit-loop-plus", tabId: "tab-opencode-smoke",
  }]);
});

test("Loop+ submission settles on early return and execution failure", async () => {
  for (const failure of ["disabled", "execution"] as const) {
    const { deps, calls } = createSendPromptHarness();
    const receipts: Record<string, unknown>[] = [];
    deps.postWebviewMessage = (message) => { receipts.push(message); };
    if (failure === "disabled") {
      deps.readStoredToolSettings = () => ({ cliEnabledByName: { opencode: false } });
    } else {
      deps.runLoopPrompt = async () => { throw new Error("启动失败"); };
    }
    const submission = handlePanelMessageWithDeps({
      type: "sendPrompt", requestId: failure, prompt: "等待失败回执",
      interactiveMode: "loop_plus", tabId: "tab-opencode-smoke", cli: "opencode",
    }, deps);
    if (failure === "execution") await assert.rejects(submission, /启动失败/);
    else await submission;
    assert.equal(calls.runPrompt.length, 0);
    assert.deepEqual(receipts, [{
      type: "promptSubmissionSettled", requestId: failure, tabId: "tab-opencode-smoke",
    }]);
  }
});

test("Vibe publishes its bubble before a slow full refresh and keeps the submission receipt until execution ends", async () => {
  const { deps, calls } = createSendPromptHarness();
  const panelReady = createDeferred();
  const executionDone = createDeferred();
  const order: string[] = [];
  const receipts: Record<string, unknown>[] = [];
  deps.postPanelState = () => { order.push("refresh"); return panelReady.promise; };
  deps.postWebviewMessage = (message) => { receipts.push(message); };
  const preload = deps.preloadUserMessageForPrompt;
  deps.preloadUserMessageForPrompt = (input, target, options) => {
    order.push("bubble");
    assert.equal(options?.messageId, "vibe-request");
    return preload(input, target, options);
  };
  const run = deps.runPrompt;
  deps.runPrompt = async (...args) => {
    order.push("run");
    await run(...args);
    await executionDone.promise;
  };
  const submission = handlePanelMessageWithDeps({ type: "sendPrompt", requestId: "vibe-request",
    prompt: "立即展示 Vibe", interactiveMode: "coding", tabId: "tab-opencode-smoke", cli: "opencode" }, deps);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ["bubble", "refresh", "run"]);
    assert.equal(calls.runPrompt.length, 1);
    assert.deepEqual(receipts, []);
    executionDone.resolve();
    await submission;
    assert.deepEqual(receipts, [{ type: "promptSubmissionSettled", requestId: "vibe-request", tabId: "tab-opencode-smoke" }]);
  } finally {
    panelReady.resolve();
    executionDone.resolve();
    await submission;
  }
});

test("sending Vibe in the active completed Loop conversation preserves the selected mode and native session", async () => {
  for (const previousMode of ["loop", "loop_plus"] as const) {
    const { deps, calls, state } = createSendPromptHarness();
    const tab = deps.getActiveConversationTab()!;
    tab.sessionId = "completed-loop-session";
    tab.sessionIdByCli.opencode = tab.sessionId;
    state.workspaceSettings.interactiveModeByCli = { opencode: "coding" };
    deps.setActiveConversationTab = () => { throw new Error(`must not restore ${previousMode} when the active tab did not change`); };
    await handlePanelMessageWithDeps({ type: "sendPrompt", requestId: `continue-${previousMode}`,
      prompt: "继续处理新需求", interactiveMode: "coding", tabId: tab.id, cli: "opencode" }, deps);
    assert.equal(calls.runPrompt.length, 1);
    assert.equal(calls.runLoopPrompt.length, 0);
    assert.equal(calls.preloaded[0].target.sessionId, "completed-loop-session");
    assert.equal(state.workspaceSettings.interactiveModeByCli.opencode, "coding");
  }
});

test("Vibe dispatch uses the host's current configuration", async () => {
  const { deps, calls } = createSendPromptHarness();
  const receipts: Record<string, unknown>[] = [];
  deps.postWebviewMessage = (message) => { receipts.push(message); };
  const submission = handlePanelMessageWithDeps({ type: "sendPrompt", requestId: "rejected-vibe",
    prompt: "按启动时当前配置执行", interactiveMode: "coding", tabId: "tab-opencode-smoke", cli: "opencode" }, deps);
  await submission;
  assert.equal(calls.preloaded.length, 1);
  assert.equal(calls.runPrompt.length, 1);
  assert.deepEqual(receipts, [{ type: "promptSubmissionSettled", requestId: "rejected-vibe", tabId: "tab-opencode-smoke" }]);
});

test("ordinary and Loop dispatch use the host's current configuration", async () => {
  for (const interactiveMode of ["coding", "loop"] as const) {
    const { deps, calls } = createSendPromptHarness();
    await handlePanelMessageWithDeps({
      type: "sendPrompt", prompt: "使用启动时当前配置", cli: "opencode", interactiveMode,
      tabId: "tab-opencode-smoke",
    }, deps);
    assert.equal(calls.runPrompt.length, interactiveMode === "coding" ? 1 : 0);
    assert.equal(calls.runLoopPrompt.length, interactiveMode === "loop" ? 1 : 0);
    assert.equal(calls.promptHistory.length, 1);
    assert.equal(calls.preloaded.length, 1);
    assert.equal(calls.webviewErrors.length, 0);
  }
});

test("configuration snapshots are not forwarded to ordinary or Loop execution", async () => {
  for (const interactiveMode of ["coding", "loop"] as const) {
    const { deps, calls } = createSendPromptHarness();
    await handlePanelMessageWithDeps({
      type: "sendPrompt", prompt: "按启动时当前配置执行", cli: "opencode", interactiveMode,
      tabId: "tab-opencode-smoke",
    }, deps);
    const dispatched = interactiveMode === "coding" ? calls.runPrompt : calls.runLoopPrompt;
    assert.equal(dispatched.length, 1);
    assert.equal("configSelections" in dispatched[0].input, false);
  }
});

test("skips prompt history when a queued prompt was already recorded", async () => {
  const { deps, calls } = createSendPromptHarness();

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "queued follow-up",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
    skipPromptHistory: true,
  }, deps);

  assert.deepEqual(calls.promptHistory, []);
  assert.equal(calls.postPanelState, 1);
  assert.equal(calls.runPrompt.length, 1);
  assert.equal(calls.runPrompt[0].input.displayPrompt, "queued follow-up");
});

test("routes OpenCode Loop through runLoopPrompt using the generic model as main/subtask fallback", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run the loop",
    interactiveMode: "loop",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
    model: "provider/general-model",
  }, deps);

  assert.equal(state.currentCli, "opencode");
  assert.equal(state.workspaceSettings.interactiveModeByCli?.opencode, "loop");
  assert.deepEqual(calls.interactiveModes, [{ cli: "opencode", mode: "loop" }]);
  assert.equal(calls.runPrompt.length, 0);
  assert.equal(calls.runLoopPrompt.length, 1);
  assert.deepEqual(calls.runLoopPrompt[0].options, {
    targetTabId: "tab-opencode-smoke",
    resumeTaskId: null,
    resumeRequested: false,
  });
  assert.deepEqual(calls.runLoopPrompt[0].input, {
    displayPrompt: "run the loop",
    modelPrompt: "run the loop",
    contextTags: [],
    model: "provider/general-model",
    loopMainModel: "provider/general-model",
    loopSubtaskModel: "provider/general-model",
    imagePaths: undefined,
    preloadedUserMessageId: "user-preloaded",
  });
  assert.equal(calls.wakeMain.length, 0);
  assert.equal(calls.postPanelState, 1);
});

test("routes Codex Loop with explicit main and subtask model payload fields", async () => {
  const { deps, calls } = createSendPromptHarness("codex");
  const message = {
    type: "sendPrompt",
    prompt: "run dual-model loop",
    interactiveMode: "loop",
    tabId: "tab-opencode-smoke",
    cli: "codex",
    model: "  gpt-5.3-codex  ",
    loopMainModel: "  gpt-5.3-codex-main  ",
    loopSubtaskModel: "  gpt-5.3-codex-subtask  ",
    loopMainThinkingMode: "high",
    loopSubtaskThinkingMode: "low",
  } as unknown as PanelMessage;

  await handlePanelMessageWithDeps(message, deps);

  assert.equal(calls.runLoopPrompt.length, 1);
  assert.deepEqual(calls.runLoopPrompt[0].input, {
    displayPrompt: "run dual-model loop",
    modelPrompt: "run dual-model loop",
    contextTags: [],
    model: "gpt-5.3-codex-main",
    loopMainModel: "gpt-5.3-codex-main",
    loopSubtaskModel: "gpt-5.3-codex-subtask",
    loopMainThinkingMode: "high",
    loopSubtaskThinkingMode: "low",
    imagePaths: undefined,
    preloadedUserMessageId: "user-preloaded",
  });
});

for (const childCli of ["pi", "codex"] as const) {
  for (const mode of ["fullstack", "split"] as const) {
    test(`Pi Loop+ forwards the ${mode} route to ${childCli} without a backend CLI override`, async () => {
      const { deps, calls } = createSendPromptHarness("pi");
      const roleFields = mode === "fullstack"
        ? {
          loopSubtaskFullstackCli: childCli,
          loopSubtaskFullstackConfigId: "child-profile",
          loopSubtaskFullstackModel: "provider/child",
          loopSubtaskFullstackThinkingMode: "max" as const,
        }
        : {
          loopSubtaskFrontendCli: childCli,
          loopSubtaskFrontendConfigId: "child-profile",
          loopSubtaskFrontendModel: "provider/child",
          loopSubtaskFrontendThinkingMode: "max" as const,
        };

      await handlePanelMessageWithDeps({
        type: "sendPrompt",
        prompt: "派发编写工作区文件的子任务",
        interactiveMode: "loop_plus",
        tabId: "tab-opencode-smoke",
        cli: "pi",
        loopSubtaskMode: mode,
        loopMainModel: "provider/main",
        loopMainThinkingMode: "xhigh",
        loopSubtaskModel: "provider/backend",
        loopSubtaskThinkingMode: "medium",
        ...roleFields,
      }, deps);

      assert.equal(calls.runLoopPrompt.length, 1);
      const { input } = calls.runLoopPrompt[0];
      assert.equal(input.model, "provider/main");
      assert.equal(input.loopSubtaskMode, mode);
      assert.equal(input.loopMainThinkingMode, "xhigh");
      assert.equal(input.loopSubtaskModel, "provider/backend");
      assert.equal(input.loopSubtaskThinkingMode, "medium");
      for (const [key, expected] of Object.entries(roleFields)) {
        assert.equal(input[key as keyof PromptRunInputForPanel], expected, key);
      }
    });
  }
}

test("Loop+ normalizes frontend thinking for the Pi child CLI", async () => {
  const { deps, calls } = createSendPromptHarness("codex");
  const resolvedClis: string[] = [];
  deps.normalizeThinkingModeForCli = (cli, mode) => {
    resolvedClis.push(cli);
    return cli === "pi" ? mode : "high";
  };
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "验证 Pi 前端路由",
    interactiveMode: "loop_plus",
    cli: "codex",
    tabId: "tab-opencode-smoke",
    loopSubtaskMode: "split",
    loopSubtaskFrontendCli: "pi",
    loopSubtaskFrontendConfigId: "pi-profile",
    loopSubtaskFrontendModel: "provider/frontend",
    loopSubtaskFrontendThinkingMode: "xhigh",
  }, deps);
  assert.equal(calls.runLoopPrompt.length, 1);
  const { input } = calls.runLoopPrompt[0];
  assert.equal(input.loopSubtaskFrontendCli, "pi");
  assert.equal(input.loopSubtaskFrontendConfigId, "pi-profile");
  assert.equal(input.loopSubtaskFrontendModel, "provider/frontend");
  assert.equal(input.loopSubtaskFrontendThinkingMode, "xhigh");
  assert.deepEqual(resolvedClis, ["pi"]);
});

for (const cli of ["codex", "grok", "dsh", "kimi-code", "zcode", "pi"] as const) {
  for (const interactiveMode of ["loop", "loop_plus"] as const) {
    test(`${cli} ${interactiveMode} retains separate role model and thinking snapshots`, async () => {
      const { deps, calls } = createSendPromptHarness(cli);
      await handlePanelMessageWithDeps({
        type: "sendPrompt", prompt: "验证角色参数", interactiveMode, cli,
        tabId: "tab-opencode-smoke", model: "main-model", loopMainModel: "main-model", loopSubtaskModel: "child-model",
        loopMainThinkingMode: "high", loopSubtaskThinkingMode: "low",
      } as PanelMessage, deps);
      assert.equal(calls.runLoopPrompt.length, 1);
      const input = calls.runLoopPrompt[0].input;
      assert.equal(input.loopMainModel, "main-model");
      assert.equal(input.loopSubtaskModel, "child-model");
      assert.equal(input.loopMainThinkingMode, "high");
      assert.equal(input.loopSubtaskThinkingMode, "low");
    });
  }
}

test("falls back Codex Loop role models to the legacy generic model payload", async () => {
  const { deps, calls } = createSendPromptHarness("codex");

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run fallback loop",
    interactiveMode: "loop",
    tabId: "tab-opencode-smoke",
    cli: "codex",
    model: "  gpt-5.3-codex  ",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 1);
  assert.deepEqual(calls.runLoopPrompt[0].input, {
    displayPrompt: "run fallback loop",
    modelPrompt: "run fallback loop",
    contextTags: [],
    model: "gpt-5.3-codex",
    loopMainModel: "gpt-5.3-codex",
    loopSubtaskModel: "gpt-5.3-codex",
    imagePaths: undefined,
    preloadedUserMessageId: "user-preloaded",
  });
});

test("routes DSH role models and thinking modes through Loop and Loop+", async () => {
  for (const interactiveMode of ["loop", "loop_plus"] as const) {
    const { deps, calls, state } = createSendPromptHarness("dsh");
    state.currentCli = "dsh";
    deps.isCliName = (value: string): value is CliName => (
      value === "codex" || value === "claude" || value === "opencode" || value === "grok" || value === "dsh"
    );
    deps.getSelectedCliModel = () => "dsh-default";
    deps.getSelectedLoopCliModel = (_cli, role) => role === "main" ? "dsh-main" : "dsh-subtask";
    deps.getSelectedLoopThinkingMode = (_cli, role, model) => (
      role === "main" && model === "dsh-main" ? "high" : "max"
    );

    await handlePanelMessageWithDeps({
      type: "sendPrompt",
      prompt: `run DSH ${interactiveMode}`,
      interactiveMode,
      contextOptions: {
        includeCurrentFile: false,
        includeSelection: false,
      },
      tabId: "tab-opencode-smoke",
      cli: "dsh",
    }, deps);

    const dispatch = calls.runLoopPrompt[0];
    assert.ok(dispatch, `${interactiveMode} dispatches to its orchestration runner`);
    assert.equal(dispatch.input.model, "dsh-main");
    assert.equal(dispatch.input.loopMainModel, "dsh-main");
    assert.equal(dispatch.input.loopSubtaskModel, "dsh-subtask");
    assert.equal(dispatch.input.loopMainThinkingMode, "high");
    assert.equal(dispatch.input.loopSubtaskThinkingMode, "max");
    if (interactiveMode === "loop_plus") {
      assert.equal(calls.runLoopPrompt[0]?.options.schedulingMode, "event_driven");
    }
  }
});

test("routes OpenCode Loop with selected main and subtask models", async () => {
  const { deps, calls } = createSendPromptHarness("opencode");
  deps.getSelectedLoopCliModel = (_cli, role) => role === "main"
    ? "opencode-main-model"
    : "opencode-subtask-model";

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run opencode loop",
    interactiveMode: "loop",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runPrompt.length, 0);
  assert.equal(calls.runLoopPrompt.length, 1);
  assert.deepEqual(calls.runLoopPrompt[0].input, {
    displayPrompt: "run opencode loop",
    modelPrompt: "run opencode loop",
    contextTags: [],
    model: "opencode-main-model",
    loopMainModel: "opencode-main-model",
    loopSubtaskModel: "opencode-subtask-model",
    imagePaths: undefined,
    preloadedUserMessageId: "user-preloaded",
  });
});

test("falls back OpenCode Loop subtask model to the main model when unset", async () => {
  const { deps, calls } = createSendPromptHarness("opencode");
  deps.getSelectedLoopCliModel = (_cli, role) => role === "main" ? "opencode-main-model" : null;

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run opencode loop fallback",
    interactiveMode: "loop",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 1);
  assert.deepEqual(calls.runLoopPrompt[0].input, {
    displayPrompt: "run opencode loop fallback",
    modelPrompt: "run opencode loop fallback",
    contextTags: [],
    model: "opencode-main-model",
    loopMainModel: "opencode-main-model",
    loopSubtaskModel: "opencode-main-model",
    imagePaths: undefined,
    preloadedUserMessageId: "user-preloaded",
  });
});

test("ignores retired Loop subtask thinking cap updates", async () => {
  const { deps, calls, state } = createSendPromptHarness();

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "loopSubtaskMaxThinkingMode",
    value: "ultra",
  }, deps);

  assert.deepEqual(calls.toolSettingsPatches, []);
  assert.deepEqual(state.workspaceSettings, {});
  assert.equal(calls.postPanelState, 0);
});

test("ignores retired implicit-subagents updates without persisting settings", async () => {
  const { deps, calls, state } = createSendPromptHarness();

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "multiAgentEnabled",
    value: false,
  }, deps);

  assert.deepEqual(calls.toolSettingsPatches, []);
  assert.deepEqual(state.workspaceSettings, {});
  assert.deepEqual(calls.savedSettings, []);
  assert.equal(calls.postPanelState, 0);
});

test("persists CLI availability, moves new selections, and rolls back a failed save", async () => {
  const { deps, calls, state } = createSendPromptHarness("codex");
  let stored: ToolSettingsState = {};
  const published: CliEnabledByName[] = [];
  const retargets: Array<CliName | null> = [];
  deps.isCliName = (value: string): value is CliName => (CLI_LIST as readonly string[]).includes(value);
  deps.readStoredToolSettings = () => stored;
  deps.updateStoredToolSettings = (patch) => {
    calls.toolSettingsPatches.push(patch);
    stored = {
      ...stored,
      ...patch,
      ...(patch.cliEnabledByName
        ? { cliEnabledByName: { ...stored.cliEnabledByName, ...patch.cliEnabledByName } }
        : {}),
    };
    return true;
  };
  deps.publishCliEnabled = (map) => {
    published.push({ ...map });
  };
  deps.retargetDisabledLoopSubtaskSelections = (cli) => {
    retargets.push(cli);
  };

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "cliEnabled.codex",
    value: false,
  }, deps);
  assert.equal(state.currentCli, "claude");
  assert.deepEqual(stored.cliEnabledByName, { codex: false });
  assert.deepEqual(retargets, ["claude"]);
  assert.deepEqual(published[0], { codex: false });

  for (const cli of ["claude", "opencode", "grok"] as const) {
    await handlePanelMessageWithDeps({
      type: "updateSetting",
      key: `cliEnabled.${cli}`,
      value: false,
    }, deps);
  }
  assert.equal(state.currentCli, "dsh");
  assert.deepEqual(stored.cliEnabledByName, {
    codex: false,
    claude: false,
    opencode: false,
    grok: false,
  });

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "cliEnabled.claude",
    value: true,
  }, deps);
  assert.equal(state.currentCli, "dsh");
  assert.equal(stored.cliEnabledByName?.claude, true);

  const cliBeforeFailure = state.currentCli;
  const storedBeforeFailure = { ...stored.cliEnabledByName };
  deps.updateStoredToolSettings = () => false;
  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "cliEnabled.claude",
    value: false,
  }, deps);
  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "cliEnabled.not-a-cli",
    value: false,
  }, deps);
  assert.equal(state.currentCli, cliBeforeFailure);
  assert.deepEqual(stored.cliEnabledByName, storedBeforeFailure);

  const errors: string[] = [];
  deps.readStoredToolSettings = () => stored;
  deps.showWebviewError = (_title, detail) => {
    errors.push(String(detail));
  };
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "should not run",
    interactiveMode: "coding",
    contextOptions: { includeCurrentFile: false, includeSelection: false },
    tabId: "tab-opencode-smoke",
    cli: "codex",
    loopSubtaskCli: "grok",
  }, deps);
  assert.equal(calls.runPrompt.length, 0);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.match(errors[0] ?? "", /已关闭/);
});

test("persists human interaction globally", async () => {
  const { deps, calls, state } = createSendPromptHarness();

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "humanInteractionEnabled",
    value: false,
  }, deps);

  assert.deepEqual(calls.toolSettingsPatches, [{ humanInteractionEnabled: false }]);
  assert.deepEqual(state.workspaceSettings, {});
  assert.deepEqual(calls.savedSettings, []);
  assert.equal(calls.postPanelState, 1);
});

test("worktree 开关只更新当前工作区并回传设置", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  state.workspaceSettings = { workspaceMemoryEnabled: true };
  for (const enabled of [true, false]) {
    await handlePanelMessageWithDeps({ type: "updateSetting", key: "worktreeEnabled", value: enabled }, deps);
    assert.equal(state.workspaceSettings.worktreeEnabled, enabled);
    assert.equal(state.workspaceSettings.workspaceMemoryEnabled, true);
  }
  assert.equal(calls.savedSettings.length, 2);
  assert.deepEqual(calls.toolSettingsPatches, []);
  assert.equal(calls.postPanelState, 2);
});

test("worktree 工作区保存失败时提示并保留原配置", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  deps.updateWorkspaceSettings = () => false;
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "worktreeEnabled", value: true }, deps);
  assert.equal(state.workspaceSettings.worktreeEnabled, undefined);
  assert.equal(calls.savedSettings.length, 0);
  assert.equal(calls.webviewErrors.length, 1);
  assert.equal(calls.postPanelState, 1);
});

test("通知开关分别写入全局工具设置，不修改工作区设置", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  for (const key of ["taskCompletionNotifications", "humanInteractionNotifications", "taskCompletionWindowAttention", "humanInteractionWindowAttention"]) {
    await handlePanelMessageWithDeps({ type: "updateSetting", key, value: false }, deps);
  }
  assert.deepEqual(calls.toolSettingsPatches, [
    { taskCompletionNotifications: false },
    { humanInteractionNotifications: false },
    { taskCompletionWindowAttention: false },
    { humanInteractionWindowAttention: false },
  ]);
  assert.deepEqual(state.workspaceSettings, {});
  assert.deepEqual(calls.savedSettings, []);
  assert.equal(calls.postPanelState, 4);
});

test("通知配置拒绝非布尔值并在保存失败后报错和回传真实状态", async () => {
  const { deps, calls } = createSendPromptHarness();
  const errors: unknown[] = [];
  let attempts = 0;
  deps.updateStoredToolSettings = () => { attempts += 1; return false; };
  deps.showWebviewError = (title, detail) => { errors.push({ title, detail }); };
  const keys = ["taskCompletionNotifications", "humanInteractionNotifications", "taskCompletionWindowAttention", "humanInteractionWindowAttention"];
  for (const key of keys) {
    await handlePanelMessageWithDeps({ type: "updateSetting", key, value: "false" }, deps);
  }
  assert.equal(attempts, 0);
  for (const key of keys) {
    await handlePanelMessageWithDeps({ type: "updateSetting", key, value: false }, deps);
  }
  assert.equal(attempts, keys.length);
  assert.deepEqual(errors, keys.map(() => ({ title: "通知设置", detail: "保存通知设置失败，请重试。" })));
  assert.equal(calls.postPanelState, keys.length * 2);
});

test("ignores legacy Codex implicit-subagents updates when persistence is unavailable", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  deps.updateStoredToolSettings = () => false;

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "codexMultiAgentEnabled",
    value: false,
  }, deps);

  assert.deepEqual(state.workspaceSettings, {});
  assert.deepEqual(calls.toolSettingsPatches, []);
  assert.deepEqual(calls.savedSettings, []);
  assert.equal(calls.postPanelState, 0);
});

test("persists automatic compaction globally and removes legacy workspace fields", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  state.workspaceSettings = {
    autoCompactContextAfterRun: true,
    autoCompactContextBeforeRun: true,
  };

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "autoCompactContextAfterRun",
    value: false,
  }, deps);

  assert.deepEqual(calls.toolSettingsPatches, [{ autoCompactContextAfterRun: false }]);
  assert.deepEqual(state.workspaceSettings, {});
  assert.deepEqual(calls.savedSettings, [{}]);
  assert.equal(calls.postPanelState, 1);
});

test("keeps legacy automatic-compaction values when the global save fails", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  state.workspaceSettings = { autoCompactContextAfterRun: false };
  deps.updateStoredToolSettings = () => false;

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "autoCompactContextAfterRun",
    value: true,
  }, deps);

  assert.deepEqual(state.workspaceSettings, { autoCompactContextAfterRun: false });
  assert.deepEqual(calls.savedSettings, []);
  assert.equal(calls.postPanelState, 1);
});

test("persists ultra and declares it in the VS Code thinking settings schema", async () => {
  const { deps, calls, state } = createSendPromptHarness("codex");
  const tabSelections: Array<{ role: string; configId: string | null; thinkingMode?: ThinkingMode }> = [];
  deps.recordConversationTabModelSelection = (role, configId, selection) => {
    tabSelections.push({ role, configId, thinkingMode: selection.thinkingMode });
  };

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "thinkingMode",
    value: "ultra",
  }, deps);

  assert.equal(state.workspaceSettings.thinkingMode, "ultra");
  assert.deepEqual(tabSelections, [{ role: "vibe", configId: "config-opencode", thinkingMode: "ultra" }]);
  assert.deepEqual(calls.savedSettings, [{ thinkingMode: "ultra" }]);
  assert.equal(calls.postPanelState, 1);

  const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
  const properties = manifest.contributes.configuration.properties as Record<string, { enum?: string[]; description?: string }>;
  const expectedThinkingEnums: Record<string, string[]> = {
    "sinitek-cli-tools.thinkingMode": ["off", "low", "medium", "high", "xhigh", "max", "ultra"],
    "sinitek-cli-tools.thinkingModeCodex": ["on", "low", "medium", "high", "xhigh", "max", "ultra"],
    "sinitek-cli-tools.thinkingModeClaude": ["off", "on", "low", "medium", "high", "xhigh", "max", "ultra"],
  };
  Object.entries(expectedThinkingEnums).forEach(([key, expectedValues]) => {
    assert.deepEqual(properties[key].enum, expectedValues, `${key} should end with max then ultra`);
  });

  assert.match(properties["sinitek-cli-tools.thinkingModeClaude"].description ?? "", /xhigh、max、ultra/);
  assert.match(properties["sinitek-cli-tools.thinkingArgs.codex.ultra"].description ?? "", /ultra/);
  assert.match(properties["sinitek-cli-tools.thinkingArgs.claude.ultra"].description ?? "", /ultra/);
});

test("ignores retired final-answer policy setting messages", async () => {
  const { deps, calls } = createSendPromptHarness();

  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "finalAnswerPolicy",
    value: "successful_reply_fallback",
  }, deps);
  await handlePanelMessageWithDeps({
    type: "updateSetting",
    key: "codexFinalAnswerPolicy",
    value: "completed_turn_fallback",
  }, deps);

  assert.deepEqual(calls.toolSettingsPatches, []);
  assert.equal(calls.postPanelState, 0);
});

test("forces a manual OpenCode Loop subtask continuation through coding runPrompt", async () => {
  const { deps, calls } = createSendPromptHarness();
  let runLookup: unknown[] = [];
  deps.getLatestLoopRoundRunRecord = (...args) => {
    runLookup = args;
    return { endedAt: 250 };
  };
  deps.getSelectedLoopCliModel = (_cli, role) => role === "main"
    ? "opencode-main-model"
    : "opencode-subtask-model";
  deps.resolveLoopSubtaskConversationContext = () => ({
    taskId: "task-opencode-loop",
    subtaskId: "subtask-routing",
    round: 2,
    attemptId: "attempt-opencode-2",
  });

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "continue this subtask",
    interactiveMode: "loop",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.deepEqual(calls.interactiveModes, [{ cli: "opencode", mode: "coding" }]);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(calls.runPrompt.length, 1);
  assert.deepEqual(calls.runPrompt[0].input, {
    displayPrompt: "continue this subtask",
    modelPrompt: "continue this subtask",
    contextTags: [],
    model: "opencode-subtask-model",
    loopMainModel: "opencode-main-model",
    loopSubtaskModel: "opencode-subtask-model",
    imagePaths: undefined,
    taskRole: "subtask",
    loopTaskId: "task-opencode-loop",
    loopRound: 2,
    loopSubtaskId: "subtask-routing",
    loopAttemptId: "attempt-opencode-2",
    preloadedUserMessageId: "user-preloaded",
  });
  assert.deepEqual(calls.wakeMain, [{
    context: {
      taskId: "task-opencode-loop",
      subtaskId: "subtask-routing",
      round: 2,
      attemptId: "attempt-opencode-2",
    },
    options: {
      tabId: "tab-opencode-smoke",
      previousRunEndedAt: 250,
      model: "opencode-main-model",
      loopMainModel: "opencode-main-model",
      loopSubtaskModel: "opencode-subtask-model",
    },
  }]);
  assert.deepEqual(runLookup, ["task-opencode-loop", 2, "subtask", "subtask-routing", "attempt-opencode-2"]);
});

test("forces a manual Codex Loop subtask continuation through the subtask model and wakes the main model", async () => {
  const { deps, calls } = createSendPromptHarness("codex");
  deps.resolveLoopSubtaskConversationContext = () => ({
    taskId: "task-codex-loop",
    subtaskId: "subtask-routing",
    round: 2,
  });

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "continue this codex subtask",
    interactiveMode: "loop",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "codex",
    loopMainModel: "planner-main-model",
    loopSubtaskModel: "executor-subtask-model",
    loopMainThinkingMode: "high",
    loopSubtaskThinkingMode: "low",
  }, deps);

  assert.deepEqual(calls.interactiveModes, [{ cli: "codex", mode: "coding" }]);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(calls.runPrompt.length, 1);
  assert.deepEqual(calls.runPrompt[0].input, {
    displayPrompt: "continue this codex subtask",
    modelPrompt: "continue this codex subtask",
    contextTags: [],
    model: "executor-subtask-model",
    loopMainModel: "planner-main-model",
    loopSubtaskModel: "executor-subtask-model",
    loopMainThinkingMode: "high",
    loopSubtaskThinkingMode: "low",
    imagePaths: undefined,
    taskRole: "subtask",
    loopTaskId: "task-codex-loop",
    loopRound: 2,
    loopSubtaskId: "subtask-routing",
    preloadedUserMessageId: "user-preloaded",
  });
  assert.deepEqual(calls.wakeMain, [{
    context: {
      taskId: "task-codex-loop",
      subtaskId: "subtask-routing",
      round: 2,
    },
    options: {
      tabId: "tab-opencode-smoke",
      previousRunEndedAt: 0,
      model: "planner-main-model",
      loopMainModel: "planner-main-model",
      loopSubtaskModel: "executor-subtask-model",
      loopMainThinkingMode: "high",
      loopSubtaskThinkingMode: "low",
    },
  }]);
});

test("saves and clears OpenCode role models through the active config", async () => {
  const { deps, calls } = createSendPromptHarness();
  const updates: Array<{ role: "primary" | "small"; value: string | null; configId: string | null }> = [];
  deps.updateOpenCodeRoleModel = async (role, value, configId) => {
    updates.push({ role, value, configId });
    return null;
  };
  await handlePanelMessageWithDeps({
    type: "updateOpenCodeRoleModel",
    role: "primary",
    value: "provider/main",
    configId: "explicit-opencode",
  }, deps);
  await handlePanelMessageWithDeps({
    type: "updateOpenCodeRoleModel",
    role: "small",
    value: null,
    configId: "explicit-opencode",
  }, deps);
  assert.deepEqual(updates, [
    { role: "primary", value: "provider/main", configId: "explicit-opencode" },
    { role: "small", value: null, configId: "explicit-opencode" },
  ]);
  assert.equal(calls.postPanelState, 2);
});

test("AI-dialogue OpenCode sendPrompt path converts JSON assistant output into a final bubble", async () => {
  const { deps, calls } = createSendPromptHarness();
  const messages: ChatMessage[] = [{
    id: "user-preloaded",
    role: "user",
    content: "hi",
    createdAt: 100,
  }];
  deps.runPrompt = async () => {
    appendOpenCodeSmokeResult(
      messages,
      [
        JSON.stringify({ type: "step_start", part: { type: "step-start" } }),
        JSON.stringify({ type: "part_delta", part: { type: "text", text: "Hello from OpenCode" } }),
        JSON.stringify({ type: "step_finish", part: { type: "step-finish" } }),
      ].join("\n"),
      "",
    );
  };

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "hi",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 0);
  assert.deepEqual(messages.map((message) => ({ role: message.role, content: message.content })), [
    { role: "user", content: "hi" },
    { role: "assistant", content: "Hello from OpenCode" },
  ]);
  assert.equal(hasAssistantFinalConclusionAfterMessage(messages, "user-preloaded"), true);
});

test("AI-dialogue OpenCode sendPrompt path reports empty JSON output without missing-final retry text", async () => {
  const { deps, calls } = createSendPromptHarness();
  const messages: ChatMessage[] = [{
    id: "user-preloaded",
    role: "user",
    content: "hi",
    createdAt: 100,
  }];
  deps.runPrompt = async () => {
    appendOpenCodeSmokeResult(
      messages,
      [
        JSON.stringify({ type: "step_start", part: { type: "step-start" } }),
        JSON.stringify({ type: "step_finish", part: { type: "step-finish" } }),
      ].join("\n"),
      "> build · claude-sonnet-5\n",
    );
  };

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "hi",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].role, "system");
  assert.match(messages[1].content, /OpenCode exited successfully, but did not return an assistant answer/);
  assert.match(messages[1].content, /> build · claude-sonnet-5/);
  assert.doesNotMatch(messages[1].content, /final conclusion bubble|没有产生最终结论气泡|自动继续|Automatic retry|missing-final-conclusion/i);
  assert.equal(hasAssistantFinalConclusionAfterMessage(messages, "user-preloaded"), false);
});

test("AI-dialogue OpenCode sendPrompt path surfaces provider JSON error instead of exit code", async () => {
  const { deps, calls } = createSendPromptHarness();
  const messages: ChatMessage[] = [{
    id: "user-preloaded",
    role: "user",
    content: "hi",
    createdAt: 100,
  }];
  deps.runPrompt = async () => {
    appendOpenCodeSmokeResult(
      messages,
      JSON.stringify({
        type: "error",
        error: {
          name: "APIError",
          data: {
            message: "访问被拒绝 (request id: req-123)",
            statusCode: 403,
            responseBody: JSON.stringify({
              error: {
                message: "访问被拒绝 (request id: req-123)",
                type: "packy_api_error",
                code: "access_denied",
              },
            }),
            metadata: {
              url: "https://www.packyapi.com/v1/chat/completions",
            },
          },
        },
      }),
      "",
    );
  };

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "hi",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].role, "system");
  assert.match(messages[1].content, /APIError/);
  assert.match(messages[1].content, /403/);
  assert.match(messages[1].content, /access_denied/);
  assert.match(messages[1].content, /https:\/\/www\.packyapi\.com\/v1\/chat\/completions/);
  assert.doesNotMatch(messages[1].content, /CLI exit code|CLI 退出码/);
  assert.equal(hasAssistantFinalConclusionAfterMessage(messages, "user-preloaded"), false);
});

test("AI-dialogue OpenCode sendPrompt path surfaces UnknownError server ref", async () => {
  const { deps, calls } = createSendPromptHarness();
  const messages: ChatMessage[] = [{
    id: "user-preloaded",
    role: "user",
    content: "hi",
    createdAt: 100,
  }];
  deps.runPrompt = async () => {
    appendOpenCodeSmokeResult(
      messages,
      JSON.stringify({
        type: "error",
        timestamp: 1783589988844,
        sessionID: "ses_0b9c09683ffezGC7hbA525qyCt",
        error: {
          name: "UnknownError",
          data: {
            message: "Unexpected server error. Check server logs for details.",
            ref: "err_8e6c658e",
          },
        },
      }),
      "",
    );
  };

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "hi",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].role, "system");
  assert.match(messages[1].content, /UnknownError/);
  assert.match(messages[1].content, /Unexpected server error\. Check server logs for details\./);
  assert.match(messages[1].content, /err_8e6c658e/);
  assert.doesNotMatch(messages[1].content, /CLI exit code|CLI 退出码/);
  assert.equal(hasAssistantFinalConclusionAfterMessage(messages, "user-preloaded"), false);
});

test("AI-dialogue OpenCode final hidden retry failure remains a visible system error", async () => {
  const { deps, calls } = createSendPromptHarness();
  const messages: ChatMessage[] = [{
    id: "user-preloaded",
    role: "user",
    content: "hi",
    createdAt: 100,
  }];
  deps.runPrompt = async () => {
    const output = parseOpenCodeRunOutput("", "\n> build · claude-sonnet-5\n");
    const finalFailureMessage = buildOpenCodeRunFailureMessage(output, "CLI exit code: 1");
    messages.push({
      id: "system-opencode-hidden-retry-final-error",
      role: "system",
      content: buildHiddenRetryFailureMessage({
        hiddenRetryCount: 5,
        maxRetries: 5,
        retryLimitMessage: "retried too many times",
        fallbackMessage: finalFailureMessage,
        lastFailureMessage: finalFailureMessage,
        lastFailurePrefix: "Last error: ",
      }),
      createdAt: 200,
    });
  };

  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "hi",
    interactiveMode: "coding",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].role, "system");
  assert.match(messages[1].content, /retried too many times/);
  assert.match(messages[1].content, /OpenCode exited successfully, but did not return an assistant answer/);
  assert.match(messages[1].content, /> build · claude-sonnet-5/);
  assert.doesNotMatch(messages[1].content, /CLI exit code/);
  assert.equal(hasAssistantFinalConclusionAfterMessage(messages, "user-preloaded"), false);
});

test("stopRun stops active OpenCode tab without creating a provider error", async () => {
  const { deps, calls } = createSendPromptHarness();

  await handlePanelMessageWithDeps({ type: "stopRun", tabId: "clicked-tab" }, deps);

  assert.deepEqual(calls.stoppedTabs, ["clicked-tab"]);
  assert.equal(calls.runPrompt.length, 0);
  assert.equal(calls.runLoopPrompt.length, 0);
});

test("routes a new Loop+ send through runLoopPrompt as event_driven without a loop execution mode", async () => {
  const { deps, calls, state } = createSendPromptHarness();
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run loop plus",
    interactiveMode: "loop_plus",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
    model: "provider/general-model",
  }, deps);

  assert.equal(state.workspaceSettings.interactiveModeByCli?.opencode, "loop_plus");
  assert.equal(calls.runPrompt.length, 0);
  assert.equal(calls.runLoopPrompt.length, 1);
  assert.equal(calls.runLoopPrompt[0].options.schedulingMode, "event_driven");
  assert.equal(calls.runLoopPrompt[0].options.resumeRequested, false);
  assert.equal(Object.prototype.hasOwnProperty.call(calls.runLoopPrompt[0].input, "loopExecutionMode"), false);
  assert.equal(calls.runLoopPrompt[0].input.loopMainModel, "provider/general-model");
  assert.equal(calls.runLoopPrompt[0].input.loopSubtaskModel, "provider/general-model");
});

test("resumes only the bound administrator-blocked main task from a multiline send", async () => {
  const prompt = "授权已经完成。\n请验证并继续执行。";
  const message = { type: "sendPrompt", tabId: "tab-opencode-smoke", interactiveMode: "coding", prompt } as const;
  const task = { id: "admin-task", schedulingMode: "event_driven", loopPlusBlockerKind: "admin_required" } as NonNullable<ReturnType<NonNullable<PanelMessageHandlerDeps["resolveAdminBlockedLoopPlusTask"]>>>;
  const { deps, calls } = createSendPromptHarness();
  deps.resolveAdminBlockedLoopPlusTask = tabId => tabId === message.tabId ? task : null;
  await handlePanelMessageWithDeps(message, deps);
  assert.equal(calls.runPrompt.length, 0);
  assert.deepEqual(calls.runLoopPrompt.map(run => run.options), [{
    targetTabId: message.tabId, resumeTaskId: task.id, resumeRequested: true, resumeUserMessage: prompt, schedulingMode: "event_driven",
  }]);

  const stale = createSendPromptHarness();
  let reads = 0;
  stale.deps.resolveAdminBlockedLoopPlusTask = () => ++reads === 1 ? task : null;
  await handlePanelMessageWithDeps(message, stale.deps);
  assert.equal(stale.calls.runLoopPrompt.length + stale.calls.runPrompt.length, 0);
  assert.match(stale.calls.webviewErrors.join("\n"), /状态已变化/);

  const other = createSendPromptHarness();
  other.deps.resolveAdminBlockedLoopPlusTask = () => { throw new Error("closed tab must not resume the active task"); };
  await handlePanelMessageWithDeps({ ...message, tabId: "closed-tab" }, other.deps);
  assert.equal(other.calls.runLoopPrompt.length, 0);
});

test("rechecks Loop and Loop+ availability after the last dispatch prerequisite await", async () => {
  for (const interactiveMode of ["loop", "loop_plus"] as const) {
    const h = createSendPromptHarness();
    let settings: ToolSettingsState = { loopEnabled: true, loopPlusEnabled: true };
    h.deps.readStoredToolSettings = () => settings;
    const enteredWait = createDeferred<void>();
    const releaseWait = createDeferred<void>();
    const wait = async () => {
      enteredWait.resolve();
      await releaseWait.promise;
    };
    if (interactiveMode === "loop") {
      h.deps.postPanelState = async () => {
        h.calls.postPanelState += 1;
        await wait();
      };
    } else {
      h.deps.waitForConfigApply = async () => {
        await wait();
        return true;
      };
    }

    const sending = handlePanelMessageWithDeps({
      type: "sendPrompt", prompt: "等待期间关闭模式", interactiveMode,
      tabId: "tab-opencode-smoke", cli: "opencode",
    }, h.deps);
    await enteredWait.promise;
    assert.equal(h.calls.preloaded.length, 0, interactiveMode);
    assert.equal(h.calls.runLoopPrompt.length, 0, interactiveMode);
    settings = interactiveMode === "loop"
      ? { ...settings, loopEnabled: false }
      : { ...settings, loopPlusEnabled: false };
    releaseWait.resolve();
    await sending;

    assert.equal(h.calls.runPrompt.length, 0, interactiveMode);
    assert.equal(h.calls.runLoopPrompt.length, 0, interactiveMode);
    assert.equal(h.calls.preloaded.length, 0, interactiveMode);
    assert.match(h.calls.webviewErrors.at(-1) ?? "", /已在工具设置中关闭/);
  }
});

test("Loop+ checks current mode availability without waiting for pending or failed panel projection", async () => {
  for (const refresh of ["pending", "reject", "throw"] as const) {
    for (const disableMode of [false, true]) {
      const h = createSendPromptHarness();
      let settings: ToolSettingsState = { loopPlusEnabled: true };
      h.deps.readStoredToolSettings = () => settings;
      const releasePost = createDeferred<void>();
      const receipts: Record<string, unknown>[] = [];
      h.deps.postWebviewMessage = (message) => { receipts.push(message); };
      h.deps.postPanelState = () => {
        h.calls.postPanelState += 1;
        if (disableMode) settings = { loopPlusEnabled: false };
        if (refresh === "throw") throw new Error("面板投影同步失败");
        if (refresh === "reject") return Promise.reject(new Error("面板投影异步失败"));
        return releasePost.promise;
      };
      const sending = handlePanelMessageWithDeps({
        type: "sendPrompt", requestId: "mode-check", prompt: "新建 Loop+",
        interactiveMode: "loop_plus", tabId: "tab-opencode-smoke", cli: "opencode",
      }, h.deps);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(h.calls.postPanelState, 1);
        assert.equal(h.calls.runPrompt.length, 0);
        assert.equal(h.calls.runLoopPrompt.length, disableMode ? 0 : 1);
        assert.equal(h.calls.preloaded.length, disableMode ? 0 : 1);
        assert.deepEqual(receipts, [{
          type: "promptSubmissionSettled", requestId: "mode-check", tabId: "tab-opencode-smoke",
        }]);
        if (disableMode) {
          assert.match(h.calls.webviewErrors.at(-1) ?? "", /Loop\+已在工具设置中关闭/);
        } else {
          assert.equal(h.calls.webviewErrors.length, 0);
          assert.equal(h.calls.runLoopPrompt[0].options.schedulingMode, "event_driven");
        }
      } finally {
        releasePost.resolve();
        await sending;
      }
    }
  }
});

test("keeps existing Loop and Loop+ subtask continuations dispatchable when modes close during panel refresh", async () => {
  for (const interactiveMode of ["loop", "loop_plus"] as const) {
    const h = createSendPromptHarness();
    let settings: ToolSettingsState = { loopEnabled: true, loopPlusEnabled: true };
    h.deps.readStoredToolSettings = () => settings;
    h.deps.resolveLoopSubtaskConversationContext = () => ({
      taskId: "existing-loop",
      subtaskId: "existing-subtask",
      round: 1,
    });
    const enteredPost = createDeferred<void>();
    const releasePost = createDeferred<void>();
    h.deps.postPanelState = async () => {
      h.calls.postPanelState += 1;
      enteredPost.resolve();
      await releasePost.promise;
    };

    const sending = handlePanelMessageWithDeps({
      type: "sendPrompt", prompt: "继续既有子任务", interactiveMode,
      tabId: "tab-opencode-smoke", cli: "opencode",
    }, h.deps);
    await enteredPost.promise;
    settings = { loopEnabled: false, loopPlusEnabled: false };
    releasePost.resolve();
    await sending;

    assert.equal(h.calls.runPrompt.length, 1);
    assert.equal(h.calls.runPrompt[0].input.taskRole, "subtask");
    assert.equal(h.calls.runPrompt[0].input.loopTaskId, "existing-loop");
    assert.equal(h.calls.preloaded.length, 1);
    assert.equal(h.calls.wakeMain.length, 1);
    assert.equal(h.calls.runLoopPrompt.length, 0);
    assert.equal(h.calls.webviewErrors.length, 0);
  }
});

test("does not start Loop+ from a Loop+ subtask tab", async () => {
  const { deps, calls } = createSendPromptHarness();
  deps.resolveLoopSubtaskConversationContext = () => ({
    taskId: "task-loop-plus",
    subtaskId: "subtask-plus",
    round: 1,
  });
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "continue the loop plus subtask",
    interactiveMode: "loop_plus",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
  }, deps);

  assert.deepEqual(calls.interactiveModes, [{ cli: "opencode", mode: "coding" }]);
  assert.equal(calls.runLoopPrompt.length, 0);
  assert.equal(calls.runPrompt.length, 1);
  assert.equal(calls.runPrompt[0].input.taskRole, "subtask");
  assert.equal(calls.wakeMain.length, 1);
});

test("forwards the confirmed acceptance plan snapshot into the Loop+ run input", async () => {
  const { deps, calls } = createSendPromptHarness();
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "run loop plus",
    interactiveMode: "loop_plus",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
    loopPlusAcceptancePlan: {
      id: "plan-hardening",
      name: "上线前加严",
      checks: ["security", "other"],
      otherText: "确认审计日志不写入密钥",
      systemDefault: false,
    },
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 1);
  assert.deepEqual(calls.runLoopPrompt[0].input.loopPlusAcceptancePlan, {
    id: "plan-hardening",
    name: "上线前加严",
    checks: ["security", "other"],
    otherText: "确认审计日志不写入密钥",
    systemDefault: false,
  });
});

test("forwards a safe acceptance-output review scope with the confirmed plan", async () => {
  const { deps, calls } = createSendPromptHarness("codex");
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "Run Loop+ and inspect docs/acceptance.md",
    interactiveMode: "loop_plus",
    contextOptions: { includeCurrentFile: false, includeSelection: false },
    tabId: "tab-opencode-smoke",
    cli: "codex",
    loopPlusAcceptancePlan: {
      id: "plan-scope",
      name: "验收",
      checks: ["security"],
      otherText: "",
      systemDefault: false,
    },
  }, deps);

  assert.deepEqual(calls.runLoopPrompt[0].input.loopPlusReviewScope, {
    output: "acceptance-check-results",
    planId: "plan-scope",
    checks: ["security"],
  });
});

test("captures the built-in Loop+ acceptance scope when the user selects no extra checks", async () => {
  const { deps, calls } = createSendPromptHarness("codex");
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "用 Java 和 Python 分别实现冒泡排序",
    interactiveMode: "loop_plus",
    contextOptions: { includeCurrentFile: false, includeSelection: false },
    tabId: "tab-opencode-smoke",
    cli: "codex",
  }, deps);

  const input = calls.runLoopPrompt[0].input;
  assert.equal(input.loopPlusAcceptancePlan?.systemDefault, true);
  assert.deepEqual(input.loopPlusReviewScope, {
    output: "acceptance-check-results",
    planId: "system_default",
    checks: [],
  });
});

test("ignores acceptance plan payloads outside event-driven Loop+", async () => {
  const { deps, calls } = createSendPromptHarness();
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "classic loop run",
    interactiveMode: "loop",
    contextOptions: {
      includeCurrentFile: false,
      includeSelection: false,
    },
    tabId: "tab-opencode-smoke",
    cli: "opencode",
    loopPlusAcceptancePlan: {
      id: "plan-hardening",
      name: "上线前加严",
      checks: ["security"],
      otherText: "",
      systemDefault: false,
    },
  }, deps);

  assert.equal(calls.runLoopPrompt.length, 1);
  assert.equal(calls.runLoopPrompt[0].input.loopPlusAcceptancePlan, undefined);
});

test("retired department continuation is rejected before sending or continuation admission", async () => {
  const h = createSendPromptHarness("opencode");
  h.deps.isRetiredDepartmentTab = () => true;
  await handlePanelMessageWithDeps({ type: "sendPrompt", prompt: "补充既有组织" }, h.deps);
  assert.equal(h.calls.webviewErrors.length, 1);
  assert.equal(h.calls.preloaded.length, 0); assert.equal(h.calls.promptHistory.length, 0);
  assert.equal(h.calls.runPrompt.length + h.calls.runLoopPrompt.length, 0);
});

test("explicit retired Loop resume is refused before session changes or prompt side effects", async () => {
  const h = createSendPromptHarness("opencode");
  h.deps.resolveLoopResumeTaskFromPrompt = () => ({ id: "retired", departmentInvalid: true } as never);
  await handlePanelMessageWithDeps({ type: "sendPrompt", prompt: "继续", interactiveMode: "loop" }, h.deps);
  assert.equal(h.calls.webviewErrors.length, 1);
  assert.equal(h.calls.preloaded.length, 0);
  assert.equal(h.calls.promptHistory.length, 0);
  assert.equal(h.calls.runPrompt.length + h.calls.runLoopPrompt.length, 0);
});
