import test = require("node:test");
import assert = require("node:assert/strict");

import { type CliName } from "../../cli/types";
import { getCliDisplayName } from "../../cli/installer";
import {
  createSessionTabsController,
  findConversationTabForLoopResume,
  isConversationTabExecutionLocked,
  resolveAutoInteractiveModeForLoopTask,
  setConversationTabSessionIdForCli,
  switchConversationTabCli,
  type ConversationTabsState,
} from "../../sessionTabs";
import { VIEW_CONTENT_SCRIPT_EVENT_BINDINGS } from "../../webview/viewContentScript/eventBindings";
import { VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING } from "../../webview/viewContentScript/messageRendering";
import type { WorkspaceSettings } from "../../workspaceSettingsStore";

type TabSummary = {
  id: string;
  loopReview?: true;
  loopTaskRole?: string;
  loopTaskId?: string;
  loopTaskRunning?: boolean;
  loopTaskStatus?: string;
  loopMainTabCloseLocked?: boolean;
  loopSchedulingMode?: string;
  executionLocked?: boolean;
  lockedPrimaryModel?: string | null;
};

function extractFunctionSource(script: string, name: string): string {
  const start = script.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} should exist in webview script`);

  const bodyStart = script.indexOf("{", start);
  assert.notEqual(bodyStart, -1, `${name} should have a body`);

  let depth = 0;
  for (let index = bodyStart; index < script.length; index += 1) {
    const char = script[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return script.slice(start, index + 1);
      }
    }
  }

  throw new Error(`${name} body was not terminated`);
}

function buildIsLoopMainTabCloseLocked(
  tabs: TabSummary[],
  runningTabIds: readonly string[],
): (tab: TabSummary | null) => boolean {
  const functionSource = extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, "isLoopMainTabCloseLocked");
  const state = { conversationTabs: { tabs } };
  const running = new Set(runningTabIds);
  const isTabRunning = (tabId: string | undefined): boolean => Boolean(tabId && running.has(tabId));
  const getLoopMetaForTabSummary = (tab: TabSummary | null): { taskRole: string; loopTaskId: string } | null => {
    if (!tab || !tab.loopTaskRole || !tab.loopTaskId) {
      return null;
    }
    return {
      taskRole: tab.loopTaskRole,
      loopTaskId: tab.loopTaskId,
    };
  };

  return new Function(
    "state",
    "isTabRunning",
    "getLoopMetaForTabSummary",
    `${functionSource}; return isLoopMainTabCloseLocked;`,
  )(state, isTabRunning, getLoopMetaForTabSummary) as (tab: TabSummary | null) => boolean;
}

function buildIsConversationTabRunning(
  runningTabIds: readonly string[],
): (tab: TabSummary | null) => boolean {
  const functionSource = extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, "isConversationTabRunning");
  const running = new Set(runningTabIds);
  const isTabRunning = (tabId: string | undefined): boolean => Boolean(tabId && running.has(tabId));
  const isLoopMainTab = (tab: TabSummary | null): boolean => tab?.loopTaskRole === "main";

  return new Function(
    "isTabRunning",
    "isLoopMainTab",
    `${functionSource}; return isConversationTabRunning;`,
  )(isTabRunning, isLoopMainTab) as (tab: TabSummary | null) => boolean;
}

function buildSyncRunningStateForActiveTab(tab: TabSummary | null): {
  isRunning: boolean;
  startedAt: number;
} {
  const source = extractFunctionSource(
    VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING,
    "syncRunningStateForActiveTab",
  );
  const updates: Array<{ isRunning: boolean; startedAt: number }> = [];
  const activeTabId = tab?.id ?? null;
  const runtime = new Function(
    "getActiveConversationTabId",
    "getConversationTabSummary",
    "isConversationTabRunning",
    "isTabRunning",
    "getTabRunStartedAt",
    "updateRunningState",
    "syncConversationControlsForActiveTab",
    source + "; return syncRunningStateForActiveTab;",
  )(
    () => activeTabId,
    () => tab,
    (candidate: TabSummary | null) => Boolean(
      candidate
      && candidate.loopTaskRole === "main"
      && (candidate.loopTaskRunning === true || candidate.loopTaskStatus === "running"),
    ),
    () => false,
    () => 0,
    (isRunning: boolean, options: { startedAt?: number }) => {
      updates.push({ isRunning, startedAt: options.startedAt ?? 0 });
    },
    () => undefined,
  ) as () => void;
  runtime();
  return updates[0] ?? { isRunning: false, startedAt: 0 };
}

function buildFormatConversationTabCliLabel(): (cli: string | null | undefined) => string {
  const functionSource = extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, "formatConversationTabCliLabel");
  return new Function(
    "formatCliDisplayName",
    `${functionSource}; return formatConversationTabCliLabel;`,
  )(getCliDisplayName) as (cli: string | null | undefined) => string;
}

function buildFormatConversationTabLabel(): (tab: TabSummary | null, baseLabel: string) => string {
  const functionSource = extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, "formatConversationTabLabel");
  const getLoopMetaForTabSummary = (
    tab: TabSummary | null,
  ): { taskRole: string; loopTaskId: string } | null => {
    if (!tab || !tab.loopTaskRole || !tab.loopTaskId) {
      return null;
    }
    return {
      taskRole: tab.loopTaskRole,
      loopTaskId: tab.loopTaskId,
    };
  };

  return new Function(
    "getLoopMetaForTabSummary",
    "getDepartmentConversationTabPresentation",
    `${functionSource}; return formatConversationTabLabel;`,
  )(getLoopMetaForTabSummary, () => null) as (tab: TabSummary | null, baseLabel: string) => string;
}

function buildWebviewAutoInteractiveModeResolver(): (tab: TabSummary | null) => string {
  const functionSource = extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, "resolveAutoInteractiveModeForTab");
  const explicitModeSource = extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, "getExplicitInteractiveModeForTab");
  const getLoopMetaForTabSummary = (
    tab: TabSummary | null,
  ): { taskRole: string; loopTaskId: string } | null => {
    if (!tab || !tab.loopTaskRole || !tab.loopTaskId) {
      return null;
    }
    return {
      taskRole: tab.loopTaskRole,
      loopTaskId: tab.loopTaskId,
    };
  };

  return new Function(
    "getLoopMetaForTabSummary",
    "getDepartmentConversationTabPresentation",
    "getConversationRuntimeState",
    `${explicitModeSource}; ${functionSource}; return resolveAutoInteractiveModeForTab;`,
  )(getLoopMetaForTabSummary, () => null, () => null) as (tab: TabSummary | null) => string;
}

function buildResetConversationTabSessionRequest(
  resetLocked: boolean,
  sentMessages: Record<string, unknown>[],
  onPromptContextArmed: () => void,
): () => void {
  const functionSource = extractFunctionSource(
    VIEW_CONTENT_SCRIPT_EVENT_BINDINGS,
    "requestResetConversationTabSession",
  );
  return new Function(
    "isActiveConversationTabResetLocked",
    "armPromptContextForConversationStart",
    "vscode",
    "state",
    "getActiveConversationTabId",
    `${functionSource}; return requestResetConversationTabSession;`,
  )(
    () => resetLocked,
    onPromptContextArmed,
    { postMessage: (message: Record<string, unknown>) => sentMessages.push(message) },
    { currentCli: "codex" },
    () => "tab-1",
  ) as () => void;
}

test("conversation tabs use capitalized CLI labels and keep Kimi separate from KimiCode", () => {
  const formatCliLabel = buildFormatConversationTabCliLabel();

  assert.equal(formatCliLabel("opencode"), "OpCode");
  assert.equal(formatCliLabel("codex"), "Codex");
  assert.equal(formatCliLabel("claude"), "Claude");
  assert.equal(formatCliLabel("grok"), "Grok");
  assert.equal(formatCliLabel("dsh"), "DSH");
  assert.equal(formatCliLabel("kimi-code"), "Kimi");
  assert.equal(formatCliLabel(""), "Session");
  assert.equal(formatCliLabel(undefined), "Session");
});

test("uses moon and star icons to identify Loop and Loop+ task tabs", () => {
  const formatLabel = buildFormatConversationTabLabel();

  assert.equal(
    formatLabel({ id: "main-tab", loopTaskRole: "main", loopTaskId: "task-1" }, "codex"),
    "🌛 codex",
  );
  assert.equal(
    formatLabel({ id: "opencode-main-tab", loopTaskRole: "main", loopTaskId: "task-opencode" }, "opcode"),
    "🌛 opcode",
  );
  assert.equal(
    formatLabel({ id: "main-tab-2", loopTaskRole: "main", loopTaskId: "task-2" }, "codex2"),
    "🌛 codex2",
  );
  assert.equal(
    formatLabel({ id: "subtask-tab", loopTaskRole: "subtask", loopTaskId: "task-1" }, "codex2"),
    "⭐️ codex2",
  );
  assert.equal(formatLabel({ id: "ordinary-tab" }, "claude"), "claude");
  assert.equal(formatLabel({ id: "review-tab", loopTaskRole: "subtask", loopTaskId: "task-1", loopReview: true }, "Grok2"), "🚑 Grok2");
});

test("automatically selects Loop mode only for a Loop main task tab", () => {
  const resolveWebviewMode = buildWebviewAutoInteractiveModeResolver();
  const mainTab = { id: "main-tab", loopTaskRole: "main", loopTaskId: "task-1" };
  const subtaskTab = { id: "subtask-tab", loopTaskRole: "subtask", loopTaskId: "task-1" };
  const incompleteMainTab = { id: "incomplete-main-tab", loopTaskRole: "main" };
  const ordinaryTab = { id: "ordinary-tab" };

  assert.equal(resolveWebviewMode(mainTab), "loop");
  assert.equal(resolveWebviewMode({ ...mainTab, loopSchedulingMode: "classic" }), "loop");
  assert.equal(resolveWebviewMode({ ...mainTab, loopSchedulingMode: " event_driven " }), "loop_plus");
  assert.equal(resolveWebviewMode({ ...mainTab, loopSchedulingMode: "event_driven" }), "loop_plus");
  assert.equal(resolveWebviewMode({ ...mainTab, id: "other-main", loopSchedulingMode: "unknown" }), "loop");
  assert.equal(resolveWebviewMode({ ...subtaskTab, loopSchedulingMode: "event_driven" }), "coding");
  assert.equal(resolveAutoInteractiveModeForLoopTask("main", "task-1"), "loop");
  assert.equal(resolveWebviewMode(subtaskTab), "coding");
  assert.equal(resolveAutoInteractiveModeForLoopTask("subtask", "task-1"), "coding");
  assert.equal(resolveWebviewMode(incompleteMainTab), "coding");
  assert.equal(resolveAutoInteractiveModeForLoopTask("main", null), "coding");
  assert.equal(resolveWebviewMode(ordinaryTab), "coding");
  assert.equal(resolveAutoInteractiveModeForLoopTask(undefined, undefined), "coding");
});

test("finds the same Loop main tab after that tab switches to a new CLI group", () => {
  const tab = {
    id: "main-tab",
    cli: "opencode" as const,
    sessionId: "opencode-session",
    sessionIdByCli: {
      codex: "codex-loop-session",
      opencode: "opencode-session",
    },
    createdAt: 1,
  };
  const resolved = findConversationTabForLoopResume(
    [tab],
    { id: "loop-task-1", cli: "codex", sessionId: "codex-loop-session" },
    (_candidate, cli) => cli === "codex"
      ? { taskRole: "main", loopTaskId: "loop-task-1" }
      : {},
  );

  assert.equal(resolved, tab);
  assert.equal(resolved?.cli, "opencode");
  assert.equal(resolved?.sessionId, "opencode-session");
});

test("主任务定位跳过已标记的子任务和其它任务的会话读取", () => {
  const base = { cli: "codex" as const, sessionId: "s", sessionIdByCli: {}, createdAt: 1 };
  const tabs = [{ ...base, id: "child", loopSubtaskId: "c" }, { ...base, id: "other", loopTaskId: "other" }, { ...base, id: "main" }];
  const visited: string[] = [];
  const result = findConversationTabForLoopResume(tabs, { ...base, id: "target" }, tab => {
    visited.push(tab.id);
    return { taskRole: "main", loopTaskId: "target" };
  });
  assert.equal(result?.id, "main");
  assert.deepEqual(visited, ["main"]);
});

test("Loop main session fallback excludes child and other tasks sharing the session", () => {
  const task = { id: "target", cli: "codex" as const, sessionId: "shared" };
  const tabs = ["child", "other", "unassigned", "main"].map((id) => ({ id, cli: task.cli,
    sessionId: task.sessionId, sessionIdByCli: { codex: task.sessionId }, createdAt: 1 }));
  const context = (tab: { id: string }) => tab.id === "child" ? { taskRole: "subtask" as const, loopTaskId: task.id }
    : tab.id === "other" ? { taskRole: "main" as const, loopTaskId: "another-task" }
    : tab.id === "main" ? { taskRole: "main" as const, loopTaskId: task.id } : {};
  assert.equal(findConversationTabForLoopResume(tabs, task, context)?.id, "main");
  assert.equal(findConversationTabForLoopResume(tabs.slice(0, 3), task, context)?.id, "unassigned");
  assert.equal(findConversationTabForLoopResume(tabs.slice(0, 2), task, context), null);
});

test("an unassigned main tab keeps its task across restart and releases it when the session changes", () => {
  const state: ConversationTabsState = { activeTabId: null, tabs: [] };
  const settings: WorkspaceSettings = { conversationTabs: { activeTabId: "tab", tabs: [{ id: "tab", cli: "codex", sessionId: null,
    sessionIdByCli: {}, createdAt: 1, pendingLoopMainTaskId: "waiting-task" }] } };
  const controller = createSessionTabsController({ state, pendingDrafts: {}, conversationTabPrefix: "tab_",
    getCurrentCli: () => "codex", setCurrentCli: () => undefined, getDefaultCli: () => "codex", isCliName: (value): value is CliName => value === "codex",
    getLatestSessionId: () => null, getSessionStore: () => undefined, getWorkspaceSettings: () => settings, saveWorkspaceSettings: () => undefined,
    setCurrentSession: () => undefined, setWorkspaceInteractiveModeForCli: () => false, resolveAutoInteractiveModeForConversationTab: () => "coding",
    collectRunningLoopTaskIds: () => new Set(), readLoopTaskRunState: () => ({ isRunning: false, status: null }),
    resolveConversationTabLoopContext: () => ({}), buildSessionLabelFromPrompt: () => null });
  controller.initializeConversationTabsFromWorkspaceSettings();
  const tab = controller.getConversationTabById("tab")!;
  assert.equal(tab.pendingLoopMainTaskId, "waiting-task");
  controller.persistConversationTabsToWorkspaceSettings();
  assert.equal(settings.conversationTabs?.tabs[0].pendingLoopMainTaskId, "waiting-task");
  setConversationTabSessionIdForCli(tab, "codex", "native-session");
  assert.equal(tab.pendingLoopMainTaskId, undefined);
  setConversationTabSessionIdForCli(tab, "codex", null);
  tab.pendingLoopMainTaskId = "another-task";
  controller.startNewSession("codex");
  assert.equal(settings.conversationTabs?.tabs[0].pendingLoopMainTaskId, undefined);
});

test("persists execution lock and refuses CLI changes after the first task", () => {
  let currentCli: CliName = "codex";
  const state: ConversationTabsState = {
    activeTabId: "main-tab",
    tabs: [{
      id: "main-tab",
      cli: "codex",
      sessionId: null,
      sessionIdByCli: {},
      createdAt: 1,
    }],
  };
  const workspaceSettings: WorkspaceSettings = {};
  let savedConversationTabs: WorkspaceSettings["conversationTabs"];
  const controller = createSessionTabsController({
    state,
    pendingDrafts: {},
    conversationTabPrefix: "tab_",
    getCurrentCli: () => currentCli,
    setCurrentCli: (cli) => { currentCli = cli; },
    getDefaultCli: () => "codex",
    isCliName: (value): value is CliName => value === "codex" || value === "claude" || value === "opencode",
    getLatestSessionId: () => null,
    getSessionStore: () => undefined,
    getWorkspaceSettings: () => workspaceSettings,
    saveWorkspaceSettings: (settings) => { savedConversationTabs = settings.conversationTabs; },
    setCurrentSession: () => undefined,
    setWorkspaceInteractiveModeForCli: () => false,
    resolveAutoInteractiveModeForConversationTab: () => "coding",
    collectRunningLoopTaskIds: () => new Set(),
    readLoopTaskRunState: () => ({ isRunning: false, status: null }),
    resolveConversationTabLoopContext: () => ({}),
    buildSessionLabelFromPrompt: () => null,
  });

  assert.equal(controller.markConversationTabExecutionLocked("main-tab", "gpt-5"), true);
  assert.equal(controller.markConversationTabExecutionLocked("main-tab", "other-model"), false);
  const tab = controller.getConversationTabById("main-tab");
  assert.equal(isConversationTabExecutionLocked(tab), true);
  assert.equal(tab?.lockedPrimaryModel, "gpt-5");
  assert.equal(switchConversationTabCli(tab!, "claude"), false);
  assert.equal(tab?.cli, "codex");
  assert.equal(controller.buildConversationTabsState().tabs[0]?.executionLocked, true);
  assert.equal(controller.buildConversationTabsState().tabs[0]?.lockedPrimaryModel, "gpt-5");
  assert.equal(savedConversationTabs?.tabs[0]?.lockedPrimaryModel, "gpt-5");
});

test("allows an explicitly confirmed CLI switch for an executed tab", () => {
  const tab = {
    id: "main-tab",
    cli: "codex" as CliName,
    sessionId: "codex-session",
    sessionIdByCli: { codex: "codex-session", claude: "claude-session" },
    createdAt: 1,
    executionLocked: true,
    lockedPrimaryModel: "gpt-5",
  };

  assert.equal(switchConversationTabCli(tab, "claude", { allowExecutionLocked: true }), true);
  assert.equal(tab.cli, "claude");
  assert.equal(tab.sessionId, "claude-session");
  assert.deepEqual(tab.sessionIdByCli, { codex: "codex-session", claude: "claude-session" });
});

test("migrates execution locks from any existing session mapped to a legacy Tab", () => {
  let currentCli: CliName = "claude";
  const state: ConversationTabsState = { activeTabId: "legacy-tab", tabs: [] };
  const workspaceSettings: WorkspaceSettings = {
    conversationTabs: {
      activeTabId: "legacy-tab",
      tabs: [{
        id: "legacy-tab",
        cli: "claude",
        sessionId: null,
        sessionIdByCli: {
          codex: "codex-session",
          claude: "claude-session",
        },
        createdAt: 1,
      }],
    },
  };
  const controller = createSessionTabsController({
    state,
    pendingDrafts: {},
    conversationTabPrefix: "tab_",
    getCurrentCli: () => currentCli,
    setCurrentCli: (cli) => { currentCli = cli; },
    getDefaultCli: () => "codex",
    isCliName: (value): value is CliName => value === "codex" || value === "claude" || value === "opencode",
    getLatestSessionId: () => null,
    getSessionStore: () => undefined,
    getSessionMessages: (cli, sessionId) => cli === "codex" && sessionId === "codex-session"
      ? [{
          id: "user-1",
          role: "user",
          content: "已执行的任务",
          createdAt: 10,
          executionProfile: { configId: "codex-config", model: "gpt-5" },
        }]
      : [],
    getWorkspaceSettings: () => workspaceSettings,
    saveWorkspaceSettings: () => undefined,
    setCurrentSession: () => undefined,
    setWorkspaceInteractiveModeForCli: () => false,
    resolveAutoInteractiveModeForConversationTab: () => "coding",
    collectRunningLoopTaskIds: () => new Set(),
    readLoopTaskRunState: () => ({ isRunning: false, status: null }),
    resolveConversationTabLoopContext: () => ({}),
    buildSessionLabelFromPrompt: () => null,
  });

  controller.initializeConversationTabsFromWorkspaceSettings();

  const tab = controller.getConversationTabById("legacy-tab");
  assert.equal(isConversationTabExecutionLocked(tab), true);
  assert.equal(tab?.lockedPrimaryModel, "gpt-5");
  assert.equal(switchConversationTabCli(tab!, "codex"), false);
  assert.equal(tab?.cli, "claude");
});

test("rebuilds a Loop tab after its running status has been reconciled", () => {
  let currentCli: CliName = "codex";
  let taskStatus: "running" | "stopped" = "running";
  const state: ConversationTabsState = {
    activeTabId: "main-tab",
    tabs: [{
      id: "main-tab",
      cli: "codex",
      sessionId: "session-1",
      sessionIdByCli: { codex: "session-1" },
      createdAt: 1,
    }],
  };
  const controller = createSessionTabsController({
    state,
    pendingDrafts: {},
    conversationTabPrefix: "tab_",
    getCurrentCli: () => currentCli,
    setCurrentCli: (cli) => { currentCli = cli; },
    getDefaultCli: () => "codex",
    isCliName: (value): value is CliName => value === "codex" || value === "claude" || value === "opencode",
    getLatestSessionId: () => null,
    getSessionStore: () => undefined,
    getWorkspaceSettings: () => ({}),
    saveWorkspaceSettings: () => undefined,
    setCurrentSession: () => undefined,
    setWorkspaceInteractiveModeForCli: () => false,
    resolveAutoInteractiveModeForConversationTab: () => "coding",
    collectRunningLoopTaskIds: () => new Set(),
    readLoopTaskRunState: () => {
      taskStatus = "stopped";
      return { isRunning: false, status: taskStatus };
    },
    resolveConversationTabLoopContext: () => ({ taskRole: "main", loopTaskId: "task-1" }),
    buildSessionLabelFromPrompt: () => null,
  });

  const [tab] = controller.buildConversationTabsState().tabs;

  assert.equal(tab?.loopTaskRunning, false);
  assert.equal(tab?.loopTaskStatus, "stopped");
  assert.equal(tab?.loopMainTabCloseLocked, false);
});

test("waits for extension reset success before clearing the current Tab view", () => {
  const sentMessages: Record<string, unknown>[] = [];
  let promptContextArmCount = 0;
  buildResetConversationTabSessionRequest(false, sentMessages, () => { promptContextArmCount += 1; })();
  assert.deepEqual(sentMessages, [{ type: "resetConversationTabSession" }]);
  assert.equal(promptContextArmCount, 1);

  buildResetConversationTabSessionRequest(true, sentMessages, () => { promptContextArmCount += 1; })();
  assert.deepEqual(sentMessages, [{ type: "resetConversationTabSession" }]);
  assert.equal(promptContextArmCount, 1);
});

test("does not keep completed Loop main tab locked from stale backend state", () => {
  const mainTab = {
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopMainTabCloseLocked: true,
  };
  const isLocked = buildIsLoopMainTabCloseLocked([mainTab], []);

  assert.equal(isLocked(mainTab), false);
});

test("keeps Loop main tab locked while it or a same-task child tab is running", () => {
  const mainTab = {
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopMainTabCloseLocked: false,
  };
  const subtaskTab = {
    id: "subtask-tab",
    loopTaskRole: "subtask",
    loopTaskId: "task-1",
  };

  assert.equal(buildIsLoopMainTabCloseLocked([mainTab], ["main-tab"])(mainTab), true);
  assert.equal(buildIsLoopMainTabCloseLocked([mainTab, subtaskTab], ["subtask-tab"])(mainTab), true);
});

test("keeps Loop main tab locked while the persisted task is still running", () => {
  const mainTab = {
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopTaskRunning: true,
  };

  assert.equal(buildIsLoopMainTabCloseLocked([mainTab], [])(mainTab), true);
});

test("keeps only the Loop main tab visually running from persisted task state", () => {
  const isRunning = buildIsConversationTabRunning([]);

  assert.equal(isRunning({
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopTaskRunning: true,
  }), true);
  assert.equal(isRunning({
    id: "subtask-tab",
    loopTaskRole: "subtask",
    loopTaskId: "task-1",
    loopTaskRunning: true,
  }), false);
  assert.equal(isRunning({ id: "ordinary-running-tab" }), false);
  assert.equal(buildIsConversationTabRunning(["ordinary-running-tab"])({ id: "ordinary-running-tab" }), true);
});

test("treats explicit Loop task running status as a visual running fallback", () => {
  const isRunning = buildIsConversationTabRunning([]);

  assert.equal(isRunning({
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopTaskStatus: "running",
  }), true);
  assert.equal(isRunning({
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopTaskStatus: "completed",
  }), false);
});

test("drives the main tab stop control from persisted Loop running status", () => {
  assert.deepEqual(
    buildSyncRunningStateForActiveTab({
      id: "main-tab",
      loopTaskRole: "main",
      loopTaskId: "task-1",
      loopTaskStatus: "running",
    }),
    { isRunning: true, startedAt: 0 },
  );
  assert.deepEqual(
    buildSyncRunningStateForActiveTab({
      id: "main-tab",
      loopTaskRole: "main",
      loopTaskId: "task-1",
      loopTaskStatus: "stopped",
    }),
    { isRunning: false, startedAt: 0 },
  );
});

test("does not lock Loop main tab for unrelated running tasks", () => {
  const mainTab = {
    id: "main-tab",
    loopTaskRole: "main",
    loopTaskId: "task-1",
    loopMainTabCloseLocked: false,
  };
  const unrelatedTab = {
    id: "other-tab",
    loopTaskRole: "subtask",
    loopTaskId: "task-2",
  };
  const isLocked = buildIsLoopMainTabCloseLocked([mainTab, unrelatedTab], ["other-tab"]);

  assert.equal(isLocked(mainTab), false);
});

function buildLoopTabIdentityRuntime(): {
  updateFromMessage: (tabId: string, message: Record<string, unknown>) => boolean;
  updateFromMessages: (tabId: string, messages: Record<string, unknown>[]) => boolean;
  formatLabel: (tab: TabSummary, baseLabel: string) => string;
} {
  const names = [
    "normalizeLoopTaskRole",
    "normalizeLoopTaskId",
    "setLoopMetaForTab",
    "overrideLoopMetaAsCleared",
    "updateLoopMetaForTabFromMessage",
    "updateLoopMetaForTabFromMessages",
    "getLoopMetaForTabSummary",
    "formatConversationTabLabel",
  ];
  const sources = names
    .map((name) => extractFunctionSource(VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING, name))
    .join("\n");
  return new Function(
    "loopMetaByTabId",
    "getDepartmentConversationTabPresentation",
    `${sources}
    return {
      updateFromMessage: updateLoopMetaForTabFromMessage,
      updateFromMessages: updateLoopMetaForTabFromMessages,
      formatLabel: formatConversationTabLabel,
    };`,
  )(Object.create(null), () => null) as {
    updateFromMessage: (tabId: string, message: Record<string, unknown>) => boolean;
    updateFromMessages: (tabId: string, messages: Record<string, unknown>[]) => boolean;
    formatLabel: (tab: TabSummary, baseLabel: string) => string;
  };
}

test("keeps the moon icon when a loop ask is added to a main task tab", () => {
  const runtime = buildLoopTabIdentityRuntime();
  const tab = { id: "main-tab", loopTaskRole: "main", loopTaskId: "task-1" };
  runtime.updateFromMessages("main-tab", [{
    id: "main",
    role: "user",
    content: "完成这个任务",
    taskRole: "main",
    loopTaskId: "task-1",
  }]);
  assert.equal(runtime.formatLabel(tab, "codex"), "🌛 codex");

  runtime.updateFromMessage("main-tab", {
    id: "ask",
    role: "user",
    content: "为什么这样拆？",
    loopAsk: true,
  });
  runtime.updateFromMessages("main-tab", [
    {
      id: "main",
      role: "user",
      content: "完成这个任务",
      taskRole: "main",
      loopTaskId: "task-1",
    },
    { id: "ask", role: "user", content: "为什么这样拆？", loopAsk: true },
    { id: "answer", role: "assistant", content: "因为写入边界不同。", loopAsk: true },
    { id: "done", role: "system", content: "任务已完成" },
  ]);

  assert.equal(runtime.formatLabel(tab, "codex"), "🌛 codex");

  runtime.updateFromMessage("main-tab", {
    id: "vibe",
    role: "user",
    content: "随便聊聊",
  });
  assert.equal(runtime.formatLabel(tab, "codex"), "codex");
});
