import { CliName, InteractiveMode, MacTaskShell, ThinkingMode } from "./cli/types";
import { logDebug, logError } from "./logger";
import { ChatMessage, PanelMessage, PromptContextOptions } from "./webview/types";
import { type WorkspaceSettings } from "./workspaceSettingsStore";
import { type InteractiveSessionBinding } from "./interactive/runnerRetention";
import { type CliEnabledByName, type ToolSettingsState } from "./toolSettings";
import { type LoopTaskRecord } from "./loopTaskStore";
import { createPanelMessageRouter } from "./sessionMessageRouter";
import { createPanelMessageHandlerRegistry } from "./panelMessageHandlers";
import { type ConfigApplyResult } from "./config/configApplyQueue";
import { type ConfigManagerPanel } from "./webview/configPanel";
import type { KimiCodeConfigModels, KimiCodeModelListChange } from "./config/kimiCodeConfig";
import type { ConversationTabRecord } from "./sessionTabs";

export type PromptRunInputForPanel = {
  displayPrompt: string;
  modelPrompt: string;
  contextTags: string[];
  preloadedUserMessageId?: string;
  model?: string;
  loopMainModel?: string;
  loopSubtaskModel?: string;
  loopSubtaskCli?: CliName;
  loopSubtaskConfigId?: string;
  loopSubtaskFrontendCli?: CliName;
  loopSubtaskFrontendConfigId?: string;
  loopSubtaskFrontendModel?: string;
  loopSubtaskFullstackCli?: CliName;
  loopSubtaskFullstackConfigId?: string;
  loopSubtaskFullstackModel?: string;
  loopMainThinkingMode?: ThinkingMode;
  loopSubtaskThinkingMode?: ThinkingMode;
  loopSubtaskFrontendThinkingMode?: ThinkingMode;
  loopSubtaskFullstackThinkingMode?: ThinkingMode;
  loopSubtaskMode?: import("./loopPlusSubtaskMode").LoopSubtaskMode;
  loopContinuePrompt?: string;
  loopPlusAcceptancePlan?: import("./loopPlusAcceptancePlan").LoopPlusAcceptancePlanSnapshot;
  loopPlusReviewScope?: import("./loopPlusReviewScope").LoopPlusReviewScope;
  imagePaths?: string[];
  thinkingModeOverride?: ThinkingMode;
  taskRole?: "main" | "subtask";
  loopTaskId?: string;
  loopRound?: number;
  loopSubtaskId?: string;
  loopAttemptId?: string;
  skipLongTermMemoryPersist?: boolean;
};

export type PromptRunTargetForPanel = {
  tabId: string;
  cli: CliName;
  sessionId: string | null;
};

export type LoopSubtaskConversationContextForPanel = {
  taskId: string;
  subtaskId: string;
  round: number;
  attemptId?: string;
};

export type ConversationTabRecordForPanel = ConversationTabRecord;

export type PanelMessageHandlerDeps = {
  updatePendingPromptQueueState?: (hasPendingPrompts: boolean) => void;
  ensureWorkspaceSessionStore: () => void;
  postPanelState: () => Promise<void>;
  reconcileRunningConversationTabs?: (requestedAt?: number) => void;
  sendSessionMessagesToPanel: (cli: CliName, sessionId: string | null, tabId?: string | null) => void;
  getCurrentCli: () => CliName;
  setCurrentCliValue: (cli: CliName) => void;
  getCurrentSessionId: (cli: CliName) => string | null;
  showWebviewError: (title: string, detail: unknown, options?: { detailTitle?: string }) => void;
  inspectModelManagerState: (message: Extract<PanelMessage, { type: "inspectModelManager" }>) => Promise<void>;
  getActiveConversationTabBinding: (cli?: CliName) => InteractiveSessionBinding | null;
  setCurrentCli: (cli: CliName, options?: { syncActiveTab?: boolean }) => Promise<void>;
  setCurrentCliFromPanelSelection: (cli: CliName) => Promise<void>;
  disposeInteractiveRunnerIfUnused: (binding: InteractiveSessionBinding | null) => void;
  syncCurrentSessionWithActiveTab: () => string | null;
  getActiveConfigIdForCli: (cli: CliName) => string | null;
  selectCliModel: (cli: CliName, model: string | null, configId?: string | null) => void;
  recordConversationTabModelSelection?: (
    role: "vibe" | "main" | "subtask",
    configId: string | null,
    selection: { model?: string | null; thinkingMode?: ThinkingMode },
  ) => void;
  getPiSessionOptions?: (tabId: string, sessionId: string | null, configId: string | null) => Promise<void>;
  setPiSessionModel?: (tabId: string, sessionId: string | null, configId: string | null, model: string) => Promise<void>;
  setPiThinkingLevel?: (tabId: string, sessionId: string | null, configId: string | null, level: string) => Promise<void>;
  selectCliLoopModel?: (cli: CliName, role: "main" | "subtask", model: string | null, configId?: string | null) => void;
  selectLoopSubtaskCli?: (configId: string | null, cli: CliName | null) => void;
  selectLoopFrontendCli?: (configId: string | null, cli: CliName | null) => void;
  selectLoopFullstackCli?: (configId: string | null, cli: CliName | null) => boolean;
  selectLoopSubtaskMode?: (configId: string | null, mode: import("./loopPlusSubtaskMode").LoopSubtaskMode) => boolean;
  setLoopRoleExplicitModel?: (configId: string | null, role: "frontend" | "fullstack", model: string) => boolean;
  setLoopRoleThinking?: (configId: string | null, role: "frontend" | "fullstack", model: string | null, thinkingMode: ThinkingMode | null) => boolean;
  seedLoopFullstackRole?: (configId: string | null) => boolean;
  refreshOpenCodeSubtaskRouteModels?: () => Promise<void>;
  updateOpenCodeRoleModel?: (
    role: "primary" | "small",
    value: string | null,
    configId: string | null
  ) => Promise<string | null>;
  manageKimiCodeModelList?: (
    change: KimiCodeModelListChange,
    configId: string,
  ) => Promise<{ applied: boolean; model: string | null; config: KimiCodeConfigModels }>;
  addCliModel: (cli: CliName, model: string, configId?: string | null) => string | null;
  renameCliModel: (cli: CliName, previousModel: string, nextModel: string, configId?: string | null) => string | null;
  deleteCliModel: (cli: CliName, model: string, configId?: string | null) => void;
  moveCliModel: (cli: CliName, model: string, direction: "up" | "down", configId?: string | null) => string | null;
  repairSupersededLocalSession: (cli: CliName, sessionId: string, options?: { notifyPanel?: boolean }) => string;
  findConversationTabIdBySession: (cli: CliName, sessionId: string) => string | null;
  setActiveConversationTab: (tabId: string) => { cli: CliName; sessionId: string | null } | null;
  getConversationTabSelectionRevision?: () => number;
  setConversationTabSelectionRevision?: (revision: number) => void;
  restoreConversationTabConfiguration?: (tabId: string) => Promise<void>;
  updateStatusBar: () => void;
  getWorkspaceSettings: () => WorkspaceSettings;
  getWorkspaceInteractiveMode: (cli: CliName) => InteractiveMode;
  saveWorkspaceSettings: (settings: WorkspaceSettings) => void;
  /** 设置写回内存缓存（保存失败时不得调用）。 */
  setWorkspaceSettings?: (settings: WorkspaceSettings) => void;
  /** 带结果的保存，用于把失败提示回界面。 */
  saveWorkspaceSettingsWithResult?: (settings: WorkspaceSettings) => { ok: boolean; error?: string };
  addConversationTab: (cli: CliName, sessionId: string | null, options?: { skipPersist?: boolean; tabId?: string }) => string | null;
  startNewSession: (cli: CliName) => void;
  getConversationTabById: (tabId: string) => ConversationTabRecordForPanel | null;
  hasAnyTaskRunning: () => boolean;
  disposeAllInteractiveRunners: () => void;
  maybePromptInstallOnCliGroupSwitch: (cli: CliName) => Promise<void>;
  closeConversationTabAndRefreshPanel: (tabId: string, options?: { onRejected?: () => void }) => Promise<void>;
  confirm: (message: string, confirmLabel: string) => Promise<boolean>;
  disposeInteractiveRunnerSession: (cli: CliName, sessionId: string) => void;
  deleteSession: (cli: CliName, sessionId: string) => void;
  detachConversationTabsFromSession: (cli: CliName, sessionId: string) => void;
  loadSessionMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  pruneChatMessages?: (message: Extract<PanelMessage, { type: "pruneChatMessages" }>) => void;
  getSessionLoadError: (cli: CliName, sessionId: string) => string | undefined;
  postWebviewMessage: (payload: Record<string, unknown>) => void;
  clearAllSessions: () => void;
  clearPromptHistory: () => void;
  setPromptHistoryFavorite: (id: string, favorite?: boolean) => void;
  setPromptHistoryGlobal: (id: string, global?: boolean) => void;
  setWorkspaceInteractiveModeForCli: (cli: CliName, mode: InteractiveMode) => void;
  resetConversationTabSession: () => Promise<void>;
  getConfigManagerPanel: () => ConfigManagerPanel | undefined;
  restoreConfigFocus?: () => void;
  applyConfigById: (cli: CliName, configId: string) => Promise<ConfigApplyResult>;
  waitForConfigApply?: (cli: CliName) => Promise<boolean>;
  waitForConfigRetryDelay?: (milliseconds: number) => Promise<void>;
  readCliRules: (cli: CliName, scope: "global" | "project") => Promise<string>;
  writeCliRules: (cli: CliName, scope: "global" | "project", content: string) => Promise<void>;
  normalizeRuleTargets: (targets: CliName[] | undefined) => CliName[];
  isThinkingMode: (value: unknown) => value is ThinkingMode;
  normalizeThinkingModeForCli: (cli: CliName, mode: ThinkingMode) => ThinkingMode;
  setCliModelThinkingMode: (cli: CliName, model: string, thinkingMode: ThinkingMode) => void;
  getSelectedCliModel: (cli: CliName, configId?: string | null) => string | null;
  getSelectedLoopCliModel?: (cli: CliName, role: "main" | "subtask", configId?: string | null) => string | null;
  getSelectedLoopThinkingMode?: (
    cli: CliName,
    role: "main" | "subtask",
    model: string | null | undefined,
    configId?: string | null
  ) => ThinkingMode | null;
  setSelectedLoopThinkingMode?: (
    cli: CliName,
    role: "main" | "subtask",
    model: string | null | undefined,
    thinkingMode: ThinkingMode | null,
    configId?: string | null
  ) => void;
  isInteractiveMode: (value: unknown) => value is InteractiveMode;
  normalizeVisibleInteractiveMode: (mode: InteractiveMode) => InteractiveMode;
  loadModelStore: () => void;
  isCliName: (value: string) => value is CliName;
  reloadStoredToolSettings: () => void;
  reloadWorkspaceSettings?: () => void;
  updateWorkspaceSettings?: (update: (settings: WorkspaceSettings) => WorkspaceSettings) => boolean;
  updateStoredToolSettings: (patch: Partial<ToolSettingsState>) => boolean;
  readStoredToolSettings?: () => ToolSettingsState;
  publishCliEnabled?: (cliEnabledByName: CliEnabledByName) => void;
  retargetDisabledLoopSubtaskSelections?: (fallbackCli: CliName | null) => void;
  isMacTaskShell: (value: unknown) => value is MacTaskShell;
  confirmAndInitializeWorkspaceHarness: () => Promise<boolean>;
  installCodeGraphForWorkspace: () => Promise<void>;
  appendUserMessageForCli: (cli: CliName, sessionId: string | null, content: string, options?: { merge?: boolean }) => void;
  runContextCompactionCommand: () => Promise<void>;
  openLoopGroupChatPanel: (arg?: unknown) => Promise<void>;
  getActiveConversationTabId: () => string | null;
  getActiveConversationTab: () => ConversationTabRecordForPanel | null;
  pausePromptForTab?: (tabId: string) => Promise<void>;
  appendPromptToRunningTab?: (message: Extract<PanelMessage, { type: "appendPrompt" }>) => Promise<void>;
  resolveLoopSubtaskConversationContext: (cli: CliName, tabId: string | null) => LoopSubtaskConversationContextForPanel | null;
  buildPromptWithAutoContext: (prompt: string, options?: PromptContextOptions) => { modelPrompt: string; contextTags: string[] };
  maybeInjectLongTermMemoryForPrompt: (displayPrompt: string, modelPrompt: string, contextTags: string[]) => string;
  resolveCodexImagePathsForPrompt: (prompt: string) => Promise<string[]>;
  getLatestLoopRoundRunRecord: (taskId: string, round: number, role: "main" | "subtask", subtaskId?: string, attemptId?: string) => { endedAt: number } | null;
  recordPromptHistory: (prompt: string, cli: CliName) => void;
  resolvePromptRunTarget: (tabId: string | null) => PromptRunTargetForPanel | null;
  preloadUserMessageForPrompt: (input: PromptRunInputForPanel, target: PromptRunTargetForPanel, options?: { messageId?: string }) => PromptRunInputForPanel;
  runLoopPrompt: (input: PromptRunInputForPanel, options: { targetTabId?: string | null; resumeTaskId?: string | null; resumeCandidate?: LoopTaskRecord | null; resumeRequested?: boolean; resumeUserMessage?: string; schedulingMode?: "classic" | "event_driven" }) => Promise<void>;
  runPrompt: (input: PromptRunInputForPanel, options?: { targetTabId?: string | null; performanceMode?: "vibe" | "loop" | "loop_plus" }) => Promise<void>;
  runVibePrompt?: (input: PromptRunInputForPanel, tabId: string,
    submission: import("./extensionHost/vibeDelegationHost").VibeUserSubmission) => Promise<void>;
  isRetiredDepartmentTab?: (tabId: string | null) => boolean;
  maybeWakeLoopMainAfterSubtaskContinuation: (
    context: LoopSubtaskConversationContextForPanel,
    options: {
      tabId: string;
      previousRunEndedAt: number;
      model?: string;
      loopMainModel?: string;
      loopSubtaskModel?: string;
      loopSubtaskCli?: CliName;
      loopSubtaskConfigId?: string;
      loopMainThinkingMode?: ThinkingMode;
      loopSubtaskThinkingMode?: ThinkingMode;
    }
  ) => Promise<void>;
  resolveLoopResumeTaskFromPrompt: (prompt: string, tabId: string | null) => LoopTaskRecord | null;
  resolveAdminBlockedLoopPlusTask?: (tabId: string) => LoopTaskRecord | null;
  isLoopResumePrompt: (prompt: string) => boolean;
  stopRunForTab: (tabId: string | null) => void;
  schedulePromptTask?: (
    message: Extract<PanelMessage, { type: "scheduleTask" }>
  ) => Promise<{ task?: import("./webview/types").ScheduledTaskSummary; error?: string }>;
  deleteScheduledTask?: (id: string) => boolean;
  resolveWorkspaceDropPaths: (uris: string[]) => string[];
  hasWorkspaceFolder: () => boolean;
  pickWorkspacePaths: () => Promise<string[] | undefined>;
  persistCliCommand: (cli: CliName, command: string) => Promise<void>;
  updateOpenCodeVariant?: (role: "primary" | "small", value: string | null) => void;
  updateOpenCodeVariantForConfig?: (
    role: "primary" | "small",
    value: string | null,
    configId: string,
    model: string,
  ) => void;
  resolveHumanInteractionResponse?: (
    message: Extract<PanelMessage, { type: "humanInteractionResponse" }>
  ) => void;
};


function isDisabledCliSelectionMessage(message: PanelMessage, deps: PanelMessageHandlerDeps): boolean {
  if (message.type !== "selectCli" && message.type !== "selectLoopSubtaskCli") {
    return false;
  }
  const settings = deps.readStoredToolSettings?.();
  return settings?.cliEnabledByName?.[message.cli] === false;
}

export async function handlePanelMessageWithDeps(message: PanelMessage, deps: PanelMessageHandlerDeps): Promise<void> {
  deps.ensureWorkspaceSessionStore();

  if (isDisabledCliSelectionMessage(message, deps)) {
    await deps.postPanelState();
    return;
  }
  const router = createPanelMessageRouter(createPanelMessageHandlerRegistry(deps));
  try {
    if (!await router.dispatch(message)) {
      void logDebug("panel-message-unhandled", { type: message.type });
    }
  } catch (error) {
    void logError("panel-message-handler-failed", {
      type: message.type,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export type PanelMessageDispatcher = (message: PanelMessage, deps: PanelMessageHandlerDeps) => Promise<void>;

/** Owns setting-message ordering for one long-lived panel while leaving other messages independent. */
export function createPanelMessageDispatcher(): PanelMessageDispatcher {
  let settingsTail: Promise<void> = Promise.resolve();
  return (message, deps) => {
    if (message.type !== "updateSetting" && message.type !== "refreshToolSettings") {
      return handlePanelMessageWithDeps(message, deps);
    }
    const result = settingsTail.then(() => handlePanelMessageWithDeps(message, deps));
    settingsTail = result.catch(() => undefined);
    return result;
  };
}
