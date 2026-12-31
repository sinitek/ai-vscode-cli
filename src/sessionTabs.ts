import { CliName, CLI_LIST, InteractiveMode, LOOP_PLUS_INTERACTIVE_MODE } from "./cli/types";
import { ConversationTabSummary, ChatMessage } from "./webview/types";
import { resolveLoopSchedulingMode, type LoopSchedulingMode, type LoopTaskStatus } from "./loopTaskStore";
import { type SessionStore } from "./sessionStore";
import { normalizeConversationTaskSummary } from "./conversationTaskSummary";
import { isConversationTabMainTaskRunning } from "./conversationTabRunningFlow";
import { type ConversationTabRecordForWorkspaceSettings, type WorkspaceSettings } from "./workspaceSettingsStore";

export type ConversationTabRecord = {
  manualCloseOnly?: true;
  /** Current-host marker for a Vibe-owned child session tab. */
  vibeDelegationChild?: true;
  pendingLoopMainTaskId?: string;
  loopTaskId?: string;
  loopSubtaskId?: string;
  /** Native reviewer forks exist only while this host owns the review. */
  loopReview?: {
    parentTabId: string;
    title: string;
    messages: ChatMessage[];
    running: boolean;
    stop: () => void;
  };
  taskSummary?: string;
  taskSummaryAttempted?: boolean;
  id: string;
  cli: CliName;
  sessionId: string | null;
  sessionIdByCli: Partial<Record<CliName, string>>;
  createdAt: number;
  executionLocked?: boolean;
  lockedPrimaryModel?: string | null;
};

export type ConversationTabsState = {
  activeTabId: string | null;
  tabs: ConversationTabRecord[];
};

export type PendingSessionDraft = {
  taskSummary?: string;
  taskSummaryAttempted?: boolean;
  label: string | null;
  firstPrompt: string | null;
  messages: ChatMessage[];
};

export type ConversationTabSwitchResult = { cli: CliName; sessionId: string | null };

export function isConversationTabExecutionLocked(tab: Pick<ConversationTabRecord, "executionLocked"> | null | undefined): boolean {
  return tab?.executionLocked === true;
}

export function getConversationTabLockedPrimaryModel(
  tab: Pick<ConversationTabRecord, "executionLocked" | "lockedPrimaryModel"> | null | undefined,
): string | null | undefined {
  if (!isConversationTabExecutionLocked(tab)) {
    return undefined;
  }
  const model = tab?.lockedPrimaryModel;
  return typeof model === "string" && model.trim() ? model.trim() : null;
}

export function markConversationTabExecutionLocked(
  tab: ConversationTabRecord,
  primaryModel: string | null | undefined,
): boolean {
  if (isConversationTabExecutionLocked(tab)) {
    return false;
  }
  tab.executionLocked = true;
  tab.lockedPrimaryModel = typeof primaryModel === "string" && primaryModel.trim()
    ? primaryModel.trim()
    : null;
  return true;
}

type LoopConversationTabContext = {
  taskRole?: "main" | "subtask" | null;
  loopTaskId?: string | null;
};

export function findConversationTabForLoopResume(
  tabs: readonly ConversationTabRecord[],
  task: { id: string; cli: CliName; sessionId?: string | null },
  resolveLoopContextForCli: (tab: ConversationTabRecord, cli: CliName) => LoopConversationTabContext,
): ConversationTabRecord | null {
  let sessionFallback: ConversationTabRecord | null = null;
  for (const tab of tabs) {
    if (tab.loopSubtaskId || (tab.loopTaskId && tab.loopTaskId !== task.id)) continue;
    const context = resolveLoopContextForCli(tab, task.cli);
    if (context.taskRole === "subtask" || (context.loopTaskId && context.loopTaskId !== task.id)) continue;
    if (context.taskRole === "main" && context.loopTaskId === task.id) {
      return tab;
    }
    if (
      (!sessionFallback || (sessionFallback.cli !== task.cli && tab.cli === task.cli))
      && task.sessionId
      && getConversationTabSessionIdForCli(tab, task.cli) === task.sessionId
    ) {
      sessionFallback = tab;
    }
  }
  return sessionFallback;
}

export type SessionTabsController = ReturnType<typeof createSessionTabsController>;

export function resolveAutoInteractiveModeForLoopTask(
  taskRole: LoopConversationTabContext["taskRole"],
  loopTaskId: LoopConversationTabContext["loopTaskId"],
  schedulingMode?: unknown,
): InteractiveMode {
  if (!(taskRole === "main" && typeof loopTaskId === "string" && loopTaskId.trim())) {
    return "coding";
  }
  return resolveLoopSchedulingMode(schedulingMode) === "event_driven"
    ? LOOP_PLUS_INTERACTIVE_MODE
    : "loop";
}

export function resolveConversationTabAutoInteractiveMode(input: {
  taskRole: LoopConversationTabContext["taskRole"];
  loopTaskId: LoopConversationTabContext["loopTaskId"];
  schedulingMode?: unknown;
}): InteractiveMode {
  return resolveAutoInteractiveModeForLoopTask(input.taskRole, input.loopTaskId, input.schedulingMode);
}

export function attachConversationTabLoopSchedulingMode<T extends object>(
  summary: T,
  schedulingMode: unknown,
): T & { loopSchedulingMode?: LoopSchedulingMode } {
  const loopTaskId = "loopTaskId" in summary
    ? (summary as { loopTaskId?: unknown }).loopTaskId
    : undefined;
  if (typeof loopTaskId !== "string" || !loopTaskId.trim()) {
    return summary;
  }
  return {
    ...summary,
    loopSchedulingMode: resolveLoopSchedulingMode(schedulingMode),
  };
}

export function buildConversationTabSessionLookupKey(cli: CliName, sessionId: string): string {
  return `${cli}:${sessionId}`;
}

export function getConversationTabSessionIdForCli(tab: ConversationTabRecord, cli: CliName): string | null {
  const sessionId = tab.sessionIdByCli?.[cli];
  return typeof sessionId === "string" && sessionId.trim() ? sessionId : null;
}

export function sanitizeConversationTabSessionIdMap(
  value: unknown,
  cli: CliName,
  sessionId: string | null,
): Partial<Record<CliName, string>> {
  const normalized: Partial<Record<CliName, string>> = {};
  if (value && typeof value === "object") {
    for (const item of CLI_LIST) {
      const candidate = (value as Partial<Record<CliName, unknown>>)[item];
      if (typeof candidate === "string" && candidate.trim()) {
        normalized[item] = candidate;
      }
    }
  }
  if (sessionId) {
    normalized[cli] = sessionId;
  } else {
    delete normalized[cli];
  }
  return normalized;
}

export function setConversationTabSessionIdForCli(
  tab: ConversationTabRecord,
  cli: CliName,
  sessionId: string | null,
): boolean {
  const normalizedSessionId = typeof sessionId === "string" && sessionId.trim()
    ? sessionId
    : null;
  const previousSessionId = getConversationTabSessionIdForCli(tab, cli);
  let changed = previousSessionId !== normalizedSessionId;
  if (normalizedSessionId) {
    tab.sessionIdByCli[cli] = normalizedSessionId;
  } else if (tab.sessionIdByCli[cli]) {
    delete tab.sessionIdByCli[cli];
  }
  if (tab.cli === cli && tab.sessionId !== normalizedSessionId) {
    delete tab.pendingLoopMainTaskId;
    tab.sessionId = normalizedSessionId;
    changed = true;
  }
  return changed;
}

export function switchConversationTabCli(
  tab: ConversationTabRecord,
  cli: CliName,
  options: { allowExecutionLocked?: boolean } = {},
): boolean {
  if (isConversationTabExecutionLocked(tab) && tab.cli !== cli && options.allowExecutionLocked !== true) {
    return false;
  }
  const nextSessionId = getConversationTabSessionIdForCli(tab, cli);
  const cliChanged = tab.cli !== cli;
  const sessionChanged = tab.sessionId !== nextSessionId;
  if (!cliChanged && !sessionChanged) {
    return false;
  }
  delete tab.pendingLoopMainTaskId;
  tab.cli = cli;
  tab.sessionId = nextSessionId;
  return true;
}

export function createConversationTabId(prefix: string): string {
  return `${prefix}${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function createSessionTabsController(deps: {
  state: ConversationTabsState;
  pendingDrafts: Record<string, PendingSessionDraft>;
  conversationTabPrefix: string;
  getCurrentCli: () => CliName;
  setCurrentCli: (cli: CliName) => void;
  getDefaultCli: () => CliName;
  isCliName: (value: string) => value is CliName;
  getLatestSessionId: (cli: CliName) => string | null;
  getSessionStore: () => SessionStore | undefined;
  getSessionMessages?: (cli: CliName, sessionId: string) => ChatMessage[];
  getWorkspaceSettings: () => WorkspaceSettings;
  saveWorkspaceSettings: (settings: WorkspaceSettings) => void;
  setCurrentSession: (cli: CliName, sessionId: string | null, options?: { syncConversationTab?: boolean }) => void;
  setWorkspaceInteractiveModeForCli: (cli: CliName, mode: InteractiveMode) => boolean;
  resolveAutoInteractiveModeForConversationTab: (tab: ConversationTabRecord | null) => InteractiveMode;
  collectRunningLoopTaskIds: () => Set<string>;
  readLoopTaskRunState: (taskId: string, runningTaskIds: ReadonlySet<string>) => {
    isRunning: boolean; status: LoopTaskStatus | null;
  };
  getLoopTaskSchedulingMode?: (taskId: string) => unknown;
  resolveConversationTabLoopContext: (tab: ConversationTabRecord) => LoopConversationTabContext;
  buildSessionLabelFromPrompt: (prompt: string | null | undefined) => string | null;
}): {
  addConversationTab: (cli: CliName, sessionId: string | null, options?: { skipPersist?: boolean; tabId?: string }) => string | null;
  buildConversationTabsState: () => { activeTabId: string | null; tabs: ConversationTabSummary[] };
  buildOpenConversationTabSessionMap: () => Map<string, string>;
  clearPendingSessionDraft: (tabId: string, cli?: CliName) => void;
  markConversationTabExecutionLocked: (tabId: string, primaryModel?: string | null) => boolean;
  closeConversationTab: (tabId: string, options?: { replaceLastTab?: boolean }) => ConversationTabSwitchResult | null;
  createConversationTabId: () => string;
  detachConversationTabsFromSession: (cli: CliName, sessionId: string) => void;
  ensureConversationTabs: () => ConversationTabsState;
  findConversationTabIdBySession: (cli: CliName, sessionId: string) => string | null;
  getActiveConversationSessionId: (cli: CliName) => string | null;
  getActiveConversationTab: () => ConversationTabRecord | null;
  getActiveConversationTabId: () => string | null;
  getConversationTabById: (tabId: string) => ConversationTabRecord | null;
  getPendingSessionDraft: (tabId: string, cli?: CliName) => PendingSessionDraft;
  initializeConversationTabsFromWorkspaceSettings: () => void;
  normalizeConversationTabsState: (value?: ConversationTabsState) => ConversationTabsState;
  persistConversationTabsToWorkspaceSettings: () => void;
  preparePendingLabel: (cli: CliName, tabId: string, prompt: string) => void;
  sanitizeConversationTabRecord: (value: unknown) => ConversationTabRecord | null;
  setActiveConversationTab: (tabId: string) => ConversationTabSwitchResult | null;
  startNewSession: (cli: CliName) => void;
  syncCurrentSessionWithActiveTab: (preferredCli?: CliName) => string | null;
  updateActiveConversationTabSession: (cli: CliName, sessionId: string | null) => void;
  updatePendingSessionDraft: (tabId: string, patch: Partial<PendingSessionDraft>, cli?: CliName) => PendingSessionDraft;
} {
  const createTabId = (): string => createConversationTabId(deps.conversationTabPrefix);
  const createTab = (cli: CliName, sessionId: string | null, tabId = createTabId()): ConversationTabRecord => ({
    id: tabId,
    cli,
    sessionId,
    sessionIdByCli: sanitizeConversationTabSessionIdMap(undefined, cli, sessionId),
    createdAt: Date.now(),
  });

  const hasSessionRecord = (cli: CliName, sessionId: string): boolean => {
    const sessionStore = deps.getSessionStore();
    if (!sessionStore) {
      return false;
    }
    return sessionStore[cli]?.sessions.some((session) => session.id === sessionId) ?? false;
  };

  const retainExistingSessionIdMap = (
    value: Partial<Record<CliName, string>>,
  ): Partial<Record<CliName, string>> => {
    if (!deps.getSessionStore()) {
      return { ...value };
    }
    const retained: Partial<Record<CliName, string>> = {};
    for (const cli of CLI_LIST) {
      const sessionId = value[cli];
      if (typeof sessionId === "string" && hasSessionRecord(cli, sessionId)) {
        retained[cli] = sessionId;
      }
    }
    return retained;
  };

  const findLatestExecutedUserMessage = (
    sessionIdByCli: Partial<Record<CliName, string>>,
  ): ChatMessage | null => {
    if (!deps.getSessionMessages) {
      return null;
    }
    let latestMessage: ChatMessage | null = null;
    for (const cli of CLI_LIST) {
      const sessionId = sessionIdByCli[cli];
      if (!sessionId) {
        continue;
      }
      let messages: ChatMessage[];
      try {
        messages = deps.getSessionMessages(cli, sessionId);
      } catch {
        continue;
      }
      const candidate = [...messages].reverse().find(
        (message) => message.role === "user" && message.content.trim(),
      );
      if (!candidate) {
        continue;
      }
      if (!latestMessage || (candidate.createdAt ?? 0) >= (latestMessage.createdAt ?? 0)) {
        latestMessage = candidate;
      }
    }
    return latestMessage;
  };

  const sanitizeRecord = (value: unknown): ConversationTabRecord | null => {
    if (!value || typeof value !== "object") {
      return null;
    }
    const record = value as ConversationTabRecord;
    const id = typeof record.id === "string" && record.id.trim()
      ? record.id
      : createTabId();
    const fallbackCli = deps.isCliName(deps.getCurrentCli()) ? deps.getCurrentCli() : deps.getDefaultCli();
    const cli = deps.isCliName((record as { cli?: unknown }).cli as string)
      ? ((record as { cli: CliName }).cli)
      : fallbackCli;
    const createdAt = typeof record.createdAt === "number" ? record.createdAt : Date.now();
    const sessionId = typeof record.sessionId === "string" && record.sessionId.trim()
      ? record.sessionId
      : null;
    const sessionIdByCli = retainExistingSessionIdMap(
      sanitizeConversationTabSessionIdMap(
        (record as { sessionIdByCli?: unknown }).sessionIdByCli,
        cli,
        sessionId,
      )
    );
    let executionLocked = record.executionLocked === true;
    let lockedPrimaryModel = getConversationTabLockedPrimaryModel(record);
    if (!executionLocked) {
      const latestUserMessage = findLatestExecutedUserMessage(sessionIdByCli);
      if (latestUserMessage) {
        executionLocked = true;
        lockedPrimaryModel = typeof latestUserMessage.executionProfile?.model === "string"
          && latestUserMessage.executionProfile.model.trim()
          ? latestUserMessage.executionProfile.model.trim()
          : null;
      }
    }
    return {
      id,
      cli,
      sessionId: sessionIdByCli[cli] ?? null,
      sessionIdByCli,
      createdAt,
      ...(record.manualCloseOnly === true ? { manualCloseOnly: true } : {}),
      ...(!sessionId && typeof record.pendingLoopMainTaskId === "string" && record.pendingLoopMainTaskId.trim()
        ? { pendingLoopMainTaskId: record.pendingLoopMainTaskId.trim() } : {}),
      ...(normalizeConversationTaskSummary(record.taskSummary) ? { taskSummary: normalizeConversationTaskSummary(record.taskSummary) } : {}),
      ...(record.taskSummaryAttempted === true ? { taskSummaryAttempted: true } : {}),
      ...(executionLocked ? {
        executionLocked: true,
        lockedPrimaryModel,
      } : {}),
    };
  };

  const normalizeState = (value?: ConversationTabsState): ConversationTabsState => {
    const now = Date.now();
    const records = Array.isArray(value?.tabs)
      ? value.tabs
        .map((tab) => sanitizeRecord(tab))
        .filter((tab): tab is ConversationTabRecord => Boolean(tab))
      : [];
    const fallbackCli = deps.isCliName(deps.getCurrentCli()) ? deps.getCurrentCli() : deps.getDefaultCli();
    const tabs = records.length > 0
      ? records
      : [{
          id: createTabId(),
          cli: fallbackCli,
          sessionId: deps.getLatestSessionId(fallbackCli),
          sessionIdByCli: sanitizeConversationTabSessionIdMap(undefined, fallbackCli, deps.getLatestSessionId(fallbackCli)),
          createdAt: now,
        }];
    const tabIds = new Set(tabs.map((tab) => tab.id));
    const activeTabId = value?.activeTabId && tabIds.has(value.activeTabId)
      ? value.activeTabId
      : tabs[tabs.length - 1].id;
    return {
      activeTabId,
      tabs: tabs.map((tab) => {
        const sessionIdByCli = retainExistingSessionIdMap(
          sanitizeConversationTabSessionIdMap(tab.sessionIdByCli, tab.cli, tab.sessionId)
        );
        return {
          id: tab.id,
          cli: tab.cli,
          sessionId: sessionIdByCli[tab.cli] ?? null,
          sessionIdByCli,
          createdAt: tab.createdAt,
          ...(tab.manualCloseOnly ? { manualCloseOnly: true as const } : {}),
          ...(tab.pendingLoopMainTaskId ? { pendingLoopMainTaskId: tab.pendingLoopMainTaskId } : {}),
          ...(normalizeConversationTaskSummary(tab.taskSummary) ? { taskSummary: normalizeConversationTaskSummary(tab.taskSummary) } : {}),
          ...(tab.taskSummaryAttempted === true ? { taskSummaryAttempted: true } : {}),
          ...(isConversationTabExecutionLocked(tab) ? {
            executionLocked: true,
            lockedPrimaryModel: getConversationTabLockedPrimaryModel(tab),
          } : {}),
        };
      }),
    };
  };

  const persistTabs = (): void => {
    const state = ensureTabs();
    const workspaceSettings = deps.getWorkspaceSettings();
    const tabs = state.tabs.filter(tab => !tab.loopReview);
    const selected = state.tabs.find(tab => tab.id === state.activeTabId);
    const selectedId = selected?.loopReview?.parentTabId ?? state.activeTabId;
    workspaceSettings.conversationTabs = {
      activeTabId: tabs.some(tab => tab.id === selectedId) ? selectedId : tabs.at(-1)?.id ?? null,
      tabs: tabs.map((tab) => ({
        id: tab.id,
        cli: tab.cli,
        sessionId: tab.sessionId,
        sessionIdByCli: sanitizeConversationTabSessionIdMap(tab.sessionIdByCli, tab.cli, tab.sessionId),
        createdAt: tab.createdAt,
        ...(tab.manualCloseOnly ? { manualCloseOnly: true as const } : {}),
        ...(tab.pendingLoopMainTaskId ? { pendingLoopMainTaskId: tab.pendingLoopMainTaskId } : {}),
        ...(normalizeConversationTaskSummary(tab.taskSummary) ? { taskSummary: normalizeConversationTaskSummary(tab.taskSummary) } : {}),
        ...(tab.taskSummaryAttempted === true ? { taskSummaryAttempted: true } : {}),
        ...(isConversationTabExecutionLocked(tab) ? {
          executionLocked: true,
          lockedPrimaryModel: getConversationTabLockedPrimaryModel(tab),
        } : {}),
      })),
    };
    deps.saveWorkspaceSettings(workspaceSettings);
  };

  const ensureTabs = (): ConversationTabsState => {
    if (Array.isArray(deps.state.tabs) && deps.state.tabs.length > 0) {
      if (
        !deps.state.activeTabId
        || !deps.state.tabs.some((tab) => tab.id === deps.state.activeTabId)
      ) {
        deps.state.activeTabId = deps.state.tabs[deps.state.tabs.length - 1].id;
        persistTabs();
      }
      return deps.state;
    }
    const fallbackCli = deps.isCliName(deps.getCurrentCli()) ? deps.getCurrentCli() : deps.getDefaultCli();
    const fallbackSessionId = deps.getLatestSessionId(fallbackCli);
    const fallbackTab: ConversationTabRecord = {
      id: createTabId(),
      cli: fallbackCli,
      sessionId: fallbackSessionId,
      sessionIdByCli: sanitizeConversationTabSessionIdMap(undefined, fallbackCli, fallbackSessionId),
      createdAt: Date.now(),
    };
    deps.state.tabs = [fallbackTab];
    deps.state.activeTabId = fallbackTab.id;
    persistTabs();
    return deps.state;
  };

  const getTabById = (tabId: string): ConversationTabRecord | null => {
    const state = ensureTabs();
    const tab = state.tabs.find((item) => item.id === tabId);
    return tab ?? null;
  };

  const getActiveTabId = (): string | null => {
    const state = ensureTabs();
    return state.activeTabId;
  };

  const getActiveTab = (): ConversationTabRecord | null => {
    const state = ensureTabs();
    if (!state.activeTabId) {
      return null;
    }
    return state.tabs.find((item) => item.id === state.activeTabId) ?? null;
  };

  const resolveDraftCli = (tabId: string, cli?: CliName): CliName => {
    if (cli) {
      return cli;
    }
    const tab = getTabById(tabId);
    if (tab) {
      return tab.cli;
    }
    return deps.getCurrentCli();
  };

  const getDraftKey = (tabId: string, cli: CliName): string => `${tabId}::${cli}`;

  const getDraft = (tabId: string, cli?: CliName): PendingSessionDraft => {
    const resolvedCli = resolveDraftCli(tabId, cli);
    const draftKey = getDraftKey(tabId, resolvedCli);
    if (!deps.pendingDrafts[draftKey]) {
      deps.pendingDrafts[draftKey] = {
        label: null,
        firstPrompt: null,
        messages: [],
      };
    }
    return deps.pendingDrafts[draftKey];
  };

  const updateDraft = (
    tabId: string,
    patch: Partial<PendingSessionDraft>,
    cli?: CliName,
  ): PendingSessionDraft => {
    const draft = getDraft(tabId, cli);
    if (patch.label !== undefined) {
      draft.label = patch.label;
    }
    if (patch.firstPrompt !== undefined) {
      draft.firstPrompt = patch.firstPrompt;
    }
    if (patch.messages !== undefined) {
      draft.messages = patch.messages;
    }
    return draft;
  };

  const clearDraft = (tabId: string, cli?: CliName): void => {
    if (cli) {
      delete deps.pendingDrafts[getDraftKey(tabId, cli)];
      return;
    }
    const prefix = `${tabId}::`;
    Object.keys(deps.pendingDrafts).forEach((key) => {
      if (key === tabId || key.startsWith(prefix)) {
        delete deps.pendingDrafts[key];
      }
    });
  };

  const buildOpenSessionMap = (): Map<string, string> => {
    const state = ensureTabs();
    const sessionMap = new Map<string, string>();
    state.tabs.forEach((tab) => {
      const sessionId = getConversationTabSessionIdForCli(tab, tab.cli);
      if (!sessionId) {
        return;
      }
      sessionMap.set(buildConversationTabSessionLookupKey(tab.cli, sessionId), tab.id);
    });
    return sessionMap;
  };

  const buildTabsState = (): { activeTabId: string | null; tabs: ConversationTabSummary[] } => {
    const state = ensureTabs();
    const runningLoopTaskIds = deps.collectRunningLoopTaskIds();
    const taskStates = new Map<string, ReturnType<typeof deps.readLoopTaskRunState>>();
    return {
      activeTabId: state.activeTabId,
      tabs: state.tabs.map((tab) => {
        const loopContext = deps.resolveConversationTabLoopContext(tab);
        const loopTaskId = loopContext.loopTaskId;
        if (loopTaskId && !taskStates.has(loopTaskId)) taskStates.set(loopTaskId, deps.readLoopTaskRunState(loopTaskId, runningLoopTaskIds));
        const taskState = loopTaskId ? taskStates.get(loopTaskId) : undefined;
        const loopTaskRunning = taskState?.isRunning === true;
        const loopMainTabCloseLocked = (
          loopContext.taskRole === "main"
          && loopTaskRunning
        );
        const summary = {
          ...(tab.loopReview ? { loopReview: true as const } : {}),
          taskSummary: tab.loopReview?.title ?? normalizeConversationTaskSummary(tab.taskSummary)
            ?? normalizeConversationTaskSummary(deps.getSessionStore()?.[tab.cli]?.sessions.find((session) => session.id === tab.sessionId)?.taskSummary),
          id: tab.id,
          cli: tab.cli,
          sessionId: tab.sessionId,
          createdAt: tab.createdAt,
          executionLocked: isConversationTabExecutionLocked(tab),
          lockedPrimaryModel: getConversationTabLockedPrimaryModel(tab),
          loopTaskRole: loopContext.taskRole ?? undefined,
          loopTaskId: loopTaskId ?? undefined,
          loopSubtaskId: loopContext.taskRole === "subtask" ? tab.loopSubtaskId : undefined,
          loopTaskRunning: loopContext.taskRole === "main"
            ? isConversationTabMainTaskRunning(taskState?.status ?? null, loopTaskRunning) : loopTaskRunning,
          loopTaskStatus: taskState?.status ?? undefined,
          loopMainTabCloseLocked,
        };
        if (typeof loopTaskId !== "string" || !deps.getLoopTaskSchedulingMode) {
          return summary;
        }
        return attachConversationTabLoopSchedulingMode(summary, deps.getLoopTaskSchedulingMode(loopTaskId));
      }),
    };
  };

  return {
    addConversationTab: (cli, sessionId, options = {}) => {
      const state = ensureTabs();
      const tab = createTab(cli, sessionId, options.tabId);
      state.tabs.push(tab);
      state.activeTabId = tab.id;
      if (!options.skipPersist) {
        persistTabs();
      }
      deps.setCurrentSession(cli, sessionId, { syncConversationTab: false });
      return sessionId;
    },
    buildConversationTabsState: buildTabsState,
    buildOpenConversationTabSessionMap: buildOpenSessionMap,
    clearPendingSessionDraft: clearDraft,
    closeConversationTab: (tabId, options) => {
      const state = ensureTabs();
      const index = state.tabs.findIndex((tab) => tab.id === tabId);
      if (index < 0 || (state.tabs.length === 1 && !options?.replaceLastTab)) {
        const active = getActiveTab();
        return active ? { cli: active.cli, sessionId: active.sessionId } : null;
      }
      const previousActiveTabId = state.activeTabId;
      const reviewParentId = state.tabs[index].loopReview?.parentTabId;
      if (state.tabs.length === 1) {
        state.tabs.push(createTab(state.tabs[index].cli, null));
      }
      clearDraft(tabId);
      state.tabs.splice(index, 1);
      if (!state.activeTabId || state.activeTabId === tabId) {
        const fallbackIndex = index > 0 ? index - 1 : 0;
        state.activeTabId = state.tabs.find(tab => tab.id === reviewParentId)?.id ?? state.tabs[fallbackIndex]?.id ?? state.tabs[0].id;
      }
      persistTabs();
      const activeTab = getActiveTab();
      if (!activeTab) {
        return null;
      }
      if (state.activeTabId !== previousActiveTabId && !activeTab.loopReview) {
        deps.setCurrentSession(activeTab.cli, activeTab.sessionId, { syncConversationTab: false });
      }
      return {
        cli: activeTab.cli,
        sessionId: activeTab.sessionId,
      };
    },
    createConversationTabId: createTabId,
    detachConversationTabsFromSession: (cli, sessionId) => {
      const state = ensureTabs();
      let changed = false;
      state.tabs.forEach((tab) => {
        if (getConversationTabSessionIdForCli(tab, cli) === sessionId) {
          changed = setConversationTabSessionIdForCli(tab, cli, null) || changed;
          if (tab.cli === cli) {
            delete tab.taskSummary;
            delete tab.taskSummaryAttempted;
          }
          clearDraft(tab.id, cli);
        }
      });
      if (changed) {
        persistTabs();
      }
    },
    ensureConversationTabs: ensureTabs,
    findConversationTabIdBySession: (cli, sessionId) => {
      const state = ensureTabs();
      const matched = state.tabs.find((tab) => tab.cli === cli && tab.sessionId === sessionId);
      return matched ? matched.id : null;
    },
    getActiveConversationSessionId: (cli) => {
      const activeTab = getActiveTab();
      if (!activeTab) {
        return null;
      }
      return getConversationTabSessionIdForCli(activeTab, cli);
    },
    getActiveConversationTab: getActiveTab,
    getActiveConversationTabId: getActiveTabId,
    getConversationTabById: getTabById,
    getPendingSessionDraft: getDraft,
    initializeConversationTabsFromWorkspaceSettings: () => {
      const normalized = normalizeState(deps.getWorkspaceSettings().conversationTabs);
      deps.state.activeTabId = normalized.activeTabId;
      deps.state.tabs = normalized.tabs;
      persistTabs();
    },
    normalizeConversationTabsState: normalizeState,
    persistConversationTabsToWorkspaceSettings: persistTabs,
    preparePendingLabel: (cli, tabId, prompt) => {
      const draft = getDraft(tabId, cli);
      if (!draft.firstPrompt) {
        const normalizedPrompt = String(prompt ?? "").trim();
        if (normalizedPrompt) {
          draft.firstPrompt = normalizedPrompt;
        }
      }
      if (draft.label) {
        return;
      }
      const label = deps.buildSessionLabelFromPrompt(prompt);
      if (!label) {
        return;
      }
      draft.label = label;
    },
    sanitizeConversationTabRecord: sanitizeRecord,
    setActiveConversationTab: (tabId) => {
      const state = ensureTabs();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) {
        return null;
      }
      const tabSessionId = getConversationTabSessionIdForCli(tab, tab.cli);
      if (tab.sessionId !== tabSessionId) {
        tab.sessionId = tabSessionId;
      }
      if (state.activeTabId !== tabId) {
        state.activeTabId = tabId;
        persistTabs();
      }
      if (!tab.loopReview) {
        deps.setWorkspaceInteractiveModeForCli(tab.cli, deps.resolveAutoInteractiveModeForConversationTab(tab));
        deps.setCurrentSession(tab.cli, tabSessionId, { syncConversationTab: false });
      }
      return {
        cli: tab.cli,
        sessionId: tabSessionId,
      };
    },
    startNewSession: (cli) => {
      const activeTab = getActiveTab();
      if (!activeTab) {
        return;
      }
      delete activeTab.taskSummary;
      delete activeTab.taskSummaryAttempted;
      let changed = Boolean(activeTab.pendingLoopMainTaskId);
      delete activeTab.pendingLoopMainTaskId;
      if (activeTab.cli !== cli) {
        changed = switchConversationTabCli(activeTab, cli) || changed;
      }
      changed = setConversationTabSessionIdForCli(activeTab, cli, null) || changed;
      if (changed) {
        persistTabs();
      }
      clearDraft(activeTab.id, cli);
      updateDraft(activeTab.id, { messages: [] }, cli);
      deps.setCurrentSession(cli, null);
    },
    syncCurrentSessionWithActiveTab: (preferredCli) => {
      const activeTab = getActiveTab();
      if (!activeTab) {
        const cli = preferredCli ?? deps.getCurrentCli();
        deps.setCurrentSession(cli, null, { syncConversationTab: false });
        return null;
      }
      if (deps.getCurrentCli() !== activeTab.cli) {
        deps.setCurrentCli(activeTab.cli);
        const workspaceSettings = deps.getWorkspaceSettings();
        workspaceSettings.currentCli = activeTab.cli;
        deps.saveWorkspaceSettings(workspaceSettings);
      }
      const sessionId = getConversationTabSessionIdForCli(activeTab, activeTab.cli);
      if (activeTab.sessionId !== sessionId) {
        activeTab.sessionId = sessionId;
      }
      if (!activeTab.loopReview) deps.setCurrentSession(activeTab.cli, sessionId, { syncConversationTab: false });
      return sessionId;
    },
    updateActiveConversationTabSession: (cli, sessionId) => {
      const tab = getActiveTab();
      if (!tab) {
        return;
      }
      const changed = setConversationTabSessionIdForCli(tab, cli, sessionId);
      if (!changed) {
        return;
      }
      persistTabs();
    },
    updatePendingSessionDraft: updateDraft,
    markConversationTabExecutionLocked: (tabId, primaryModel) => {
      const tab = getTabById(tabId);
      if (!tab || !markConversationTabExecutionLocked(tab, primaryModel)) {
        return false;
      }
      persistTabs();
      return true;
    },
  };
}

export function sanitizeConversationTabRecordForWorkspaceSettings(
  controller: Pick<SessionTabsController, "sanitizeConversationTabRecord">,
  value: unknown,
): ConversationTabRecordForWorkspaceSettings | null {
  return controller.sanitizeConversationTabRecord(value);
}
