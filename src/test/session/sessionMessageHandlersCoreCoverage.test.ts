import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

import type {
  ConversationTabRecordForPanel,
  PanelMessageHandlerDeps,
  PromptRunInputForPanel,
} from "../../sessionMessageHandlers";
import type {
  CliName,
  InteractiveMode,

  MacTaskShell,
  ThinkingMode,
} from "../../cli/types";
import type { ChatMessage, PanelMessage } from "../../webview/types";
import type { ToolSettingsState } from "../../toolSettings";
import type { WorkspaceSettings } from "../../workspaceSettingsStore";

type PanelFileActionsMock = Pick<typeof import("../../webview/panelFileActions"),
  "buildWorkspacePathItems"
  | "exportRunStreamRecordsToJsonl"
  | "exportSessionHistoryMessagesToTxt"
  | "saveUploadedFiles"
>;

const fileActions = {
  historyExportError: null as Error | null,
  runStreamExportError: null as Error | null,
  historyExports: [] as Parameters<PanelFileActionsMock["exportSessionHistoryMessagesToTxt"]>[0][],
  runStreamExports: [] as Array<{
    records: Parameters<PanelFileActionsMock["exportRunStreamRecordsToJsonl"]>[0];
    options: Parameters<PanelFileActionsMock["exportRunStreamRecordsToJsonl"]>[1];
  }>,
  uploadedFiles: [] as Parameters<PanelFileActionsMock["saveUploadedFiles"]>[0][],
};

const panelFileActionsMock: PanelFileActionsMock = {
  buildWorkspacePathItems: async () => [{ label: "src", value: "src" }],
  exportRunStreamRecordsToJsonl: async (records, options) => {
    fileActions.runStreamExports.push({ records, options });
    if (fileActions.runStreamExportError) {
      throw fileActions.runStreamExportError;
    }
    return { path: "/virtual/run-stream.jsonl", fileName: "run-stream.jsonl" };
  },
  exportSessionHistoryMessagesToTxt: async (options) => {
    fileActions.historyExports.push(options);
    if (fileActions.historyExportError) {
      throw fileActions.historyExportError;
    }
    return { path: "/virtual/history.txt", fileName: "history.txt" };
  },
  saveUploadedFiles: async (files) => {
    fileActions.uploadedFiles.push(files);
    return { paths: files.map((file) => `/virtual/${file.name}`) };
  },
};

type ModuleLoader = {
  _load: (this: unknown, request: string, parent?: { filename?: string }, isMain?: boolean) => unknown;
};

const moduleLoader = require("module") as ModuleLoader;
const originalLoad = moduleLoader._load;
moduleLoader._load = function mockedLoad(this: unknown, request: string, parent?: { filename?: string }, isMain?: boolean): unknown {
  const normalizedRequest = request.replace(/\\/g, "/").replace(/\.js$/, "");
  const parentPath = parent?.filename?.replace(/\\/g, "/");
  if (
    normalizedRequest.endsWith("webview/panelFileActions")
    && (
      parentPath?.endsWith("panelMessageHandlers/session.js")
      || parentPath?.endsWith("panelMessageHandlers/workspace.js")
    )
  ) {
    return panelFileActionsMock;
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { createPanelMessageDispatcher, handlePanelMessageWithDeps } = require("../../sessionMessageHandlers") as typeof import("../../sessionMessageHandlers");
const { isPanelMessageType } = require("../../sessionMessageRouter") as typeof import("../../sessionMessageRouter");
moduleLoader._load = originalLoad;

type Calls = {
  ensured: number;
  panelStates: number;
  sessionMessages: Array<{ cli: CliName; sessionId: string | null; tabId?: string | null }>;
  errors: Array<{ title: string; detail: unknown; detailTitle?: string }>;
  selectedModels: Array<{ cli: CliName; model: string | null; configId: string | null }>;
  modelMutations: string[];
  disposedUnused: number;
  disposedAll: number;
  disposedSessions: Array<{ cli: CliName; sessionId: string }>;
  deletedSessions: Array<{ cli: CliName; sessionId: string }>;
  detachedSessions: Array<{ cli: CliName; sessionId: string }>;
  webviewMessages: Record<string, unknown>[];
  clearedSessions: number;
  clearedPromptHistory: number;
  promptHistory: Array<{ prompt: string; cli: CliName }>;
  promptFavorites: Array<{ id: string; favorite?: boolean }>;
  promptGlobals: Array<{ id: string; global?: boolean }>;
  savedSettings: WorkspaceSettings[];
  statusUpdates: number;
  ruleWrites: Array<{ cli: CliName; scope: "global" | "project"; content: string }>;
  configApplies: Array<{ cli: CliName; configId: string }>;
  interactiveModes: Array<{ cli: CliName; mode: InteractiveMode }>;
  promptedInstalls: CliName[];
  codeGraphInstalls: number;
  promptRuns: PromptRunInputForPanel[];
  stoppedTabs: Array<string | null>;
};

type HandlerHarness = {
  deps: PanelMessageHandlerDeps;
  calls: Calls;
  state: {
    currentCli: CliName;
    workspaceSettings: WorkspaceSettings;
    tabs: Map<string, ConversationTabRecordForPanel>;
    activeTabId: string | null;
    warningAccepted: boolean;
    repairedSessionId: string;
    historyMessages: ChatMessage[];
    historyLoadError?: string;
    historyReadFailure: Error | null;
    applyConfigFailure: Error | null;
    readRulesFailure: Error | null;
    writeRulesFailure: Error | null;
    initializedHarness: boolean;
  };
  restore: () => void;
};

function resetFileActionState(): void {
  fileActions.historyExportError = null;
  fileActions.runStreamExportError = null;
  fileActions.historyExports.length = 0;
  fileActions.runStreamExports.length = 0;
  fileActions.uploadedFiles.length = 0;
}

function createHarness(): HandlerHarness {
  resetFileActionState();
  const vscode = require("vscode") as {
    window: {
      showWarningMessage: (...args: unknown[]) => Promise<unknown>;
      showQuickPick?: (
        items: Array<{ label: string; value: string }>,
        options?: Record<string, unknown>
      ) => Promise<Array<{ label: string; value: string }> | undefined>;
    };
    workspace: {
      workspaceFolders: unknown[] | undefined;
      asRelativePath?: (uri: unknown, includeWorkspaceFolder?: boolean) => string;
    };
    Uri: { parse: (value: string) => unknown };
  };
  const originalWarningMessage = vscode.window.showWarningMessage;
  const originalWorkspaceFolders = vscode.workspace.workspaceFolders;
  const calls: Calls = {
    ensured: 0,
    panelStates: 0,
    sessionMessages: [],
    errors: [],
    selectedModels: [],
    modelMutations: [],
    disposedUnused: 0,
    disposedAll: 0,
    disposedSessions: [],
    deletedSessions: [],
    detachedSessions: [],
    webviewMessages: [],
    clearedSessions: 0,
    clearedPromptHistory: 0,
    promptHistory: [],
    promptFavorites: [],
    promptGlobals: [],
    savedSettings: [],
    statusUpdates: 0,
    ruleWrites: [],
    configApplies: [],
    interactiveModes: [],
    promptedInstalls: [],
    codeGraphInstalls: 0,
    promptRuns: [],
    stoppedTabs: [],
  };
  const state: HandlerHarness["state"] = {
    currentCli: "codex",
    workspaceSettings: {},
    tabs: new Map(),
    activeTabId: "tab-codex",
    warningAccepted: false,
    repairedSessionId: "resolved-session",
    historyMessages: [{ id: "assistant-1", role: "assistant", content: "saved answer", createdAt: 1 }],
    historyReadFailure: null,
    applyConfigFailure: null,
    readRulesFailure: null,
    writeRulesFailure: null,
    initializedHarness: true,
  };
  state.tabs.set("tab-codex", {
    id: "tab-codex",
    cli: "codex",
    sessionId: "codex-session",
    sessionIdByCli: { codex: "codex-session" },
    createdAt: 1,
  });

  vscode.window.showWarningMessage = async (...args: unknown[]) => (
    state.warningAccepted ? args[2] : undefined
  );

  const isCliName = (value: string): value is CliName => (
    value === "codex" || value === "claude" || value === "opencode"
  );
  const isThinkingMode = (value: unknown): value is ThinkingMode => (
    value === "off" || value === "on" || value === "low" || value === "medium"
      || value === "high" || value === "xhigh" || value === "max" || value === "ultra"
  );
  const isInteractiveMode = (value: unknown): value is InteractiveMode => (
    value === "coding" || value === "plan" || value === "loop"
  );
  const isMacTaskShell = (value: unknown): value is MacTaskShell => value === "zsh" || value === "bash";

  const deps: PanelMessageHandlerDeps = {
    ensureWorkspaceSessionStore: () => { calls.ensured += 1; },
    postPanelState: async () => { calls.panelStates += 1; },
    sendSessionMessagesToPanel: (cli, sessionId, tabId) => { calls.sessionMessages.push({ cli, sessionId, tabId }); },
    getCurrentCli: () => state.currentCli,
    setCurrentCliValue: (cli) => { state.currentCli = cli; },
    getCurrentSessionId: (cli) => `${cli}-session`,
    showWebviewError: (title, detail, options) => {
      calls.errors.push({ title, detail, detailTitle: options?.detailTitle });
    },
    inspectModelManagerState: async () => undefined,
    getActiveConversationTabBinding: () => null,
    setCurrentCli: async (cli) => { state.currentCli = cli; },
    setCurrentCliFromPanelSelection: async (cli) => { state.currentCli = cli; },
    disposeInteractiveRunnerIfUnused: () => { calls.disposedUnused += 1; },
    syncCurrentSessionWithActiveTab: () => {
      const tab = state.activeTabId ? state.tabs.get(state.activeTabId) : undefined;
      return tab?.sessionId ?? null;
    },
    getActiveConfigIdForCli: (cli) => `config-${cli}`,
    selectCliModel: (cli, model, configId) => {
      calls.selectedModels.push({ cli, model, configId: configId ?? null });
    },
    updateOpenCodeRoleModel: async () => null,
    addCliModel: (_cli, model) => model,
    renameCliModel: (_cli, _previousModel, nextModel) => nextModel,
    deleteCliModel: () => { calls.modelMutations.push("delete"); },
    moveCliModel: () => "moved",
    repairSupersededLocalSession: () => state.repairedSessionId,
    findConversationTabIdBySession: (cli, sessionId) => {
      for (const tab of state.tabs.values()) {
        if (tab.cli === cli && tab.sessionId === sessionId) {
          return tab.id;
        }
      }
      return null;
    },
    setActiveConversationTab: (tabId) => {
      const tab = state.tabs.get(tabId);
      if (!tab) {
        return null;
      }
      state.activeTabId = tabId;
      return { cli: tab.cli, sessionId: tab.sessionId };
    },
    updateStatusBar: () => { calls.statusUpdates += 1; },
    getWorkspaceSettings: () => state.workspaceSettings,
    saveWorkspaceSettings: (settings) => {
      state.workspaceSettings = settings;
      calls.savedSettings.push({ ...settings });
    },
    addConversationTab: (cli, sessionId, options) => {
      const id = options?.tabId ?? `tab-${cli}-${sessionId ?? "new"}`;
      state.tabs.set(id, { id, cli, sessionId, sessionIdByCli: sessionId ? { [cli]: sessionId } : {}, createdAt: 2 });
      state.activeTabId = id;
      return id;
    },
    startNewSession: (cli) => { calls.modelMutations.push(`new-${cli}`); },
    getConversationTabById: (tabId) => state.tabs.get(tabId) ?? null,
    hasAnyTaskRunning: () => false,
    disposeAllInteractiveRunners: () => { calls.disposedAll += 1; },
    maybePromptInstallOnCliGroupSwitch: async (cli) => { calls.promptedInstalls.push(cli); },
    closeConversationTabAndRefreshPanel: async () => undefined,
    confirm: async () => state.warningAccepted,
    disposeInteractiveRunnerSession: (cli, sessionId) => { calls.disposedSessions.push({ cli, sessionId }); },
    deleteSession: (cli, sessionId) => { calls.deletedSessions.push({ cli, sessionId }); },
    detachConversationTabsFromSession: (cli, sessionId) => { calls.detachedSessions.push({ cli, sessionId }); },
    loadSessionMessages: () => {
      if (state.historyReadFailure) {
        throw state.historyReadFailure;
      }
      return state.historyMessages;
    },
    getSessionLoadError: () => state.historyLoadError,
    postWebviewMessage: (payload) => { calls.webviewMessages.push(payload); },
    clearAllSessions: () => { calls.clearedSessions += 1; },
    clearPromptHistory: () => { calls.clearedPromptHistory += 1; },
    setPromptHistoryFavorite: (id, favorite) => { calls.promptFavorites.push({ id, favorite }); },
    setPromptHistoryGlobal: (id, global) => { calls.promptGlobals.push({ id, global }); },
    setWorkspaceInteractiveModeForCli: (cli, mode) => { calls.interactiveModes.push({ cli, mode }); },
    resetConversationTabSession: async () => undefined,
    getConfigManagerPanel: () => undefined,
    applyConfigById: async (cli, configId) => {
      calls.configApplies.push({ cli, configId });
      if (state.applyConfigFailure) {
        throw state.applyConfigFailure;
      }
      return "applied";
    },
    readCliRules: async () => {
      if (state.readRulesFailure) {
        throw state.readRulesFailure;
      }
      return "rule content";
    },
    writeCliRules: async (cli, scope, content) => {
      if (state.writeRulesFailure) {
        throw state.writeRulesFailure;
      }
      calls.ruleWrites.push({ cli, scope, content });
    },
    normalizeRuleTargets: (targets) => targets ?? [],
    isThinkingMode,
    normalizeThinkingModeForCli: (_cli, mode) => mode,
    setCliModelThinkingMode: () => undefined,
    getSelectedCliModel: () => null,
    isInteractiveMode,
    normalizeVisibleInteractiveMode: (mode) => mode,
    loadModelStore: () => undefined,
    isCliName,
    reloadStoredToolSettings: () => undefined,
    updateStoredToolSettings: () => true,
    isMacTaskShell,
    confirmAndInitializeWorkspaceHarness: async () => state.initializedHarness,
    installCodeGraphForWorkspace: async () => { calls.codeGraphInstalls += 1; },
    resolveWorkspaceDropPaths: (uris) => uris
      .map((uri) => vscode.Uri.parse(uri))
      .map((uri) => (vscode.workspace.asRelativePath ?? ((value: unknown) => String(value)))(uri, false)),
    hasWorkspaceFolder: () => Boolean(vscode.workspace.workspaceFolders?.length),
    pickWorkspacePaths: async () => {
      const items = await panelFileActionsMock.buildWorkspacePathItems();
      const selections = await vscode.window.showQuickPick?.(items, {});
      return selections?.map((item) => item.value);
    },
    persistCliCommand: async () => undefined,
    appendUserMessageForCli: () => undefined,
    runContextCompactionCommand: async () => undefined,
    openLoopGroupChatPanel: async () => undefined,
    getActiveConversationTabId: () => state.activeTabId,
    getActiveConversationTab: () => state.activeTabId ? state.tabs.get(state.activeTabId) ?? null : null,
    resolveLoopSubtaskConversationContext: () => null,
    buildPromptWithAutoContext: (prompt) => ({ modelPrompt: prompt, contextTags: [] }),
    maybeInjectLongTermMemoryForPrompt: (_displayPrompt, modelPrompt) => modelPrompt,
    resolveCodexImagePathsForPrompt: async () => [],
    getLatestLoopRoundRunRecord: () => null,
    recordPromptHistory: (prompt, cli) => { calls.promptHistory.push({ prompt, cli }); },
    resolvePromptRunTarget: (tabId) => {
      const tab = tabId ? state.tabs.get(tabId) : null;
      return tab ? { tabId: tab.id, cli: tab.cli, sessionId: tab.sessionId } : null;
    },
    preloadUserMessageForPrompt: (input) => input,
    runLoopPrompt: async () => undefined,
    runPrompt: async (input) => { calls.promptRuns.push(input); },
    maybeWakeLoopMainAfterSubtaskContinuation: async () => undefined,
    resolveLoopResumeTaskFromPrompt: () => null,
    isLoopResumePrompt: () => false,
    stopRunForTab: (tabId) => { calls.stoppedTabs.push(tabId); },
  };

  return {
    deps,
    calls,
    state,
    restore: () => {
      vscode.window.showWarningMessage = originalWarningMessage;
      vscode.workspace.workspaceFolders = originalWorkspaceFolders;
      resetFileActionState();
    },
  };
}

test("routes bubble deletion snapshots to the session lifecycle owner", async () => {
  const harness = createHarness();
  const requests: unknown[] = [];
  harness.deps.pruneChatMessages = (message) => { requests.push(message); };
  const request = { type: "pruneChatMessages" as const, requestId: "prune", tabId: "tab-1", cli: "codex" as const, sessionId: "session-1", messages: [{ id: "old", content: "旧过程" }] };
  await handlePanelMessageWithDeps(request, harness.deps);
  assert.deepEqual(requests, [request]);
});

test("does not select a CLI that tool settings have disabled", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.deps.readStoredToolSettings = () => ({ cliEnabledByName: { claude: false } });

  await handlePanelMessageWithDeps({ type: "selectCli", cli: "claude" }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "selectLoopSubtaskCli",
    cli: "claude",
    configId: "config-codex",
  }, harness.deps);

  assert.equal(harness.state.currentCli, "codex");
  assert.equal(harness.calls.panelStates, 2);
});

test("refreshes global tool settings before posting the panel state on every request", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const order: string[] = [];
  harness.deps.reloadStoredToolSettings = () => { order.push("read settings"); };
  harness.deps.reloadWorkspaceSettings = () => { order.push("read workspace settings"); };
  harness.deps.postPanelState = async () => { order.push("post state"); };

  await handlePanelMessageWithDeps({ type: "refreshToolSettings" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "refreshToolSettings" }, harness.deps);

  assert.deepEqual(order, [
    "read settings", "read workspace settings", "post state",
    "read settings", "read workspace settings", "post state",
  ]);
  assert.deepEqual(harness.calls.sessionMessages, []);
  assert.deepEqual(harness.calls.savedSettings, []);
});

test("serializes the production panel setting and refresh path across messages", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.state.currentCli = "claude";
  const order: string[] = [];
  let releaseCliSwitch!: () => void;
  const cliSwitch = new Promise<void>((resolve) => { releaseCliSwitch = resolve; });
  harness.deps.setCurrentCli = async (cli) => {
    order.push(`switch ${cli} started`);
    await cliSwitch;
    harness.state.currentCli = cli;
    order.push(`switch ${cli} finished`);
  };
  harness.deps.updateStoredToolSettings = () => {
    order.push("save disabled CLI");
    return true;
  };
  harness.deps.readStoredToolSettings = () => ({ cliEnabledByName: { claude: false } });
  harness.deps.retargetDisabledLoopSubtaskSelections = () => { order.push("retarget selections"); };
  harness.deps.publishCliEnabled = () => { order.push("publish CLI state"); };
  harness.deps.reloadStoredToolSettings = () => { order.push("refresh settings"); };
  harness.deps.reloadWorkspaceSettings = () => { order.push("refresh workspace"); };
  harness.deps.postPanelState = async () => { order.push("post refresh state"); };

  const dispatch = createPanelMessageDispatcher();
  const update = dispatch({ type: "updateSetting", key: "cliEnabled.claude", value: false }, { ...harness.deps });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const nextSetting = dispatch({ type: "updateSetting", key: "thinkingMode", value: "high" }, {
    ...harness.deps,
    getCurrentCli: () => { order.push("read next CLI"); return harness.state.currentCli; },
    getWorkspaceSettings: () => { order.push("read next workspace"); return harness.state.workspaceSettings; },
    setCliModelThinkingMode: () => { order.push("save next setting"); },
  });
  const refresh = dispatch({ type: "refreshToolSettings" }, { ...harness.deps });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(order, ["save disabled CLI", "switch codex started"], "the existing production dispatcher lets refresh overtake the pending CLI switch");
  releaseCliSwitch();
  await Promise.all([update, nextSetting, refresh]);
  assert.deepEqual(order, [
    "save disabled CLI", "switch codex started", "switch codex finished",
    "retarget selections", "publish CLI state", "post refresh state",
    "read next CLI", "read next workspace", "save next setting", "post refresh state",
    "refresh settings", "refresh workspace", "post refresh state",
  ]);
});

test("panel setting dispatch recovers after rejected and synchronously throwing actions", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const dispatch = createPanelMessageDispatcher();
  const failure = new Error("save failed");
  let failSave = true;
  harness.deps.updateStoredToolSettings = () => {
    if (failSave) throw failure;
    return true;
  };

  await assert.rejects(
    dispatch({ type: "updateSetting", key: "humanInteractionEnabled", value: true }, harness.deps),
    failure,
  );
  failSave = false;
  await dispatch({ type: "updateSetting", key: "humanInteractionEnabled", value: true }, harness.deps);

  let failRefresh = true;
  harness.deps.reloadStoredToolSettings = () => {
    if (failRefresh) {
      failRefresh = false;
      throw failure;
    }
  };
  await assert.rejects(dispatch({ type: "refreshToolSettings" }, harness.deps), failure);
  await dispatch({ type: "refreshToolSettings" }, harness.deps);
  assert.equal(harness.calls.panelStates, 2);
});

test("a rejected CLI switch still rejects its caller and releases the next queued refresh", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const dispatch = createPanelMessageDispatcher();
  harness.state.currentCli = "claude";
  let rejectSwitch!: (error: Error) => void;
  const switchGate = new Promise<void>((_resolve, reject) => { rejectSwitch = reject; });
  harness.deps.setCurrentCli = () => switchGate;
  harness.deps.readStoredToolSettings = () => ({ cliEnabledByName: { claude: false } });
  const order: string[] = [];
  harness.deps.retargetDisabledLoopSubtaskSelections = () => { order.push("retarget"); };
  harness.deps.publishCliEnabled = () => { order.push("publish"); };
  harness.deps.reloadStoredToolSettings = () => { order.push("refresh"); };
  const failure = new Error("CLI switch failed");
  const rejected = assert.rejects(
    dispatch({ type: "updateSetting", key: "cliEnabled.claude", value: false }, { ...harness.deps }),
    (error: unknown) => error === failure,
  );
  const next = dispatch({ type: "refreshToolSettings" }, { ...harness.deps });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(order, []);
  assert.equal(harness.calls.panelStates, 0);
  rejectSwitch(failure);
  await Promise.all([rejected, next]);
  assert.deepEqual(order, ["refresh"]);
  assert.equal(harness.calls.panelStates, 1);
});

test("panel setting dispatchers are independent and unrelated messages keep progressing", async (t) => {
  const firstHarness = createHarness();
  const secondHarness = createHarness();
  t.after(firstHarness.restore);
  t.after(secondHarness.restore);
  const firstDispatcher = createPanelMessageDispatcher();
  const secondDispatcher = createPanelMessageDispatcher();
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const order: string[] = [];
  firstHarness.deps.reloadStoredToolSettings = () => {
    order.push("first refresh read");
  };
  firstHarness.deps.postPanelState = async () => {
    order.push("first refresh started");
    await firstGate;
    order.push("first refresh finished");
  };
  firstHarness.deps.reloadWorkspaceSettings = () => undefined;
  secondHarness.deps.reloadStoredToolSettings = () => { order.push("second refresh"); };
  secondHarness.deps.postPanelState = async () => { order.push("second state"); };
  const pendingFirst = firstDispatcher({ type: "refreshToolSettings" }, firstHarness.deps);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const pendingSamePanel = firstDispatcher({ type: "refreshToolSettings" }, firstHarness.deps);
  const otherPanel = secondDispatcher({ type: "refreshToolSettings" }, secondHarness.deps);
  await firstDispatcher({ type: "stopRun" }, firstHarness.deps);
  await otherPanel;
  await firstDispatcher({ type: "requestState" }, { ...firstHarness.deps, postPanelState: async () => undefined });
  let answered = false;
  await firstDispatcher({ type: "humanInteractionResponse", interactionId: "independent-answer", status: "completed", values: {} }, {
    ...firstHarness.deps, resolveHumanInteractionResponse: () => { answered = true; },
  });
  await firstDispatcher({ type: "sendPrompt", prompt: "", requestId: "independent-prompt" }, firstHarness.deps);
  assert.deepEqual(order, ["first refresh read", "first refresh started", "second refresh", "second state"]);
  assert.equal(firstHarness.calls.ensured, 5);
  assert.deepEqual(firstHarness.calls.stoppedTabs, ["tab-codex"]);
  assert.equal(firstHarness.calls.sessionMessages.length, 1);
  assert.equal(answered, true);
  assert.ok(firstHarness.calls.webviewMessages.some((message) => message.requestId === "independent-prompt"));
  releaseFirst();
  await Promise.all([pendingFirst, pendingSamePanel]);
  assert.deepEqual(order, [
    "first refresh read", "first refresh started", "second refresh", "second state", "first refresh finished",
    "first refresh read", "first refresh started", "first refresh finished",
  ]);
});

test("queued setting actions resolve the current CLI, workspace, and config when they start", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const dispatch = createPanelMessageDispatcher();
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  harness.deps.postPanelState = async () => { await refreshGate; };
  let activeConfig = "old-config";
  harness.deps.getActiveConfigIdForCli = () => activeConfig;
  harness.deps.getSelectedCliModel = (cli) => `${cli}:${activeConfig}`;
  const thinking: unknown[][] = [];
  harness.deps.setCliModelThinkingMode = (...args) => { thinking.push(args); };
  const savedWorkspace: WorkspaceSettings = { workspaceMemoryEnabled: true };
  harness.state.workspaceSettings = savedWorkspace;

  const first = dispatch({ type: "refreshToolSettings" }, harness.deps);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const second = dispatch({ type: "updateSetting", key: "thinkingMode", value: "high" }, harness.deps);
  const third = dispatch({ type: "updateSetting", key: "selectedModel.claude", value: "new-model" }, { ...harness.deps });
  harness.state.currentCli = "claude";
  activeConfig = "new-config";
  const currentWorkspace: WorkspaceSettings = { workspaceMemoryEnabled: false };
  harness.state.workspaceSettings = currentWorkspace;
  releaseRefresh();
  await Promise.all([first, second, third]);

  assert.deepEqual(thinking, [["claude", "claude:new-config", "high"]]);
  assert.deepEqual(savedWorkspace, { workspaceMemoryEnabled: true });
  assert.deepEqual(currentWorkspace, { workspaceMemoryEnabled: false, thinkingMode: "high" });
  assert.equal(harness.state.workspaceSettings, currentWorkspace);
  assert.deepEqual(harness.calls.selectedModels, [{ cli: "claude", model: "new-model", configId: "new-config" }]);
});

test("the panel dispatcher preserves empty, unknown, invalid, and failed-save setting behavior", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const dispatch = createPanelMessageDispatcher();
  let saves = 0;
  harness.deps.updateStoredToolSettings = () => { saves += 1; return false; };
  harness.deps.setCurrentCli = async () => { assert.fail("a failed save cannot switch CLI"); };
  harness.deps.retargetDisabledLoopSubtaskSelections = () => { assert.fail("a failed save cannot retarget"); };
  harness.deps.publishCliEnabled = () => { assert.fail("a failed save cannot publish"); };
  for (const key of ["", "unknownSetting", "__proto__"]) {
    await dispatch({ type: "updateSetting", key, value: true }, { ...harness.deps });
  }
  assert.equal(harness.calls.panelStates, 0);
  await dispatch({ type: "updateSetting", key: "cliEnabled.not-a-cli", value: true }, { ...harness.deps });
  await dispatch({ type: "updateSetting", key: "cliEnabled.claude", value: "false" }, { ...harness.deps });
  assert.equal(saves, 0);
  assert.equal(harness.calls.panelStates, 2);
  await dispatch({ type: "updateSetting", key: "cliEnabled.claude", value: false }, { ...harness.deps });
  assert.equal(saves, 1);
  assert.equal(harness.calls.panelStates, 3);
});

test("orchestrates state, runtime errors, CLI selection, and model changes", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);

  await handlePanelMessageWithDeps({ type: "requestState" }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "webviewError",
    message: "render failed",
    reason: "bad payload",
    source: "panel.js",
    lineno: 8,
    colno: 3,
  }, harness.deps);
  await handlePanelMessageWithDeps({ type: "sessionLoadError", title: "History", detail: "cannot load" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectCli", cli: "claude" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectCliModel", cli: "claude", model: null, configId: "" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "deleteCliModel", cli: "claude", model: "old", configId: "custom" }, harness.deps);

  assert.equal(harness.calls.ensured, 6);
  assert.deepEqual(harness.calls.sessionMessages[0], { cli: "codex", sessionId: "codex-session", tabId: undefined });
  assert.equal(harness.state.currentCli, "claude");
  assert.equal(harness.calls.disposedUnused, 1);
  assert.deepEqual(harness.calls.selectedModels, [{ cli: "claude", model: null, configId: "config-claude" }]);
  assert.deepEqual(harness.calls.modelMutations, ["delete"]);
  assert.match(String(harness.calls.errors[0].detail), /reason: bad payload/);
  assert.equal(harness.calls.errors[1].detail, "cannot load");
});

test("loads and exports historical messages without touching local files", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.state.repairedSessionId = "repaired-id";
  harness.state.historyLoadError = "partial history";

  await handlePanelMessageWithDeps({ type: "loadHistorySessionMessages", cli: "codex", sessionId: "old-id" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "exportHistorySessionMessages", cli: "codex", sessionId: "old-id" }, harness.deps);
  fileActions.historyExportError = new Error("write blocked");
  await handlePanelMessageWithDeps({ type: "exportHistorySessionMessages", cli: "codex", sessionId: "old-id" }, harness.deps);
  harness.state.historyReadFailure = new Error("read blocked");
  await handlePanelMessageWithDeps({ type: "loadHistorySessionMessages", cli: "codex", sessionId: "old-id" }, harness.deps);

  assert.deepEqual(harness.calls.webviewMessages[0], {
    type: "historySessionMessages",
    cli: "codex",
    sessionId: "old-id",
    resolvedSessionId: "repaired-id",
    messages: harness.state.historyMessages,
    error: "partial history",
  });
  assert.deepEqual(fileActions.historyExports[0], {
    cli: "codex",
    sessionId: "repaired-id",
    messages: harness.state.historyMessages,
  });
  assert.deepEqual(harness.calls.webviewMessages[1], {
    type: "historySessionExportResult",
    cli: "codex",
    sessionId: "old-id",
    resolvedSessionId: "repaired-id",
    path: "/virtual/history.txt",
    fileName: "history.txt",
  });
  assert.equal(harness.calls.webviewMessages[2].error, "write blocked");
  assert.match(String(harness.calls.webviewMessages[3].error), /read blocked/);
});

test("honors cancellation and executes confirmed destructive session actions", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);

  await handlePanelMessageWithDeps({ type: "deleteSession", cli: "codex", sessionId: "session-1" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "clearAllSessions" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "clearPromptHistory" }, harness.deps);
  assert.equal(harness.calls.deletedSessions.length, 0);
  assert.equal(harness.calls.clearedSessions, 0);
  assert.equal(harness.calls.clearedPromptHistory, 0);

  harness.state.warningAccepted = true;
  await handlePanelMessageWithDeps({ type: "deleteSession", cli: "codex", sessionId: "session-1" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "clearAllSessions" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "clearPromptHistory" }, harness.deps);

  assert.deepEqual(harness.calls.disposedSessions, [{ cli: "codex", sessionId: "session-1" }]);
  assert.deepEqual(harness.calls.deletedSessions, [{ cli: "codex", sessionId: "session-1" }]);
  assert.deepEqual(harness.calls.detachedSessions, [{ cli: "codex", sessionId: "session-1" }]);
  assert.equal(harness.calls.disposedAll, 1);
  assert.equal(harness.calls.clearedSessions, 1);
  assert.equal(harness.calls.clearedPromptHistory, 1);
});

test("toggles prompt history favorite state without confirmation", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);

  await handlePanelMessageWithDeps({
    type: "togglePromptHistoryFavorite",
    id: " prompt-1 ",
    favorite: true,
  }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "togglePromptHistoryFavorite",
    id: "",
    favorite: false,
  }, harness.deps);

  assert.deepEqual(harness.calls.promptFavorites, [{ id: "prompt-1", favorite: true }]);
  assert.equal(harness.calls.panelStates, 1);
});

test("records prompt history through explicit webview message", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);

  await handlePanelMessageWithDeps({
    type: "recordPromptHistory",
    prompt: " queued prompt ",
    cli: "opencode",
  }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "recordPromptHistory",
    prompt: " fallback prompt ",
  }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "recordPromptHistory",
    prompt: "",
    cli: "claude",
  }, harness.deps);

  assert.deepEqual(harness.calls.promptHistory, [
    { prompt: "queued prompt", cli: "opencode" },
    { prompt: "fallback prompt", cli: "codex" },
  ]);
  assert.equal(harness.calls.panelStates, 2);
});

test("routes global prompt toggles and refreshes the latest shared state", async (context) => {
  const harness = createHarness();
  context.after(harness.restore);
  await handlePanelMessageWithDeps({ type: "togglePromptHistoryGlobal", id: " prompt-1 ", global: true }, harness.deps);
  await handlePanelMessageWithDeps({ type: "togglePromptHistoryGlobal", id: "prompt-2", global: false }, harness.deps);
  await handlePanelMessageWithDeps({ type: "togglePromptHistoryGlobal", id: " " }, harness.deps);
  await handlePanelMessageWithDeps({ type: "refreshPromptHistory" }, harness.deps);
  assert.deepEqual(harness.calls.promptGlobals, [
    { id: "prompt-1", global: true },
    { id: "prompt-2", global: false },
  ]);
  assert.equal(harness.calls.panelStates, 3);
});

test("reports config and rules failures while preserving successful rule contracts", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);

  await handlePanelMessageWithDeps({ type: "loadRules", cli: "claude", scope: "global" }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "saveRules",
    targets: ["codex", "claude"],
    scope: "project",
    content: "be concise",
  }, harness.deps);
  harness.state.readRulesFailure = new Error("no-workspace");
  harness.state.writeRulesFailure = new Error("cannot write");
  harness.state.applyConfigFailure = new Error("invalid config");
  await handlePanelMessageWithDeps({ type: "loadRules", cli: "claude", scope: "project" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "saveRules", targets: ["codex"], scope: "global", content: "x" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "saveRules", targets: [], scope: "global", content: "x" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "applyConfig", cli: "codex", configId: "bad-config" }, harness.deps);

  assert.deepEqual(harness.calls.ruleWrites, [
    { cli: "codex", scope: "project", content: "be concise" },
    { cli: "claude", scope: "project", content: "be concise" },
  ]);
  assert.equal(harness.calls.webviewMessages[0].type, "rulesContent");
  assert.equal(harness.calls.webviewMessages[1].type, "rulesSaved");
  assert.equal(harness.calls.webviewMessages[2].type, "rulesContent");
  assert.ok(harness.calls.webviewMessages[2].error);
  assert.equal(harness.calls.webviewMessages[3].type, "rulesSaved");
  assert.ok(harness.calls.webviewMessages[3].error);
  assert.equal(harness.calls.webviewMessages[4].type, "rulesSaved");
  assert.ok(harness.calls.webviewMessages[4].error);
  assert.equal(harness.calls.webviewMessages[5].type, "configApplyError");
  assert.equal(harness.calls.webviewMessages[5].cli, "codex");
  assert.equal(harness.calls.webviewMessages[5].configId, "bad-config");
  assert.match(String(harness.calls.webviewMessages[5].error), /invalid config/);
  assert.equal(harness.calls.errors.at(-1)?.detail, harness.state.applyConfigFailure);
});

test("tab selection publishes messages before waiting for execution configuration restoration", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const events: string[] = [];
  harness.deps.restoreConversationTabConfiguration = async (tabId) => {
    assert.equal(harness.state.activeTabId, tabId);
    events.push(`restore:${tabId}`);
  };
  harness.deps.postPanelState = async () => { events.push("state"); };
  harness.deps.sendSessionMessagesToPanel = () => { events.push("messages"); };
  await handlePanelMessageWithDeps({ type: "selectConversationTab", cli: "codex", tabId: "tab-codex" }, harness.deps);
  assert.deepEqual(events, ["messages", "restore:tab-codex", "state"]);
});

test("tab selection does not publish stale panel state after another tab becomes active", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const events: string[] = [];
  harness.deps.restoreConversationTabConfiguration = async () => { harness.state.activeTabId = "other-tab"; };
  harness.deps.postPanelState = async () => { events.push("state"); };
  harness.deps.sendSessionMessagesToPanel = () => { events.push("messages"); };
  await handlePanelMessageWithDeps({ type: "selectConversationTab", cli: "codex", tabId: "tab-codex" }, harness.deps);
  assert.deepEqual(events, ["messages"]);
});

test("tab selection ignores an older selection revision", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  let selectionRevision = 0;
  harness.deps.getConversationTabSelectionRevision = () => selectionRevision;
  harness.deps.setConversationTabSelectionRevision = (revision) => { selectionRevision = revision; };
  harness.state.tabs.set("tab-claude", {
    id: "tab-claude",
    cli: "claude",
    sessionId: "claude-session",
    sessionIdByCli: { claude: "claude-session" },
    createdAt: 2,
  });

  await handlePanelMessageWithDeps({
    type: "selectConversationTab", cli: "claude", tabId: "tab-claude", selectionRevision: 2,
  }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "selectConversationTab", cli: "codex", tabId: "tab-codex", selectionRevision: 1,
  }, harness.deps);

  assert.equal(harness.state.activeTabId, "tab-claude");
  assert.equal(selectionRevision, 2);
  assert.deepEqual(harness.calls.sessionMessages, [{ cli: "claude", sessionId: "claude-session", tabId: "tab-claude" }]);
});

test("opening a history session restores its execution configuration but choosing a CLI group does not", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const restoredTabs: string[] = [];
  harness.deps.restoreConversationTabConfiguration = async (tabId) => { restoredTabs.push(tabId); };
  await handlePanelMessageWithDeps({ type: "selectSession", cli: "codex", sessionId: "saved-session" }, harness.deps);
  assert.deepEqual(restoredTabs, [harness.state.activeTabId]);
  await handlePanelMessageWithDeps({ type: "selectCli", cli: "claude" }, harness.deps);
  assert.equal(restoredTabs.length, 1);
});

test("opens the requested config for editing without applying it or switching CLI", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const targets: unknown[] = [];
  const restorers: Array<(() => void) | undefined> = [];
  const restoreFocus = () => undefined;
  harness.deps.restoreConfigFocus = restoreFocus;
  let syncs = 0;
  let applies = 0;
  harness.deps.getConfigManagerPanel = () => ({
    show: (target: unknown, restore?: () => void) => {
      targets.push(target);
      restorers.push(restore);
    },
    syncActiveConfig: () => { syncs += 1; },
  } as unknown as ReturnType<PanelMessageHandlerDeps["getConfigManagerPanel"]>);
  harness.deps.applyConfigById = async () => { applies += 1; return "applied"; };
  await handlePanelMessageWithDeps({ type: "openConfig", cli: "claude", configId: "selected" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "openConfig", cli: "codex", configId: null }, harness.deps);
  await handlePanelMessageWithDeps({ type: "openConfig" }, harness.deps);
  assert.deepEqual(targets, [{ cli: "claude", configId: "selected" }, undefined, undefined]);
  assert.deepEqual(restorers, [restoreFocus, restoreFocus, restoreFocus]);
  assert.equal(syncs, 3);
  assert.equal(applies, 0);
  assert.equal(harness.state.currentCli, "codex");
});

test("publishes the applied config and model state before notifying the webview", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const refresh = harness.deps.postPanelState;
  harness.deps.postPanelState = async () => {
    assert.deepEqual(harness.calls.webviewMessages, []);
    await refresh();
  };

  await handlePanelMessageWithDeps({ type: "applyConfig", cli: "opencode", configId: "config-1" }, harness.deps);

  assert.equal(harness.calls.webviewMessages[0].type, "configApplyApplied");
  assert.equal(harness.calls.webviewMessages[0].cli, "opencode");
  assert.equal(harness.calls.webviewMessages[0].configId, "config-1");
  assert.equal(harness.calls.panelStates, 1);
  assert.equal(harness.calls.errors.length, 0);
});

test("returns path and upload results through isolated file-action adapters", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const vscode = require("vscode") as { workspace: { workspaceFolders: unknown[] | undefined } };
  vscode.workspace.workspaceFolders = [];

  await handlePanelMessageWithDeps({ type: "pickWorkspacePath" }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "uploadFiles",
    files: [{ name: "note.txt", type: "text/plain", dataUrl: "data:text/plain;base64,bm90ZQ==" }],
  }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "exportRunStream",
    cli: "claude",
    tabId: "tab-1",
    records: [{ id: "line-1", content: "output", source: "stdout", createdAt: 1 }],
  }, harness.deps);
  fileActions.runStreamExportError = new Error("export blocked");
  await handlePanelMessageWithDeps({ type: "exportRunStream", records: [] }, harness.deps);

  assert.deepEqual(harness.calls.webviewMessages[0], {
    type: "pickWorkspacePathResult",
    paths: [],
    error: harness.calls.webviewMessages[0].error,
    canceled: true,
  });
  assert.equal(harness.calls.webviewMessages[1].type, "uploadResult");
  assert.deepEqual(harness.calls.webviewMessages[1].paths, ["/virtual/note.txt"]);
  assert.deepEqual(fileActions.uploadedFiles, [[{
    name: "note.txt",
    type: "text/plain",
    dataUrl: "data:text/plain;base64,bm90ZQ==",
  }]]);
  assert.deepEqual(fileActions.runStreamExports[0].options, { cli: "claude", tabId: "tab-1" });
  assert.equal(harness.calls.webviewMessages[2].path, "/virtual/run-stream.jsonl");
  assert.equal(harness.calls.webviewMessages[3].error, "export blocked");
});

test("rejects upload boundaries in the file-action adapter before saving", async () => {
  const {
    saveUploadedFiles,
    UPLOAD_MAX_FILES,
    UPLOAD_MAX_FILE_BYTES,
  } = require("../../webview/panelFileActions") as typeof import("../../webview/panelFileActions");
  const tinyDataUrl = "data:text/plain;base64," + Buffer.from("x").toString("base64");

  const tooMany = await saveUploadedFiles(Array.from({ length: UPLOAD_MAX_FILES + 1 }, (_, index) => ({
    name: `file-${index}.txt`,
    type: "text/plain",
    dataUrl: tinyDataUrl,
  })));
  assert.deepEqual(tooMany.paths, []);
  assert.match(String(tooMany.error), /附件数量过多/);

  const tooLarge = await saveUploadedFiles([{
    name: "large.bin",
    type: "application/octet-stream",
    dataUrl: "data:application/octet-stream;base64," + Buffer.alloc(UPLOAD_MAX_FILE_BYTES + 1).toString("base64"),
  }]);
  assert.deepEqual(tooLarge.paths, []);
  assert.match(String(tooLarge.error), /单文件最大/);

  const nineMbDataUrl = "data:application/octet-stream;base64," + Buffer.alloc(9 * 1024 * 1024).toString("base64");
  const overOldTotal = await saveUploadedFiles([
    { name: "a.bin", type: "application/octet-stream", dataUrl: nineMbDataUrl },
    { name: "b.bin", type: "application/octet-stream", dataUrl: nineMbDataUrl },
    { name: "c.bin", type: "application/octet-stream", dataUrl: nineMbDataUrl },
  ]);
  try {
    assert.equal(overOldTotal.error, undefined);
    assert.equal(overOldTotal.paths.length, 3);
  } finally {
    for (const savedPath of overOldTotal.paths) {
      fs.rmSync(savedPath, { force: true });
    }
  }
});

test("forwards settings and prompts to action handlers and leaves unknown messages as a no-op", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const logger = require("../../logger") as typeof import("../../logger");
  const debug = t.mock.method(logger, "logDebug", async () => {});

  await handlePanelMessageWithDeps({ type: "updateSetting", key: "interactiveMode.claude", value: "plan" }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "sendPrompt",
    prompt: "summarize",
    cli: "codex",
    tabId: "tab-codex",
    interactiveMode: "coding",
  }, harness.deps);
  await handlePanelMessageWithDeps({ type: "stopRun" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "not-a-panel-message" } as unknown as PanelMessage, harness.deps);
  assert.deepEqual(debug.mock.calls.map((call) => call.arguments), [
    ["panel-message-unhandled", { type: "not-a-panel-message" }],
  ]);

  assert.deepEqual(harness.calls.interactiveModes, [
    { cli: "claude", mode: "plan" },
    { cli: "codex", mode: "coding" },
  ]);
  assert.equal(harness.calls.promptRuns.length, 1);
  assert.equal(harness.calls.promptRuns[0].displayPrompt, "summarize");
  assert.deepEqual(harness.calls.stoppedTabs, ["tab-codex"]);
  assert.equal(isPanelMessageType({ type: "stopRun" }, "sendPrompt"), false);
});

test("records a failed panel handler once and propagates the original error", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const logger = require("../../logger") as typeof import("../../logger");
  const errors = t.mock.method(logger, "logError", async () => {});
  const failure = new Error("state unavailable");
  harness.deps.postPanelState = async () => { throw failure; };
  await assert.rejects(handlePanelMessageWithDeps({ type: "requestState" }, harness.deps), (error) => error === failure);
  assert.deepEqual(errors.mock.calls.map((call) => call.arguments), [
    ["panel-message-handler-failed", { type: "requestState", error: failure.message }],
  ]);
});

test("dispatches setting messages using the current CLI, workspace object, and active configuration on every call", async (context) => {
  const { deps, calls, state, restore } = createHarness();
  context.after(restore);
  let activeConfig = "first.profile";
  const thinking: unknown[][] = [];
  deps.getActiveConfigIdForCli = () => activeConfig;
  deps.getSelectedCliModel = (cli) => `${cli}:${activeConfig}`;
  deps.setCliModelThinkingMode = (...args) => { thinking.push(args); };
  const firstWorkspace: WorkspaceSettings = { workspaceMemoryEnabled: true };
  state.workspaceSettings = firstWorkspace;
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "thinkingMode", value: "high" }, deps);
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "selectedModel.codex", value: " first model " }, deps);
  state.currentCli = "claude";
  activeConfig = "second.profile";
  const secondWorkspace: WorkspaceSettings = { workspaceMemoryEnabled: false };
  state.workspaceSettings = secondWorkspace;
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "thinkingMode", value: "low" }, deps);
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "selectedModel.codex", value: " updated codex model " }, deps);
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "selectedModel.claude", value: " second model " }, deps);
  assert.deepEqual(thinking, [
    ["codex", "codex:first.profile", "high"],
    ["claude", "claude:second.profile", "low"],
  ]);
  assert.deepEqual(calls.selectedModels, [
    { cli: "codex", model: " first model ", configId: "first.profile" },
    { cli: "codex", model: " updated codex model ", configId: "second.profile" },
    { cli: "claude", model: " second model ", configId: "second.profile" },
  ]);
  assert.deepEqual(firstWorkspace, { workspaceMemoryEnabled: true, thinkingMode: "high" });
  assert.deepEqual(secondWorkspace, { workspaceMemoryEnabled: false, thinkingMode: "low" });
  assert.equal(state.workspaceSettings, secondWorkspace);
  assert.deepEqual(calls.savedSettings, [firstWorkspace, secondWorkspace]);
  assert.equal(calls.ensured, 5);
  assert.equal(calls.panelStates, 5);
});

test("covers model, session, workspace, and command routing through isolated adapters", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const vscode = require("vscode") as {
    Uri: { parse: (value: string) => unknown };
    window: { showQuickPick?: (items: Array<{ value: string }>) => Promise<Array<{ value: string }> | undefined> };
    workspace: { workspaceFolders: unknown[] | undefined; asRelativePath?: (uri: unknown, includeWorkspaceFolder?: boolean) => string };
  };
  const originalParse = vscode.Uri.parse;
  const originalQuickPick = vscode.window.showQuickPick;
  const originalRelativePath = vscode.workspace.asRelativePath;
  const originalBuildPathItems = panelFileActionsMock.buildWorkspacePathItems;
  let closedTabId: string | null = null;
  let compactRuns = 0;
  let openedLoopPanel: unknown = null;
  let configShows = 0;
  let configSyncs = 0;
  t.after(() => {
    vscode.Uri.parse = originalParse;
    vscode.window.showQuickPick = originalQuickPick;
    vscode.workspace.asRelativePath = originalRelativePath;
    panelFileActionsMock.buildWorkspacePathItems = originalBuildPathItems;
  });

  vscode.workspace.workspaceFolders = [{}];
  vscode.workspace.asRelativePath = (uri) => `relative:${String((uri as { toString: () => string }).toString())}`;
  vscode.window.showQuickPick = async (items) => [items[0]];
  panelFileActionsMock.buildWorkspacePathItems = async () => [{ label: "src", value: "src" }];
  harness.deps.closeConversationTabAndRefreshPanel = async (tabId) => { closedTabId = tabId; };
  harness.deps.runContextCompactionCommand = async () => { compactRuns += 1; };
  harness.deps.openLoopGroupChatPanel = async (options) => { openedLoopPanel = options; };
  harness.deps.getConfigManagerPanel = () => ({
    show: () => { configShows += 1; },
    syncActiveConfig: () => { configSyncs += 1; },
  } as unknown as ReturnType<PanelMessageHandlerDeps["getConfigManagerPanel"]>);

  await handlePanelMessageWithDeps({ type: "webviewDebug", event: "debug", payload: { source: "test" } }, harness.deps);
  await handlePanelMessageWithDeps({ type: "inspectModelManager", cli: "codex" }, harness.deps);
  harness.deps.updateOpenCodeRoleModel = async () => "role update failed";
  await handlePanelMessageWithDeps({ type: "updateOpenCodeRoleModel", role: "primary", value: "model" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "addCliModel", cli: "claude", model: "new", configId: "explicit" }, harness.deps);
  harness.deps.addCliModel = () => null;
  await handlePanelMessageWithDeps({ type: "addCliModel", cli: "claude", model: "ignored" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "renameCliModel", cli: "claude", previousModel: "new", nextModel: "renamed" }, harness.deps);
  harness.deps.renameCliModel = () => null;
  await handlePanelMessageWithDeps({ type: "renameCliModel", cli: "claude", previousModel: "renamed", nextModel: "ignored" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "moveCliModel", cli: "claude", model: "renamed", direction: "up" }, harness.deps);
  harness.deps.moveCliModel = () => null;
  await handlePanelMessageWithDeps({ type: "moveCliModel", cli: "claude", model: "renamed", direction: "down" }, harness.deps);

  harness.state.tabs.set("tab-claude", {
    id: "tab-claude",
    cli: "claude",
    sessionId: "resolved-session",
    sessionIdByCli: { claude: "resolved-session" },
    createdAt: 2,
  });
  await handlePanelMessageWithDeps({ type: "selectSession", cli: "claude", sessionId: "old-local" }, harness.deps);
  harness.state.tabs.delete("tab-claude");
  await handlePanelMessageWithDeps({ type: "selectSession", cli: "claude", sessionId: "another-local" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectSession", cli: "opencode", sessionId: null }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectConversationTab", cli: "codex", tabId: "missing-tab" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectConversationTab", cli: "codex", tabId: "tab-codex" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "closeConversationTab", cli: "codex", tabId: "tab-codex" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "newSession" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "resetConversationTabSession" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "openConfig" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "applyConfig", cli: "codex", configId: "good-config" }, harness.deps);

  await handlePanelMessageWithDeps({ type: "resolveDropPaths", uris: [] }, harness.deps);
  await handlePanelMessageWithDeps({ type: "resolveDropPaths", uris: ["file:///workspace/src"] }, harness.deps);
  vscode.Uri.parse = () => { throw new Error("bad URI"); };
  await handlePanelMessageWithDeps({ type: "resolveDropPaths", uris: ["bad"] }, harness.deps);
  vscode.Uri.parse = originalParse;

  await handlePanelMessageWithDeps({ type: "pickWorkspacePath" }, harness.deps);
  vscode.window.showQuickPick = async () => undefined;
  await handlePanelMessageWithDeps({ type: "pickWorkspacePath" }, harness.deps);
  panelFileActionsMock.buildWorkspacePathItems = async () => { throw new Error("read failed"); };
  await handlePanelMessageWithDeps({ type: "pickWorkspacePath" }, harness.deps);
  panelFileActionsMock.buildWorkspacePathItems = originalBuildPathItems;

  await handlePanelMessageWithDeps({ type: "initializeWorkspaceHarness", enabled: false }, harness.deps);
  await handlePanelMessageWithDeps({ type: "initializeWorkspaceHarness", enabled: true }, harness.deps);
  await handlePanelMessageWithDeps({ type: "installCodeGraph" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "runCommonCommand", command: "compactContext" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "openLoopGroupChat", taskId: "task-1", roundKey: "round-1" }, harness.deps);

  assert.equal(closedTabId, "tab-codex");
  assert.equal(compactRuns, 1);
  assert.equal(harness.calls.codeGraphInstalls, 1);
  assert.deepEqual(openedLoopPanel, { taskId: "task-1", roundKey: "round-1" });
  assert.ok(configShows >= 1);
  assert.ok(configSyncs >= 2);
  assert.ok(harness.calls.errors.some((entry) => entry.detail === "role update failed"));
  assert.ok(harness.calls.modelMutations.includes("new-opencode"));
  assert.ok(harness.calls.webviewMessages.some((message) => (
    message.type === "dropPathsResult"
    && (message.paths as unknown[] | undefined)?.[0] === "relative:file:///workspace/src"
  )));
  assert.ok(harness.calls.webviewMessages.some((message) => (
    message.type === "pickWorkspacePathResult"
    && (message.paths as unknown[] | undefined)?.[0] === "src"
  )));
  assert.ok(harness.calls.webviewMessages.some((message) => message.type === "pickWorkspacePathResult" && message.canceled === true));
});

test("cancelling Harness repair preserves the saved preference and refreshes the panel", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.state.workspaceSettings.workspaceMemoryEnabled = true;
  harness.state.initializedHarness = false;
  const request = { type: "initializeWorkspaceHarness", enabled: true } as const;

  await handlePanelMessageWithDeps(request, harness.deps);
  assert.equal(harness.state.workspaceSettings.workspaceMemoryEnabled, true);
  assert.deepEqual(harness.calls.savedSettings, []);
  assert.equal(harness.calls.panelStates, 1);

  harness.state.initializedHarness = true;
  await handlePanelMessageWithDeps(request, harness.deps);
  assert.deepEqual(harness.calls.savedSettings, [{ workspaceMemoryEnabled: true }]);
  assert.equal(harness.calls.panelStates, 2);
});

test("updates the active CLI through session and tab selection fallbacks", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.state.tabs.set("tab-claude", {
    id: "tab-claude",
    cli: "claude",
    sessionId: "resolved-session",
    sessionIdByCli: { claude: "resolved-session" },
    createdAt: 2,
  });
  harness.deps.setCurrentCli = async () => undefined;

  await handlePanelMessageWithDeps({ type: "selectSession", cli: "claude", sessionId: "old-local" }, harness.deps);

  harness.deps.setActiveConversationTab = () => null;
  await handlePanelMessageWithDeps({ type: "selectConversationTab", cli: "claude", tabId: "tab-claude" }, harness.deps);

  assert.equal(harness.state.currentCli, "claude");
  assert.equal(harness.calls.statusUpdates, 1);
  assert.deepEqual(harness.calls.savedSettings, [{ currentCli: "claude" }]);
});

test("restores CLI after a canceled switch and accepts model changes for an executed tab", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const tabSelections: Array<{ role: string; configId: string | null; model?: string | null }> = [];
  harness.deps.recordConversationTabModelSelection = (role, configId, selection) => {
    tabSelections.push({ role, configId, model: selection.model });
  };
  harness.deps.getActiveConversationTabBinding = (cli) => (
    cli === "codex" ? { cli, sessionId: "codex-session" } : null
  );

  await handlePanelMessageWithDeps({ type: "selectCli", cli: "claude" }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "selectCliModel", cli: "codex", model: "stale-tab-model", configId: "config-codex", tabId: "stale-tab",
  }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectCliModel", cli: "codex", model: "new-model" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectCliLoopModel", cli: "codex", role: "main", model: "new-loop-model" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "updateOpenCodeRoleModel", role: "primary", value: "new-opencode-model" }, harness.deps);

  assert.equal(harness.state.currentCli, "codex");
  assert.deepEqual(harness.calls.selectedModels, [
    { cli: "codex", model: "new-model", configId: "config-codex" },
  ]);
  assert.deepEqual(tabSelections, [
    { role: "vibe", configId: "config-codex", model: "new-model" },
    { role: "main", configId: "config-codex", model: "new-loop-model" },
  ]);
  assert.equal(harness.calls.panelStates, 4);
});

test("confirms an executed session before switching CLI and restores on cancel", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.deps.getActiveConversationTabBinding = (cli) => (
    cli === "codex" ? { cli, sessionId: "codex-session" } : null
  );
  const confirmations: Array<{ message: string; confirmLabel: string }> = [];
  harness.deps.confirm = async (message, confirmLabel) => {
    confirmations.push({ message, confirmLabel });
    return false;
  };

  await handlePanelMessageWithDeps({ type: "selectCli", cli: "claude" }, harness.deps);

  assert.equal(harness.state.currentCli, "codex");
  assert.deepEqual(confirmations, [{
    message: "切换其它 CLI 会丢失上下文，确定？",
    confirmLabel: "确定",
  }]);
});

test("switches an executed session after CLI confirmation and skips confirmation without a session ID", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  harness.deps.getActiveConversationTabBinding = (cli) => (
    cli === "codex" ? { cli, sessionId: "codex-session" } : null
  );
  harness.state.warningAccepted = true;

  await handlePanelMessageWithDeps({ type: "selectCli", cli: "claude" }, harness.deps);

  assert.equal(harness.state.currentCli, "claude");

  harness.state.currentCli = "codex";
  harness.deps.getActiveConversationTabBinding = (cli) => (
    cli === "codex" ? { cli, sessionId: null } : null
  );
  harness.deps.confirm = async () => {
    throw new Error("confirmation should not be requested without a session ID");
  };

  await handlePanelMessageWithDeps({ type: "selectCli", cli: "opencode" }, harness.deps);

  assert.equal(harness.state.currentCli, "opencode");
});

test("routes optional panel fields through their empty and fallback contracts", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  await handlePanelMessageWithDeps({ type: "webviewError", message: "minimal error" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "webviewError", message: "" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "webviewDebug", event: "debug-without-payload" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "selectCliModel", cli: "codex", model: "model", configId: "explicit" }, harness.deps);
  harness.deps.updateOpenCodeRoleModel = undefined;
  await handlePanelMessageWithDeps({ type: "updateOpenCodeRoleModel", role: "small", value: null }, harness.deps);
  await handlePanelMessageWithDeps({ type: "renameCliModel", cli: "codex", previousModel: "old", nextModel: "new", configId: "explicit" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "deleteCliModel", cli: "codex", model: "old" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "moveCliModel", cli: "codex", model: "old", direction: "down", configId: "explicit" }, harness.deps);

  harness.state.historyLoadError = undefined;
  await handlePanelMessageWithDeps({ type: "loadHistorySessionMessages", cli: "codex", sessionId: "old-id" }, harness.deps);
  fileActions.historyExportError = new Error("");
  await handlePanelMessageWithDeps({ type: "exportHistorySessionMessages", cli: "codex", sessionId: "old-id" }, harness.deps);
  fileActions.runStreamExportError = new Error("");
  await handlePanelMessageWithDeps({ type: "exportRunStream", records: [] }, harness.deps);
  await handlePanelMessageWithDeps({ type: "resolveDropPaths", uris: "invalid" } as unknown as PanelMessage, harness.deps);

  harness.state.readRulesFailure = new Error("other read failure");
  harness.state.writeRulesFailure = new Error("other write failure");
  await handlePanelMessageWithDeps({ type: "loadRules", cli: "codex", scope: "global" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "saveRules", targets: ["codex"], scope: "global" } as unknown as PanelMessage, harness.deps);
  harness.state.writeRulesFailure = new Error("no-workspace");
  await handlePanelMessageWithDeps({ type: "saveRules", targets: ["codex"], scope: "global", content: "x" }, harness.deps);
  await handlePanelMessageWithDeps({ type: "openLoopGroupChat", taskId: null as unknown as string, roundKey: 7 as unknown as string }, harness.deps);

  assert.match(String(harness.calls.errors[0]?.detail), /minimal error/);
  assert.deepEqual(harness.calls.selectedModels, [{ cli: "codex", model: "model", configId: "explicit" }]);
  assert.ok(harness.calls.webviewMessages.some((message) => message.type === "historySessionMessages" && message.error === undefined));
  assert.ok(harness.calls.webviewMessages.some((message) => message.type === "rulesContent" && message.error));
  assert.ok(harness.calls.webviewMessages.some((message) => message.type === "rulesSaved" && message.error));
});

test("routes special panel messages through the unified router", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  const variants: Array<{ role: "primary" | "small"; value: string | null }> = [];
  const interactions: PanelMessage[] = [];
  harness.deps.updateOpenCodeVariant = (role, value) => {
    variants.push({ role, value });
  };
  harness.deps.resolveHumanInteractionResponse = (message) => {
    interactions.push(message);
  };

  await handlePanelMessageWithDeps({
    type: "updateOpenCodeVariant",
    role: "small",
    value: "  high  ",
  }, harness.deps);
  await handlePanelMessageWithDeps({
    type: "humanInteractionResponse",
    interactionId: "interaction-1",
    tabId: "tab-codex",
    status: "completed",
    values: { answer: "yes" },
  }, harness.deps);

  assert.deepEqual(variants, [{ role: "small", value: "high" }]);
  assert.deepEqual(interactions, [{
    type: "humanInteractionResponse",
    interactionId: "interaction-1",
    tabId: "tab-codex",
    status: "completed",
    values: { answer: "yes" },
  }]);
  assert.equal(harness.calls.panelStates, 1);
});

test("the global default is saved without switching the current task and applied on new tabs", async (t) => {
  const { deps, calls, restore } = createHarness();
  t.after(restore);
  let settings: ToolSettingsState = {};
  deps.readStoredToolSettings = () => settings;
  deps.updateStoredToolSettings = (update) => {
    settings = { ...settings, ...update };
    return true;
  };
  await handlePanelMessageWithDeps({ type: "newSession" }, deps);
  assert.equal(calls.interactiveModes.at(-1)?.mode, "coding");
  for (const mode of ["loop", "loop_plus", "coding"] as const) {
    const previousModeChanges = calls.interactiveModes.length;
    await handlePanelMessageWithDeps({ type: "updateSetting", key: "newTaskInteractiveMode", value: mode }, deps);
    assert.equal(settings.newTaskInteractiveMode, mode);
    assert.equal(calls.interactiveModes.length, previousModeChanges);
    await handlePanelMessageWithDeps({ type: "newSession" }, deps);
    assert.equal(calls.interactiveModes.at(-1)?.mode, mode);
  }
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "newTaskInteractiveMode", value: "plan" }, deps);
  assert.equal(settings.newTaskInteractiveMode, "coding");
  deps.updateStoredToolSettings = () => false;
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "newTaskInteractiveMode", value: "loop" }, deps);
  assert.equal(settings.newTaskInteractiveMode, "coding");
  assert.match(String(calls.errors.at(-1)?.detail), /默认任务模式保存失败/);
});

test("chat input height is saved globally and invalid updates leave the preference unchanged", async (t) => {
  const { deps, calls, restore } = createHarness();
  t.after(restore);
  const updates: Array<Partial<ToolSettingsState>> = [];
  deps.updateStoredToolSettings = (patch) => {
    updates.push(patch);
    return true;
  };
  for (const value of [160.5, 58.5, 20, "160", Infinity]) {
    await handlePanelMessageWithDeps({ type: "updateSetting", key: "promptInputHeight", value }, deps);
  }
  assert.deepEqual(updates, [{ promptInputHeight: 160.5 }, { promptInputHeight: 58.5 }]);
  assert.equal(calls.errors.length, 0);
  deps.updateStoredToolSettings = () => false;
  await handlePanelMessageWithDeps({ type: "updateSetting", key: "promptInputHeight", value: 160 }, deps);
  assert.match(String(calls.errors.at(-1)?.detail), /输入框高度保存失败/);
});

test("tab creation targets its own snapshot even when the active tab changes during refresh", async () => {
  const { deps, state, calls } = createHarness();
  const tabId = "ui-tab-123-abc";
  const originalTabId = state.activeTabId;
  deps.postPanelState = async () => { state.activeTabId = originalTabId; };
  await handlePanelMessageWithDeps({ type: "newSession", tabId }, deps);
  assert.equal(state.tabs.get(tabId)?.sessionId, null);
  assert.equal(calls.sessionMessages.at(-1)?.tabId, tabId);
  assert.deepEqual(calls.webviewMessages.at(-1), { type: "conversationTabCreateSettled", tabId, ready: true });
  await handlePanelMessageWithDeps({ type: "newSession", tabId }, deps);
  assert.deepEqual(calls.webviewMessages.at(-1), { type: "conversationTabCreateSettled", tabId, ready: false });
  assert.equal(calls.sessionMessages.length, 1);
});

test("reports the live Codex long-connection count without changing sessions", async (t) => {
  const harness = createHarness();
  t.after(harness.restore);
  await handlePanelMessageWithDeps({ type: "queryCodexLongConnectionCount", token: 4 }, harness.deps);
  await handlePanelMessageWithDeps({ type: "queryCodexLongConnectionCount", token: Number.NaN }, harness.deps);
  const counts = harness.calls.webviewMessages.filter((message) => message.type === "codexLongConnectionCount");
  assert.equal(counts.length, 2);
  assert.equal(counts[0]?.token, 4);
  assert.equal(typeof counts[0]?.count, "number");
  assert.ok(Number(counts[0]?.count) >= 0);
  assert.equal(counts[1]?.token, null);
  assert.equal(harness.calls.sessionMessages.length, 0);
  assert.equal(harness.state.tabs.size, 1);
});
