import { hasPiSessionOptions, resolvePiProfileOptions, syncPiSessionOptions, type PiLaunchSelection, type PiSessionOptionsChange } from "./extensionHost/piSessionOptions";
import { isPiThinkingLevel, isPiThinkingPreference, resolvePiAgentDirectory, type PiThinkingPreference } from "./config/piConfig";
import { resolvePiGlobalRulesPath } from "./config/piAgentConfig";
import { resolveCliCommand, splitConfiguredCliCommand } from "./cli/commandResolution";
import type { CodexRuntimeConfigEvidence } from "./config/codexRuntimeConfigIdentity";
import * as vscode from "vscode";
import { runningSubtaskTabsPrompt, type RunningSubtaskTab } from "./loopSubtaskActivity";
import { startLoopWaitWatchdog } from "./loopWaitWatchdog";
import { createClassicLoopOrphanWakeHandoff, createLoopOrphanNoticeReceiver, isSameLoopOrphanNoticeTask } from "./extensionHost/loopOrphanNoticeReceiver";
import type { LoopOrphanNotice } from "./loopOrphanNotice";
import { createLoopPlusHostOwnership } from "./loopPlusHostOwnership";
import { recoverLoopOwner } from "./extensionHost/loopOwnerRecovery";
import { isLoopPlusWakeEnabled } from "./loopPlusInterruptionSource";
import { isLoopSubtaskProcessLost, observeLoopSubtaskProcess } from "./loopSubtaskProcessActivity";
import { closeLoopSubtaskConversationTabs, createCompletedLoopSubtaskTabCleanup, createLoopSubtaskTabStartupTracker, findRunningLoopSubtaskConversationTabId, prepareLoopSubtaskConversationTabClose, resolveCompletedLoopSubtaskTabBinding, retryLoopSubtaskTabClose } from "./extensionHost/loopSubtaskTabs";
import { findClassicHeldSubtaskRoute, shouldWakeLoopMainAfterSubtaskCompletion, type LoopSubtaskTabCloseOptions } from "./loopSubtaskLifecycle";
import { createConversationTaskSummaryCoordinator, createConversationTaskSummarySubmissions } from "./conversationTaskSummary";
import { captureConversationTaskSummaryExecution } from "./extensionHost/conversationTaskSummary";
import { normalizeOpenCodeThinkingEffort } from "./cli/openCodeThinkingEffort";
import { LOOP_GROUP_CHAT_MESSAGE_LIMIT_DEFAULT, normalizeChatMessageLimit } from "./chatMessageLimit";
import { createHumanInteractionAttentionHost } from "./extensionHost/humanInteractionAttentionHost";
import { withHumanInteractionAttention } from "./humanInteractionAttention";
import { notifyLoopTaskCompletion, notifyTaskRunCompletion } from "./taskCompletionAttention";
import { abortOrchestratorClarification, formatOrchestratorClarificationAnswer, loopClarificationScope, waitForOrchestratorClarification } from "./orchestratorClarification";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { createLoopMainSessionActivityTracker, isLoopMainSessionIdle } from "./extensionHost/loopMainSessionIdle";
import { createHash } from "crypto";
import { PromptRunHandoff, type FirstLoopMainExecution } from "./extensionHost/promptRunHandoff";
import {
  cleanupHumanInteractionHistory,
  cleanupHumanInteractionHistoryAcrossWorkspaces,
  getHumanInteractionHistoryFilePath,
  readHumanInteractionHistory,
  recordHumanInteractionHistory,
} from "./humanInteractionHistory";
import { CONFIG_NAMESPACE, getAutoOpenPanel, getDefaultCli, getAutoAddEditorContextTags, getDebugLogging, getMacTaskShell, getCliCommand, getCliArgs, getDshCommand, getGrokCommand, getZcodeCommand, isInteractiveSupported, getThinkingWorkspaceFiles } from "./cli/config";
import { PI_VIBE_DELEGATION_UNAVAILABLE_REASON, resolveClaudeInteractiveEntrypoint, resolvePiVibeDelegationEntrypoint, resolvePromptExecutionMode, supportsInteractiveLaunch, type InteractiveLaunchDeps } from "./extensionHost/interactiveLaunchStrategy";
import { buildOpenCodeRunFailureMessage, buildProcessLabel, captureCliOutput, parseOpenCodeRunOutput, runCli, runCliStream, startOpenCodeServer, isCliCommandAvailable, type RunProcess } from "./cli/commandRunner";
import {
  beginCliCommandAutoRepair,
  buildRepairedCliCommand,
  inspectUnresolvedCliCommands,
  isCliShellCommandNotFoundError,
  locateCliExecutableForRepair,
  planUnresolvedCliCommandRepairs,
  shouldAwaitCliCommandAutoRepair,
  waitForCliCommandAutoRepair,
} from "./cli/cliCommandRepair";
import { createPromptAutoRepairController } from "./extensionHost/promptAutoRepair";
import { CliName, CLI_LIST, InteractiveMode, OpenCodeThinkingMessageKey, OpenCodeThinkingState, ThinkingMode, ThinkingWorkspaceFile } from "./cli/types";
import { type OpenCodeThinkingCapability } from "./cli/openCodeModelCapabilities";
import type { OpenCodeTaskListItem } from "./cli/openCodeTaskList";
import {
  createOpenCodeSubagentMonitor,
  OPENCODE_SUBAGENT_POLL_INTERVAL_MS,
  resolveOpenCodeSubagentConnection,
  waitForOpenCodeServerReady,
} from "./cli/openCodeSubagentMonitor";
import { appendOpenCodeFinalTextToTabStream, consumeOpenCodeTabStreamChunk, createOpenCodeTabStreamState } from "./openCodeTabStream";
import { applyOpenCodeRuntimeModelOverlay, normalizeOpenCodeModelRole, parseOpenCodeConfigModels, validateOpenCodeModelOverride, type OpenCodeCanonicalModelRole, type OpenCodeModelRoleInput } from "./cli/opencodeconfigmodels";
import { isCodeGraphWorkspaceIndexed } from "./cli/codegraphStatus";
import { isOpenCodeThinkingEffort } from "./cli/openCodeThinkingEffort";
import { parseGrokConfigModels } from "./cli/grokConfigModels";
import { resolveGrokConfigPath } from "./shared/userHomePaths";
import { parseKimiCodeConfigModels } from "./config/kimiCodeConfig";
import {
  buildConversationExecutionProfile,
  createConversationTabSelectionDrafts,
  createConversationTabConfigurationRestorer,
  projectCodexTabSelection,
  resolveConversationTabConfiguration,
  resolveCodexTabSelection,
  type CodexTabSelection,
  type ConversationModelRole,
} from "./conversationTabConfiguration";
import { getCliDisplayName, getCliInstallCommand } from "./cli/installer";
import { t } from "./i18n";
import { CliBridgeViewProvider } from "./webview/viewProvider";
import { buildWorkspacePathItems, removeScheduledTaskAttachments, saveScheduledTaskAttachments, startTempCleanup } from "./webview/panelFileActions";
import { ChatMessage, ChatMessageAction, PanelMessage, PanelState } from "./webview/types";
import { flushLoopReplayLogs, initLogger, logDebug, logEssential, logError, logInfo, logLoopPlusRecoveryDiagnostic, logLoopPlusCloneReviewDiagnostic, logLoopReplay, scheduleLogRetentionCleanup, setDebugLogging } from "./logger";
import { exportLoopTaskLogArchive } from "./extensionHost/loopTaskLogExport";
import { sanitizePathSegment } from "./shared/pathSegments";
import { createPerformanceTrace, type PerformanceTrace } from "./performanceLog";
import { showErrorWithActions } from "./errorDisplay";
import { appendBoundedUtf8Text } from "./boundedText";
import {
  buildHiddenRetryFailureMessage,
  getHiddenRetryDelayMs,
  resetHiddenRetryCountOnRecoveredReply,
} from "./hiddenRetry";
import { hasAssistantFinalConclusionAfterMessage } from "./finalConclusion";
import {
  resolveOpenCodeSuccessfulExitOutcome,
  shouldRecoverOpenCodeLoopMainSessionInFreshSession,
} from "./openCodeRunCompletion";
import { createSubagentProgressController, type SubagentProgressLabels } from "./subagentProgress";
import {
  createLoopSubtaskProgressMonitor,
  mapLoopRunStatusToSubagentStatus,
} from "./loopSubtaskProgress";
import { buildResetLoopMainAiFailureState, isLoopMainStartupConfigLockTimeout } from "./loopMainFailure";
import { normalizeLoopSubtaskFailure, type LoopSubtaskFailure } from "./loopSubtaskFailure";
import { ConfigManagerPanel } from "./webview/configPanel";
import { LoopGroupChatPanel } from "./webview/loopGroupChatPanel";
import { LOOP_GROUP_CHAT_VIEW_TYPE, type LoopGroupChatBinding } from "./loopGroupChatBinding";
import * as configService from "./config/configService";
import { createConfigApplyQueue, type ConfigApplyResult } from "./config/configApplyQueue";
import { InteractiveRunnerManager } from "./interactive/manager";
import { type CodexRunSelection } from "./interactive/codexThreadSelection";
import {
  collectInteractiveSessionKeys,
  collectReferencedInteractiveSessionKeys,
  INTERACTIVE_RUNNER_CLIS,
  shouldDisposeInteractiveSession,
  type InteractiveSessionBinding,
} from "./interactive/runnerRetention";
import { recoverClaudeMessagesFromTranscript } from "./interactive/claudeTranscript";
import {
  getPiMappedConversationId,
  readSessionMeta,
  writeSessionMeta,
} from "./interactive/metaStore";
import { getHistoryRetentionDays, isTimestampWithinHistoryRetention } from "./historyRetention";
import { isLocalSessionId } from "./interactive/sessionHistoryRepair";
import { buildLoopSubtaskExecutionPlan } from "./loopParallel";
import {
  createLoopSubtaskExecutionRoot,
  isLoopSubtaskLinkFailedError,
  resolveGrokLoopExecutionCwd,
} from "./loopSubtaskExecutionRoot";
import { findLegacyGrokLoopCwd } from "./legacyGrokLoopSession";
import {
  DSH_WORKSPACE_RULES_FILE_NAME,
  KIMI_CODE_WORKSPACE_RULES_FILE_NAME,
  resolveClaudeHomeDir,
  resolveCodexHomeDir,
  resolveDshGlobalRulesPath,
  resolveGrokHomeDir,
  resolveKimiCodeGlobalRulesPath,
  resolveOpenCodeHomeDir,
  resolveZcodeGlobalRulesPath,
} from "./shared/userHomePaths";
import { buildLoopMainRetryChatSection, buildLoopMainSubChatTranscriptFile, buildLoopMainSubSubtaskTurnBody, formatLoopGroupChatMemberName, resolveLoopAnswerConclusion, isLoopTaskRunOrphaned, resolveLoopTaskRunControlState } from "./loopGroupChat";
import {
  projectConversationTabRunningFlow,
  readConversationTabRunningFlowLoopPlus,
  type ConversationTabRunningFlowCheck,
} from "./conversationTabRunningFlow";
import {
  createEmptyLoopAskThread,
  loopAskThreadPath,
  readLoopAskThreadFile,
  writeLoopAskThreadFile,
} from "./loopAskThread";
import { askLoopMainModelSession } from "./loopMainQuestion";
import { createLoopMainQuestionQueue } from "./loopMainQuestionQueue";
import { archiveLoopPlusReviewerReport, ensureLoopPlusReviewReport, appendLoopRound, appendLoopTaskRecord, bindLoopTaskToSession, bindLoopTaskToRuntimeTarget, buildLoopTaskStoreFile, buildLoopSubtaskCommunicationFile, cleanupLoopCommunicationRetention, cleanupLoopTaskStoreRetention, ensureLoopCommunicationFiles, getLoopCommunicationPaths, listLoopTaskStoreFiles, listLoopTaskStoreFilesStrict, prepareLoopSubtaskCommunicationFile, readLoopTaskRecord, readLoopTaskStore, normalizeLoopTaskOriginProfile, updateLoopTaskRecord, type LoopTaskRecord, type OrdinaryLoopTaskVersion } from "./loopTaskStore";
import { createLoopPlusScheduler } from "./loopPlusScheduler";
import { loopModelRoutingFromPromptInput } from "./continueModelChoice";
import { getSelectedLoopFrontendThinkingFromStore, getSelectedLoopFullstackThinkingFromStore } from "./modelSelectionStore";
import { readLoopSubtaskModeField } from "./loopPlusSubtaskMode";
import { parseCliName, planBoundSubtaskConfigApply } from "./subtaskCliRoute";
import { createLoopOrchestrationOwnershipTracker } from "./loopOrchestrationOwnership";
import {
  mergeCompactTranscriptIntoLive,
  settleAutoCompactAfterPrompt,
  type LoopMainAutoCompactRequest,
  type LoopMainAutoCompactReservation,
  type LoopMainAutoCompactRunRequest,
} from "./loopMainAutoCompact";
import { loopSubtaskAutoCompactions } from "./loopSubtaskAutoCompact";
import { createIsolatedContextCompactionDeps } from "./extensionHost/isolatedContextCompaction";
import {
  isCliEnabled,
  listEnabledClis,
  readHumanInteractionTimeoutMs,
  readToolSettings,
  reloadToolSettings,
  resolveNotificationSettings,
  resolveGlobalAutoCompactContextAfterRun,
  resolveGlobalHumanInteractionEnabled,
  resolveHumanInteractionTimeoutMinutes,
  resolveNextEnabledCli,
  type ToolSettingsState,
  updateToolSettings,
} from "./toolSettings";
import { saveCliEnabledSetting } from "./settingMessageHandlers/preferences";
import { captureClassicProgress } from "./extensionHost/loopTaskStateMachine";
import { isClassicLoopBlockedReviewDue, isClassicLoopNeedsReviewRecoveryEligible, readKnownOrdinaryLoopTaskRecord, type LoopSubtaskRecord, type LoopTaskUserStopSource } from "./loopTaskStore";
import { initializeLoopTaskLockRecovery, inspectLoopTaskIdentityOwnership, retryExitedLoopTaskLock } from "./loopTaskIdentityCatalog";
import { assertModeAvailable } from "./modeAvailability";
import {
  buildTimedOutHumanInteractionSubmission,
  createHumanInteractionRejectedError,
  createInteractionTimeout,
  type HumanInteractionRequest,
  type HumanInteractionSubmission,
} from "./humanInteraction";
import { persistPromptRunSummary } from "./memory/memoryConsolidator";
import { isMemoryRuntimeOperationAllowed } from "./memory/runtimeGate";
import { isWorkspaceHarnessInstalled } from "./workspaceScaffold";
import {
  type ContextCompactionOptions,
  type ContextCompactionRunDeps,
  isAutoContextCompactionCli,
  runContextCompactionWithDeps,
} from "./contextCompactionRunner";
import { buildHiddenRetryPrompt, buildThinkingPrompt, collectCodexImagePathsFromPrompt, resolveRecordedExecutionModel } from "./promptRuntime";
import { appendWorkspaceWriteRule } from "./worktreeTaskRule";
import { createSubtaskWorkspacePolicy } from "./extensionHost/subtaskWorkspace";
import { configurePromptRuleIndex, type PromptRuleDelivery } from "./promptRuleIndex";
import { createTraceLineFilterState, getTraceSegmentKind, isTraceSegmentStart, projectTraceMessage, resetTraceLineFilterState, shouldIgnoreTraceLine, type TraceMessageKind } from "./traceDisplay";
import { getSessionKey, writeSessionFile, type SessionStore } from "./sessionStore";
import { createSessionTabsController, getConversationTabSessionIdForCli, isConversationTabExecutionLocked, resolveConversationTabAutoInteractiveMode, switchConversationTabCli, type ConversationTabRecord, type ConversationTabsState, type PendingSessionDraft, type SessionTabsController } from "./sessionTabs";
import {
  createSessionLifecycleController,
  extractSessionId,
  resolveCliSessionIdForResume,
  type ProcessTitleState,
  type SessionLifecycleController,
  type SessionPromotionOptions,
} from "./sessionLifecycle";
import { countStoreModels, createEmptyModelSelectionStoreState, getManagedModelOptionsForConfigFromStore, getLoopModelOptionsForCliFromStore, getModelOptionsForConfigFromStore, getOpenCodeRoleVariantFromStore, normalizeCliModelName, summarizeModelStoreByConfigId, type CliModelStore } from "./modelSelectionStore";
import {
  createLoopPlusPersistedTaskRefresher,
  createPromptRunRuntimeHost,
  shouldCloseLoopPlusParentGateBeforeAbort,
} from "./extensionHost/promptRunRuntime";
import { createPromptParallelRuntimeHost } from "./extensionHost/promptParallelRuntime";
import { createPromptInteractiveRuntimeHost } from "./extensionHost/promptInteractiveRuntime";
import { takeOverSessionTab } from "./extensionHost/sessionTabOwnership";
import { createPromptOneShotRuntimeHost } from "./extensionHost/promptOneShotRuntime";
import {
  createDisabledOpenCodeSubagentMonitor,
  createOpenCodeSubagentRuntimePreparer,
} from "./extensionHost/openCodeSubagentRuntime";
import { bindLoopSubtaskSession } from "./loopSubtaskSession";
import { normalizeLoopSubtaskSession } from "./loopSubtaskSession";
import { resolveLoopSubtaskConversationContextFromMessages } from "./loopConversationPresentation";
import { shouldUseClassicLoopProjectInstructions, type InteractiveTabRun, type PromptRunExecutionOptions } from "./extensionHost/promptExecutionShared";
import { appendPromptToRunningTab } from "./extensionHost/promptAppend";
import { createLoopSupplementAppender } from "./extensionHost/loopSupplementAppend";
import {
  createLoopOrchestrationHost,
  LOOP_SUBTASK_RETRY_MAX_RETRIES,
  resolveLoopTaskAtCreationBoundary,
} from "./extensionHost/loopOrchestration";
import { createLoopPlusRuntimeAdapter, selectLoopPlusContinuationDetail } from "./extensionHost/loopPlusRuntimeAdapter";
import { createGrokReviewTransport } from "./extensionHost/loopPlusGrokReviewTransport";
import { createPiReviewTransport, readPiReviewBinding, verifyPiReviewBinding } from "./extensionHost/loopPlusPiReviewTransport";
import { readGrokReviewProvider } from "./interactive/grokReviewProvider";
import { createCodexReviewTransport } from "./extensionHost/loopplusclonereviewcodextransport";
import { createLoopPlusReviewMaterials } from "./extensionHost/loopPlusReviewMaterials";
import { prepareLoopPlusReviewPermit, reviewTaskReadFailure } from "./extensionHost/loopPlusReviewPermit";
import { createLoopPlusReviewRoutes } from "./extensionHost/loopPlusReviewRoutes";
import { supportsLoopPlusCloneReview } from "./loopplusclonereview";
import type { CloneReviewOwner } from "./extensionHost/loopPlusOrchestration";
import type { LoopPlusPromptTarget } from "./extensionHost/loopPlusOrchestration";
import { logLoopPlusRuntimeEvent } from "./extensionHost/loopPlusDiagnostics";
import {
  buildLoopPlusGroupChatSection,
  buildLoopPlusSubtaskParentMessage,
  type LoopPlusSubtaskChatNotice,
} from "./extensionHost/loopPlusSubtaskChat";
import { createModelSettingsHost, schedulingModeForInteractiveMode, type VibeDelegationTargetIdentity, type VibeDelegationTargetRestriction } from "./extensionHost/modelSettings";
import { toVibeResolvedRun } from "./extensionHost/vibeDelegationCapabilities";
import { createExtensionSessionTabsHost } from "./extensionHost/sessionTabs";
import { createVibeDelegationHost } from "./extensionHost/vibeDelegationHost";
import { resolveAutomaticVibeWriteScope, resolveVibeDelegationWriteScope } from "./extensionHost/vibeDelegationWriteScope";
import { createVibeDelegationChildExecutor } from "./extensionHost/vibeDelegationChild";
import { DSH_VIBE_DELEGATION_PERMISSION_REASON, resolveDshVibeDelegationBoundary } from "./extensionHost/vibeDelegationDsh";
import { resolveGrokVibeSandboxProfile } from "./extensionHost/vibeDelegationGrok";
import { getVibeDelegationNativePermissionReason, isVibeDelegationNativeCli } from "./extensionHost/vibeDelegationNativeOptions";
import type { VibeTurn } from "./vibeDelegationRuntime";
import type {
  VibeChildBoundary,
  VibePermissionTarget,
  VibeTargetPermissionContext,
  VibeWriteBoundary,
} from "./extensionHost/vibeDelegationPermissions";
import type { PromptRunInput, PromptRunTarget } from "./promptRunTypes";
import { buildLoopPlusPauseText, recordLoopPlusPause } from "./loopPlusPause";
import { createPromptRunModelsHost } from "./extensionHost/promptRunModels";
import { createPrimaryPromptRunController } from "./extensionHost/primaryPromptRunController";
import { trySaveWorkspaceSettings as trySaveWorkspaceSettingsToStore, tryUpdateWorkspaceSettings as tryUpdateWorkspaceSettingsToStore, type WorkspaceSettings } from "./workspaceSettingsStore";
import { normalizeLoopPlusAcceptancePlanSnapshot, normalizeLoopPlusAcceptancePlanSnapshotForStorage } from "./loopPlusAcceptancePlan";
import {
  buildLoopPlusAcceptancePlanSelectionPanelValue,
  buildLoopPlusAcceptancePlansPanelValue,
  deleteLoopPlusAcceptancePlan,
  saveLoopPlusAcceptancePlan,
  selectLoopPlusAcceptancePlan,
} from "./extensionHost/loopPlusAcceptancePlanHost";
import { createPanelMessageDispatcher, type PanelMessageDispatcher } from "./sessionMessageHandlers";
import {
  buildScheduledTaskSummaries,
  createScheduledTaskRecord,
  readScheduledTaskStore,
  removeScheduledTask,
  ScheduledTaskScheduler,
  SCHEDULED_TASK_MAX_COUNT,
  upsertScheduledTask,
  writeScheduledTaskStore,
} from "./scheduledTaskStore";
import { createScheduledTaskExecutor } from "./extensionHost/scheduledTaskExecution";
import { registerExtensionCommands } from "./commandRegistry";
import { buildEditorContextState, buildLoopMainResumeText, buildLoopSubtaskBatchCompletedText, buildLoopSubtaskBatchStartedText, buildLoopSubtaskExecutionGroupStartedText, buildLoopSubtaskRetryText as buildLoopSubtaskRetryTextWithLimit, buildLoopSubtaskStartedText, buildLoopTaskCompletedText, buildLoopTaskNeedsReviewText as buildLoopTaskNeedsReviewTextWithLimit, buildLoopTaskResumedText, buildLoopTaskStartedText, buildPanelStateWithDeps, buildSessionLabelFromPrompt, buildUserChatMessage, buildVibeModeTransitionPrompt, ensureLoopMainSubChatTranscriptWithDeps, formatLoopEstimatedRemainingRounds, buildPromptWithAutoContext as buildPromptWithAutoContextFromPanelStateBuilder, getLatestAssistantResponseForLongTermMemory, getLoopMainSubChatMainTitle, getLoopSubtaskDisplayTitle, isCliName, maybeInjectLongTermMemoryForPromptWithEditorContext, normalizeLoopTaskId, resolveLoopConversationTabContextFromMessages, resolveLoopRunConversationTabContext, shouldUseFallbackSessionLabel as shouldUseFallbackSessionLabelWithSet, type LoopConversationTabContext } from "./panelStateBuilder";
import { appendHiddenRetryErrorTraceMessage, buildHiddenRetryLimitMessage, buildHiddenRetryQueuedMessage, buildHiddenRetryStartedMessage, getAttemptFailureMessage, getErrorInfo, HIDDEN_RETRY_MAX_RETRIES, isAbortErrorInfo, isHiddenRetryEligibleAttempt, waitForHiddenRetryDelay } from "./promptRetry";
import { isLoopResumePrompt, normalizeLoopResumePrompt } from "./loopTaskMessagePolicy";
import { hasRetiredDepartmentIdentity, isRetiredDepartmentTab, RETIRED_DEPARTMENT_TASK_MESSAGE } from "./retiredDepartmentIdentity";
import { createLoopGroupChatPanelCoordinator, type ConfigLockResumeRequest, type LoopOriginRestoreOptions } from "./extensionHost/loopGroupChatPanelCoordinator";
import { createLoopPeerCommunicationRuntime } from "./extensionHost/loopPeerCommunicationRuntime";
import { readLoopTaskStoreResult, recoverLoopTaskStoreIdentityCatalog } from "./loopTaskStore";
import { applyLoopInvocationModelRouting, applyLoopModelRoutingToPrompt, applyLoopPromptThinkingToOriginProfile, getLoopModelSwitchThinkingOptions, type LoopModelSwitchOption } from "./loopModelSwitch";
import { createLoopModelSwitchResumeCoordinator, type ClassicLoopRecoveryBatch } from "./extensionHost/loopModelSwitchResume";
import { createPanelDiagnosticsInspector } from "./panelDiagnostics";
import { areConfigStateRevisionsCurrent, type ConfigPanelRefresh, type ConfigStateObservation, buildCliCommandNotFoundMessage, buildCodexImageSupportWarningKey, buildLoopCompletedConclusionAndSummaryMarkdown, buildLoopRoundSummary, buildLoopSupplementalRequirementsLines, createConfigHeartbeatCoordinator, getWorkspacePreferredConfigIdForCli as getWorkspacePreferredConfigIdForCliFromSettings, loadConfigStateWithDeps, loadConfigStateByCli, normalizeCliInstallStatus, normalizeLoopSupplementalRequirement, probeCodexImageSupportStatus, resolveLoopResumeRound, resolveModelConfigIdForCli as resolveModelConfigIdForCliFromConfigState, type CodexImageSupportStatus } from "./webviewCommandCoordinator";
import { type PromptHistoryStore } from "./promptHistoryStore";
import { appendAssistantChunkToStore, appendMessageToStore, appendTaskRunToStore, buildTaskRunCompletionText as buildTaskRunCompletionTextWithLabels, cleanupTaskStoreRetention as cleanupTaskStoreRetentionWithDeps, isInteractiveMode, isLoopTaskRole, isMacTaskShell, isThinkingMode, isLoopTaskCompleted, isVibeTaskRunRecord, normalizeVisibleInteractiveMode, normalizeRawStreamContent, readTaskStore as readTaskStoreWithDeps, sendPanelMessageWithActiveTab, writeTaskStore as writeTaskStoreWithDeps, type LoopTaskRole, type RunActivity, type TaskRunRecord, type TaskRunStatus, type TaskStore } from "./promptRunState";
let currentCli: CliName;
let conversationTabSelectionRevision = 0;
let statusBarItem: vscode.StatusBarItem | undefined;
let extensionUri: vscode.Uri;
let viewProvider: CliBridgeViewProvider | undefined;
let interactiveRunnerManager: InteractiveRunnerManager;
const promptRunHandoff = new PromptRunHandoff();
const loopMainSessionActivity = createLoopMainSessionActivityTracker();
const activeTraceLineFilterState = createTraceLineFilterState();
const primaryPromptRunController = createPrimaryPromptRunController();
let activeProcessTitleRunId: string | null = null;
let activeProcessTitleBase: string | null = null;
let extensionContext: vscode.ExtensionContext;
let sessionStore: SessionStore;
let promptHistoryStore: PromptHistoryStore;
let modelStore: CliModelStore;
let workspaceSettings: WorkspaceSettings = {};
const conversationTabSelectionDrafts = createConversationTabSelectionDrafts();
let configManagerPanel: ConfigManagerPanel | undefined;
const loopGroupChatChatPanelsByTaskId = new Map<string, LoopGroupChatPanel>();
let activeWorkspaceKey: string;
let pendingWorkspaceKey: string | null = null;
let lastResolvedWorkspaceCwd: string | undefined;
let updateCheckOverride: { autoCheckUpdates?: boolean; autoUpdate?: boolean } | null = null;
const configApplyQueue = createConfigApplyQueue<CliName>();
const modelSelectionStoreState = createEmptyModelSelectionStoreState();
const lastConfigStateLoadErrorByCli: Partial<Record<CliName, string>> = {};
const conversationTabStore: ConversationTabsState = {
  activeTabId: null,
  tabs: [],
};
const pendingSessionDrafts: Record<string, PendingSessionDraft> = {};
const pendingConversationTaskSummarySubmissions = createConversationTaskSummarySubmissions<ConversationTabRecord, {
  workspace: string;
  draft: PendingSessionDraft;
  requirement: string;
  model: string | null;
  thinkingMode: ThinkingMode;
  command: string;
  args: string[];
  openCodeVariant: string | null;
}>();
const conversationTaskSummaries = createConversationTaskSummaryCoordinator({
  workspace: () => activeWorkspaceKey,
  getTab: (tabId) => conversationTabStore.tabs.find((tab) => tab.id === tabId) ?? null,
  getDraft: (tabId) => getPendingSessionDraft(tabId, getConversationTabById(tabId)?.cli),
  getSession: (tab) => sessionStore[tab.cli]?.sessions.find((session) => session.id === getConversationTabSessionIdForCli(tab, tab.cli)),
  persist: () => {
    sessionTabsController.persistConversationTabsToWorkspaceSettings();
    void persistSessionStoreToStorage(sessionStore).catch(() => undefined);
  },
  publish: () => { void postPanelState().catch(() => undefined); },
});
const sessionMessageCache = new Map<string, ChatMessage[]>();
const sessionMessageLoadErrors = new Map<string, string>();
const parallelRunsByTabId = new Map<string, ParallelTabRun>();
const interactiveRunsByTabId = new Map<string, InteractiveTabRun>();
const loopSubtaskTabStartupTracker = createLoopSubtaskTabStartupTracker();
const conversationTabRunRevisions = new WeakMap<ConversationTabRecord, object>();
const piAutoCompactionRuns = new Map<string, { stop: () => void; isolated: boolean; closingTab: boolean }>();
const promptAutoRepairController = createPromptAutoRepairController();
let isExtensionDeactivating = false;
const loopOrchestrationOwnership = createLoopOrchestrationOwnershipTracker();
const loopMainQuestionQueue = createLoopMainQuestionQueue();
const latestOpenCodeTaskListByTabId = new Map<string, OpenCodeTaskListItem[]>();
let sessionTabsController: SessionTabsController;
let sessionLifecycleController: SessionLifecycleController;
let scheduledTaskScheduler: ScheduledTaskScheduler | null = null;
const SESSION_STORE_KEY = "sessionStore";
const SESSION_BUFFER_LIMIT = 4000;
const AI_TASK_RAW_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;
const LOCAL_SESSION_PREFIX = "local_";
const CONVERSATION_TAB_PREFIX = "tab_";
const DATA_DIR = path.join(os.homedir(), ".sinitek_cli");
let lastEmptyLoopPlusPatrolDiagnosticAt = 0;
const loopPlusHostOwnership = createLoopPlusHostOwnership(path.join(DATA_DIR, "loop-main-owners"), (taskId, change) => {
  void logLoopPlusRecoveryDiagnostic("loop-plus-host-ownership", { taskId, change, pid: process.pid }).catch(() => undefined);
});
const classicWatchdogClaims = new Set<string>();
const classicBlockedWatchdogStarts = new Set<string>();
const classicRecoveryStarts = new Set<string>();
const classicLoopOrphanWake = createClassicLoopOrphanWakeHandoff();
const SESSION_DIR = path.join(DATA_DIR, "sessions");
const MESSAGE_DIR_ROOT = path.join(DATA_DIR, "messages");
const WORKSPACE_SETTINGS_DIR = path.join(DATA_DIR, "workspace-settings");
const PROMPT_HISTORY_DIR = path.join(DATA_DIR, "prompt-history");
const HUMAN_INTERACTION_HISTORY_DIR = path.join(DATA_DIR, "human-interaction-history");
const MODEL_STORE_FILE = path.join(DATA_DIR, "models.json");
const DEFAULT_MODEL_STORE_KEY = "__default__";
const WORKSPACE_KEY_FALLBACK = "no-workspace";
const WORKSPACE_KEY_HASH_LENGTH = 12;
const WORKSPACE_NAME_MAX_LENGTH = 32;
const AUTO_COMPACT_AFTER_RUN_MIN_DURATION_MS = 5 * 60 * 1000;
const AUTO_COMPACT_AFTER_RUN_TIMEOUT_MS = 3 * 60 * 1000;
const LEGACY_SESSION_FILE = path.join(DATA_DIR, "sessions.json");
const LEGACY_MESSAGE_DIR = path.join(DATA_DIR, "messages");
const LEGACY_PROMPT_HISTORY_FILE = path.join(DATA_DIR, "prompt-history.json");
const LEGACY_HUMAN_INTERACTION_HISTORY_FILE = path.join(DATA_DIR, "human-interaction-history.json");
const TASK_STORE_FILE = path.join(DATA_DIR, "tasks.json");
const taskRunCompletionEmitter = new vscode.EventEmitter<TaskRunRecord>();
const LOOP_DEFAULT_MAX_ROUNDS = 20;
const LOOP_MIN_MAX_ROUNDS = 1;
const LOOP_MAX_MAX_ROUNDS = 100;
const LOOP_SUBTASK_PROMPT_MIN_LENGTH = 80;
const HISTORY_RETENTION_CLEAN_INTERVAL_MS = 12 * 60 * 60 * 1000;
const CODEX_IMAGE_MIN_VERSION = "0.2.0";
const CODEX_IMAGE_SUPPORT_CACHE_MS = 5 * 60 * 1000;
const CODEX_IMAGE_SUPPORT_TIMEOUT_MS = 5000;
const CONFIG_HEARTBEAT_INTERVAL_MS = 5000;
const COMMON_COMMAND_LABELS: Record<"compactContext", string> = {
  compactContext: t("common.compactContext"),
};
type LoopOrchestrationHost = ReturnType<typeof createLoopOrchestrationHost>;
let loopOrchestrationHost: LoopOrchestrationHost | null = null;
const CLI_INSTALL_TERMINAL_PREFIX = "CLI Install";
const CODEGRAPH_INSTALL_TERMINAL_NAME = "CodeGraph Install";
const ARCHITECTURE_INITIALIZATION_DISPLAY_PROMPT = "初始化当前工作区 ARCHITECTURE.md";
const UNNAMED_SESSION_LABELS = new Set([
  t("session.unnamed"),
]);
const prepareOpenCodeSubagentRuntime = createOpenCodeSubagentRuntimePreparer({
  getOpenCodeCliArgs: () => getCliArgs("opencode"),
  resolveConnection: resolveOpenCodeSubagentConnection,
  startServer: (port, handlers, options) => startOpenCodeServer(port, handlers, options),
  waitForServerReady: waitForOpenCodeServerReady,
  buildServerProcessLabel: (runId) => `${buildProcessLabel("opencode", runId)}-server`,
  getDefaultDirectory: () => process.cwd(),
  logDebug: (event, payload) => void logDebug(event, payload),
  logInfo: (event, payload) => void logInfo(event, payload),
  logError: (event, payload) => void logError(event, payload),
});
function shouldUseFallbackSessionLabel(label: string | null | undefined): boolean {
  return shouldUseFallbackSessionLabelWithSet(label, UNNAMED_SESSION_LABELS);
}
async function persistSessionStoreToStorage(store: SessionStore): Promise<void> {
  sessionStore = store;
  writeSessionFile(store, activeWorkspaceKey, {
    workspaceKeyFallback: WORKSPACE_KEY_FALLBACK,
    legacySessionFile: LEGACY_SESSION_FILE,
    sessionDir: SESSION_DIR,
    logError: (event, payload) => logError(event, payload),
  });
  await extensionContext.globalState.update(getSessionStoreKey(), store);
}
const CLI_RULE_PATHS_GLOBAL: Record<CliName, string> = {
  codex: path.join(resolveCodexHomeDir(), "AGENTS.md"),
  claude: path.join(resolveClaudeHomeDir(), "CLAUDE.md"),
  opencode: path.join(resolveOpenCodeHomeDir(), "AGENTS.md"),
  grok: path.join(resolveGrokHomeDir(), "AGENTS.md"),
  dsh: resolveDshGlobalRulesPath(),
  // Kimi Code 全局指令文件：<KIMI_CODE_HOME>/AGENTS.md（默认 ~/.kimi-code/AGENTS.md）。
  "kimi-code": resolveKimiCodeGlobalRulesPath(),
  zcode: resolveZcodeGlobalRulesPath(),
  pi: path.join(resolvePiAgentDirectory(), "AGENTS.md"),
};
const CLI_RULE_FILENAMES_PROJECT: Record<CliName, string> = {
  codex: "AGENTS.md",
  claude: "CLAUDE.md",
  opencode: "AGENTS.md",
  grok: "AGENTS.md",
  dsh: DSH_WORKSPACE_RULES_FILE_NAME,
  "kimi-code": KIMI_CODE_WORKSPACE_RULES_FILE_NAME,
  zcode: "AGENTS.md",
  pi: "AGENTS.md",
};

function currentGlobalRulePaths(piGlobalRulesPath?: string): Record<CliName, string> {
  return {
    ...CLI_RULE_PATHS_GLOBAL,
    dsh: resolveDshGlobalRulesPath(),
    "kimi-code": resolveKimiCodeGlobalRulesPath(),
    zcode: resolveZcodeGlobalRulesPath(),
    pi: piGlobalRulesPath ?? path.join(resolvePiAgentDirectory(), "AGENTS.md"),
  };
}
const PROMPT_HISTORY_LIMIT = 200;
const CONTEXT_COMPACT_TURN_THRESHOLD = 30;
const CONTEXT_COMPACT_CHAR_THRESHOLD = 24000;
const FROZEN_THREAD_LIMIT = 5;
const KEEP_RECENT_TURNS = 3;
const suppressCompactPrompt = new Set<string>();
type ParallelTabRun = {
  runId: string;
  tabId: string;
  cli: CliName;
  sessionId: string | null;
  prompt: string;
  startedAt: number;
  process: RunProcess;
  messageTarget: ChatMessage[];
  stopped: boolean;
  taskRole?: LoopTaskRole;
  loopTaskId?: string;
  loopRound?: number;
  loopSubtaskId?: string;
  loopAttemptId?: string;
};
type InspectModelManagerMessage = Extract<PanelMessage, { type: "inspectModelManager" }>;
type CliInstallStatus = {
  command: string;
  installed: boolean;
  checkedAt: number;
};
const cliInstallStatuses: Record<CliName, CliInstallStatus | null> = {
  codex: null,
  claude: null,
  opencode: null,
  grok: null,
  dsh: null,
  "kimi-code": null,
  zcode: null,
  pi: null,
};
let openCodeThinkingState = buildDefaultOpenCodeThinkingState();
let openCodeSmallThinkingState = buildDefaultOpenCodeThinkingState();
let openCodeModelsState: PanelState["openCodeModels"] = undefined;
let openCodeThinkingContextKey = "";
let openCodeThinkingConfigId: string | null = null;
let openCodeThinkingExactModels: Record<OpenCodeCanonicalModelRole, string | null> = { main: null, subtask: null };
let openCodeThinkingRequestId = 0;
let codexImageSupportStatus: CodexImageSupportStatus | null = null;
const codexImageSupportWarningKeys = new Set<string>();
let historyArtifactRetentionCleanupPromise: Promise<void> | null = null;
function initializeSessionControllers(loggerReady: Promise<void>): void {
  sessionTabsController = createSessionTabsController({
    state: conversationTabStore,
    pendingDrafts: pendingSessionDrafts,
    conversationTabPrefix: CONVERSATION_TAB_PREFIX,
    getCurrentCli: () => isCliName(currentCli as string) ? currentCli : getDefaultCli(),
    setCurrentCli: (cli) => {
      currentCli = cli;
      updateStatusBar();
    },
    getDefaultCli,
    isCliName,
    getLatestSessionId,
    getSessionStore: () => sessionStore,
    getSessionMessages: (cli, sessionId) => loadSessionMessages(cli, sessionId),
    getWorkspaceSettings: () => workspaceSettings,
    saveWorkspaceSettings,
    setCurrentSession,
    setWorkspaceInteractiveModeForCli,
    resolveAutoInteractiveModeForConversationTab,
    collectRunningLoopTaskIds,
    readLoopTaskRunState,
    getLoopTaskSchedulingMode: (taskId) => readLoopTaskRecord(taskId)?.schedulingMode,
    resolveConversationTabLoopContext: resolveConversationTabRunContext,
    buildSessionLabelFromPrompt,
  });
  sessionLifecycleController = createSessionLifecycleController({
    activeWorkspaceKey: () => activeWorkspaceKey,
    workspaceKeyFallback: WORKSPACE_KEY_FALLBACK,
    legacyMessageDir: LEGACY_MESSAGE_DIR,
    messageDirRoot: MESSAGE_DIR_ROOT,
    frozenThreadLimit: FROZEN_THREAD_LIMIT,
    historyRetentionDays: getHistoryRetentionDays,
    legacySessionFile: LEGACY_SESSION_FILE,
    localSessionPrefix: LOCAL_SESSION_PREFIX,
    sessionDir: SESSION_DIR,
    sessionStoreKey: SESSION_STORE_KEY,
    sessionStore: () => sessionStore,
    globalStateGet: <T>(key: string) => extensionContext.globalState.get<T>(key),
    globalStateKeys: () => extensionContext.globalState.keys(),
    globalStateUpdate: (key, value) => extensionContext.globalState.update(key, value),
    sessionMessageCache,
    sessionMessageLoadErrors,
    readSessionMetaStore,
    writeSessionMetaStore,
    getSessionMetaFilePath,
    getSessionStoreKey,
    getCurrentSessionId,
    setCurrentSession,
    persistSessionStore: (store) => { void persistSessionStoreToStorage(store); },
    postPanelState,
    sendPanelMessage,
    showSessionLoadError: (detail) => void showErrorWithActions(t("session.loadFailedTitle"), detail),
    getActiveConversationTabId,
    getConversationTabById,
    getConversationTabs: () => ensureConversationTabs().tabs,
    persistConversationTabsToWorkspaceSettings,
    getPendingSessionDraft,
    updatePendingSessionDraft,
    clearPendingSessionDraft,
    clearAllPendingSessionDrafts: () => {
      Object.keys(pendingSessionDrafts).forEach((key) => {
        delete pendingSessionDrafts[key];
      });
    },
    getLiveMessagesForTab,
    recoverClaudeMessagesFromTranscript,
    isTimestampWithinHistoryRetention,
    buildSessionLabelFromPrompt,
    shouldUseFallbackSessionLabel,
    getPrimaryRunTabId,
    getPrimaryRunSessionState: () => ({
      cli: primaryPromptRunController.activeCliForRun,
      sessionId: primaryPromptRunController.activeSessionId,
      tabId: primaryPromptRunController.activeTabIdForRun,
      messageTarget: primaryPromptRunController.activeMessageTarget,
      messageIndex: primaryPromptRunController.activeMessageIndex,
    }),
    setPrimaryRunSessionState: (patch) => {
      if (patch.sessionId !== undefined) {
        primaryPromptRunController.activeSessionId = patch.sessionId;
      }
      if (patch.messageTarget !== undefined) {
        primaryPromptRunController.activeMessageTarget = patch.messageTarget;
      }
      if (patch.messageIndex !== undefined) {
        primaryPromptRunController.activeMessageIndex = patch.messageIndex;
      }
    },
    getRuntimeSessionReferences: (tabId) => {
      const references: Array<{ cli: CliName; sessionId: string | null; messageTarget: ChatMessage[] }> = [];
      const parallelRun = tabId ? parallelRunsByTabId.get(tabId) : undefined;
      if (parallelRun) {
        references.push(parallelRun);
      } else if (!tabId) {
        parallelRunsByTabId.forEach((run) => references.push(run));
      }
      const interactiveRun = tabId ? interactiveRunsByTabId.get(tabId) : undefined;
      if (interactiveRun) {
        references.push(interactiveRun);
      } else if (!tabId) {
        interactiveRunsByTabId.forEach((run) => references.push(run));
      }
      return references;
    },
    getProcessTitleState: (): ProcessTitleState => ({
      activeRunId: primaryPromptRunController.activeRunId,
      activeCliForRun: primaryPromptRunController.activeCliForRun,
      activeProcessTitleRunId,
      activeProcessTitleBase,
    }),
    setProcessTitleState: (patch) => {
      if (patch.activeProcessTitleRunId !== undefined) {
        activeProcessTitleRunId = patch.activeProcessTitleRunId;
      }
      if (patch.activeProcessTitleBase !== undefined) {
        activeProcessTitleBase = patch.activeProcessTitleBase;
      }
    },
    t,
    logInfo: (event, payload) => void logInfo(event, payload),
    logEssential: (event, payload) => loggerReady.then(() => logEssential(event, payload)),
    logError: (event, payload) => void logError(event, payload),
  });
}
export function activate(context: vscode.ExtensionContext): void {
  initializeLoopTaskLockRecovery(vscode.env?.machineId);
  try { recoverLoopTaskStoreIdentityCatalog(); }
  catch { void logError("loop-task-identity-recovery-rejected", { reason: "catalog-or-source-unavailable" }); }
  const loggerReady = initLogger();
  void loggerReady.then(() => logLoopPlusRecoveryDiagnostic("loop-plus-host-lifecycle", {
    action: "activate", pid: process.pid, version: context.extension.packageJSON.version,
  })).catch(() => undefined);
  isExtensionDeactivating = false;
  extensionContext = context;
  extensionUri = context.extensionUri;
  loopPeerCommunication = createLoopPeerCommunicationRuntime({
    readTask: readLoopTaskRecord,
    workspaceKey: () => activeWorkspaceKey,
    refreshGroupChat: loopGroupChatChatPanelCoordinator.refreshPeerCommunication,
  });
  const ruleDelivery = vscode.workspace.getConfiguration(CONFIG_NAMESPACE).get<PromptRuleDelivery>("promptRuleDelivery", "indexed");
  configurePromptRuleIndex(context.extensionPath, ruleDelivery === "indexed" && vscode.env.remoteName ? "inline" : ruleDelivery);
  humanInteractionAttention = createHumanInteractionAttentionHost(context, (channel, error) => {
    void logError("humanInteraction-desktop-attention", {
      channel,
      error: error instanceof Error ? error.message : String(error),
    });
  }, resolveWorkspaceCwd, () => resolveNotificationSettings(readToolSettings()));
  interactiveRunnerManager = new InteractiveRunnerManager();
  void maybeDisableMarketplaceUpdateCheckInDev(context);
  activeWorkspaceKey = buildWorkspaceKey(resolveWorkspaceCwd());
  migrateLegacyToolSettingsFromVsCodeConfig();
  beginCliCommandAutoRepair(autoRepairUnresolvedCliCommands());
  initializeSessionControllers(loggerReady);
  sessionStore = loadSessionStore();
  promptHistoryStore = loadPromptHistoryStore();
  workspaceSettings = loadWorkspaceSettings();
  migrateLegacyAutoCompactContextAfterRunFromWorkspace();
  // Restore currentCli from workspace settings, or use default
  currentCli = workspaceSettings.currentCli || getDefaultCli();
  modelStore = loadModelStore();
  initializeConversationTabsFromWorkspaceSettings();
  completedLoopSubtaskTabs.rememberRestoredTabs(ensureConversationTabs().tabs);
  repairSupersededLocalSessions({ notifyPanel: false, source: "activation" });
  syncCurrentSessionWithActiveTab();
  ensureCurrentCliIsEnabled();
  void loggerReady.then(() => {
    scheduleLogRetentionCleanup();
  }).catch(() => undefined);
  setDebugLogging(getDebugLogging());
  configManagerPanel = new ConfigManagerPanel(extensionUri, {
    onConfigChanged: async () => {
      await postPanelState();
      const tab = getActiveConversationTab();
      if (tab?.cli === "pi") {
        await handlePiSessionOptions(tab.id, tab.sessionId, getActiveConfigIdForCli("pi")).catch(() => undefined);
      }
    },
    getActiveConfigId: async (cli) => (await loadConfigState(cli)).activeConfigId,
    onCliEnabledChanged: async (cli, enabled) => {
      if (!isCliName(cli)) return false;
      const saved = await saveCliEnabledSetting(cli, enabled, {
        updateStoredToolSettings,
        readStoredToolSettings: () => readToolSettings(),
        getCurrentCli: () => currentCli,
        setCurrentCli,
        retargetDisabledLoopSubtaskSelections,
        publishCliEnabled: () => configManagerPanel?.postCliEnabled(),
      });
      if (saved) await postPanelState();
      return saved;
    },
  });
  const configEditorRegistration = configManagerPanel.registerCustomEditorProvider();
  if (configEditorRegistration) {
    context.subscriptions.push(configEditorRegistration);
  }
  startTempCleanup(context);
  startHistoryArtifactRetentionCleanup(context);
  queueMicrotask(() => {
    if (!isExtensionDeactivating) getLoopPlusOrchestrationHost().checkDurableMainTasks("activation");
  });
  context.subscriptions.push(new vscode.Disposable(startLoopWaitWatchdog([
    () => { if (!isExtensionDeactivating) loopOrchestrationHost?.checkWaitingTasks(); },
    () => { if (!isExtensionDeactivating) loopPlusRuntimeAdapter?.host().checkWaitingTasks(); },
    () => { if (!isExtensionDeactivating) loopPlusRuntimeAdapter?.host().checkInterruptedMainTasks(); },
    () => { if (!isExtensionDeactivating) loopPlusRuntimeAdapter?.host().checkWaitingMainTasks(); },
    () => { if (!isExtensionDeactivating) getLoopPlusOrchestrationHost().checkDurableMainTasks(); },
    () => { if (!isExtensionDeactivating) loopGroupChatChatPanelCoordinator.refreshOpenPanels(); },
  ], (error) => {
    void logError("loop-wait-watchdog-failed", { error: errorToMessage(error) });
  })));
  startConfigHeartbeat(context);
  void refreshCliInstallStatuses();
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = "sinitek-cli-tools.openPanel";
  updateStatusBar();
  statusBarItem.show();
  const dispatchPanelMessage = createPanelMessageDispatcher();
  viewProvider = new CliBridgeViewProvider(extensionUri, {
    onResetRuntimeState: () => { hasPendingPromptQueue = false; resetVibePanel(); },
    onMessage: async (message, restoreConfigFocus) => {
      await handlePanelMessage(message, dispatchPanelMessage, restoreConfigFocus);
    },
    onRequestHumanInteractionHistory: () => readHumanInteractionHistory(getHumanInteractionHistoryOptions()),
    onNotificationAuthorization: (request) => humanInteractionAttention!.notificationAuthorization(request),
  });
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(LOOP_GROUP_CHAT_VIEW_TYPE, {
      async deserializeWebviewPanel(panel, state: unknown) {
        loopGroupChatChatPanelCoordinator.restore(panel, state, activeWorkspaceKey);
      },
    }),
    loopGroupChatChatPanelCoordinator.registerReconnectCommand(context.workspaceState),
    vscode.window.registerWebviewViewProvider(CliBridgeViewProvider.viewId, viewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
  const reconnectTimer = setTimeout(() => {
    if (!isExtensionDeactivating) {
      void loopGroupChatChatPanelCoordinator.reconnectOrphanedClassicGroupChats();
    }
  }, 500);
  reconnectTimer.unref();
  scheduledTaskScheduler = new ScheduledTaskScheduler({
    readStore: readScheduledTasks,
    writeStore: writeScheduledTasks,
    getWorkspaceKey: () => activeWorkspaceKey,
    executeTask: createScheduledTaskExecutor({
      getWorkspaceKey: () => activeWorkspaceKey,
      getWorkspaceInteractiveMode,
      readToolSettings,
      getConversationTabById,
      getActiveConversationTabId,
      getActiveConversationTab,
      setActiveConversationTab,
      addConversationTab,
      getCurrentCli: () => currentCli,
      restoreCurrentCli: (cli) => {
        currentCli = cli;
        updateStatusBar();
      },
      waitForConfiguration: (cli) => configApplyQueue.waitForIdle(cli),
      buildPromptWithAutoContext: buildPromptWithAutoContextFromPanelStateBuilder,
      injectLongTermMemory: (displayPrompt, modelPrompt, contextTags) => (
        maybeInjectLongTermMemoryForPromptWithEditorContext(displayPrompt, modelPrompt, contextTags, {
          runtimeSettings: buildLongTermMemoryRuntimeSettings(),
          memoryPaths: getActiveWorkspaceMemoryPaths(),
          logError: (event, payload) => { void logError(event, payload); },
        })
      ),
      resolveCodexImagePathsForPrompt,
      getActiveConfigIdForCli,
      getSelectedCliModel,
      getSelectedLoopCliModel,
      resolvePromptRunTarget,
      preloadUserMessageForPrompt: (input, target, messageId) => preloadUserMessageForPrompt(input, target, { messageId }),
      schedulingModeForInteractiveMode,
      runLoopPrompt,
      runPrompt,
    }),
    onChanged: () => { void postPanelState(); },
  });
  scheduledTaskScheduler.start();
  context.subscriptions.push(new vscode.Disposable(() => {
    scheduledTaskScheduler?.stop();
    scheduledTaskScheduler = null;
  }));
  registerExtensionCommands(context, {
    isCliName,
    getCurrentCli: () => currentCli,
    setCurrentCli,
    runCli,
    revealPanelView,
    postPanelState,
    openLoopGroupChatPanel,
    insertPromptPaths: (paths) => viewProvider?.insertPromptPaths(paths),
  });
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("sinitek-cli-tools")) {
        if (!hasAnyTaskRunning()) {
          interactiveRunnerManager?.disposeAll();
        }
        setDebugLogging(getDebugLogging());
        currentCli = getDefaultCli();
        void refreshCliInstallStatuses();
        updateStatusBar();
        void postPanelState();
      }
    })
  );
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      ensureWorkspaceSessionStore();
      void postPanelState();
    })
  );
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      postEditorContextState();
    })
  );
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor === vscode.window.activeTextEditor) {
        postEditorContextState();
      }
    })
  );
  if (getAutoOpenPanel()) {
    void vscode.commands.executeCommand("sinitek-cli-tools.openPanel");
  }
}
export async function deactivate(): Promise<void> {
  isExtensionDeactivating = true;
  const peerShutdown = loopPeerCommunication?.dispose();
  loopPeerCommunication = undefined;
  resetVibePanel();
  void logLoopPlusRecoveryDiagnostic("loop-plus-host-lifecycle", { action: "deactivate", pid: process.pid }).catch(() => undefined);
  conversationTaskSummaries.dispose();
  void humanInteractionAttention?.dispose();
  humanInteractionAttention = undefined;
  void restoreMarketplaceUpdateCheck();
  scheduledTaskScheduler?.stop();
  scheduledTaskScheduler = null;
  stopAllRuns();
  loopPlusRuntimeAdapter?.host().dispose();
  loopPlusHostOwnership.dispose();
  await Promise.all([flushLoopReplayLogs(), peerShutdown]);
}
function stopAllRuns(): void {
  isExtensionDeactivating = true;
  promptAutoRepairController.cancelAll();
  for (const { stop } of piAutoCompactionRuns.values()) stop();
  for (const [tabId, run] of Array.from(interactiveRunsByTabId.entries())) {
    try {
      run.stop();
    } catch (error) {
      void logError("deactivate-stop-interactive-run-failed", {
        tabId,
        runId: run.runId,
        cli: run.cli,
        error: error instanceof Error ? error.message : String(error),
      });
      interactiveRunsByTabId.delete(tabId);
    }
  }
  for (const [tabId, run] of Array.from(parallelRunsByTabId.entries())) {
    try {
      stopParallelRunForTab(tabId, t("run.stoppedByUser"));
    } catch (error) {
      void logError("deactivate-stop-parallel-run-failed", {
        tabId,
        runId: run.runId,
        cli: run.cli,
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        run.process.kill();
      } catch {
        // ignore shutdown cleanup errors
      }
      parallelRunsByTabId.delete(tabId);
    }
  }
  const activeStop = primaryPromptRunController.activeInteractiveStop;
  if (activeStop) {
    try {
      activeStop();
    } catch (error) {
      void logError("deactivate-stop-active-interactive-failed", {
        cli: primaryPromptRunController.activeCliForRun,
        runId: primaryPromptRunController.activeRunId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (primaryPromptRunController.activeInteractiveStop === activeStop) {
        primaryPromptRunController.activeInteractiveStop = null;
      }
    }
  }
  if (primaryPromptRunController.activeProcess) {
    try {
      stopActiveRun();
    } catch (error) {
      void logError("deactivate-stop-active-process-failed", {
        cli: primaryPromptRunController.activeCliForRun ?? currentCli,
        runId: primaryPromptRunController.activeRunId,
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        primaryPromptRunController.activeProcess?.kill();
      } catch {
        // ignore shutdown cleanup errors
      }
      clearActiveRun();
    }
  }

  interactiveRunnerManager?.disposeAll();
}

async function maybeDisableMarketplaceUpdateCheckInDev(
  context: vscode.ExtensionContext
): Promise<void> {
  if (context.extensionMode !== vscode.ExtensionMode.Development) {
    return;
  }

  const config = vscode.workspace.getConfiguration("sinitek-cli-tools");
  const shouldDisable = config.get<boolean>("disableMarketplaceUpdateCheckInDev", true);
  if (!shouldDisable) {
    return;
  }

  const extensionsConfig = vscode.workspace.getConfiguration("extensions");
  const autoCheckUpdates = extensionsConfig.get<boolean>("autoCheckUpdates");
  const autoUpdate = extensionsConfig.get<boolean>("autoUpdate");
  const needsUpdate = autoCheckUpdates !== false || autoUpdate !== false;

  if (!needsUpdate) {
    return;
  }

  updateCheckOverride = { autoCheckUpdates, autoUpdate };
  await Promise.all([
    extensionsConfig.update("autoCheckUpdates", false, vscode.ConfigurationTarget.Global),
    extensionsConfig.update("autoUpdate", false, vscode.ConfigurationTarget.Global),
  ]);
}

async function restoreMarketplaceUpdateCheck(): Promise<void> {
  if (!updateCheckOverride) {
    return;
  }

  const { autoCheckUpdates, autoUpdate } = updateCheckOverride;
  updateCheckOverride = null;
  const extensionsConfig = vscode.workspace.getConfiguration("extensions");
  await Promise.all([
    extensionsConfig.update("autoCheckUpdates", autoCheckUpdates, vscode.ConfigurationTarget.Global),
    extensionsConfig.update("autoUpdate", autoUpdate, vscode.ConfigurationTarget.Global),
  ]);
}

function normalizeWorkspacePath(value: string): string {
  return value.replace(/\\/g, "/");
}

function createWorkspaceLoopSubtaskExecutionRoot(workspaceCwd: string, grokExecutionRootId?: string, grokExecutionCwd?: string) {
  try {
    return createLoopSubtaskExecutionRoot(workspaceCwd, grokExecutionRootId
      ? { persistentCwd: resolveGrokLoopExecutionCwd(workspaceCwd, grokExecutionRootId, DATA_DIR, grokExecutionCwd) }
      : {});
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const failure = new Error(t("run.loopSubtaskExecutionRootFailed", {
      name: isLoopSubtaskLinkFailedError(error) ? error.entryName : "workspace",
      detail,
    }));
    throw isLoopSubtaskLinkFailedError(error) ? Object.assign(failure, { cleanupResult: error.cleanupResult }) : failure;
  }
}


function getScheduledTaskStoreDeps() {
  return {
    storeFile: path.join(DATA_DIR, "scheduled-tasks.json"),
    isCliName,
    isInteractiveMode,
    isThinkingMode,
    isTimestampWithinHistoryRetention,
    logError: (event: string, payload?: unknown) => { void logError(event, payload); },
  };
}

function readScheduledTasks() {
  return readScheduledTaskStore(getScheduledTaskStoreDeps());
}

function writeScheduledTasks(store: ReturnType<typeof readScheduledTasks>): void {
  writeScheduledTaskStore(store, {
    storeFile: getScheduledTaskStoreDeps().storeFile,
    logError: (event: string, payload?: unknown) => { void logError(event, payload); },
  });
}

function buildScheduledTasksState() {
  const store = readScheduledTasks();
  return buildScheduledTaskSummaries({
    tasks: store.tasks.filter((task) => task.workspaceKey === activeWorkspaceKey),
  });
}

async function schedulePromptTask(
  message: Extract<PanelMessage, { type: "scheduleTask" }>,
): Promise<{ task?: import("./webview/types").ScheduledTaskSummary; error?: string }> {
  const prompt = typeof message.prompt === "string" ? message.prompt.trim() : "";
  if (!prompt) {
    return { error: t("scheduledTaskPromptRequired") };
  }
  const scheduledAt = typeof message.scheduledAt === "number" ? message.scheduledAt : Number(message.scheduledAt);
  if (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now()) {
    return { error: t("scheduledTaskTimeInvalid") };
  }
  const cli = typeof message.cli === "string" && isCliName(message.cli) ? message.cli : currentCli;
  const interactiveMode = isInteractiveMode(message.interactiveMode)
    ? normalizeVisibleInteractiveMode(message.interactiveMode)
    : getWorkspaceInteractiveMode(cli);
  if (interactiveMode === "department") {
    return { error: "该定时任务的模式已退役，任务未创建。" };
  }
  const store = readScheduledTasks();
  const activeTaskCount = store.tasks.filter((task) => task.status === "pending" || task.status === "running").length;
  if (activeTaskCount >= SCHEDULED_TASK_MAX_COUNT) {
    return { error: t("scheduledTaskLimitReached", { max: SCHEDULED_TASK_MAX_COUNT }) };
  }
  const taskId = `scheduled_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const attachmentResult = await saveScheduledTaskAttachments(taskId, message.files ?? []);
  if (attachmentResult.error) {
    removeScheduledTaskAttachments(taskId);
    return { error: attachmentResult.error };
  }
  try {
    const task = createScheduledTaskRecord({
      id: taskId,
      prompt,
      scheduledAt,
      cli,
      tabId: typeof message.tabId === "string" && message.tabId.trim()
        ? message.tabId.trim()
        : getActiveConversationTabId(),
      workspaceKey: activeWorkspaceKey,
      interactiveMode,
      contextOptions: message.contextOptions,
      model: message.model,
      loopMainModel: message.loopMainModel,
      loopSubtaskModel: message.loopSubtaskModel,
      loopSubtaskCli: message.loopSubtaskCli,
      loopSubtaskConfigId: message.loopSubtaskConfigId,
      loopMainThinkingMode: isThinkingMode(message.loopMainThinkingMode)
        ? normalizeThinkingModeForCli(cli, message.loopMainThinkingMode)
        : undefined,
      loopSubtaskThinkingMode: isThinkingMode(message.loopSubtaskThinkingMode)
        ? normalizeThinkingModeForCli(message.loopSubtaskCli ?? cli, message.loopSubtaskThinkingMode)
        : undefined,
      attachments: attachmentResult.attachments,
    });
    upsertScheduledTask(store, task, Date.now());
    writeScheduledTasks(store);
    scheduledTaskScheduler?.notifyChanged();
    void logInfo("scheduled-task-created", {
      id: task.id,
      cli: task.cli,
      scheduledAt: task.scheduledAt,
      workspaceKey: task.workspaceKey,
      attachmentCount: task.attachments.length,
    });
    return { task: buildScheduledTaskSummaries({ tasks: [task] })[0] };
  } catch (error) {
    removeScheduledTaskAttachments(taskId);
    void logError("scheduled-task-create-failed", { error: String(error) });
    return { error: t("scheduledTaskSaveFailed") };
  }
}

function deleteScheduledTask(id: string): boolean {
  const store = readScheduledTasks();
  const task = store.tasks.find((candidate) => candidate.id === id && candidate.workspaceKey === activeWorkspaceKey);
  if (!task || task.status === "running") {
    return false;
  }
  const removed = removeScheduledTask(store, id);
  if (!removed) {
    return false;
  }
  writeScheduledTasks(store);
  removeScheduledTaskAttachments(id);
  scheduledTaskScheduler?.notifyChanged();
  void logInfo("scheduled-task-deleted", { id, workspaceKey: activeWorkspaceKey });
  return true;
}

function getPiThinkingStoreKey(configId: string | null, model: string): string {
  return `${configId ?? "__default__"}:${model}`;
}

const piLaunchSelections = new WeakMap<object, PiLaunchSelection & { configId: string; sessionId: string | null }>();
const piSelectionChanges = new WeakMap<object, Promise<void>>();

function getPiLaunchSelection(tab: object | null, sessionId: string | null, configId: string | null) {
  const selection = tab && piLaunchSelections.get(tab);
  return selection && selection.configId === configId && selection.sessionId === sessionId ? selection : undefined;
}

function changePiSessionOptions(
  tabId: string, sessionId: string | null, configId: string | null, change: PiSessionOptionsChange,
): Promise<void> {
  const tab = getConversationTabById(tabId);
  if (!tab) return Promise.reject(new Error("Pi 会话已变化，请在当前会话重试。"));
  const pending = (piSelectionChanges.get(tab) ?? Promise.resolve())
    .then(() => handlePiSessionOptions(tabId, sessionId, configId, change));
  piSelectionChanges.set(tab, pending.catch(() => undefined));
  return pending;
}

async function handlePiSessionOptions(
  tabId: string,
  sessionId: string | null,
  configId: string | null,
  change?: PiSessionOptionsChange,
): Promise<void> {
  const tab = getConversationTabById(tabId);
  const isCurrent = () => tab?.cli === "pi" && tab.sessionId === sessionId && getConversationTabById(tabId) === tab
    && getActiveConversationTabId() === tabId && getActiveConfigIdForCli("pi") === configId;
  if (!tab || !isCurrent()) {
    if (change) throw new Error("Pi 会话已变化，请在当前会话重试。");
    return;
  }
  const binding = { tabId, sessionId, configId };
  const getRunner = () => sessionId ? interactiveRunnerManager?.getPiRunner(sessionId) : null;
  const runner = getRunner();
  if (runner && hasPiSessionOptions(runner, configId)) {
    await syncPiSessionOptions(runner, binding, () => isCurrent()
      && interactiveRunnerManager?.hasPiRunner(sessionId, runner) === true, sendPanelMessage, change,
      (model, level) => setCliModelThinkingMode("pi", getPiThinkingStoreKey(configId, model), level as ThinkingMode));
    return;
  }
  if (!configId) return;
  const profile = await configService.readPiProfileModelConfig(configId).catch((error: unknown) => {
    if (change) throw error;
    return null;
  });
  const currentRunner = getRunner();
  if (!isCurrent() || (currentRunner && hasPiSessionOptions(currentRunner, configId))) return;
  if (!profile) {
    sendPanelMessage({ type: "piSessionOptions", ...binding, source: "profile", error: "无法读取 Pi 模型，请检查档案。" });
    return;
  }
  let selection: PiLaunchSelection = getPiLaunchSelection(tab, sessionId, configId) ?? {};
  const options = resolvePiProfileOptions(profile, selection, (model) => {
    const remembered = getStoredCliModelThinkingMode("pi", getPiThinkingStoreKey(configId, model));
    return remembered && isPiThinkingPreference(remembered) ? remembered : undefined;
  });
  if (change) {
    if ("model" in change) {
      if (!options.models.some((model) => model.value === change.model)) throw new Error("所选模型不在 Pi 档案中。");
      selection = { model: change.model };
    } else {
      if (!isPiThinkingLevel(change.level) || !options.thinkingLevels.includes(change.level)) {
        throw new Error("所选思考力度不可用。");
      }
      selection = { ...selection, model: selection.model ?? options.currentModel ?? undefined, thinking: change.level };
    }
    piLaunchSelections.set(tab, { ...selection, configId, sessionId });
  }
  sendPanelMessage({ type: "piSessionOptions", ...binding, source: "profile",
    ...(change ? resolvePiProfileOptions(profile, selection) : options) });
}

async function handlePanelMessage(
  message: PanelMessage,
  dispatchPanelMessage: PanelMessageDispatcher,
  restoreConfigFocus?: () => void,
): Promise<void> {
  if (message.type.startsWith("vibeDelegation")) {
    ensureWorkspaceSessionStore();
    if (await vibeDelegationHost.handleMessage(message)) return;
  }
  const panelGeneration = vibePanelGeneration;
  const submittedTab = message.type === "sendPrompt" && message.tabId ? getConversationTabById(message.tabId) : null;
  const submittedWorkspace = activeWorkspaceKey;
  const submittedSession = submittedTab?.sessionId;
  const submittedCli = submittedTab?.cli;
  if (message.type === "sendPrompt" && message.tabId && vibeDelegationHost.isActiveChild(message.tabId)) {
    if (message.requestId) viewProvider?.postMessage({ type: "promptSubmissionSettled", requestId: message.requestId, tabId: message.tabId });
    void showErrorWithActions("Vibe 委派", "委派子任务正在运行，结束后可继续对话。");
    return;
  }
  if (message.type === "sendPrompt" && message.vibeDelegationGrant !== undefined) {
    if (!message.tabId || !message.requestId || !submittedTab) {
      if (message.requestId) viewProvider?.postMessage({
        type: "promptSubmissionSettled", requestId: message.requestId, tabId: message.tabId,
      });
      void showErrorWithActions("Vibe 委派", "委派请求缺少当前标签或用户消息标识。");
      return;
    }
    const key = JSON.stringify([activeWorkspaceKey, message.tabId, message.requestId]);
    if (vibeSubmissionIds.has(key)) return;
    vibeSubmissionIds.add(key);
    if (vibeSubmissionIds.size > 256) vibeSubmissionIds.delete(vibeSubmissionIds.values().next().value!);
  }
  await dispatchPanelMessage(message, {
    updatePendingPromptQueueState: (hasPendingPrompts) => { hasPendingPromptQueue = hasPendingPrompts; },
    ensureWorkspaceSessionStore,
    postPanelState,
    reconcileRunningConversationTabs,
    sendSessionMessagesToPanel,
    getCurrentCli: () => currentCli,
    setCurrentCliValue: (cli) => { currentCli = cli; },
    getCurrentSessionId,
    showWebviewError: (title, detail, options) => void showErrorWithActions(title, detail, options),
    inspectModelManagerState,
    getActiveConversationTabBinding,
    setCurrentCli,
    setCurrentCliFromPanelSelection,
    disposeInteractiveRunnerIfUnused,
    syncCurrentSessionWithActiveTab,
    getActiveConfigIdForCli,
    isRetiredDepartmentTab: isRetiredDepartmentContinuation,
    selectCliModel,
    recordConversationTabModelSelection,
    getPiSessionOptions: (tabId, sessionId, configId) => handlePiSessionOptions(tabId, sessionId, configId),
    setPiSessionModel: (tabId, sessionId, configId, model) => changePiSessionOptions(tabId, sessionId, configId, { model }),
    setPiThinkingLevel: (tabId, sessionId, configId, level) => changePiSessionOptions(tabId, sessionId, configId, { level }),
    selectCliLoopModel,
    selectLoopSubtaskCli,
    selectLoopFrontendCli,
    selectLoopFullstackCli,
    selectLoopSubtaskMode,
    setLoopRoleExplicitModel,
    setLoopRoleThinking,
    seedLoopFullstackRole,
    updateOpenCodeRoleModel: updateOpenCodeRoleModelForConfig,
    manageKimiCodeModelList,
    addCliModel,
    renameCliModel,
    deleteCliModel,
    moveCliModel,
    repairSupersededLocalSession,
    findConversationTabIdBySession,
    setActiveConversationTab,
    getConversationTabSelectionRevision: () => conversationTabSelectionRevision,
    setConversationTabSelectionRevision: (revision) => { conversationTabSelectionRevision = revision; },
    restoreConversationTabConfiguration,
    updateStatusBar,
    getWorkspaceSettings: () => workspaceSettings,
    getWorkspaceInteractiveMode,
    saveWorkspaceSettings,
    setWorkspaceSettings: (settings) => { workspaceSettings = settings; },
    saveWorkspaceSettingsWithResult: (settings) => trySaveWorkspaceSettingsToStore(settings, getWorkspaceSettingsStoreOptions()),
    addConversationTab,
    startNewSession,
    getConversationTabById,
    hasAnyTaskRunning,
    disposeAllInteractiveRunners: () => interactiveRunnerManager?.disposeAll(),
    maybePromptInstallOnCliGroupSwitch,
    closeConversationTabAndRefreshPanel: (tabId, options) => sessionTabsHost.closeConversationTabByUser(tabId, options),
    confirm: async (messageText, confirmLabel) => {
      const confirmed = await vscode.window.showWarningMessage(messageText, { modal: true }, confirmLabel);
      return confirmed === confirmLabel;
    },
    disposeInteractiveRunnerSession: (cli, sessionId) => interactiveRunnerManager?.disposeIfMatches(cli, sessionId),
    deleteSession,
    detachConversationTabsFromSession,
    loadSessionMessages,
    pruneChatMessages: (request) => sessionLifecycleController.pruneChatMessages(request),
    getSessionLoadError: (cli, sessionId) => sessionMessageLoadErrors.get(getSessionKey(activeWorkspaceKey, cli, sessionId)),
    postWebviewMessage: (payload) => viewProvider?.postMessage(payload),
    clearAllSessions,
    clearPromptHistory,
    setPromptHistoryFavorite,
    setPromptHistoryGlobal: (id, global) => modelSettingsHost.setPromptHistoryGlobal(id, global),
    setWorkspaceInteractiveModeForCli,
    resetConversationTabSession: async () => {
      const tabId = getActiveConversationTabId();
      if (tabId) vibeDelegationHost.stop(tabId);
      await resetConversationTabSession();
    },
    getConfigManagerPanel: () => configManagerPanel,
    restoreConfigFocus,
    applyConfigById,
    waitForConfigApply: (cli) => configApplyQueue.waitForIdle(cli),
    pausePromptForTab: async (tabId) => {
      const workspaceKey = activeWorkspaceKey;
      const tab = getConversationTabById(tabId);
      const cli = tab?.cli;
      const sessionId = tab && cli ? getConversationTabSessionIdForCli(tab, cli) : null;
      const runnerSessionId = sessionId ?? interactiveRunsByTabId.get(tabId)?.runId ?? null;
      const isCurrent = (): boolean => {
        const current = getConversationTabById(tabId);
        return !isExtensionDeactivating && workspaceKey === activeWorkspaceKey && !!tab && current === tab
          && current.cli === cli && getConversationTabSessionIdForCli(current, current.cli) === sessionId;
      };
      await loopMainSessionActivity.track(cli ? { cli, sessionId } : null, () => promptRunHandoff.pause(tabId, () => stopRunForTab(tabId, null), isCurrent, async (isStillCurrent) => {
        if (cli === "codex") await interactiveRunnerManager?.waitForCodexSessionStopped(sessionId, isStillCurrent);
        if (cli === "pi") {
          if (!isStillCurrent()) throw new Error("目标会话已变化，补充任务未发送，输入已保留。");
          const piRunner = interactiveRunnerManager?.getPiRunner(runnerSessionId);
          if (piRunner) await piRunner.waitForStop();
          else if (runnerSessionId && interactiveRunsByTabId.has(tabId)) {
            throw new Error("无法确认 Pi 原任务已完全暂停，补充任务未发送，输入已保留。");
          }
        }
      }));
    },
    appendPromptToRunningTab: (message) => appendPromptToRunningTab(message, {
      runs: interactiveRunsByTabId,
      getTab: getConversationTabById,
      buildContext: buildPromptWithAutoContextFromPanelStateBuilder,
      resolveImages: resolveCodexImagePathsForPrompt,
      beforeAppend: () => {
        if (vibeDelegationHost.isActiveChild(message.tabId)) throw new Error("委派子任务运行中，输入已保留。");
        vibeDelegationHost.stopParent(message.tabId);
      },
    }),
    readCliRules,
    writeCliRules,
    normalizeRuleTargets,
    isThinkingMode,
    normalizeThinkingModeForCli,
    setCliModelThinkingMode,
    getSelectedCliModel,
    getSelectedLoopCliModel,
    getSelectedLoopThinkingMode,
    setSelectedLoopThinkingMode,
    isInteractiveMode,
    normalizeVisibleInteractiveMode,

    loadModelStore: () => { modelStore = loadModelStore(); },
    isCliName,
    reloadStoredToolSettings: () => {
      reloadToolSettings();
      setDebugLogging(getDebugLogging());
      humanInteractionAttention?.refreshPreferences();
    },
    reloadWorkspaceSettings: () => { workspaceSettings = loadWorkspaceSettings(); },
    updateWorkspaceSettings: (update) => {
      let updated: WorkspaceSettings | undefined;
      const result = tryUpdateWorkspaceSettingsToStore((current) => {
        updated = update(current);
        return updated;
      }, getWorkspaceSettingsStoreOptions());
      if (!result.ok || !updated) return false;
      workspaceSettings = updated;
      return true;
    },
    updateStoredToolSettings,
    readStoredToolSettings: () => readToolSettings(),
    publishCliEnabled: () => {
      configManagerPanel?.postCliEnabled();
    },
    retargetDisabledLoopSubtaskSelections: (fallbackCli) => {
      retargetDisabledLoopSubtaskSelections(fallbackCli);
    },
    isMacTaskShell,
    confirmAndInitializeWorkspaceHarness,
    installCodeGraphForWorkspace,
    appendUserMessageForCli,
    runContextCompactionCommand,
    openLoopGroupChatPanel,
    getActiveConversationTabId,
    getActiveConversationTab,
    resolveLoopSubtaskConversationContext,

    buildPromptWithAutoContext: buildPromptWithAutoContextFromPanelStateBuilder,
    maybeInjectLongTermMemoryForPrompt: (displayPrompt, modelPrompt, contextTags) => (
      maybeInjectLongTermMemoryForPromptWithEditorContext(displayPrompt, modelPrompt, contextTags, {
        runtimeSettings: buildLongTermMemoryRuntimeSettings(),
        memoryPaths: getActiveWorkspaceMemoryPaths(),
        logError: (event, payload) => void logError(event, payload),
      })
    ),
    resolveCodexImagePathsForPrompt,
    getLatestLoopRoundRunRecord,
    recordPromptHistory,
    resolvePromptRunTarget,
    preloadUserMessageForPrompt: (input, target, options) => preloadUserMessageForPrompt(input, target, {
      captureTaskSummary: true,
      messageId: options?.messageId,
    }),
    runLoopPrompt,
    runPrompt,
    runVibePrompt: (input, tabId, submission) => vibeDelegationHost.runUserPrompt(input, {
      targetTabId: tabId, performanceMode: "vibe",
    }, { ...submission, isCurrent: () => panelGeneration === vibePanelGeneration && submittedWorkspace === activeWorkspaceKey
      && (!submittedTab || (getConversationTabById(tabId) === submittedTab && submittedTab.cli === submittedCli
        && submittedTab.sessionId === submittedSession)) }),
    maybeWakeLoopMainAfterSubtaskContinuation,
    resolveLoopResumeTaskFromPrompt,
    resolveAdminBlockedLoopPlusTask,
    isLoopResumePrompt,
    stopRunForTab,
    schedulePromptTask,
    deleteScheduledTask,
    resolveWorkspaceDropPaths: (uris) => Array.from(new Set(uris
      .map((uri) => vscode.Uri.parse(uri))
      .map((uri) => normalizeWorkspacePath(vscode.workspace.asRelativePath(uri, false))))),
    hasWorkspaceFolder: () => Boolean(vscode.workspace.workspaceFolders?.length),
    pickWorkspacePaths: async () => {
      const items = await buildWorkspacePathItems();
      const selections = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        matchOnDescription: true,
        ignoreFocusOut: true,
        placeHolder: t("pathPicker.placeholder"),
      });
      return selections?.map((item) => item.value);
    },
    persistCliCommand: persistCliCommand,
    updateOpenCodeVariant: updateOpenCodeVariantForCurrentSelection,
    updateOpenCodeVariantForConfig,
    resolveHumanInteractionResponse,
  });
}

async function manageKimiCodeModelList(
  change: import("./config/kimiCodeConfig").KimiCodeModelListChange,
  configId: string,
): Promise<{ applied: boolean; model: string | null; config: import("./config/kimiCodeConfig").KimiCodeConfigModels }> {
  let managed: { applied: boolean; model: string | null; config: import("./config/kimiCodeConfig").KimiCodeConfigModels } | null = null;
  const result = await configApplyQueue.request("kimi-code", {
    apply: async () => {
      managed = await modelSettingsHost.manageKimiCodeModelList(change, configId);
    },
    commit: () => undefined,
  });
  if (!managed) throw new Error("Kimi 模型配置未保存。");
  const saved = managed as { applied: boolean; model: string | null; config: import("./config/kimiCodeConfig").KimiCodeConfigModels };
  return { ...saved, applied: result === "applied" };
}

async function autoRepairUnresolvedCliCommands(): Promise<void> {
  try {
    const plans = await planUnresolvedCliCommandRepairs(
      Object.fromEntries(CLI_LIST.map((cli) => [cli, getCliCommand(cli)])),
      { onlyBareCommands: true },
    );
    let repairedCount = 0;
    for (const plan of plans) {
      if (plan.status !== "repaired" || !plan.nextCommand) {
        continue;
      }
      await persistCliCommand(plan.cli, plan.nextCommand);
      repairedCount += 1;
      void logInfo("cli-command-auto-repair", {
        cli: plan.cli,
        command: plan.nextCommand,
      });
    }
    if (repairedCount > 0) {
      void refreshCliInstallStatuses();
      void postPanelState();
    }
  } catch (error) {
    void logError("cli-command-auto-repair-failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function persistCliCommand(cli: CliName, command: string): Promise<void> {
  const config = vscode.workspace.getConfiguration(CONFIG_NAMESPACE);
  const key = `commands.${cli}`;
  await config.update(key, command, vscode.ConfigurationTarget.Global);
  const inspected = config.inspect<string>(key);
  if (inspected?.workspaceFolderValue !== undefined) {
    await config.update(key, command, vscode.ConfigurationTarget.WorkspaceFolder);
  }
  if (inspected?.workspaceValue !== undefined) {
    await config.update(key, command, vscode.ConfigurationTarget.Workspace);
  }
}

async function preparePanelState(
  refresh: ConfigPanelRefresh,
  seed?: ConfigStateObservation,
): Promise<(() => PanelState) | undefined> {
  const { cli, workspaceKey, isCurrent } = refresh;
  const selectionRevision = conversationTabSelectionRevision;
  for (let attempt = 0; attempt < 2 && isCurrent(); attempt++) {
    const queue = configService.getConfigWriteQueueState();
    const applying = CLI_LIST.filter((targetCli) => configApplyQueue.isApplying(targetCli));
    const writes = [...queue.pending, ...applying.map((targetCli) => configApplyQueue.waitForIdle(targetCli))];
    if (writes.length) {
      await Promise.allSettled(writes);
      if (!isCurrent()) return;
      seed = undefined;
    }
    const observations: ConfigStateObservation[] = [];
    if (seed) observations.push(seed);
    const states = await loadConfigStateByCli(async (targetCli) => {
      const observation = await observeConfigState(targetCli);
      observations.push(observation);
      return observation.state;
    }, seed ? { cli, state: seed.state } : undefined);
    if (!isCurrent()) return;

    const [commitModels, commitOpenCodeModels] = await Promise.all([
      modelSettingsHost.prepareConfigModels(states, workspaceKey),
      modelSettingsHost.prepareOpenCodeModels(cli, states.opencode.activeConfigId),
    ]);
    if (!isCurrent()) return;
    const revisionsMatch = await areConfigStateRevisionsCurrent(states, (targetCli) => configService.readSharedConfigSelection(targetCli));
    const latestQueue = configService.getConfigWriteQueueState();
    if (revisionsMatch && latestQueue.generation === queue.generation && latestQueue.pending.length === 0
        && !CLI_LIST.some((targetCli) => configApplyQueue.isApplying(targetCli))) {
      const piAgentDir = await configService.getPiSkillsAgentDirectory(states.pi.activeConfigId);
      const piGlobalRulesPath = await resolvePiGlobalRulesPath(piAgentDir);
      return () => {
        for (const observation of observations) observation.commit();
        commitModels();
        commitOpenCodeModels();
        return buildPanelStateFromConfigState(states[cli], states, selectionRevision, piGlobalRulesPath);
      };
    }
    seed = undefined;
  }
  return undefined;
}

function buildPanelStateFromConfigState(
  configState: PanelState["configState"],
  configStateByCli: PanelState["configStateByCli"],
  selectionRevision: number,
  piGlobalRulesPath?: string,
): PanelState {
  return buildPanelStateWithDeps({
    currentCli,
    configState,
    configStateByCli,
    workspaceSettings,
    workspaceHarnessInstalled: isWorkspaceHarnessInstalled(resolveWorkspaceCwd() ?? null),
    codeGraphInstalled: isCodeGraphWorkspaceIndexed(resolveWorkspaceCwd() ?? null),
    codeGraphInstalling: isCodeGraphInstalling(),
    processPlatform: process.platform,
    cliRulePathsGlobal: currentGlobalRulePaths(piGlobalRulesPath),
    getWorkspaceConfiguration: () => vscode.workspace.getConfiguration("sinitek-cli-tools"),
    getAutoAddEditorContextTags,
    getEffectiveLongTermMemoryEnabled,
    getGlobalAutoCompactContextAfterRun,
    getGlobalHumanInteractionEnabled,
    getGlobalNotificationSettings: () => resolveNotificationSettings(readToolSettings()),
    getGlobalLoopEnabled: () => readToolSettings().loopEnabled !== false,
    getGlobalLoopPlusEnabled: () => readToolSettings().loopPlusEnabled !== false,
    getGlobalLoopPlusCloneReviewEnabled: () => readToolSettings().loopPlusCloneReviewEnabled !== false,
    getGlobalHumanInteractionTimeoutMinutes,
    getGlobalHistoryRetentionDays: getHistoryRetentionDays,
    getGlobalChatMessageLimit: () => normalizeChatMessageLimit(readToolSettings().chatMessageLimit),
    getGlobalLoopGroupChatMessageLimit: () => normalizeChatMessageLimit(readToolSettings().loopGroupChatMessageLimit, LOOP_GROUP_CHAT_MESSAGE_LIMIT_DEFAULT),
    getGlobalHideInstructionBubbles: () => readToolSettings().hideInstructionBubbles === true,
    getGlobalLoopPlusDecisionSubtaskMax,

    getDebugLogging,
    getCliEnabledByName: () => readToolSettings().cliEnabledByName,
    getMacTaskShell,
    getEffectiveThinkingMode,
    openCodeThinking: openCodeThinkingState,
    openCodeSmallThinking: openCodeSmallThinkingState,
    openCodeModels: openCodeModelsState,
    loopSubtaskOpenCodeModels: getLoopSubtaskOpenCodeModels(),
    getWorkspaceInteractiveMode,
    isInteractiveSupported,
    getProjectRulePaths,
    buildSessionState: cli => buildSessionState(cli, viewProvider?.sessionHistoryOpen === true),
    buildConversationTabsState: () => {
      const state = buildConversationTabsState();
      return { ...state, selectionRevision, tabs: state.tabs.map(tab =>
        (vibeDelegationHost.isChild(tab.id) || getConversationTabById(tab.id)?.vibeDelegationChild === true)
        ? { ...tab, vibeDelegationChild: true as const } : tab) };
    },
    buildPromptHistoryState,
    buildHumanInteractionHistoryState: () => readHumanInteractionHistory(getHumanInteractionHistoryOptions()),
    buildScheduledTasksState,
    buildLoopPlusAcceptancePlansState: () => buildLoopPlusAcceptancePlansPanelValue(workspaceSettings),
    getLoopPlusAcceptancePlanSelection: () => buildLoopPlusAcceptancePlanSelectionPanelValue(workspaceSettings),
    buildModelState,
    buildEditorContextState,
    resolveModelConfigIdForCli,
    getSelectedCliModel,
  });
}

function buildDefaultOpenCodeThinkingState(
  messageKey: OpenCodeThinkingMessageKey = "follow-default",
  exactModel: string | null = null
): OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant"> {
  const separatorIndex = exactModel?.indexOf("/") ?? -1;
  return {
    providerId: separatorIndex > 0 ? exactModel!.slice(0, separatorIndex) : null,
    modelId: separatorIndex > 0 ? exactModel!.slice(separatorIndex + 1) : null,
    reasoning: "unknown",
    options: [],
    configuredDefaultVariant: null,
    selectedVariant: null,
    status: "unknown",
    source: "fallback",
    disabled: true,
    messageKey,
  };
}


async function postPanelState(): Promise<void> {
  await configHeartbeatCoordinator.publish();
}

function postEditorContextState(): void {
  viewProvider?.postMessage({
    type: "editorContext",
    payload: buildEditorContextState(),
  });
}

type PendingHumanInteraction = {
  request: HumanInteractionRequest;
  resolve: (submission: HumanInteractionSubmission) => void;
  reject: (error: Error) => void;
};

const pendingHumanInteractionsById = new Map<string, PendingHumanInteraction>();
const pendingHumanInteractionIdsByTabId = new Map<string, Set<string>>();
let humanInteractionAttention: ReturnType<typeof createHumanInteractionAttentionHost> | undefined;
let hasPendingPromptQueue = false;

function waitForOrchestratorClarificationWithAttention(
  ...args: Parameters<typeof waitForOrchestratorClarification>
): ReturnType<typeof waitForOrchestratorClarification> {
  const [scopeId, request] = args;
  return withHumanInteractionAttention(humanInteractionAttention, `${scopeId}:${request.interactionId}`,
    () => waitForOrchestratorClarification(...args));
}

function getHumanInteractionHistoryOptions() {
  return {
    filePath: getHumanInteractionHistoryFilePath(HUMAN_INTERACTION_HISTORY_DIR, activeWorkspaceKey),
  };
}

function recordHumanInteractionResponse(
  request: HumanInteractionRequest,
  submission: HumanInteractionSubmission,
): void {
  recordHumanInteractionHistory(request, submission, getHumanInteractionHistoryOptions());
}

function recordOrchestratorInteractionResponse(
  request: HumanInteractionRequest,
  submission: HumanInteractionSubmission,
): void {
  recordHumanInteractionHistory(request, submission, getHumanInteractionHistoryOptions(), "orchestrator");
}

function cleanupHumanInteractionHistoryRetention(): void {
  cleanupHumanInteractionHistoryAcrossWorkspaces(HUMAN_INTERACTION_HISTORY_DIR);
  cleanupHumanInteractionHistory({ filePath: LEGACY_HUMAN_INTERACTION_HISTORY_FILE });
}

function rememberPendingHumanInteraction(entry: PendingHumanInteraction): void {
  pendingHumanInteractionsById.set(entry.request.interactionId, entry);
  const ids = pendingHumanInteractionIdsByTabId.get(entry.request.tabId) ?? new Set<string>();
  ids.add(entry.request.interactionId);
  pendingHumanInteractionIdsByTabId.set(entry.request.tabId, ids);
  void humanInteractionAttention?.request(entry.request.interactionId);
}

function forgetPendingHumanInteraction(interactionId: string): PendingHumanInteraction | null {
  const entry = pendingHumanInteractionsById.get(interactionId);
  if (!entry) {
    return null;
  }
  pendingHumanInteractionsById.delete(interactionId);
  void humanInteractionAttention?.complete(interactionId);
  const ids = pendingHumanInteractionIdsByTabId.get(entry.request.tabId);
  if (ids) {
    ids.delete(interactionId);
    if (ids.size === 0) {
      pendingHumanInteractionIdsByTabId.delete(entry.request.tabId);
    }
  }
  return entry;
}

function getGlobalHumanInteractionTimeoutMinutes(): number {
  return resolveHumanInteractionTimeoutMinutes(readToolSettings().humanInteractionTimeoutMinutes);
}

function requestHumanInteraction(request: HumanInteractionRequest): Promise<HumanInteractionSubmission> {
  if (!viewProvider) {
    recordHumanInteractionResponse(request, {
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "aborted",
      values: {},
    });
    return Promise.resolve({
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "aborted",
      values: {},
    });
  }
  const existing = forgetPendingHumanInteraction(request.interactionId);
  if (existing) {
    existing.reject(createHumanInteractionRejectedError());
  }
  return new Promise((resolve, reject) => {
    const timeout = createInteractionTimeout(readHumanInteractionTimeoutMs(), () => {
      const entry = forgetPendingHumanInteraction(request.interactionId);
      if (!entry) {
        return;
      }
      viewProvider?.postMessage({
        type: "humanInteractionCancel",
        tabId: request.tabId,
      });
      entry.resolve(buildTimedOutHumanInteractionSubmission(request));
    });
    const resolveOnce = (submission: HumanInteractionSubmission): void => {
      timeout.clear();
      recordHumanInteractionResponse(request, submission);
      resolve(submission);
    };
    const rejectOnce = (error: Error): void => {
      timeout.clear();
      recordHumanInteractionResponse(request, {
        interactionId: request.interactionId,
        tabId: request.tabId,
        status: 'aborted',
        values: {},
      });
      reject(error);
    };
    rememberPendingHumanInteraction({ request, resolve: resolveOnce, reject: rejectOnce });
    void logInfo("humanInteraction-request", {
      tabId: request.tabId,
      interactionId: request.interactionId,
      fields: request.formFields.length,
      timeoutMs: readHumanInteractionTimeoutMs(),
    });
    viewProvider?.postMessage({ type: "humanInteractionRequest", request });
  });
}

function resolveHumanInteractionResponse(submission: HumanInteractionSubmission): void {
  const entry = forgetPendingHumanInteraction(submission.interactionId);
  if (!entry) {
    return;
  }
  if (submission.tabId && submission.tabId !== entry.request.tabId) {
    entry.reject(createHumanInteractionRejectedError());
    return;
  }
  entry.resolve({
    interactionId: entry.request.interactionId,
    tabId: entry.request.tabId,
    status: submission.status === "completed" ? "completed" : "aborted",
    values: submission.values && typeof submission.values === "object" && !Array.isArray(submission.values)
      ? submission.values
      : {},
  });
}

function cancelHumanInteractionForTab(tabId: string, statusText?: string): void {
  const ids = Array.from(pendingHumanInteractionIdsByTabId.get(tabId) ?? []);
  ids.forEach((interactionId) => {
    const entry = forgetPendingHumanInteraction(interactionId);
    if (!entry) {
      return;
    }
    recordHumanInteractionResponse(entry.request, {
      interactionId: entry.request.interactionId,
      tabId: entry.request.tabId,
      status: "aborted",
      values: {},
    });
    entry.reject(createHumanInteractionRejectedError());
  });
  viewProvider?.postMessage({
    type: "humanInteractionCancel",
    tabId,
    ...(statusText ? { statusText } : {}),
  });
}

const promptRunRuntimeHost = createPromptRunRuntimeHost({
  resumeWaitingClassicBatch: (taskId, subtaskId) => {
    const host = requireLoopOrchestrationHost();
    if (!loopOrchestrationOwnership.getCount(taskId)) return false;
    host.notifyClassicSubtaskSettled(taskId, subtaskId, "end");
    return true;
  },
  decisionSubtaskMax: (taskId) => getEffectiveLoopPlusDecisionSubtaskMax(taskId ? readLoopTaskRecord(taskId) : null),
  isSharedLoopMainSessionBusy: (tabId, otherTaskId) => isTabRunActive(tabId) || promptRunHandoff.isBusy(tabId)
    || loopMainQuestionQueue.isBusy(tabId) || collectRunningLoopTaskIds().has(otherTaskId) || loopPlusHostOwnership.hasForeignClaim(otherTaskId),
  isLoopMainSessionIdle: proveMissingClassicLoopMainSessionIdle,
  isStoppedLoopTaskForSession: (taskId, workspaceKey, cli, sessionId) => {
    const task = readLoopTaskRecord(taskId);
    return task?.status === "stopped" && task.workspaceKey === workspaceKey
      && task.cli === cli && task.sessionId === sessionId;
  },
  getActiveWorkspaceKey: () => activeWorkspaceKey, getConversationTabById: (tabId) => getConversationTabById(tabId), getConversationTabs: () => ensureConversationTabs().tabs, createConversationTabId: () => createConversationTabId(), persistConversationTabsToWorkspaceSettings: () => persistConversationTabsToWorkspaceSettings(), postPanelState: () => postPanelState(), loadSessionMessages: (cli, sessionId) => loadSessionMessages(cli, sessionId), persistMessagesForTab: (cli, sessionId, tabId, messages) => persistMessagesForTab(cli, sessionId, tabId, messages), getPendingSessionDraft: (tabId, cli) => getPendingSessionDraft(tabId, cli), updatePendingSessionDraft: (tabId, patch, cli) => updatePendingSessionDraft(tabId, patch, cli), sendPanelMessage: (payload) => sendPanelMessage(payload), createMessageId: () => createMessageId(), readTaskStore: () => readTaskStore(), writeTaskStore: (store) => writeTaskStore(store), appendLoopMainSubChatMainDecision: (task, decision, subtasks) => appendLoopMainSubChatMainDecision(task, decision, subtasks), buildLoopGroupChatMessageAction: (taskId, round) => buildLoopGroupChatMessageAction(taskId, round), runLoopPrompt: (input, options) => runLoopPrompt(input, options), isTabRunActive: (tabId) => isTabRunActive(tabId), refreshOpenLoopGroupChatPanelForTask: (taskId) => refreshOpenLoopGroupChatPanelForTask(taskId), resolveConversationTabLoopContext: (tab) => resolveConversationTabLoopContext(tab), resolveLoopTaskSessionId: (target) => resolveLoopTaskSessionId(target), isLoopTaskBlockedByMainAiFailureLimit: (task) => isLoopTaskBlockedByMainAiFailureLimit(task), appendLoopMainSubChatSubtaskFinished: (task, subtask, runStatus, assistantContent) => appendLoopMainSubChatSubtaskFinished(task, subtask, runStatus, assistantContent), closeConversationTabAndRefreshPanel: (tabId) => closeLoopSubtaskTabAndRefreshPanel(tabId), prepareSubtaskTabClose: prepareLoopSubtaskTabClose, handleLoopPlusSubtaskContinuation: (context, tabId) => handleLoopPlusSubtaskContinuation(context, tabId), stopLoopPlusParent: (taskId) => stopLoopPlusParent(taskId) });
const { resolvePromptRunTarget, collectRecentLoopTaskIdsForTarget, isLoopTaskCompatibleWithTarget, findResumableLoopTaskForTarget, getLoopMessagesForTarget, resolveLoopSubtaskConversationContext, isLoopSubtaskConversationTarget, getLastLoopAssistantContent, extractJsonObjectText, normalizeLoopMainDecision, normalizeLoopEstimatedRemainingRounds, normalizeLoopSubtaskDecisions, normalizeSingleLoopSubtaskDecision, normalizeLoopRoundSummaries, normalizeSingleLoopRoundSummary, normalizeLoopAcceptance, normalizeLoopAcceptanceChecks, buildLoopSubtaskId, applyLoopMainDecision, getLoopDecisionSubtasks, appendLoopMainDecisionSummary, buildLoopSubtaskDecisionMarkdown, upsertLoopSubtask, upsertLoopSubtasks, getActiveLoopSubtaskIds, markLoopSubtaskRunFinished, finalizeLoopSubtaskRun, buildLoopSubtaskCompletionSummary, appendLoopSubtaskCompletionAutoLog, markLoopTaskInterrupted, isLoopTaskExecutionInterrupted, markLoopTaskStopped, markLoopTaskStoppedByUser, markLoopTaskStoppedAfterRuntimeEnded, resolvePromptRunTargetFromConversationTab, prepareLoopOriginContinuationTarget, resolveLoopMainPromptTarget, maybeWakeLoopMainAfterSubtaskContinuation, getLoopTargetSessionId, persistLoopMessagesForTarget, hasCompleteLoopCompletionMessagesForTask, appendLoopAnswerConclusionMessage, appendLoopFinalSummaryMessage, appendSystemMessageForLoop, getLoopRoundRunStatus, getLatestLoopRoundRunRecord } = promptRunRuntimeHost;
const { updateLoopPlusDecisionResponse } = promptRunRuntimeHost;
const { removeLoopMainDecisionMessage, replaceLoopMainDecisionResponse } = promptRunRuntimeHost;
const modelSettingsHost = createModelSettingsHost({ readVibeDelegationTargetRestriction, getCurrentCli: () => currentCli, setCurrentCli: (cli) => { currentCli = cli; }, getModelStore: () => modelStore, setModelStore: (store) => { modelStore = store; }, getWorkspaceSettings: () => workspaceSettings, setWorkspaceSettings: (settings) => { workspaceSettings = settings; }, getPromptHistoryStore: () => promptHistoryStore, setPromptHistoryStore: (store) => { promptHistoryStore = store; }, getModelSelectionStoreState: () => modelSelectionStoreState, getActiveWorkspaceKey: () => activeWorkspaceKey, getConfigHeartbeatSnapshot: () => configHeartbeatCoordinator.getSnapshot(), getOpenCodeThinkingState: () => openCodeThinkingState, setOpenCodeThinkingState: (state) => { openCodeThinkingState = state; }, getOpenCodeSmallThinkingState: () => openCodeSmallThinkingState, setOpenCodeSmallThinkingState: (state) => { openCodeSmallThinkingState = state; }, getOpenCodeModelsState: () => openCodeModelsState, setOpenCodeModelsState: (state) => { openCodeModelsState = state; }, getOpenCodeThinkingContextKey: () => openCodeThinkingContextKey, setOpenCodeThinkingContextKey: (value) => { openCodeThinkingContextKey = value; }, getOpenCodeThinkingConfigId: () => openCodeThinkingConfigId, setOpenCodeThinkingConfigId: (value) => { openCodeThinkingConfigId = value; }, getOpenCodeThinkingExactModels: () => openCodeThinkingExactModels, setOpenCodeThinkingExactModels: (value) => { openCodeThinkingExactModels = value; }, getOpenCodeThinkingRequestId: () => openCodeThinkingRequestId, setOpenCodeThinkingRequestId: (value) => { openCodeThinkingRequestId = value; }, getWorkspacePreferredConfigIdForCli: (cli) => getWorkspacePreferredConfigIdForCli(cli), resolveModelConfigIdForCli: (cli, configState) => resolveModelConfigIdForCli(cli, configState), postPanelState: () => postPanelState(), resolveWorkspaceCwd: () => resolveWorkspaceCwd(), getExtensionUri: () => extensionUri, updateStatusBar: () => updateStatusBar(), getActiveConversationTab: () => getActiveConversationTab(), getActiveConversationTabId: () => getActiveConversationTabId(), getConversationTabById: (tabId) => getConversationTabById(tabId), isTabRunActive: (tabId) => isTabRunActive(tabId), preloadUserMessageForPrompt: (input, target) => preloadUserMessageForPrompt(input, target), resolvePromptRunTarget: (tabId) => resolvePromptRunTarget(tabId), runPrompt: (input, options) => runPrompt(input, options), sanitizeConversationTabRecord: (value) => sanitizeConversationTabRecord(value), logError: (event, payload) => logError(event, payload) });
const { getOpenCodeThinkingStateForRole, setOpenCodeThinkingStateForRole, persistOpenCodeVariant, updateOpenCodeVariantForCurrentSelection, updateOpenCodeVariantForConfig, resolveOpenCodeRoleModelsForConfig, getOpenCodeVariantForRun, resolvePromptRunTargetSessionId, resolveLoopTaskSessionId, isLoopTaskBlockedByMainAiFailureLimit, normalizeThinkingModeForCli, getWorkspaceThinkingMode, getCliModelThinkingKey, getStoredCliModelThinkingMode, setCliModelThinkingMode, getEffectiveThinkingMode, getWorkspaceInteractiveMode, setWorkspaceInteractiveModeForCli, getGlobalHumanInteractionEnabled, shouldRequireExplicitFinalAnswerForRun, buildLongTermMemoryRuntimeSettings, getLongTermMemoryDisabledReason, getEffectiveLongTermMemoryEnabled, getActiveWorkspaceMemoryPaths, ensureActiveWorkspaceHarnessScaffold, confirmAndInitializeWorkspaceHarness, createCodeGraphTerminal, installCodeGraphForWorkspace, isCodeGraphInstalling, buildArchitectureInitializationModelPrompt, maybePromptInitializeArchitectureWithAi, getGlobalAutoCompactContextAfterRun, getGlobalLoopPlusDecisionSubtaskMax, getModelStoreOptions, getWorkspaceSettingsStoreOptions, getPromptHistoryStoreOptions, errorToMessage, ensureCliModelStore, readModelStore, writeModelStore, loadModelStore, getActiveConfigIdForCli, getSelectedCliModel, getSelectedLoopCliModel, getSelectedLoopThinkingMode, getSelectedLoopSubtaskCli, getSelectedLoopFrontendCli, selectLoopSubtaskCli, selectLoopFrontendCli, selectLoopFullstackCli, getSelectedLoopFullstackCli, selectLoopSubtaskMode, getSelectedLoopSubtaskMode, setLoopRoleExplicitModel, setLoopRoleThinking, seedLoopFullstackRole, getLoopRoleExplicitModel, getLoopSubtaskOpenCodeModels, getManagedModelOptionsForCli, getModelOptionsForCli, selectCliModel: selectCliModelFromStore, selectCliLoopModel: selectCliLoopModelFromStore, setSelectedLoopThinkingMode, updateOpenCodeRoleModelForConfig: updateOpenCodeRoleModelForConfigFromStore, addCliModel, renameCliModel, deleteCliModel, moveCliModel, getEffectiveCliArgs, buildModelState, loadWorkspaceSettings, saveWorkspaceSettings, loadPromptHistoryStore, ensurePromptHistoryStore, buildPromptHistoryState, recordPromptHistory, setPromptHistoryFavorite, clearPromptHistory, setPromptHistoryGlobal, getPromptHistoryFilePath, readPromptHistoryFile, writePromptHistoryFile, deletePromptHistoryFile, cleanupPromptHistoryRetentionAcrossWorkspaces, collectWorkspaceKeysForPromptHistoryCleanup } = modelSettingsHost;
const getEffectiveLoopPlusDecisionSubtaskMax = modelSettingsHost.getEffectiveLoopPlusDecisionSubtaskMax;

function selectCliModel(cli: CliName, model: string | null, configId: string | null = getActiveConfigIdForCli(cli)): void {
  selectCliModelFromStore(cli, model, configId);
}

function selectCliLoopModel(
  cli: CliName,
  role: "main" | "subtask",
  model: string | null,
  configId: string | null = getActiveConfigIdForCli(cli),
): void {
  selectCliLoopModelFromStore(cli, role, model, configId);
}

async function updateOpenCodeRoleModelForConfig(
  role: OpenCodeModelRoleInput,
  model: string | null,
  configId: string | null,
): Promise<string | null> {
  return updateOpenCodeRoleModelForConfigFromStore(role, model, configId);
}
const sessionTabsHost = createExtensionSessionTabsHost({
  readOrdinaryConversationTabTaskRecord: readKnownOrdinaryLoopTaskRecord,
  onReviewerTabFinished: (tabId, status) => sendRunStatusForTab(tabId, status),
  onSubtaskTabCreated: (tabId) => {
    const tab = getConversationTabById(tabId);
    if (tab?.loopTaskId && tab.loopSubtaskId) {
      loopSubtaskTabStartupTracker.markStarting(tabId, { taskId: tab.loopTaskId, subtaskId: tab.loopSubtaskId });
    }
    sendRunStatusForTab(tabId, "start");
  },
  resolveConversationTabLoopContext: (tab) => resolveConversationTabLoopContext(tab),
  logEssential: (event, payload) => { void logEssential(event, payload).catch(() => undefined); },

  postConversationTabClosed: (tabId, activeTabId) => {
    vibeDelegationHost.close(tabId);
    sendPanelMessage({ type: "conversationTabClosed", tabId, activeTabId });
  },
  getWorkspaceInteractiveMode,
  getSessionTabsController: () => sessionTabsController, getSessionLifecycleController: () => sessionLifecycleController, getSessionStore: () => sessionStore, setSessionStore: (store) => { sessionStore = store; }, getCurrentCli: () => currentCli, setCurrentCli: (cli) => { currentCli = cli; }, getActiveWorkspaceKey: () => activeWorkspaceKey, getWorkspaceSettings: () => workspaceSettings, saveWorkspaceSettings: (settings) => saveWorkspaceSettings(settings), getLoopGroupChatTasks: () => loopGroupChatChatPanelCoordinator.listGroupChatTasks(), getPrimaryRunTabId: () => getPrimaryRunTabId(), getActiveTaskRun: () => primaryPromptRunController.activeTaskRun, getLiveMessagesForTab: (tabId) => getLiveMessagesForTab(tabId), getPendingSessionDraft: (tabId, cli) => getPendingSessionDraft(tabId, cli), getActiveTabIdForRun: () => primaryPromptRunController.activeTabIdForRun, getActiveSessionId: () => primaryPromptRunController.activeSessionId, persistSessionStore: persistSessionStoreToStorage, getSessionStoreKey: (workspaceKey) => getSessionStoreKey(workspaceKey), loadSessionMessages: (cli, sessionId) => loadSessionMessages(cli, sessionId), saveSessionMessages: (cli, sessionId, messages) => saveSessionMessages(cli, sessionId, messages), buildSessionLabelFromPrompt: (prompt) => buildSessionLabelFromPrompt(prompt), shouldUseFallbackSessionLabel: (label) => shouldUseFallbackSessionLabel(label), isTabRunActive: (tabId) => isTabRunActive(tabId), isLoopMainTabCloseLocked: (tabId) => isLoopMainTabCloseLocked(tabId), postPanelState: () => postPanelState(), updateStatusBar: () => updateStatusBar(), maybePromptInstallOnCliGroupSwitch: (cli) => maybePromptInstallOnCliGroupSwitch(cli), sendSessionMessagesToPanel: (cli, sessionId, tabId) => sendSessionMessagesToPanel(cli, sessionId, tabId), restoreConversationTabConfiguration: (tabId) => restoreConversationTabConfiguration(tabId), getInteractiveSessionBindingsForTab: (tab) => getInteractiveSessionBindingsForTab(tab), disposeInteractiveRunnerIfUnused: (binding) => disposeInteractiveRunnerIfUnused(binding as InteractiveSessionBinding), setWorkspaceInteractiveModeForCli: (cli, mode) => setWorkspaceInteractiveModeForCli(cli, mode), resolveAutoInteractiveModeForConversationTab, extractSessionId: (cli, buffer) => extractSessionId(cli, buffer) ?? null, isLocalSessionId: (sessionId) => isLocalSessionId(sessionId), migrateLocalSessionToTargetSession: (cli, from, to, options) => migrateLocalSessionToTargetSession(cli, from, to, options), adoptSessionId: (cli, sessionId, tabId) => adoptSessionId(cli, sessionId, tabId), getActiveTaskRunMutable: () => primaryPromptRunController.activeTaskRun, logInfo: (event, payload) => { void logInfo(event, payload); }, activeData: { WORKSPACE_KEY_FALLBACK, LEGACY_SESSION_FILE, SESSION_DIR, SESSION_BUFFER_LIMIT } });
const { loadSessionStore, cleanupSessionRetentionAcrossWorkspaces, buildSessionState, resolveSessionFirstPrompt, ensureLatestSessionForCli, getLatestSessionId, getCurrentSessionId, buildOpenConversationTabSessionMap, buildConversationTabsState, initializeConversationTabsFromWorkspaceSettings, sanitizeConversationTabRecord, ensureConversationTabs, persistConversationTabsToWorkspaceSettings, getConversationTabById, getActiveConversationTabId, getActiveConversationTab, getActiveConversationSessionId, findConversationTabIdBySession, updateActiveConversationTabSession, setActiveConversationTab, switchVisibleConversationTabForLoop, createLoopSubtaskRunTarget, addConversationTab, closeConversationTabAndRefreshPanel, detachConversationTabsFromSession, syncCurrentSessionWithActiveTab, setCurrentSession, startNewSession, markConversationTabExecutionLocked, resetConversationTabSession, captureSessionFromBuffer, adoptDetectedSessionId, adoptFreshOpenCodeLoopRecoverySession, touchSession, updateSessionBuffer, createConversationTabId, getPendingSessionDraft, updatePendingSessionDraft, clearPendingSessionDraft, ensureLocalSession, preparePendingLabel, assignPendingLabel, persistActiveMessages } = sessionTabsHost;

let vibePanelGeneration = 0;
const vibeSubmissionIds = new Set<string>();

function resetVibePanel(): void {
  vibePanelGeneration++;
  vibeSubmissionIds.clear();
  vibeDelegationHost.revokeAll();
}

function resolveVibeWorkspaceRoot(workspaceKey: string): string | undefined {
  const cwd = resolveWorkspaceCwd();
  if (!cwd || workspaceKey !== activeWorkspaceKey || buildWorkspaceKey(cwd) !== workspaceKey
    || !vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === "file" && folder.uri.fsPath === cwd)) return;
  try {
    return fs.realpathSync.native(cwd);
  } catch {
    return undefined;
  }
}

function getVibeParentBoundary(turn: VibeTurn): VibeWriteBoundary | undefined {
  return vibeDelegationHost.getParentBoundary(turn);
}

async function resolveZcodeVibeDelegationLaunch(
  input: Parameters<NonNullable<InteractiveLaunchDeps["resolveZcodeDelegationLaunch"]>>[0],
): Promise<import("./extensionHost/zcodeDelegationTrustLaunch").ZcodeDelegationLaunchInput> {
  if (input.permission !== "read" || input.boundary.kind !== "read-only"
    || input.workspaceKey !== activeWorkspaceKey || !input.profileRevision || !input.isCurrent?.()
    || input.signal?.aborted || !input.recheckGrant) {
    throw Object.assign(new Error("ZCode 委派未能绑定本轮只读授权和激活档案。"), { code: "PERMISSION_UNAVAILABLE" });
  }
  const cwd = resolveVibeWorkspaceRoot(input.workspaceKey);
  const command = resolveCliCommand(getZcodeCommand())?.command;
  if (!cwd || !command || !process.env.PATH) {
    throw Object.assign(new Error("ZCode 委派的工作区或启动命令无法核验。"), { code: "PERMISSION_UNAVAILABLE" });
  }
  const selection = await configService.readSharedConfigSelection("zcode").catch(() => undefined);
  if (!selection?.ready || selection.configId !== input.configId || selection.revision !== input.profileRevision
    || !input.isCurrent?.() || input.signal?.aborted) {
    throw Object.assign(new Error("ZCode 激活档案已变化，委派未发送。"), { code: "STALE_OPTIONS" });
  }
  const isCurrent = () => Boolean(input.isCurrent?.() && !input.signal?.aborted
    && resolveVibeWorkspaceRoot(input.workspaceKey) === cwd
    && resolveCliCommand(getZcodeCommand())?.command === command);
  return {
    boundary: input.boundary,
    workspaceKey: input.workspaceKey,
    cwd,
    configId: input.configId,
    profileRevision: input.profileRevision,
    scratchRoot: os.tmpdir(),
    command,
    executableSearchPath: process.env.PATH,
    signal: input.signal!,
    isCurrent,
    readSelection: () => configService.readSharedConfigSelection("zcode"),
    readProfile: configId => configService.getConfigById("zcode", configId),
    recheckGrant: async () => { await input.recheckGrant?.(); },
  };
}

function resolveVibeWriteScope(turn: VibeTurn, roots: string[]): string[] | undefined {
  return resolveVibeDelegationWriteScope({
    isTrusted: () => vscode.workspace.isTrusted,
    resolveWorkspaceRoot: resolveVibeWorkspaceRoot,
    getParentBoundary: getVibeParentBoundary,
  }, turn, roots);
}

function resolveVibeAutomaticWriteScope(
  turn: VibeTurn,
  parentBoundary?: VibeWriteBoundary,
): string[] | undefined {
  return resolveAutomaticVibeWriteScope({
    isTrusted: () => vscode.workspace.isTrusted,
    resolveWorkspaceRoot: resolveVibeWorkspaceRoot,
  }, turn, parentBoundary);
}

function getVibeTargetBoundary(target: VibePermissionTarget & Partial<Pick<VibeTargetPermissionContext, "ceiling">>): VibeChildBoundary | undefined {
  if (!supportsInteractiveLaunch(target.cli)) return undefined;
  if (target.cli === "grok") {
    if (target.permission !== "read" || !resolveVibeWorkspaceRoot(target.workspaceKey)
      || !resolveCliCommand(getGrokCommand())?.command) return undefined;
    return { kind: "read-only" };
  }
  if (target.cli === "dsh") return resolveDshVibeDelegationBoundary(target, getDshCommand());
  if (target.cli === "pi") {
    if (target.permission !== "read" || !resolveVibeWorkspaceRoot(target.workspaceKey)
      || !resolvePiVibeDelegationEntrypoint(resolveCliCommand(getCliCommand("pi"))?.command)) return undefined;
    return { kind: "read-only" };
  }
  if (target.cli === "zcode") {
    if (target.permission !== "read" || !resolveVibeWorkspaceRoot(target.workspaceKey)
      || !resolveCliCommand(getZcodeCommand())?.command) return undefined;
    return { kind: "read-only" };
  }
  if (target.permission === "read" && (target.cli === "codex" || target.cli === "claude")) return { kind: "read-only" };
  if (target.cli === "claude" && target.permission === "write") {
    const workspaceRoot = resolveVibeWorkspaceRoot(target.workspaceKey);
    const roots = target.ceiling?.kind === "workspace-write" ? target.ceiling.writableRoots : undefined;
    if (!vscode.workspace.isTrusted || !workspaceRoot || !target.taskWriteRoots?.length || !roots?.length
      || roots.some(root => root === workspaceRoot || !isPathWithinWorkspace(root, workspaceRoot))) return undefined;
    return { kind: "workspace-write", writableRoots: [...roots] };
  }
  return undefined;
}

function readVibeDelegationTargetRestriction(target: VibeDelegationTargetIdentity): VibeDelegationTargetRestriction | undefined {
  const { cli, configuredCommand, resolvedCommand, workspaceKey } = target;
  if (configuredCommand !== getCliCommand(cli) || !resolveVibeWorkspaceRoot(workspaceKey)) return undefined;
  const launchCommand = cli === "dsh" ? getDshCommand() : cli === "grok" ? getGrokCommand() : configuredCommand;
  if (resolveCliCommand(launchCommand)?.command !== resolvedCommand) return undefined;

  let reason: string;
  if (cli === "opencode") {
    reason = "OpenCode 当前没有从普通 Vibe runPrompt 准入到受限会话的已装配路径。";
  } else if (cli === "claude" && !resolveClaudeInteractiveEntrypoint(resolvedCommand)) {
    reason = "当前 Claude 命令没有可用的委派启动入口。";
  } else if (getVibeTargetBoundary({ ...target, permission: "read" })
    || getVibeTargetBoundary({ ...target, permission: "write" })) {
    return undefined;
  } else if (cli === "dsh") {
    reason = DSH_VIBE_DELEGATION_PERMISSION_REASON;
  } else if (cli === "pi") {
    reason = PI_VIBE_DELEGATION_UNAVAILABLE_REASON;
  } else if (isVibeDelegationNativeCli(cli)) {
    reason = getVibeDelegationNativePermissionReason(cli);
  } else {
    reason = "当前宿主没有为目标 CLI 接入可强制执行工作区读写限制的委派路径。";
  }
  return { target, scope: "all-grants", reason };
}

const vibeChildExecutor = createVibeDelegationChildExecutor({
  createTabId: createConversationTabId,
  getWorkspaceKey: () => activeWorkspaceKey,
  getWorkspaceBoundary: key => {
    const root = resolveVibeWorkspaceRoot(key);
    if (!root) return undefined;
    return vscode.workspace.isTrusted ? { kind: "workspace-write", writableRoots: [root] } : { kind: "read-only" };
  },
  getParentBoundary: getVibeParentBoundary,
  getTargetBoundary: getVibeTargetBoundary,
  openTab: ({ tabId, cli, workspaceKey }) => {
    if (workspaceKey !== activeWorkspaceKey) throw new Error("委派标签或工作区已变化。");
    const existing = getConversationTabById(tabId);
    if (existing) {
      if (existing.cli === cli && existing.vibeDelegationChild === true) return existing;
      throw new Error("委派标签或工作区已变化。");
    }
    const tab: ConversationTabRecord = {
      id: tabId, cli, sessionId: null, sessionIdByCli: {}, createdAt: Date.now(), vibeDelegationChild: true,
    };
    ensureConversationTabs().tabs.push(tab);
    persistConversationTabsToWorkspaceSettings();
    void postPanelState();
    return tab;
  },
  getTab: getConversationTabById,
  resetTabSession: (tab, expectedSessionId) => {
    if (getConversationTabById(tab.id) !== tab || isTabRunActive(tab.id)
      || getConversationTabSessionIdForCli(tab, tab.cli) !== expectedSessionId || tab.sessionId !== expectedSessionId) {
      throw new Error("子会话标签或会话绑定已变化，无法继续原子任务。");
    }
    if (expectedSessionId && ensureConversationTabs().tabs.some(other => other !== tab
      && getConversationTabSessionIdForCli(other, tab.cli) === expectedSessionId)) {
      throw new Error("原生会话已被其它标签接管，无法继续原子任务。");
    }
    if (expectedSessionId) {
      interactiveRunnerManager?.disposeIfMatches(tab.cli, expectedSessionId);
      detachConversationTabsFromSession(tab.cli, expectedSessionId);
    }
    clearPendingSessionDraft(tab.id, tab.cli);
    delete tab.taskSummary;
    delete tab.taskSummaryAttempted;
    persistConversationTabsToWorkspaceSettings();
    void postPanelState();
  },
  runPrompt,
  stopTab: tab => { if (getConversationTabById(tab.id) === tab) stopLoopPlusInvocationRunner(tab.id); },
  releaseTab: async (tab, { keepTab, stopped }) => {
    const ownsTab = () => getConversationTabById(tab.id) === tab;
    if (!ownsTab()) return;
    if (stopped && tab.cli === "codex") await interactiveRunnerManager?.waitForCodexSessionStopped(tab.sessionId, ownsTab);
    if (!ownsTab()) return;
    const sessionId = tab.sessionId;
    if (sessionId && !ensureConversationTabs().tabs.some(other =>
      other !== tab && getConversationTabSessionIdForCli(other, tab.cli) === sessionId)) {
      interactiveRunnerManager?.disposeIfMatches(tab.cli, sessionId);
      if (tab.cli === "pi") await interactiveRunnerManager?.waitForPendingDisposal("pi", sessionId);
    }
    if (!keepTab && ownsTab()) await closeConversationTabAndRefreshPanel(tab.id);
  },
});

const vibeDelegationHost = createVibeDelegationHost({
  ...vibeChildExecutor,
  checkPermission: (cli, turn, grant, run) => {
    const failure = vibeChildExecutor.checkPermission(cli, turn, grant, run);
    if (failure?.code !== "PERMISSION_UNAVAILABLE") return failure;
    if (!resolveVibeWorkspaceRoot(run.workspaceKey)) return failure;
    if (cli === "dsh") return { ...failure, message: DSH_VIBE_DELEGATION_PERMISSION_REASON };
    if (cli === "pi") return { ...failure, message: grant.permission === "write"
      ? "Pi 委派仅支持经核验的只读工作区工具，无法授予写入权限。"
      : PI_VIBE_DELEGATION_UNAVAILABLE_REASON };
    if (isVibeDelegationNativeCli(cli)) return { ...failure, message: getVibeDelegationNativePermissionReason(cli) };
    return failure;
  },
  getWorkspaceKey: () => activeWorkspaceKey,
  resolveWriteScope: resolveVibeWriteScope,
  resolveAutomaticWriteScope: resolveVibeAutomaticWriteScope,
  readRecoverySnapshots: (cli, sessionId, workspaceKey) => {
    if (workspaceKey !== activeWorkspaceKey || isLocalSessionId(sessionId)
      || !sessionStore[cli]?.sessions.some(record => record.id === sessionId)) return [];
    return loadSessionMessages(cli, sessionId)
      .filter(message => message.role === "user" && message.vibeDelegationRecovery?.version === 1)
      .map(message => message.vibeDelegationRecovery!)
      .filter(snapshot => snapshot.workspaceKey === workspaceKey && snapshot.parentCli === cli
        && snapshot.parentSessionId === sessionId && snapshot.userMessageId.length > 0);
  },
  persistRecoverySnapshot: snapshot => {
    if (snapshot.workspaceKey !== activeWorkspaceKey || isLocalSessionId(snapshot.parentSessionId)
      || !sessionStore[snapshot.parentCli]?.sessions.some(record => record.id === snapshot.parentSessionId)) return;
    const messages = loadSessionMessages(snapshot.parentCli, snapshot.parentSessionId);
    const index = messages.findIndex(message => message.id === snapshot.userMessageId && message.role === "user");
    if (index < 0) return;
    messages[index] = { ...messages[index], vibeDelegationRecovery: snapshot };
    saveSessionMessages(snapshot.parentCli, snapshot.parentSessionId, messages);
  },
  verifyRecoveredTaskSession: (snapshot, task) => {
    if (snapshot.workspaceKey !== activeWorkspaceKey || !task.sessionId || isLocalSessionId(task.sessionId)
      || !sessionStore[task.cli]?.sessions.some(record => record.id === task.sessionId)) return false;
    const tabs = ensureConversationTabs().tabs;
    const childTab = task.childTabId ? tabs.find(tab => tab.id === task.childTabId) : undefined;
    if (childTab && (childTab.cli !== task.cli || getConversationTabSessionIdForCli(childTab, task.cli) !== task.sessionId)) return false;
    if (tabs.some(tab => tab.id !== task.childTabId && tab.cli === task.cli
      && getConversationTabSessionIdForCli(tab, task.cli) === task.sessionId)) return false;
    return loadSessionMessages(task.cli, task.sessionId).some(message => message.role === "user" && message.content === task.prompt);
  },
  getTarget: tabId => {
    const tab = getConversationTabById(tabId);
    if (!tab || tab.loopReview || resolveConversationTabLoopContext(tab).taskRole === "subtask") return;
    const sessionId = getConversationTabSessionIdForCli(tab, tab.cli);
    return {
      cli: tab.cli, sessionId, identity: tab, configId: getActiveConfigIdForCli(tab.cli),
      localSession: Boolean(sessionId && isLocalSessionId(sessionId)),
    };
  },
  readConfigRevision: async (cli, configId) => {
    try {
      const selection = await configService.readSharedConfigSelection(cli);
      return selection?.ready && selection.configId === configId ? selection.revision : undefined;
    } catch {
      return undefined;
    }
  },
  listClis: async () => (await modelSettingsHost.createVibeDelegationCapabilityService()).listClis(),
  getOptions: async input => (await modelSettingsHost.createVibeDelegationCapabilityService()).getOptions(input),
  validate: async request => {
    const result = await (await modelSettingsHost.createVibeDelegationCapabilityService()).validateRun(request);
    if (!result.ok) return { ok: false, error: { code: result.code, message: result.reason, options: result.options } };
    if (result.thinkingMode !== null && !isThinkingMode(result.thinkingMode)) {
      return { ok: false, error: { code: "INVALID_OPTION", message: "目标的有效思考力度不在 Vibe 支持的选项中。", options: result.options } };
    }
    return { ok: true, value: toVibeResolvedRun(result, result.thinkingMode) };
  },
  runPrompt,
  openTab: async tabId => {
    const target = setActiveConversationTab(tabId);
    if (!target) return;
    currentCli = target.cli;
    updateStatusBar();
    sendSessionMessagesToPanel(target.cli, target.sessionId, tabId);
    await postPanelState();
  },
  send: sendPanelMessage,
  trace: (phase, fields) => { void logEssential(`vibe-delegation-parent-${phase}`, fields).catch(() => undefined); },
  stopParentRun: tabId => { stopLoopPlusInvocationRunner(tabId); },
  finishHeldRun: (tabId, status) => {
    if (!isTabRunActive(tabId)) sendRunStatusForTab(tabId, status);
  },
});

loopOrchestrationHost = createLoopOrchestrationHost({
  loadedExtensionInstallPath: () => extensionContext.extensionPath,
  sendRunStatusForTab,
  isTabRunActive,
  isSubtaskInvocationActive: isLoopSubtaskTabRunActive,
  isSubtaskRunActive: hasActiveLoopSubtask,
  getRunningSubtaskTabs,
  getActiveConversationTabId,
  hasActiveSubtasks: hasActiveLoopSubtasks,
  cancelSubtaskInvocation: (tabId) => {
    const repairing = promptAutoRepairController.isRepairing(tabId);
    if (repairing) promptAutoRepairController.cancel(tabId);
    return cancelLoopPlusInvocation(tabId) || repairing;
  },
  closeControlledSubtaskTab: closeLoopSubtaskTabs,
  decisionSubtaskMax: (taskId) => getEffectiveLoopPlusDecisionSubtaskMax(taskId ? readLoopTaskRecord(taskId) : null),
  getActiveConfigIdForCli,
  getSelectedCliModel,
  getSelectedLoopCliModel,
  readClassicGrokConfig: () => {
    try { return fs.readFileSync(resolveGrokConfigPath(), "utf8"); }
    catch { return undefined; }
  },
  appendLoopRound,
  appendLoopMainSubChatMainDecision,
  appendMessageToStore,
  appendSystemMessageForLoop,
  applyLoopMainDecision,
  bindLoopTaskToSession,
  buildLoopCompletedConclusionAndSummaryMarkdown,
  buildLoopMainSubSubtaskTurnBody,
  buildLoopRoundSummary,
  buildLoopSubtaskBatchCompletedText,
  buildLoopSubtaskBatchStartedText,
  buildLoopSubtaskCommunicationFile,
  buildLoopSubtaskExecutionGroupStartedText,
  buildLoopSubtaskExecutionPlan,
  buildLoopSubtaskRetryText,
  buildLoopSubtaskStartedText,
  buildLoopSupplementalRequirementsLines,
  buildSubagentProgressLabels,
  closeConversationTabAndRefreshPanel,
  createLoopSubtaskProgressMonitor,
  createLoopSubtaskRunTarget,
  createMessageId,
  createSubagentProgressController,
  ensureLoopMainSubChatTranscript,
  errorToMessage,
  finalizeLoopSubtaskRun,
  formatLoopEstimatedRemainingRounds,
  formatLoopGroupChatMemberName,
  getActiveLoopSubtaskIds,
  getLastLoopAssistantContent,
  getLoopCommunicationPaths,
  getLoopMainSubChatMainTitle,
  getLoopMessagesForTarget,
  getLoopRoundRunStatus,
  getLatestLoopRoundRunRecord,
  listPersistedTasks: () => {
    // Rebuild candidates from disk as well as open tabs. The main controller and
    // its waiting batch are in-memory, so a host reload can leave a running
    // task with no open binding even though its durable task record is valid.
    const candidates = new Map<string, LoopTaskRecord>();
    const consider = (task: LoopTaskRecord | null): void => {
      const blockedRecovery = task !== null && isClassicLoopBlockedReviewDue(task);
      if (!task || task.schedulingMode === "event_driven" || task.workspaceKey !== activeWorkspaceKey
        || (task.status !== "running" && !blockedRecovery) || task.userStopSource || task.runtimeInterrupted
        || (task.routeCapabilityHold && !getActiveLoopSubtaskIds(task).length)
        || task.pendingClarification || loopPlusHostOwnership.hasForeignClaim(task.id)
        || !resolveOrphanNoticeMainTarget(task, {
          allowNeedsReview: blockedRecovery, createIfMissing: true,
        })) return;
      const alreadyOwned = loopPlusHostOwnership.owns(task.id);
      if (loopPlusHostOwnership.acquire(task.id)) {
        if (!alreadyOwned) classicWatchdogClaims.add(task.id);
        candidates.set(task.id, task);
      }
    };
    for (const tab of ensureConversationTabs().tabs) {
      if (tab.loopSubtaskId || tab.loopReview) continue;
      const context = resolveConversationTabRunContext(tab);
      if (context.taskRole !== "main" || !context.loopTaskId) continue;
      consider(readLoopTaskRecord(context.loopTaskId));
    }
    for (const filePath of listLoopTaskStoreFiles()) {
      let tasks: readonly LoopTaskRecord[];
      try { tasks = readLoopTaskStore(filePath).tasks; } catch { continue; }
      tasks.forEach(task => consider(task.taskStoreFile === filePath ? task : { ...task, taskStoreFile: filePath }));
    }
    for (const id of classicWatchdogClaims) {
      if (!candidates.has(id) && !classicRecoveryStarts.has(id)
        && loopOrchestrationOwnership.getCount(id) === 0 && !hasActiveLoopSubtasks(id)) {
        loopPlusHostOwnership.release(id);
        classicWatchdogClaims.delete(id);
      }
    }
    return [...candidates.values()];
  },
  canInspectPersistedTask: task => Boolean(resolveOrphanNoticeMainTarget(task, {
    allowNeedsReview: isClassicLoopBlockedReviewDue(task),
  }) && loopPlusHostOwnership.owns(task.id)),
  recoverClassicNeedsReviewTask: task => {
    if (classicBlockedWatchdogStarts.has(task.id) || !isClassicLoopBlockedReviewDue(task)
      || task.workspaceKey !== activeWorkspaceKey) return;
    const target = resolveOrphanNoticeMainTarget(task, { allowNeedsReview: true });
    if (!target || isTabRunActive(target.tabId) || loopOrchestrationOwnership.getCount(task.id) > 0) return;
    classicBlockedWatchdogStarts.add(task.id);
    const profile = task.originProfile;
    const input = applyLoopModelRoutingToPrompt({
      displayPrompt: "十分钟巡检恢复经典 Loop。请核查上次阻塞条件的实际入口并继续推进。",
      modelPrompt: task.rootPrompt,
      contextTags: [],
      loopMainThinkingMode: profile?.mainThinkingMode,
      loopSubtaskThinkingMode: profile?.subtaskThinkingMode,
    }, task.modelRouting, task.originProfile);
    void runLoopPrompt(input, {
      targetTabId: target.tabId,
      resumeTaskId: task.id,
      resumeRequested: true,
      preserveLoopOrigin: true,
      blockedReviewVersion: { taskStoreFile: task.taskStoreFile, updatedAt: task.updatedAt },
    }).finally(() => { classicBlockedWatchdogStarts.delete(task.id); });
  },
  deliverOrphanNotice: (task, notice) => deliverLoopOrphanNotice(task, notice),
  resolveClassicMainTarget: (task) => resolveLoopMainPromptTarget(task, { createIfMissing: true }),
  onClassicTaskWake: wakeClassicTaskFromPersistence,
  resolveSubtaskTabId: (task, subtaskId, attemptId) => findRunningLoopSubtaskConversationTabId(
    { taskId: task.id, subtaskId, attemptId },
    { getTabs: () => ensureConversationTabs().tabs,
      resolveContext: tab => resolveLoopSubtaskConversationContext(tab.cli, tab.id), isTabRunActive: isLoopSubtaskTabRunActive },
  ),
  resolveRunningSubtaskTabId: (task, subtaskId, attemptId) => findRunningLoopSubtaskConversationTabId(
    { taskId: task.id, subtaskId, attemptId },
    { getTabs: () => ensureConversationTabs().tabs,
      resolveContext: tab => resolveLoopSubtaskConversationContext(tab.cli, tab.id), isTabRunActive: isLoopSubtaskTabRunActive },
  ),
  cancelClassicMainInvocation: (tabId) => cancelClassicMainInvocation(tabId),
  getLoopSubtaskDisplayTitle,
  isLoopTaskExecutionInterrupted,
  logError,
  mapLoopRunStatusToSubagentStatus,
  markLoopSubtaskRunFinished,
  markLoopTaskInterrupted,
  normalizeLoopContinuePromptForPrompt,
  removeLoopMainDecisionMessage,
  replaceLoopMainDecisionResponse,
  persistLoopMessagesForTarget,
  prepareLoopSubtaskCommunicationFile,
  readLoopTaskRecord,
  refreshOpenLoopGroupChatPanelForTask,
  resolveLoopAnswerConclusion,
  resolveLoopTaskSessionId,
  resolvePromptRunModelForRole,
  resolvePromptRunTargetSessionId,
  resolvePromptRunThinkingModeForRole,
  runPrompt: runClassicLoopPromptWithOrphanWake,
  sendPanelMessage,
  switchVisibleConversationTabForLoop,
  t,
  updateLoopTaskRecord,
});

const { runPromptParallel, stopParallelRunForTab } = createPromptParallelRuntimeHost({
  AI_TASK_RAW_OUTPUT_MAX_BYTES,
  HIDDEN_RETRY_MAX_RETRIES,
  OPENCODE_SUBAGENT_POLL_INTERVAL_MS,
  adoptDetectedSessionId,
  adoptFreshOpenCodeLoopRecoverySession,
  appendBoundedUtf8Text,
  appendHiddenRetryErrorTraceMessage,
  appendMessageToStore,
  appendOpenCodeFinalTextToTabStream,
  appendTaskRun,
  onSubtaskRunStarted: refreshOpenLoopGroupChatPanelForTask,
  observeSubtaskProcess: observeLoopSubtaskProcess,
  applyThinkingWorkspaceFiles,
  buildHiddenRetryFailureMessage,
  buildHiddenRetryLimitMessage,
  buildHiddenRetryPrompt,
  buildHiddenRetryQueuedMessage,
  buildHiddenRetryStartedMessage,
  buildOpenCodeFailureMessage,
  buildOpenCodeMissingFinalConclusionMessage,
  buildProcessLabel,
  buildSubagentProgressLabels,
  buildTaskRunCompletionText,
  buildThinkingPrompt,
  buildUserChatMessage,
  consumeOpenCodeTabStreamChunk,
  createDisabledOpenCodeSubagentMonitor,
  createMessageId,
  createOpenCodeSubagentMonitor,
  createOpenCodeTabStreamState,
  createSubagentProgressController,
  extractSessionId,
  getAttemptFailureMessage,
  getEffectiveThinkingMode,
  getGlobalHumanInteractionEnabled,
  getHiddenRetryDelayMs,
  getPendingSessionDraft,
  hasAssistantFinalConclusionAfterMessage,
  isHiddenRetryEligibleAttempt,
  isLocalSessionId,
  loadSessionMessages,
  logDebug,
  logError,
  logInfo,
  maybeAutoCompactContextAfterPromptSuccess,
  maybePersistLongTermMemoryFromRun,
  parallelRunsByTabId,
  parseOpenCodeRunOutput,
  persistMessagesForTab,
  prepareOpenCodeRuntime,
  prepareOpenCodeSubagentRuntime,
  preparePendingLabel,
  requestHumanInteraction,
  cancelHumanInteractionForTab,
  resetHiddenRetryCountOnRecoveredReply,
  resolveCliSessionIdForResume,
  resolveOpenCodeSuccessfulExitOutcome,
  resolveWorkspaceCwd,
  runCliStream,
  sendOpenCodeTaskListUpdate,
  sendPanelMessage,
  sendRunStatusForTab,
  shouldAutoCompactContextAfterRunForTarget,
  shouldRecoverOpenCodeLoopMainSessionInFreshSession,
  shouldRequireExplicitFinalAnswerForRun,
  t,
  updateSessionBuffer,
  waitForHiddenRetryDelay,
});
const { runPromptInteractive } = createPromptInteractiveRuntimeHost({
  readRuntimeConfigFingerprint: configService.readRuntimeConfigFingerprint,
  AI_TASK_RAW_OUTPUT_MAX_BYTES,
  activeRunsByTabId: interactiveRunsByTabId,
  takeOverSessionForTab,
  getWorkspaceKey: () => activeWorkspaceKey,
  getTabRunRevision: (tabId) => {
    const tab = getConversationTabById(tabId);
    return tab ? conversationTabRunRevisions.get(tab) ?? tab : undefined;
  },
  adoptSessionId,
  bindOrdinaryLoopMainSession: (taskId, cli, previousSessionId, sessionId) => {
    const task = readLoopTaskRecord(taskId);
    if (!task || task.status !== "running" || task.workspaceKey !== activeWorkspaceKey
      || task.cli !== cli || (task.sessionId && (task.sessionId !== previousSessionId || !isLocalSessionId(task.sessionId)))) return;
    const bound = updateLoopTaskRecord(taskId, { sessionId, taskStoreFile: buildLoopTaskStoreFile(cli, task.workspaceKey, sessionId, taskId) }, { expectedOrdinaryRun: task });
    if (!bound || bound.sessionId !== sessionId) throw new Error("主任务会话未能保存，请从原任务群聊重试。");
    if (bound.schedulingMode === "event_driven" || bound.loopPlus) return;
    const panel = loopGroupChatChatPanelsByTaskId.get(taskId);
    if (panel?.updateSessionBinding({ taskId, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: task.sessionId ?? null }, bound.sessionId)) {
      refreshOpenLoopGroupChatPanelForTask(taskId);
    }
  },
  applyProcessTitle,
  applyThinkingWorkspaceFiles,
  appendTaskRun,
  onSubtaskRunStarted: refreshOpenLoopGroupChatPanelForTask,
  buildSubagentProgressLabels,
  buildTaskRunCompletionText,
  createMessageId,
  getActiveConfigIdForCli,
  getConversationTabById,
  getEffectiveCliArgs,
  getEffectiveThinkingMode,
  getGlobalHumanInteractionEnabled,
  getPendingSessionDraft,
  getSelectedCliModel,
  getWorkspaceInteractiveMode,
  getInteractiveRunnerManager: () => interactiveRunnerManager,
  resolveGrokModelForRun: (model) => modelSettingsHost.resolveGrokModelForRun(model),
  resolveGrokDelegationLaunch: async ({ model, boundary, workspaceKey, cwd }) => {
    const root = resolveVibeWorkspaceRoot(workspaceKey);
    const sandbox = root ? await resolveGrokVibeSandboxProfile(boundary, root, cwd) : undefined;
    const isolatedCommand = resolveCliCommand(getGrokCommand())?.command;
    if (!isolatedCommand || sandbox?.profile !== "read-only") {
      throw Object.assign(new Error("Grok 委派仅支持隔离的只读模型会话。"), { code: "PERMISSION_UNAVAILABLE" });
    }
    return {
      isolatedCommand,
      model: await modelSettingsHost.resolveGrokModelForRun(model),
      sandboxProfile: sandbox.profile,
    };
  },
  resolveDshModelWireForRun: (model, configId) => modelSettingsHost.resolveDshModelWireForRun(model, configId),
  resolveKimiModelWireForRun: (model) => modelSettingsHost.resolveKimiModelWireForRun(model),
  resolveZcodeModelWireForRun: (model) => modelSettingsHost.resolveZcodeModelWireForRun(model),
  resolveZcodeDelegationLaunch: resolveZcodeVibeDelegationLaunch,
  getPiProfileForRun: configService.getPiProfileForRun,
  resolvePiDelegationLaunch: ({ workspaceKey, cwd }, command) => {
    if (resolveVibeWorkspaceRoot(workspaceKey) !== cwd) return undefined;
    return resolvePiVibeDelegationEntrypoint(resolveCliCommand(command)?.command);
  },
  resolvePiConversationId: (sessionId) => getPiMappedConversationId(readSessionMetaStore(), sessionId),
  preparePiSelection: async (tabId, sessionId, configId) => {
    const tab = getConversationTabById(tabId);
    if (!tab) return;
    await piSelectionChanges.get(tab);
    if (getConversationTabById(tabId) !== tab || tab.sessionId !== sessionId) return;
    const selection = getPiLaunchSelection(tab, sessionId, configId);
    if (!selection) {
      if (!configId) return;
      const profile = await configService.readPiProfileModelConfig(configId);
      if (getConversationTabById(tabId) !== tab || tab.sessionId !== sessionId) return;
      const rememberedThinking = (model: string) => {
        const level = getStoredCliModelThinkingMode("pi", getPiThinkingStoreKey(configId, model));
        return level && isPiThinkingPreference(level) ? level : undefined;
      };
      const options = resolvePiProfileOptions(profile, {}, rememberedThinking);
      if (!options.currentModel) return;
      const rememberedLevel = rememberedThinking(options.currentModel);
      if (!rememberedLevel) return;
      return { thinking: rememberedLevel, applied: () => undefined };
    }
    return { model: selection.model, thinking: selection.thinking, applied: () => {
      if (piLaunchSelections.get(tab) === selection) piLaunchSelections.delete(tab);
      const model = selection.model ?? getSelectedCliModel("pi", configId);
      if (selection.thinking && model) {
        setCliModelThinkingMode("pi", getPiThinkingStoreKey(configId, model), selection.thinking as ThinkingMode);
      }
    } };
  },
  getModelDisplayName: (cli, model) => modelSettingsHost.getModelDisplayName(cli, model),
  loadSessionMessages,
  logCliStartup,
  maybeAutoCompactContextAfterPromptSuccess,
  maybePersistLongTermMemoryFromRun,
  migrateLocalSessionToTargetSession,
  persistMessagesForTab,
  preparePendingLabel,
  resolveClaudeInteractiveEntrypoint,
  resolveCodexInteractiveSelection,
  resolveInteractiveMappedId,
  resolveInteractiveSessionForResume,
  resolveWorkspaceCwd,
  requestHumanInteraction,
  cancelHumanInteractionForTab,
  sendPanelMessage,
  sendRunStatusForTab,
  shouldAutoCompactContextAfterRunForTarget,
  getPiAutoCompactionEnabled: () => getGlobalAutoCompactContextAfterRun(),
  shouldRequireExplicitFinalAnswerForRun,
  t,
  updateProcessTitle,
  upsertInteractiveMapping,
});
const { runPromptOneShot } = createPromptOneShotRuntimeHost({
  AI_TASK_RAW_OUTPUT_MAX_BYTES,
  adoptFreshOpenCodeLoopRecoverySession,
  appendAssistantChunk,
  appendCompletionMessage,
  appendMessageToStore,
  appendSystemMessage,
  appendTraceLines,
  appendTraceMessage,
  applyProcessTitle,
  applyThinkingWorkspaceFiles,
  buildOpenCodeFailureMessage,
  buildOpenCodeMissingFinalConclusionMessage,
  buildSubagentProgressLabels,
  buildUserChatMessage,
  captureSessionFromBuffer,
  cancelHumanInteractionForTab,
  sendRunStatusForTab,
  clearActiveRun,
  createDisabledOpenCodeSubagentMonitor,
  createMessageId,
  flushTraceBuffer,
  getActiveRunId: () => primaryPromptRunController.activeRunId,
  getActiveTaskRun: () => primaryPromptRunController.activeTaskRun,
  getEffectiveThinkingMode,
  getGlobalHumanInteractionEnabled,
  getPendingSessionDraft,
  killActiveProcess: () => {
    primaryPromptRunController.activeProcess?.kill();
  },
  loadSessionMessages,
  logCliStartup,
  maybeAutoCompactContextAfterPromptSuccess,
  maybePersistLongTermMemoryFromRun,
  persistActiveMessages,
  prepareOpenCodeRuntime,
  prepareOpenCodeSubagentRuntime,
  preparePendingLabel,
  requestHumanInteraction,
  resetActiveAssistantMessage: () => {
    primaryPromptRunController.activeAssistantMessageId = undefined;
    primaryPromptRunController.activeMessageIndex = null;
  },
  resetTraceState: () => {
    primaryPromptRunController.activeTraceBuffer = "";
    primaryPromptRunController.activeTraceSegmentLines = [];
    resetTraceLineFilterState(activeTraceLineFilterState);
    primaryPromptRunController.activeCompletionSent = false;
  },
  resolveCliSessionIdForResume,
  resolveWorkspaceCwd,
  sendOpenCodeTaskListUpdate,
  sendPanelMessage,
  sendRawStreamDelta,
  sendRunStatus,
  setActiveCliForRun: (cli) => {
    primaryPromptRunController.activeCliForRun = cli;
  },
  setActiveMessageTarget: (target) => {
    primaryPromptRunController.activeMessageTarget = target;
  },
  setActiveProcess: (process) => {
    primaryPromptRunController.activeProcess = process;
    const run = primaryPromptRunController.activeTaskRun;
    if (run?.taskRole === "subtask" && run.loopTaskId) {
      observeLoopSubtaskProcess(process);
      refreshOpenLoopGroupChatPanelForTask(run.loopTaskId);
    }
  },
  setActiveRunId: (runId) => {
    primaryPromptRunController.activeRunId = runId;
  },
  setActiveSessionId: (sessionId) => {
    primaryPromptRunController.activeSessionId = sessionId;
  },
  setActiveTabIdForRun: (tabId) => {
    primaryPromptRunController.activeTabIdForRun = tabId;
  },
  shouldAutoCompactContextAfterRunForTarget,
  shouldRequireExplicitFinalAnswerForRun,
  showCliCommandNotFoundError: (message, cli) => {
    const openSettingsLabel = t("common.openSettings");
    void vscode.window.showErrorMessage(message, openSettingsLabel).then((selection) => {
      if (selection === openSettingsLabel) {
        void vscode.commands.executeCommand(
          "workbench.action.openSettings",
          `sinitek-cli-tools.commands.${cli}`
        );
      }
    });
  },
  startTaskRun,
  startTraceMessage,
  t,
  updateSessionBuffer,
});


const inspectModelManagerState = createPanelDiagnosticsInspector({
  getWorkspaceKey: () => activeWorkspaceKey,
  getDataDir: () => DATA_DIR,
  getModelStoreFile: () => MODEL_STORE_FILE,
  getWorkspaceSettings: () => workspaceSettings,
  getActiveConfigIdForCli,
  ensureCliModelStore,
  normalizeCliModelName,
  readModelStore,
  getMemoryModelStore: () => modelStore,
  getModelSelectionStoreErrors: () => ({
    lastReadError: modelSelectionStoreState.lastReadError,
    lastWriteError: modelSelectionStoreState.lastWriteError,
  }),
  setLastConfigStateLoadError: (cli, message) => { lastConfigStateLoadErrorByCli[cli] = message; },
  getLastConfigStateLoadError: (cli) => lastConfigStateLoadErrorByCli[cli] ?? null,
  getConfigList: (cli) => configService.getConfigList(cli),
  getModelOptionsForConfigFromStore,
  getManagedModelOptionsForConfigFromStore,
  summarizeModelStoreByConfigId,
  countStoreModels,
  t,
  logDebug: (event, payload) => void logDebug(event, payload),
  logEssential: (event, payload) => void logEssential(event, payload),
  logError: (event, payload) => void logError(event, payload),
  showErrorWithActions,
  errorToMessage,
});

const configHeartbeatCoordinator = createConfigHeartbeatCoordinator({
  intervalMs: CONFIG_HEARTBEAT_INTERVAL_MS,
  prepareWorkspace: ensureWorkspaceSessionStore,
  getCurrentCli: () => currentCli,
  getWorkspaceKey: () => activeWorkspaceKey,
  loadConfigState: observeConfigState,
  readSharedSelection: (cli) => configService.readSharedConfigSelection(cli),
  getModelStore: () => modelStore,
  readNormalizedModelStoreFromDisk,
  setModelStore: (store) => { modelStore = store; },
  resolveModelConfigIdForCli,
  preparePanelState,
  postState: (state) => {
    applyCodexConversationTabConfiguration(state);
    viewProvider?.postState(state);
    replayOpenCodeTaskLists();
    reconcileRunningConversationTabs();
  },
  syncConfigManagerPanel: () => configManagerPanel?.syncActiveConfig(),
  logError: (event, payload) => void logError(event, payload),
  createDisposable: (dispose) => new vscode.Disposable(dispose),
});

function readNormalizedModelStoreFromDisk(): CliModelStore {
  const diskStore = readModelStore();
  if (modelSelectionStoreState.lastReadError) {
    void logError("model-store-read-fallback-memory", {
      path: MODEL_STORE_FILE,
      error: modelSelectionStoreState.lastReadError,
    });
    return ensureCliModelStore(modelStore);
  }
  return ensureCliModelStore(diskStore);
}

function startConfigHeartbeat(context: vscode.ExtensionContext): void {
  configHeartbeatCoordinator.start(context);
}


function ensureWorkspaceSessionStore(): void {
  const workspaceKey = buildWorkspaceKey(resolveWorkspaceCwd());
  pendingWorkspaceKey = null;
  if (workspaceKey === activeWorkspaceKey) {
    return;
  }
  if (hasAnyTaskRunning()) {
    pendingWorkspaceKey = workspaceKey;
    return;
  }
  applyWorkspaceSessionStore(workspaceKey);
}

function applyWorkspaceSessionStore(workspaceKey: string): void {
  resetVibePanel();
  conversationTaskSummaries.clear();
  activeWorkspaceKey = workspaceKey;
  sessionStore = loadSessionStore();
  promptHistoryStore = loadPromptHistoryStore();
  workspaceSettings = loadWorkspaceSettings();
  migrateLegacyAutoCompactContextAfterRunFromWorkspace();
  // Restore currentCli from workspace settings, or keep current if not set
  if (workspaceSettings.currentCli) {
    currentCli = workspaceSettings.currentCli;
  }
  sessionMessageCache.clear();
  interactiveRunnerManager?.disposeAll();
  suppressCompactPrompt.clear();
  Object.keys(pendingSessionDrafts).forEach((tabId) => {
    delete pendingSessionDrafts[tabId];
  });
  conversationTabStore.activeTabId = null;
  conversationTabStore.tabs = [];
  initializeConversationTabsFromWorkspaceSettings();
  completedLoopSubtaskTabs.rememberRestoredTabs(ensureConversationTabs().tabs);
  repairSupersededLocalSessions({ notifyPanel: false, source: "workspace-switch" });
  syncCurrentSessionWithActiveTab();
  ensureCurrentCliIsEnabled();
  scheduledTaskScheduler?.notifyChanged();
}

function getExplicitGlobalConfigValue<T>(key: string): T | undefined {
  const config = vscode.workspace.getConfiguration("sinitek-cli-tools");
  const inspected = config.inspect<T>(key);
  return inspected?.globalValue;
}

function updateStoredToolSettings(patch: Partial<ToolSettingsState>): boolean {
  try {
    updateToolSettings(patch);
    if (Object.keys(patch).some((key) => [
      "humanInteractionNotifications", "taskCompletionNotifications",
      "humanInteractionWindowAttention", "taskCompletionWindowAttention",
    ].includes(key))) {
      humanInteractionAttention?.refreshPreferences();
    }
    if ("loopPlusDecisionSubtaskMax" in patch) {
      for (const taskId of collectRunningLoopTaskIds()) {
        loopPlusRuntimeAdapter?.host().notifyDispatchLimitChanged(taskId);
        loopOrchestrationHost?.wakeClassicLoop(taskId);
      }
    }
    if ("loopGroupChatMessageLimit" in patch || "loopPlusCloneReviewEnabled" in patch || "loopPlusDecisionSubtaskMax" in patch) {
      for (const taskId of loopGroupChatChatPanelsByTaskId.keys()) {
        refreshOpenLoopGroupChatPanelForTask(taskId);
      }
    }
    return true;
  } catch (error) {
    void logError("tool-settings-write-error", { error: String(error) });
    return false;
  }
}

function retargetDisabledLoopSubtaskSelections(fallbackCli: CliName | null): void {
  const selections = modelStore?.selectedLoopSubtaskCliByConfigId;
  if (!selections) {
    return;
  }
  const settings = readToolSettings();
  const nextFallback = fallbackCli && isCliEnabled(fallbackCli, settings) ? fallbackCli : null;
  for (const [configId, cli] of Object.entries(selections)) {
    if (!isCliEnabled(cli, settings)) {
      selectLoopSubtaskCli(configId, nextFallback);
    }
  }
}

function ensureCurrentCliIsEnabled(): void {
  const settings = readToolSettings();
  const nextCli = resolveNextEnabledCli(currentCli, settings);
  if (nextCli && nextCli !== currentCli) {
    void setCurrentCli(nextCli);
  }
  retargetDisabledLoopSubtaskSelections(nextCli ?? listEnabledClis(settings)[0] ?? null);
}

function migrateLegacyAutoCompactContextAfterRunFromWorkspace(): void {
  const hasLegacyWorkspaceValue = typeof workspaceSettings.autoCompactContextAfterRun === "boolean"
    || typeof workspaceSettings.autoCompactContextBeforeRun === "boolean";
  if (!hasLegacyWorkspaceValue) {
    return;
  }

  const globalSettings = readToolSettings();
  if (typeof globalSettings.autoCompactContextAfterRun !== "boolean") {
    let migrated = true;
    try {
      updateToolSettings({
        autoCompactContextAfterRun: resolveGlobalAutoCompactContextAfterRun(globalSettings, workspaceSettings),
      }, true);
    } catch (error) {
      migrated = false;
      void logError("tool-settings-write-error", { error: String(error) });
    }
    if (!migrated) {
      return;
    }
  }

  const result = tryUpdateWorkspaceSettingsToStore((settings) => {
    delete settings.autoCompactContextAfterRun;
    delete settings.autoCompactContextBeforeRun;
    return settings;
  }, getWorkspaceSettingsStoreOptions());
  if (result.ok) workspaceSettings = loadWorkspaceSettings();
}

function migrateLegacyToolSettingsFromVsCodeConfig(): void {
  const current = readToolSettings();
  const missing: Partial<ToolSettingsState> = {};

  const debug = getExplicitGlobalConfigValue<unknown>("debug");
  if (typeof current.debug !== "boolean" && typeof debug === "boolean") {
    missing.debug = debug;
  }

  const autoAddEditorContextTags = getExplicitGlobalConfigValue<unknown>("autoAddEditorContextTags");
  if (
    typeof current.autoAddEditorContextTags !== "boolean"
    && typeof autoAddEditorContextTags === "boolean"
  ) {
    missing.autoAddEditorContextTags = autoAddEditorContextTags;
  }

  const humanInteractionEnabled = getExplicitGlobalConfigValue<unknown>("humanInteractionEnabled");
  if (
    typeof current.humanInteractionEnabled !== "boolean"
    && typeof humanInteractionEnabled === "boolean"
  ) {
    missing.humanInteractionEnabled = resolveGlobalHumanInteractionEnabled({ humanInteractionEnabled });
  }

  const macTaskShell = getExplicitGlobalConfigValue<unknown>("macTaskShell");
  if (!current.macTaskShell && isMacTaskShell(macTaskShell)) {
    missing.macTaskShell = macTaskShell;
  }

  for (const key of [
    "humanInteractionNotifications", "taskCompletionNotifications",
    "humanInteractionWindowAttention", "taskCompletionWindowAttention",
  ] as const) {
    const legacy = getExplicitGlobalConfigValue<unknown>(key);
    if (typeof current[key] !== "boolean" && typeof legacy === "boolean") missing[key] = legacy;
  }

  if (Object.keys(missing).length > 0) {
    try {
      updateToolSettings(missing, true);
      if (Object.keys(missing).some((key) => [
        "humanInteractionNotifications", "taskCompletionNotifications",
        "humanInteractionWindowAttention", "taskCompletionWindowAttention",
      ].includes(key))) humanInteractionAttention?.refreshPreferences();
    }
    catch (error) { void logError("tool-settings-write-error", { error: String(error) }); }
  }
}

function buildWorkspaceKey(root: string | undefined): string {
  if (!root) {
    return WORKSPACE_KEY_FALLBACK;
  }
  const baseName = sanitizeWorkspaceName(path.basename(root) || "workspace");
  const hash = createHash("sha256").update(root).digest("hex").slice(0, WORKSPACE_KEY_HASH_LENGTH);
  return `${baseName}_${hash}`;
}

function sanitizeWorkspaceName(value: string): string {
  return value.replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, WORKSPACE_NAME_MAX_LENGTH);
}

function getWorkspaceRoot(): string | null {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? folder.uri.fsPath : null;
}

function getProjectRulePaths(): Record<CliName, string | null> {
  const root = getWorkspaceRoot();
  if (!root) {
    return {
      codex: null,
      claude: null,
      opencode: null,
      grok: null,
      dsh: null,
      "kimi-code": null,
      zcode: null,
      pi: null,
    };
  }
  return {
    codex: path.join(root, CLI_RULE_FILENAMES_PROJECT.codex),
    claude: path.join(root, CLI_RULE_FILENAMES_PROJECT.claude),
    opencode: path.join(root, CLI_RULE_FILENAMES_PROJECT.opencode),
    grok: path.join(root, CLI_RULE_FILENAMES_PROJECT.grok),
    dsh: path.join(root, CLI_RULE_FILENAMES_PROJECT.dsh),
    "kimi-code": path.join(root, CLI_RULE_FILENAMES_PROJECT["kimi-code"]),
    zcode: path.join(root, CLI_RULE_FILENAMES_PROJECT.zcode),
    pi: path.join(root, CLI_RULE_FILENAMES_PROJECT.pi),
  };
}

async function resolveCliRulePath(cli: CliName, scope: "global" | "project"): Promise<string> {
  if (scope === "project") {
    const targetPath = getProjectRulePaths()[cli];
    if (!targetPath) throw new Error("no-workspace");
    return targetPath;
  }
  if (cli === "pi") {
    const profileId = getWorkspacePreferredConfigIdForCli("pi");
    const agentDir = await configService.getPiSkillsAgentDirectory(profileId ?? null);
    return resolvePiGlobalRulesPath(agentDir);
  }
  return currentGlobalRulePaths()[cli];
}

async function readCliRules(cli: CliName, scope: "global" | "project"): Promise<string> {
  const targetPath = await resolveCliRulePath(cli, scope);
  try {
    return await fs.promises.readFile(targetPath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

async function writeCliRules(
  cli: CliName,
  scope: "global" | "project",
  content: string
): Promise<void> {
  const targetPath = await resolveCliRulePath(cli, scope);
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.promises.writeFile(targetPath, content, "utf8");
}

function normalizeRuleTargets(targets: CliName[] | undefined): CliName[] {
  if (!Array.isArray(targets)) {
    return [];
  }
  return targets.filter((target): target is CliName => (CLI_LIST as readonly string[]).includes(target));
}

function normalizeLineEndings(value: string | undefined): string {
  return (value ?? "").replace(/\r\n/g, "\n").trim();
}

function normalizeThinkingWorkspaceFiles(files: ThinkingWorkspaceFile[]): ThinkingWorkspaceFile[] {
  if (!Array.isArray(files)) {
    return [];
  }
  return files.filter((file) => Boolean(file?.path));
}

function resolveWorkspaceFilePath(cwd: string, filePath: string): string {
  if (path.isAbsolute(filePath)) {
    return filePath;
  }
  return path.join(cwd, filePath);
}

function applyThinkingWorkspaceFiles(
  cli: CliName,
  mode: ThinkingMode,
  cwd: string | undefined
): void {
  if (!cwd) {
    return;
  }
  const files = normalizeThinkingWorkspaceFiles(getThinkingWorkspaceFiles(cli, mode));
  if (files.length === 0) {
    return;
  }
  files.forEach((file) => {
    const targetPath = resolveWorkspaceFilePath(cwd, file.path);
    try {
      const content = file.content ?? "";
      if (fs.existsSync(targetPath)) {
        const existing = fs.readFileSync(targetPath, "utf8");
        if (existing === content) {
          return;
        }
      } else {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      }
      fs.writeFileSync(targetPath, content, "utf8");
    } catch (error) {
      void logError("thinking-workspace-file-write-failed", {
        cli,
        targetPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function startHistoryArtifactRetentionCleanup(context: vscode.ExtensionContext): void {
  scheduleHistoryArtifactRetentionCleanup();
  const timer = setInterval(() => {
    scheduleHistoryArtifactRetentionCleanup();
  }, HISTORY_RETENTION_CLEAN_INTERVAL_MS);
  context.subscriptions.push(new vscode.Disposable(() => clearInterval(timer)));
}

function scheduleHistoryArtifactRetentionCleanup(): void {
  if (historyArtifactRetentionCleanupPromise) {
    return;
  }
  historyArtifactRetentionCleanupPromise = Promise.resolve()
    .then(async () => {
      scheduleLogRetentionCleanup();
      cleanupTaskStoreRetention();
      cleanupLoopTaskStoreRetention();
      cleanupLoopCommunicationRetention();
      cleanupPromptHistoryRetentionAcrossWorkspaces();
      cleanupHumanInteractionHistoryRetention();
      await cleanupSessionRetentionAcrossWorkspaces();
    })
    .catch((error) => {
      void logError("history-artifact-retention-cleanup-failed", {
        error: String(error),
      });
    })
    .finally(() => {
      historyArtifactRetentionCleanupPromise = null;
    });
}

async function getCodexImageSupportStatus(forceRefresh = false): Promise<CodexImageSupportStatus> {
  const command = getCliCommand("codex");
  const cached = codexImageSupportStatus;
  if (
    !forceRefresh
    && cached
    && cached.command === command
    && Date.now() - cached.checkedAt < CODEX_IMAGE_SUPPORT_CACHE_MS
  ) {
    return cached;
  }
  const nextStatus = await probeCodexImageSupportStatus(command, {
    minVersion: CODEX_IMAGE_MIN_VERSION,
    timeoutMs: CODEX_IMAGE_SUPPORT_TIMEOUT_MS,
    captureCliOutput: (targetCommand, args, options) => captureCliOutput(targetCommand, args, options),
  });
  codexImageSupportStatus = nextStatus;
  return nextStatus;
}

async function resolveCodexImagePathsForPrompt(prompt: string): Promise<string[]> {
  if (!prompt.trim()) {
    return [];
  }
  const supportStatus = await getCodexImageSupportStatus();
  if (!supportStatus.supported) {
    return [];
  }
  return collectCodexImagePathsFromPrompt(prompt, resolveWorkspaceCwd());
}

function setWorkspaceActiveConfigId(cli: CliName, configId: string | null): void {
  const nextActiveConfigIdByCli = {
    ...(workspaceSettings.activeConfigIdByCli ?? {}),
  };
  if (configId) {
    nextActiveConfigIdByCli[cli] = configId;
  } else {
    delete nextActiveConfigIdByCli[cli];
  }
  if (Object.keys(nextActiveConfigIdByCli).length > 0) {
    workspaceSettings.activeConfigIdByCli = nextActiveConfigIdByCli;
  } else {
    delete workspaceSettings.activeConfigIdByCli;
  }
  saveWorkspaceSettings(workspaceSettings);
}

function getWorkspacePreferredConfigIdForCli(cli: CliName): string | null {
  return getWorkspacePreferredConfigIdForCliFromSettings(workspaceSettings, cli);
}

function resolveModelConfigIdForCli(
  cli: CliName,
  configState?: PanelState["configState"]
): string | null {
  return resolveModelConfigIdForCliFromConfigState(
    cli,
    configState,
    () => getActiveConfigIdForCli(cli),
    () => getWorkspacePreferredConfigIdForCli(cli)
  );
}

async function applyConfigById(
  cli: CliName,
  configId: string,
  options: configService.ApplyConfigOptions = {},
): Promise<ConfigApplyResult> {
  if (!configId) {
    return "applied";
  }
  return configApplyQueue.request(cli, {
    apply: async () => {
      const config = await configService.getConfigById(cli, configId);
      if (!config) {
        throw new Error(t("config.notFound"));
      }
      await configService.applyConfig(cli, {
        profileId: configId,
        content: config.content,
        mcpContent: config.mcpContent,
        envContent: cli === "codex" ? undefined : config.envContent,
        configContent: config.configContent,
        authContent: config.authContent,
        codexSkills: config.codexSkills,
        claudeSkills: config.claudeSkills,
        openCodeSkills: config.openCodeSkills,
      }, options);
    },
    commit: () => {
      setWorkspaceActiveConfigId(cli, configId);
    },
  });
}

async function loadConfigState(cli: CliName): Promise<PanelState["configState"]> {
  const observation = await observeConfigState(cli);
  return observation.error
    ? { ...observation.state, configurationError: observation.error }
    : observation.state;
}

async function observeConfigState(cli: CliName): Promise<ConfigStateObservation> {
  let nextPreference: string | null | undefined;
  let error: string | null = null;
  const preferred = getWorkspacePreferredConfigIdForCli(cli);
  const state = await loadConfigStateWithDeps(cli, {
    workspaceSettings: { activeConfigIdByCli: { [cli]: preferred ?? undefined } },
    getConfigList: (targetCli) => configService.getConfigList(targetCli),
    getConfigOrder: (targetCli) => configService.getConfigOrder(targetCli),
    getCurrentConfig: (targetCli) => configService.getCurrentConfig(targetCli),
    readSharedConfigSelection: configService.readSharedConfigSelection,
    setWorkspaceActiveConfigId: (_cli, configId) => { nextPreference = configId; },
    setLastConfigStateLoadError: (_cli, message) => { error = message; },
    logInfo: (event, payload) => void logInfo(event, payload),
    logError: (event, payload) => void logError(event, payload),
    errorToMessage,
  });
  return {
    state,
    error,
    commit: () => {
      if (nextPreference !== undefined && nextPreference !== getWorkspacePreferredConfigIdForCli(cli)) {
        setWorkspaceActiveConfigId(cli, nextPreference);
      }
      if (error) {
        lastConfigStateLoadErrorByCli[cli] = error;
      } else {
        delete lastConfigStateLoadErrorByCli[cli];
      }
    },
  };
}

type OpenCodeRuntimePreparation = {
  configId?: string | null;
  envOverrides: Record<string, string>;
  configContent: string;
  role: OpenCodeCanonicalModelRole;
  mainModel: string;
  subtaskModel: string | null;
  effectiveModel: string;
  mainVariant: string | null;
  subtaskVariant: string | null;
  effectiveVariant: string | null;
  modelFallback: string;
  /** @deprecated Adapter alias for OpenCode CLI config `model`. */
  primaryModel: string;
  /** @deprecated Adapter alias for OpenCode CLI config `small_model`. */
  smallModel: string | null;
  /** @deprecated Adapter alias for the main role variant. */
  primaryVariant: string | null;
  /** @deprecated Adapter alias for the subtask role variant. */
  smallVariant: string | null;
};

type OpenCodeRuntimePreparationInput = {
  configId?: string | null;
  role?: OpenCodeModelRoleInput;
  model?: string | null;
  variant?: string | null;
  requiresSubtaskModel?: boolean;
};

function normalizeOpenCodeRuntimePreparationInput(
  input?: string | null | OpenCodeRuntimePreparationInput
): Required<Pick<OpenCodeRuntimePreparationInput, "configId">> & {
  role: OpenCodeCanonicalModelRole;
  model: string | null;
  variant: string | null;
  requiresSubtaskModel: boolean;
  variantSpecified: boolean;
} {
  if (typeof input === "string" || input === null) {
    return {
      configId: input ?? getActiveConfigIdForCli("opencode"),
      role: "main",
      model: null,
      variant: null,
      requiresSubtaskModel: false,
      variantSpecified: false,
    };
  }
  const role = normalizeOpenCodeModelRole(input?.role ?? "main");
  return {
    configId: input?.configId ?? getActiveConfigIdForCli("opencode"),
    role,
    model: normalizeCliModelName(input?.model) ?? null,
    variant: isOpenCodeThinkingEffort(input?.variant) ? input.variant.trim() : null,
    requiresSubtaskModel: role === "subtask" || input?.requiresSubtaskModel === true,
    variantSpecified: input?.variant !== undefined,
  };
}

async function prepareOpenCodeRuntime(
  input?: string | null | OpenCodeRuntimePreparationInput
): Promise<OpenCodeRuntimePreparation> {
  const runtimeInput = normalizeOpenCodeRuntimePreparationInput(input);
  const configId = runtimeInput.configId;
  const activeConfig = configId
    ? await configService.getConfigById("opencode", configId)
    : null;
  const current = activeConfig ?? await configService.getCurrentConfig("opencode");
  const configContent = current.content ?? "{}";
  const roles = resolveOpenCodeRoleModelsForConfig(configId, configContent);
  if (!roles.main) {
    throw new Error("OpenCode main model is unavailable; select a valid main model from the active config.");
  }
  const parsedModels = parseOpenCodeConfigModels(configContent);
  if (!parsedModels.config) {
    throw new Error("OpenCode config JSON is invalid.");
  }
  const subtaskModel = runtimeInput.requiresSubtaskModel ? roles.subtask : null;
  let effectiveModel = runtimeInput.role === "subtask"
    ? roles.subtask ?? roles.main
    : roles.main;
  let modelFallback = runtimeInput.role === "subtask"
    ? roles.fallback.subtask ?? "none"
    : roles.fallback.main ?? "none";
  if (runtimeInput.model) {
    const validation = validateOpenCodeModelOverride(parsedModels, runtimeInput.role, runtimeInput.model);
    if (!validation.ok || !validation.modelRef) {
      throw new Error(validation.issue?.message ?? `OpenCode ${runtimeInput.role} model selection is invalid.`);
    }
    effectiveModel = validation.modelRef;
    modelFallback = "none";
  }
  const mainVariant = getOpenCodeVariantForRun(
    "opencode",
    roles.main,
    configId,
    configContent,
    "main",
  );
  const subtaskVariant = getOpenCodeVariantForRun(
    "opencode",
    subtaskModel,
    configId,
    configContent,
    "subtask",
  );
  const effectiveVariant = runtimeInput.variantSpecified ? runtimeInput.variant : getOpenCodeVariantForRun(
    "opencode",
    effectiveModel,
    configId,
    configContent,
    runtimeInput.role,
  );
  const overlay = applyOpenCodeRuntimeModelOverlay(parsedModels.config, {
    main: roles.main,
    subtask: subtaskModel,
    mainVariant,
    subtaskVariant,
  });
  if (!overlay.ok || !overlay.config) {
    throw new Error(overlay.issues.map((issue) => issue.message).join("\n"));
  }
  const runtimeConfigContent = JSON.stringify(overlay.config);
  const validation = configService.validateOpenCodeConfigForRun(
    runtimeConfigContent,
    current.envContent
  );
  if (!validation.ok) {
    throw new Error(validation.issues.map((issue) => issue.message).join("\n"));
  }
  void logInfo("opencode-runtime-profile", {
    configId,
    role: runtimeInput.role,
    mainModel: roles.main,
    subtaskModel,
    effectiveModel,
    modelFallback,
    mainVariant,
    subtaskVariant,
    effectiveVariant,
    compatibilityFields: ["model", "small_model"],
  });
  return {
    configId,
    envOverrides: configService.parseEnvText(current.envContent ?? ""),
    configContent: runtimeConfigContent,
    role: runtimeInput.role,
    mainModel: roles.main,
    subtaskModel,
    effectiveModel,
    mainVariant,
    subtaskVariant,
    effectiveVariant,
    modelFallback,
    primaryModel: roles.main,
    smallModel: subtaskModel,
    primaryVariant: mainVariant,
    smallVariant: subtaskVariant,
  };
}
async function refreshCliInstallStatuses(): Promise<void> {
  await Promise.all(CLI_LIST.map(async (cli) => {
    await refreshCliInstallStatus(cli);
  }));
}

async function refreshCliInstallStatus(cli: CliName): Promise<CliInstallStatus> {
  const command = getCliCommand(cli);
  const status = await normalizeCliInstallStatus(cli, command, {
    isCliCommandAvailable,
    logError: (event, payload) => void logError(event, payload),
  });
  cliInstallStatuses[cli] = status;
  return status;
}

async function getCliInstallStatus(cli: CliName): Promise<CliInstallStatus> {
  const command = getCliCommand(cli);
  const cached = cliInstallStatuses[cli];
  if (cached && cached.command === command) {
    return cached;
  }
  return refreshCliInstallStatus(cli);
}

async function maybePromptInstallOnCliGroupSwitch(cli: CliName): Promise<void> {
  const status = await getCliInstallStatus(cli);
  if (!status.installed) {
    await promptInstallMissingCli(cli, status.command);
    return;
  }
  if (cli === "codex") {
    await maybePromptUpgradeCodexForImageSupport();
  }
}

async function maybePromptUpgradeCodexForImageSupport(): Promise<void> {
  const status = await getCodexImageSupportStatus();
  if (status.supported) {
    return;
  }
  const warningKey = buildCodexImageSupportWarningKey(status);
  if (codexImageSupportWarningKeys.has(warningKey)) {
    return;
  }
  codexImageSupportWarningKeys.add(warningKey);

  const upgradeLabel = t("cli.codexImage.upgradeAction");
  const openSettingsLabel = t("common.openSettings");
  const versionLabel = status.versionLabel ?? status.version ?? t("cli.codexImage.versionUnknown");
  const message = [
    t("cli.codexImage.unsupported", {
      version: versionLabel,
      minVersion: CODEX_IMAGE_MIN_VERSION,
      command: status.command,
    }),
    t("cli.codexImage.upgradeHint"),
  ].join("\n\n");

  const selection = await vscode.window.showWarningMessage(
    message,
    upgradeLabel,
    openSettingsLabel
  );

  if (selection === upgradeLabel) {
    const installCommand = getCliInstallCommand("codex");
    const terminal = vscode.window.createTerminal({
      name: `${CLI_INSTALL_TERMINAL_PREFIX}: codex`,
    });
    terminal.show();
    terminal.sendText(installCommand);
    codexImageSupportStatus = null;
    void logInfo("codex-image-upgrade-triggered", {
      command: status.command,
      version: status.version,
      installCommand,
    });
    void vscode.window.showInformationMessage(
      t("cli.install.started", { command: installCommand })
    );
    return;
  }

  if (selection === openSettingsLabel) {
    void vscode.commands.executeCommand(
      "workbench.action.openSettings",
      "sinitek-cli-tools.commands.codex"
    );
  }
}
async function setCurrentCli(
  cli: CliName,
  options: { syncActiveTab?: boolean } = {}
): Promise<void> {
  await applyCurrentCli(cli, options, false);
}

async function setCurrentCliFromPanelSelection(cli: CliName): Promise<void> {
  await applyCurrentCli(cli, {}, true);
}

async function applyCurrentCli(
  cli: CliName,
  options: { syncActiveTab?: boolean },
  allowLockedTabCliSwitch: boolean,
): Promise<void> {
  const syncActiveTab = options.syncActiveTab !== false;
  const activeTab = getActiveConversationTab();
  if (
    activeTab
    && isConversationTabExecutionLocked(activeTab)
    && activeTab.cli !== cli
    && !allowLockedTabCliSwitch
  ) {
    return;
  }
  const previousCli = currentCli;
  currentCli = cli;
  updateStatusBar();

  if (syncActiveTab) {
    if (activeTab && activeTab.cli !== cli) {
      vibeDelegationHost.stop(activeTab.id);
      switchConversationTabCli(activeTab, cli, {
        allowExecutionLocked: allowLockedTabCliSwitch,
      });
      persistConversationTabsToWorkspaceSettings();
    }
  }

  const refreshedActiveTab = getActiveConversationTab();
  let sessionId: string | null = null;
  if (syncActiveTab && refreshedActiveTab && refreshedActiveTab.cli === cli) {
    sessionId = getConversationTabSessionIdForCli(refreshedActiveTab, cli);
  } else {
    sessionId = getCurrentSessionId(cli) ?? getLatestSessionId(cli);
  }
  setCurrentSession(cli, sessionId, { syncConversationTab: false });

  // Save to workspace settings instead of global config
  workspaceSettings.currentCli = cli;
  saveWorkspaceSettings(workspaceSettings);

  if (previousCli !== cli) {
    await maybePromptInstallOnCliGroupSwitch(cli);
  }
}

function updateStatusBar(): void {
  if (!statusBarItem) {
    return;
  }

  statusBarItem.text = t("statusBar.text", { cli: currentCli });
  statusBarItem.tooltip = t("statusBar.tooltip");
}

async function revealPanelView(): Promise<void> {
  await vscode.commands.executeCommand("workbench.view.extension.sinitekCliBridgePanel");
  viewProvider?.reveal();
}

function captureLoopOriginProfile(input: {
  cli: CliName;
  configId: string | null;
  mainModel?: string | null;
  subtaskModel?: string | null;
  subtaskCli?: CliName | null;
  subtaskConfigId?: string | null;
  frontendModel?: string | null;
  frontendCli?: CliName | null;
  frontendConfigId?: string | null;
  fullstackModel?: string | null;
  fullstackCli?: CliName | null;
  fullstackConfigId?: string | null;
  mainThinkingMode?: ThinkingMode;
  subtaskThinkingMode?: ThinkingMode;
  subtaskFrontendThinkingMode?: ThinkingMode;
  subtaskFullstackThinkingMode?: ThinkingMode;
}): ReturnType<typeof normalizeLoopTaskOriginProfile> {
  const subtaskCli = input.subtaskCli && input.subtaskCli !== input.cli ? input.subtaskCli : input.cli;
  const subtaskConfigId = subtaskCli === input.cli ? input.configId : (input.subtaskConfigId ?? null);
  const mainThinkingMode = input.mainThinkingMode
    ?? getSelectedLoopThinkingMode(input.cli, "main", input.mainModel, input.configId)
    ?? undefined;
  const subtaskThinkingMode = input.subtaskThinkingMode
    ?? getSelectedLoopThinkingMode(subtaskCli, "subtask", input.subtaskModel, subtaskConfigId)
    ?? (subtaskCli === input.cli && subtaskCli === "claude" ? getEffectiveThinkingMode("claude", null) : undefined);
  const frontendCli = input.frontendCli && input.frontendCli !== input.cli ? input.frontendCli : input.cli;
  const frontendConfigId = frontendCli === input.cli ? input.configId : (input.frontendConfigId ?? null);
  const subtaskFrontendThinkingMode = input.subtaskFrontendThinkingMode
    ?? ((input.frontendCli || input.frontendModel)
      ? getSelectedLoopFrontendThinkingFromStore(modelStore, frontendConfigId, input.frontendModel) ?? undefined
      : undefined);
  const fullstackCli = input.fullstackCli && input.fullstackCli !== input.cli ? input.fullstackCli : input.cli;
  const fullstackConfigId = fullstackCli === input.cli ? input.configId : (input.fullstackConfigId ?? null);
  const subtaskFullstackThinkingMode = input.subtaskFullstackThinkingMode
    ?? ((input.fullstackCli || input.fullstackModel)
      ? getSelectedLoopFullstackThinkingFromStore(modelStore, fullstackConfigId, input.fullstackModel) ?? undefined
      : undefined);
  const mainOpenCodeVariant = input.cli === "opencode"
    ? getOpenCodeRoleVariantFromStore(modelStore, input.configId, input.mainModel, "main")
    : undefined;
  const subtaskOpenCodeVariant = subtaskCli === "opencode"
    ? getOpenCodeRoleVariantFromStore(modelStore, subtaskConfigId, input.subtaskModel, "subtask")
    : undefined;
  return normalizeLoopTaskOriginProfile({
    configId: input.configId,
    mainThinkingMode,
    subtaskThinkingMode,
    subtaskFrontendThinkingMode,
    subtaskFullstackThinkingMode,
    mainOpenCodeVariant,
    subtaskOpenCodeVariant,
  });
}

function proveMissingClassicLoopMainSessionIdle(cli: CliName, sessionId: string, otherTaskId: string): boolean {
  if (isExtensionDeactivating || pendingWorkspaceKey) return false;
  return isLoopMainSessionIdle(cli, sessionId, otherTaskId, {
    readSessionMeta: () => {
      try {
        return JSON.parse(fs.readFileSync(getSessionMetaFilePath(), "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw error;
      }
    },
    getTabs: () => ensureConversationTabs().tabs,
    isTabBusy: tabId => isTabRunActive(tabId) || promptRunHandoff.isBusy(tabId) || loopMainQuestionQueue.isBusy(tabId),
    hasPendingRunnerDisposal: (runnerCli, id) => interactiveRunnerManager.hasPendingDisposal(runnerCli, id),
    getActiveSessions: function* () {
      yield* interactiveRunsByTabId.values();
      yield* parallelRunsByTabId.values();
      yield* loopMainSessionActivity.activeSessions();
      if (primaryPromptRunController.activeRunId) yield {
        cli: primaryPromptRunController.activeCliForRun,
        sessionId: primaryPromptRunController.activeSessionId,
      };
    },
    hasAutoCompaction: id => loopSubtaskAutoCompactions.has(cli, id),
    getSessionMainTaskIds: () => loadSessionMessages(cli, sessionId).flatMap(message => {
      const taskId = !message.loopAsk && message.taskRole === "main" ? normalizeLoopTaskId(message.loopTaskId) : null;
      return taskId ? [taskId] : [];
    }),
    getSessionRecordTaskIds: id => {
      const directory = path.dirname(buildLoopTaskStoreFile(cli, activeWorkspaceKey, id, otherTaskId));
      const files = listLoopTaskStoreFilesStrict().filter(file => path.dirname(file) === directory);
      const taskIds = new Set<string>();
      for (const file of files) {
        const result = readLoopTaskStoreResult(file, true, true, true, true);
        if (!result.ok) throw new Error("无法读取原会话的 Loop 任务记录。");
        for (const record of result.store.tasks) {
          if (record.workspaceKey !== activeWorkspaceKey || record.cli !== cli || record.sessionId !== id) {
            throw new Error("原会话的 Loop 任务记录身份不匹配。");
          }
          if (!normalizeLoopTaskId(record.id)) throw new Error("原会话的 Loop 任务记录身份不完整。");
          taskIds.add(record.id);
        }
      }
      return taskIds;
    },
    getActiveLoopTaskIds: () => [
      ...loopOrchestrationOwnership.collectTaskIds(),
      ...classicRecoveryStarts,
      ...classicBlockedWatchdogStarts,
      ...loopModelSwitchResumeCoordinator.collectRunningTaskIds(),
      ...(loopPlusRuntimeAdapter?.host().collectRunningTaskIds() ?? []),
    ],
    readTask: taskId => readLoopTaskRecord(taskId, { skipLegacyMigration: true }),
    isTaskClaimed: taskId => loopPlusHostOwnership.owns(taskId) || loopPlusHostOwnership.hasForeignClaim(taskId)
      || loopPlusRuntimeAdapter?.host().hasController(taskId) === true || loopMainQuestionQueue.hasCompactionForTask(taskId),
  });
}

function isConfigLockResumeSessionAvailable(task: LoopTaskRecord, restoredTabId?: string): boolean {
  if (isExtensionDeactivating || task.workspaceKey !== activeWorkspaceKey || !task.sessionId) return false;
  const nativeSessionId = resolveInteractiveMappedId(task.cli, task.sessionId)
    ?? (isLocalSessionId(task.sessionId) ? null : task.sessionId);
  if (!nativeSessionId) return false;
  const bound = restoredTabId ? resolvePromptRunTarget(restoredTabId) : resolveLoopMainPromptTarget(task, { createIfMissing: false });
  const busy = (tabId: string) => isTabRunActive(tabId) || promptRunHandoff.isBusy(tabId)
    || loopMainQuestionQueue.isBusy(tabId);
  const isOriginalSession = (sessionId: string | null) => sessionId !== null && (sessionId === task.sessionId
    || sessionId === nativeSessionId || resolveInteractiveMappedId(task.cli, sessionId) === nativeSessionId);
  if ((!bound && restoredTabId) || (bound && (bound.cli !== task.cli || !bound.tabId
    || bound.sessionId !== task.sessionId || busy(bound.tabId)))) return false;
  if (ensureConversationTabs().tabs.some((tab) => busy(tab.id) && (
    isOriginalSession(getConversationTabSessionIdForCli(tab, task.cli))
    || resolveConversationTabLoopContext(tab).loopTaskId === task.id))) return false;
  if (loopSubtaskAutoCompactions.has(task.cli, task.sessionId) || loopSubtaskAutoCompactions.has(task.cli, nativeSessionId)) return false;
  return ![...interactiveRunsByTabId.values()].some((run) => run.cli === task.cli && !run.stopped
    && isOriginalSession(run.sessionId));
}

async function restoreOriginalLoopRuntime(task: LoopTaskRecord, options?: LoopOriginRestoreOptions): Promise<{
  ok: boolean;
  target?: { tabId: string | null; cli: CliName };
  isOriginalTargetCurrent?: () => boolean;
  codexConfigEvidence?: CodexRuntimeConfigEvidence;
  message?: string;
}> {
  const profile = normalizeLoopTaskOriginProfile(task.originProfile);
  const originalTab = options?.originalTabId ? getConversationTabById(options.originalTabId) : undefined;
  if (!profile) {
    return { ok: false, message: t("loopGroupChatChat.originalRuntimeUnavailable") };
  }
  try {
    const config = await configService.getConfigById(task.cli, profile.configId);
    if (!config) {
      return { ok: false, message: t("loopGroupChatChat.originalConfigMissing", { configId: profile.configId }) };
    }
    let isRestoredApplicationCurrent: (() => boolean) | undefined;
    let codexConfigEvidence: CodexRuntimeConfigEvidence | undefined;
    const applied = await applyConfigById(task.cli, profile.configId, options?.configLockRecovery
      ? { codexReadback: {
          workingDirectory: resolveWorkspaceCwd(),
          onApplied: (isCurrent, evidence) => {
            isRestoredApplicationCurrent = isCurrent;
            codexConfigEvidence = evidence;
          },
        } }
      : { reuseActiveProfile: true });
    if (applied !== "applied") {
      return { ok: false, message: t("loopGroupChatChat.originalConfigMissing", { configId: profile.configId }) };
    }
    if (options?.configLockRecovery && !isConfigLockResumeSessionAvailable(task, options.originalTabId)) {
      return { ok: false, message: t("loopGroupChatChat.originalRuntimeUnavailable") };
    }
    const prepared = options?.configLockRecovery
      ? options.originalTabId ? resolvePromptRunTarget(options.originalTabId) : resolveLoopMainPromptTarget(task, { createIfMissing: true })
      : options?.newTaskTabId ? resolvePromptRunTarget(options.newTaskTabId)
      : prepareLoopOriginContinuationTarget(task, {
        reuseSharedMainSession: options?.reuseSharedMainSession,
        recoverInterruptedTaskMainSession: task.status === "stopped" && task.runtimeInterrupted === true && !task.userStopSource,
      });
    if (!prepared?.tabId) {
      return { ok: false, message: t("loopGroupChatChat.continueUnavailable") };
    }
    const preparedTab = originalTab ?? getConversationTabById(prepared.tabId);
    const mappedSessionId = task.sessionId ? resolveInteractiveMappedId(task.cli, task.sessionId) : null;
    const isOriginalTargetCurrent = options?.configLockRecovery ? () => {
      if (!isRestoredApplicationCurrent?.() || configApplyQueue.isApplying(task.cli)
        || isExtensionDeactivating || task.workspaceKey !== activeWorkspaceKey || !preparedTab
        || getConversationTabById(prepared.tabId) !== preparedTab || preparedTab.cli !== task.cli
        || getConversationTabSessionIdForCli(preparedTab, task.cli) !== task.sessionId
        || (task.sessionId && resolveInteractiveMappedId(task.cli, task.sessionId) !== mappedSessionId)) return false;
      const context = resolveConversationTabLoopContext(preparedTab);
      return context.taskRole !== "subtask" && (!context.loopTaskId || context.loopTaskId === task.id);
    } : undefined;
    await switchVisibleConversationTabForLoop(prepared.tabId);
    const routes = task.schedulingMode === "event_driven"
      ? task.loopSubtaskMode === "split" || (!task.loopSubtaskMode && task.modelRouting?.subtaskFrontend)
        ? [task.modelRouting?.subtask, task.modelRouting?.subtaskFrontend]
        : [task.modelRouting?.subtaskFullstack ?? task.modelRouting?.subtask]
      : [task.modelRouting?.subtask];
    for (const route of routes) {
      if (!route?.cli || route.cli === task.cli) continue;
      if (!route.configId) {
        return { ok: false, message: "目标 CLI 没有可用配置，不能派发子任务。" };
      }
      const childConfig = await configService.getConfigById(route.cli, route.configId);
      if (!childConfig || await applyConfigById(route.cli, route.configId, { reuseActiveProfile: true }) !== "applied") {
        return { ok: false, message: t("loopGroupChatChat.originalConfigMissing", { configId: route.configId }) };
      }
    }
    return { ok: true, target: { tabId: prepared.tabId, cli: task.cli }, isOriginalTargetCurrent, codexConfigEvidence };
  } catch (error) {
    return { ok: false, message: errorToMessage(error) };
  }
}

const loopModelSwitchOpenCodeOptions = new Map<string, LoopModelSwitchOption[]>();
const loopModelSwitchResumeCoordinator = createLoopModelSwitchResumeCoordinator({
  readTask: readLoopTaskRecord,
  updateTask: updateLoopTaskRecord,
  resumeEventDrivenSubtasks: (taskId) => getLoopPlusOrchestrationHost().resumeInterruptedSubtasks(taskId),
  hasClassicController: (taskId) => loopOrchestrationOwnership.getCount(taskId) > 0,
  waitForClassicIdle: async (taskId) => {
    const host = requireLoopOrchestrationHost();
    if (readLoopTaskRecord(taskId)?.status === "stopped") host.wakeClassicLoop(taskId);
    if (!host.resumeWaitingBatch(taskId)) await loopOrchestrationOwnership.waitForIdle(taskId);
  },
  isSubtaskRunning: (taskId, subtaskId) => {
    if (requireLoopOrchestrationHost().isSubtaskRunning(taskId, subtaskId)) return true;
    return ensureConversationTabs().tabs.some((tab) => {
      const context = resolveLoopSubtaskConversationContext(tab.cli, tab.id);
      return context?.taskId === taskId && context.subtaskId === subtaskId && isTabRunActive(tab.id);
    });
  },
  isSubtaskManaged: (taskId, subtaskId) => requireLoopOrchestrationHost().isSubtaskRunning(taskId, subtaskId),
  runClassicSubtask: async (task, subtask) => {
    const target = resolveLoopMainPromptTarget(task, { createIfMissing: true });
    if (!target) throw new Error("无法恢复主任务会话，请重新打开任务后重试。");
    const profile = task.originProfile;
    return requireLoopOrchestrationHost().runLoopSubtaskWithRetry({
      input: applyLoopModelRoutingToPrompt({
        displayPrompt: t("run.hiddenContinuePrompt"),
        modelPrompt: task.rootPrompt,
        contextTags: [],
        loopMainThinkingMode: profile?.mainThinkingMode,
        loopSubtaskThinkingMode: profile?.subtaskThinkingMode,
      }, task.modelRouting, task.originProfile),
      target,
      task,
      round: task.currentRound,
      subtask,
      switchVisible: false,
    });
  },
  onError: (error) => { void vscode.window.showWarningMessage(errorToMessage(error)); },
});
const appendLoopSupplementToRun = createLoopSupplementAppender({
  runs: interactiveRunsByTabId,
  getTab: getConversationTabById,
  getMainTaskId: tab => {
    const context = resolveConversationTabRunContext(tab);
    return context.taskRole === "main" ? context.loopTaskId : null;
  },
  readTask: readLoopTaskRecord,
  workspaceKey: () => activeWorkspaceKey,
});
let loopPeerCommunication: ReturnType<typeof createLoopPeerCommunicationRuntime> | undefined;
const loopGroupChatChatPanelCoordinator = createLoopGroupChatPanelCoordinator({
  readPeerCommunication: scope => loopPeerCommunication?.readPeerCommunication(scope) ?? { ...scope, messages: [], progress: [] },
  exportTaskLogs: async (task, readCurrentTask) => {
    const prefix = task.schedulingMode === "event_driven" ? "Loop-plus" : "Loop";
    const taskName = sanitizePathSegment(task.id, "task").slice(0, 64);
    const selection = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), `${prefix}-${taskName}-日志.zip`)),
      title: "导出任务日志",
      saveLabel: "导出",
      filters: { "ZIP 压缩包": ["zip"] },
    });
    if (!selection) return;
    const current = readCurrentTask();
    if (!current) {
      void vscode.window.showWarningMessage("任务状态或群聊已变化，请刷新后重新导出。");
      return;
    }
    if (selection.scheme !== "file") {
      void vscode.window.showWarningMessage("请选择本地文件位置保存日志。");
      return;
    }
    const destination = selection.fsPath;
    const { replay } = await exportLoopTaskLogArchive(current, readTaskStore().runs, destination);
    const replayNote = replay === "recorded" ? ""
      : replay === "historical" ? "。回放来自仍留存的历史 CLI 日志" : "。当前没有可导出的回放记录";
    void vscode.window.showInformationMessage(`任务日志已导出到 ${destination}${replayNote}`);
  },
  getGlobalDispatchLimit: () => getGlobalLoopPlusDecisionSubtaskMax(),
  notifyDispatchLimitChanged: (taskId) => {
    loopPlusRuntimeAdapter?.host().notifyDispatchLimitChanged(taskId);
    loopOrchestrationHost?.wakeClassicLoop(taskId);
  },
  prepareModelSwitchOptions: async (task) => {
    if (task.cli !== "opencode" && !Object.values(task.modelRouting ?? {}).some((route) => route?.cli === "opencode")) return;
    const configId = getActiveConfigIdForCli("opencode");
    if (!configId) return;
    try {
      const config = await configService.getConfigById("opencode", configId);
      const parsed = parseOpenCodeConfigModels(config?.content ?? "{}");
      loopModelSwitchOpenCodeOptions.set(configId, parsed.candidates.map((candidate) => ({ value: candidate.value, label: candidate.label })));
    } catch {
      loopModelSwitchOpenCodeOptions.set(configId, []);
    }
  },
  getExtensionUri: () => extensionUri,
  getMessageLimit: () => normalizeChatMessageLimit(readToolSettings().loopGroupChatMessageLimit, LOOP_GROUP_CHAT_MESSAGE_LIMIT_DEFAULT),
  panelsByTaskId: loopGroupChatChatPanelsByTaskId,
  normalizeTaskId: normalizeLoopTaskId,
  normalizeSupplementalRequirement: normalizeLoopSupplementalRequirement,
  appendSupplementalRequirement: appendLoopSupplementalRequirement,
  appendSupplementalRequirementToCommunication: appendLoopSupplementalRequirementToCommunication,
  readTaskRecord: (taskId, binding) => {
    if (binding) {
      if (binding.taskId !== taskId || binding.workspaceKey !== activeWorkspaceKey) return null;
      // The restored editor already has an exact persisted source. Seed the ordinary
      // runtime lookup through its identity gate before any main-tab activation.
      return readKnownOrdinaryLoopTaskRecord(taskId, binding);
    }
    return readLoopTaskRecord(taskId, { skipLegacyMigration: true });
  },
  readDisplaySnapshot: (taskId, binding) => {
    const mainTab = binding ? undefined : ensureConversationTabs().tabs.find(tab =>
      !tab.loopSubtaskId && !tab.loopReview && (tab.loopTaskId === taskId || tab.pendingLoopMainTaskId === taskId));
    const source = binding ?? (mainTab && { workspaceKey: activeWorkspaceKey, cli: mainTab.cli,
      sessionId: getConversationTabSessionIdForCli(mainTab, mainTab.cli) });
    const task = readKnownOrdinaryLoopTaskRecord(taskId, source, true);
    return task?.workspaceKey === activeWorkspaceKey ? task : null;
  },
  reconcileInterruptedTask: task => reconcileUnownedLoopTask(task, "group-chat"),
  recoverLoopOwner: (task, isCurrent) => recoverLoopOwner(task, loopPlusHostOwnership,
    () => !isExtensionDeactivating && task.workspaceKey === activeWorkspaceKey && isCurrent(),
    buildProcessLabel(task.cli, task.sessionId), async message => {
      const action = "请求原宿主退出并继续";
      return await vscode.window.showWarningMessage(message, { modal: true }, action) === action;
    }),
  hasForeignLoopPlusClaim: loopPlusHostOwnership.hasForeignClaim,
  recordPromptHistory,

  updateTaskRecord: updateLoopTaskRecord,
  listTaskStoreFiles: listLoopTaskStoreFiles,
  readTaskStoreTasks: (filePath) => readLoopTaskStore(filePath).tasks,
  collectRunningTaskIds: collectRunningLoopTaskIds,
  readTextFileIfNonEmpty,
  readGroupChatHistory: async (file) => {
    try {
      return (await fs.promises.readFile(file, "utf8")).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  fileExists: (filePath) => fs.existsSync(filePath),
  writeTextFileEnsuringDir,
  getActiveSubtaskIds: getActiveLoopSubtaskIds,
  getLiveSubtaskRuns: getLiveLoopSubtaskRuns,
  getRunningSubtaskTabs,
  getClassicLaunchDependencies: id => loopOrchestrationHost?.getClassicLaunchDependencies(id),
  getActiveMainActivity: (task, tabId) => {
    const compaction = loopMainQuestionQueue.getActiveCompaction(tabId);
    if (compaction?.taskId === task.id && !compaction.controller.signal.aborted) return "compacting";
    return task.schedulingMode === "event_driven"
      ? loopPlusRuntimeAdapter?.host().getActiveMainActivity(task.id, tabId)
      : loopOrchestrationHost?.getActiveMainActivity(task.id, tabId);
  },
  getWaitingSplitEventIds: (taskId) => loopPlusRuntimeAdapter?.host().getWaitingSplitEventIds(taskId) ?? [],
  getActiveSplitEventId: (taskId) => loopPlusRuntimeAdapter?.host().getActiveSplitEventId(taskId),
  getActiveReviewEventIds: (taskId) => loopPlusRuntimeAdapter?.host().getActiveReviewEventIds(taskId) ?? [],
  getParallelReviewProgress: taskId => loopPlusRuntimeAdapter?.host().getParallelReviewProgress(taskId),
  getParallelReviewPhase: (taskId) => loopPlusRuntimeAdapter?.host().getParallelReviewPhase(taskId),
  supportsParallelReview: supportsLoopPlusCloneReview,
  parallelReviewEnabled: () => readToolSettings().loopPlusCloneReviewEnabled !== false,
  setParallelReviewEnabled: enabled => updateStoredToolSettings({ loopPlusCloneReviewEnabled: enabled }),
  buildCompletedConclusionAndSummaryMarkdown: buildLoopCompletedConclusionAndSummaryMarkdown,
  resolveMainPromptTarget: resolveLoopMainPromptTarget,
  createNewMainPromptTarget: (cli) => {
    addConversationTab(cli, null);
    const tabId = getActiveConversationTabId();
    return tabId ? resolvePromptRunTarget(tabId) : null;
  },
  resolveSubtaskConversationTabId: (task, subtaskId) => findRunningLoopSubtaskConversationTabId(
    { taskId: task.id, subtaskId },
    {
      getTabs: () => ensureConversationTabs().tabs,
      resolveContext: (tab) => resolveLoopSubtaskConversationContext(tab.cli, tab.id),
      isTabRunActive: isLoopSubtaskTabRunActive,
    },
  ),
  revealPanelView,
  switchVisibleConversationTabForLoop: async (tabId) => {
    if (tabId) {
      await switchVisibleConversationTabForLoop(tabId);
    }
  },
  isTabRunActive,
  getMainCompaction: (tabId) => {
    const flight = loopMainQuestionQueue.getCompaction(tabId);
    const tab = flight && tabId ? getConversationTabById(tabId) : undefined;
    if (!flight || !tab || !tabId) return;
    const workspace = activeWorkspaceKey;
    const cli = tab.cli;
    const sessionId = getConversationTabSessionIdForCli(tab, cli);
    return { ready: flight.ready, isTargetCurrent: () => !isExtensionDeactivating && activeWorkspaceKey === workspace
      && getConversationTabById(tabId) === tab && tab.cli === cli && getConversationTabSessionIdForCli(tab, cli) === sessionId };
  },
  hasMainCompactionForTask: loopMainQuestionQueue.hasCompactionForTask,
  getActiveConfigIdForCli,
  getSelectedCliModel,
  getSelectedLoopCliModel,
  getSelectedLoopSubtaskCli,
  getSelectedLoopFrontendCli,
  getSelectedLoopFullstackCli,
  getSelectedLoopSubtaskMode,
  getLoopRoleExplicitModel,
  getLoopModelSwitchOptions: (cli, role, configId) => {
    if (cli === "opencode") {
      return configId ? loopModelSwitchOpenCodeOptions.get(configId) ?? [] : [];
    }
    const state = buildModelState({ [cli]: configId });
    const options = state.loopOptionsByCli?.[cli]?.[role] ?? [];
    const labels = state.labelsByCli?.[cli] ?? {};
    const result = options.map((model) => ({ value: model, label: labels[model] || model }));
    return cli === "claude" || (cli === "codex" && !state.configuredDefaultByCli?.codex)
      ? [{ value: "", label: "默认" }, ...result] : result;
  },
  getSelectedLoopThinkingMode,
  getLoopModelSwitchThinkingOptions: (cli, model, configId) => {
    if (cli === "pi") {
      return (buildModelState({ pi: configId }).piLoopThinkingOptionsByModel?.[model] ?? [])
        .map((value) => ({ value, label: value }));
    }
    if (cli === "dsh") {
      return (buildModelState({ [cli]: configId }).dshReasoningOptionsByModel?.[model] ?? [])
        .map((value) => ({ value, label: value }));
    }
    return getLoopModelSwitchThinkingOptions(cli);
  },
  captureCurrentLoopOriginProfile: ({ cli, configId, mainModel, subtaskModel, subtaskCli, subtaskConfigId, subtaskThinkingMode, frontendModel, frontendCli, frontendConfigId, fullstackModel, fullstackCli, fullstackConfigId, subtaskFrontendThinkingMode, subtaskFullstackThinkingMode }) => captureLoopOriginProfile({
    cli,
    configId,
    mainModel,
    subtaskModel,
    subtaskCli,
    subtaskConfigId,
    subtaskThinkingMode,
    frontendModel,
    frontendCli,
    frontendConfigId,
    fullstackModel,
    fullstackCli,
    fullstackConfigId,
    subtaskFrontendThinkingMode,
    subtaskFullstackThinkingMode,
  }) ?? null,
  restoreOriginalLoopRuntime,
  isConfigLockResumeSessionAvailable,
  readConfigLockResumeTask: (taskId, taskStoreFile) => {
    if (readLoopTaskRecord(taskId, { skipLegacyMigration: true })?.taskStoreFile !== taskStoreFile) return null;
    const read = readLoopTaskStoreResult(taskStoreFile, true, true);
    if (!read.ok) return null;
    const matches = read.store.tasks.filter((task) => task.id === taskId);
    return matches.length === 1 && matches[0].taskStoreFile === taskStoreFile ? matches[0] : null;
  },
  resumeLoopSubtasks: (taskId, resumeMain) => loopModelSwitchResumeCoordinator.resume(taskId, resumeMain),
  runLoopPrompt: async (input, options) => {
    if (!options.classicResumeSource) return runLoopPrompt(input, options);
    let started = false;
    await runLoopPrompt(input, {
      ...options,
      onTaskStarted: () => { started = true; options.onTaskStarted?.(); },
    });
    if (!started) throw new Error("主任务未启动。请检查原窗口和会话状态后重试。");
  },
  stopRunsForTask: (id, compactionOnly) => stopLoopRunsForTask(id, "group-chat", compactionOnly),
  markTaskStoppedByUser: markLoopTaskStoppedByUser,
  notifyLoopPlusUserMessage: (taskId, text) => getLoopPlusOrchestrationHost().submitUserMessage(taskId, text),
  submitLoopPlusSupplement: (taskId, text) => getLoopPlusOrchestrationHost().submitSupplementalRequirement(taskId, text),
  appendSupplementToActiveMain: (taskId, text) => {
    const task = readLoopTaskRecord(taskId);
    if (task?.schedulingMode === "event_driven") {
      return getLoopPlusOrchestrationHost().appendSupplementToCurrentMain(taskId, text, appendLoopSupplementToRun);
    }
    return loopOrchestrationHost?.appendSupplementToCurrentMain(taskId, text, appendLoopSupplementToRun) ?? Promise.resolve(false);
  },
  cancelClassicSubtask: (taskId, subtaskId) => requireLoopOrchestrationHost().cancelClassicSubtask(taskId, subtaskId),
  resolveResumableSubtaskSession: (task, subtaskId, round, attemptId) => resolvePanelSubtaskSessionToken(task, subtaskId, round, attemptId),
  resumeInterruptedSubtask: (task, input) => {
    const current = readLoopTaskRecord(task.id, { skipLegacyMigration: true });
    if (!current || activeWorkspaceKey !== task.workspaceKey || current.workspaceKey !== task.workspaceKey
      || current.taskStoreFile !== task.taskStoreFile || current.createdAt !== task.createdAt
      || resolvePanelSubtaskSessionToken(current, input.subtaskId, input.round, input.attemptId) !== input.sessionToken) return false;
    if (current.schedulingMode === "event_driven") {
      return Boolean(input.attemptId && getLoopPlusOrchestrationHost().resumeInterruptedSubtask(current.id, input.subtaskId, input.attemptId));
    }
    if (input.attemptId) return false;
    return loopModelSwitchResumeCoordinator.resumeSubtask(current.id, input.subtaskId, input.round);
  },
  wakeClassicLoop: (taskId) => requireLoopOrchestrationHost().wakeClassicLoop(taskId),
  readLoopPlusAcceptancePlans: () => buildLoopPlusAcceptancePlansPanelValue(workspaceSettings),
  readLoopPlusAcceptancePlanSelection: () => buildLoopPlusAcceptancePlanSelectionPanelValue(workspaceSettings),
  saveLoopPlusAcceptancePlan: (input) => saveLoopPlusAcceptancePlan(createAcceptancePlanSettingsHost(), input),
  selectLoopPlusAcceptancePlan: (planId) => selectLoopPlusAcceptancePlan(createAcceptancePlanSettingsHost(), planId),
  deleteLoopPlusAcceptancePlan: (planId) => deleteLoopPlusAcceptancePlan(createAcceptancePlanSettingsHost(), planId),
  applyLoopPlusAcceptancePlan: (taskId, plan) => getLoopPlusOrchestrationHost().applyAcceptancePlan(taskId, plan),
  askMainModel: async (task, question, hooks) => {
    const signal = hooks?.signal;
    const isAborted = () => isExtensionDeactivating || signal?.aborted === true || hooks?.isAborted?.() === true;
    if (isAborted()) return { status: "stopped" };
    let target = resolveLoopMainPromptTarget(task, { createIfMissing: false });
    if (!target && task.sessionId) {
      target = resolveLoopMainPromptTarget(task, { createIfMissing: true });
    }
    const ask = () => askLoopMainModelSession({
      question,
      modelPrompt: [t("loopGroupChatChat.askModelPrompt", { question }), runningSubtaskTabsPrompt(getRunningSubtaskTabs(task.id))].join("\n"),
      target,
      isTabRunActive,
      readMessages: (promptTarget) => {
        const tab = getConversationTabById(promptTarget.tabId);
        const sessionId = tab
          ? getConversationTabSessionIdForCli(tab, promptTarget.cli)
          : promptTarget.sessionId;
        if (sessionId) {
          return loadSessionMessages(promptTarget.cli, sessionId);
        }
        return getPendingSessionDraft(promptTarget.tabId, promptTarget.cli).messages;
      },
      runPrompt: async (input, options) => {
        const main = target && task.schedulingMode === "event_driven" && supportsLoopPlusCloneReview(target.cli)
          && readToolSettings().loopPlusCloneReviewEnabled !== false
          ? readLoopTaskRecord(task.id, { waitForIdentityLock: true }) : null;
        const identity = main?.status === "running" && target
          ? loopPlusReviewRoutes.readIdentity(main, target) : undefined;
        let questionInput: PromptRunInput = input;
        if (main && target && identity?.model) {
          const thinking = main.originProfile?.mainThinkingMode ?? loopPlusReviewRoutes.readRoute(main, target)?.route.thinking;
          const configId = main.modelRouting?.main.configId ?? main.originProfile?.configId;
          questionInput = { ...input, loopPlusReviewBinding: true, model: identity.model, thinkingModeOverride: thinking,
            executionProfile: buildConversationExecutionProfile(configId, identity.model, thinking) };
        }
        const execute = (runOptions: RunPromptOptions) => runPrompt(questionInput, { ...runOptions, mainQueueOwned: true });
        if (!signal) return execute(options);
        let stop: (() => void) | undefined;
        const abort = () => stop?.();
        signal.addEventListener("abort", abort, { once: true });
        try {
          await execute({
            ...options,
            registerQuestionRun: (runId) => {
              const tabId = options.targetTabId;
              stop = () => {
                const interactive = interactiveRunsByTabId.get(tabId);
                if (interactive?.runId === runId) interactive.stop();
                else if (parallelRunsByTabId.get(tabId)?.runId === runId) stopParallelRunForTab(tabId);
                else if (getPrimaryRunTabId() === tabId && primaryPromptRunController.activeRunId === runId) stopActiveRun();
              };
              if (signal.aborted) stop();
            },
          });
        } finally { signal.removeEventListener("abort", abort); }
      },
      onProgress: hooks?.onProgress,
      onStarted: hooks?.onStarted,
      isAborted,
      unavailableMessage: t("loopGroupChatChat.askUnavailable"),
      busyMessage: t("loopGroupChatChat.askBusy"),
      emptyMessage: t("loopGroupChatChat.askEmpty"),
      failedMessage: (detail) => t("loopGroupChatChat.askFailed", { detail }),
    });
    if (!target) {
      return ask();
    }
    return await loopMainSessionActivity.track({ cli: target.cli, sessionId: target.sessionId }, async () => {
      const result = await loopMainQuestionQueue.runQuestion(target.tabId, {
      isAborted,
      signal,
      canRun: () => {
        if (isAborted() || isTabRunActive(target.tabId) || promptRunHandoff.isBusy(target.tabId)) return false;
        const latest = readLoopTaskRecord(task.id);
        const currentTarget = latest ? resolveLoopMainPromptTarget(latest, { createIfMissing: false }) : null;
        const currentTab = currentTarget?.tabId === target.tabId ? getConversationTabById(target.tabId) : null;
        const currentContext = currentTab ? resolveConversationTabLoopContext(currentTab) : null;
        const resumedOnOriginalMainTab = Boolean(latest && currentTarget && currentTab
          && currentTarget.tabId === target.tabId && currentTarget.cli === target.cli
          && latest.sessionId && currentTarget.sessionId === latest.sessionId
          && currentContext?.taskRole === "main" && currentContext.loopTaskId === latest.id);
        if (!latest || latest.id !== task.id || latest.workspaceKey !== task.workspaceKey || latest.workspaceKey !== activeWorkspaceKey
          || hasRetiredDepartmentIdentity(latest)
          || !currentTarget || currentTarget.tabId !== target.tabId || currentTarget.cli !== target.cli
          || (latest.taskStoreFile !== task.taskStoreFile && !resumedOnOriginalMainTab)
          || (target.sessionId && currentTarget.sessionId !== target.sessionId && !resumedOnOriginalMainTab)) {
          throw new Error(t("loopGroupChatChat.askUnavailable"));
        }
        return true;
      },
      }, ask);
      return result ?? { status: "stopped" };
    });
  },
  readAskThread: (task) => {
    const dir = task.communicationDir.trim();
    if (!dir) {
      return createEmptyLoopAskThread();
    }
    return readLoopAskThreadFile(loopAskThreadPath(dir));
  },
  writeAskThread: (task, thread) => {
    const dir = task.communicationDir.trim();
    if (!dir) {
      return;
    }
    writeLoopAskThreadFile(loopAskThreadPath(dir), thread);
  },
  postPanelState,
  getActiveConversationTaskId: () => (
    normalizeLoopTaskId(primaryPromptRunController.activeTaskRun?.loopTaskId)
      ?? resolveActiveConversationLoopTaskId()
  ),
  showInformationMessage: (message) => { void vscode.window.showInformationMessage(message); },
  showWarningMessage: (message) => { void vscode.window.showWarningMessage(message); },
  logEvent: (event, payload) => { void logEssential(event, payload).catch(() => undefined); },
  pickTask: pickLoopGroupChatTask,
  groupChatRecovery: {
    workspaceKey: () => activeWorkspaceKey,
    retryLock: retryExitedLoopTaskLock,
    confirm: async (message, action) => await vscode.window.showWarningMessage(message, action) === action,
    readIssue: (taskId) => {
      const status = inspectLoopTaskIdentityOwnership(taskId);
      if (status === "identity-lock-present") return "任务目录仍有事务锁。请等待写入完成，或核实持锁窗口后重试。";
      if (status === "identity-catalog-unavailable") return "任务身份目录尚未提交或无法读取，请核实目录状态后重试。";
      return "请确认原工作区的任务记录仍然可用。";
    },
  },
  confirmNewTaskContinue: async (message) => await vscode.window.showWarningMessage(
    message,
    { modal: true },
    "新任务继续",
  ) === "新任务继续",
  t,
});

async function openLoopGroupChatPanel(arg?: unknown, options?: { focus?: boolean }): Promise<void> {
  await loopGroupChatChatPanelCoordinator.open(arg, options);
}

function normalizeLoopContinuePrompt(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || t("run.hiddenContinuePrompt");
}

function normalizeLoopContinuePromptForPrompt(value: unknown): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || null;
}

function refreshOpenLoopGroupChatPanelForTask(taskId: string): void {
  loopGroupChatChatPanelCoordinator.refreshOpenPanelForTask(taskId);
}

function resolvePanelSubtaskSessionToken(
  task: LoopTaskRecord,
  subtaskId: string,
  round: number,
  attemptId?: string,
): string | null {
  const current = readLoopTaskRecord(task.id, { skipLegacyMigration: true });
  if (!current || current.workspaceKey !== activeWorkspaceKey || current.taskStoreFile !== task.taskStoreFile
    || current.createdAt !== task.createdAt || current.currentRound !== round || current.status === "completed"
    || current.userStopSource || current.pendingClarification) return null;
  const subtask = current.subTasks.find(item => item.id === subtaskId);
  const activeIds = new Set(current.activeSubtaskIds ?? (current.activeSubtaskId ? [current.activeSubtaskId] : []));
  if (!subtask || (subtask.status !== "running" && subtask.status !== "blocked") || !activeIds.has(subtaskId)) return null;
  const binding = normalizeLoopSubtaskSession(subtask.executionSession);
  if (!binding) return null;
  const route = current.modelRouting?.subtask;
  const expectedCli = route?.cli ?? current.cli;
  const expectedConfigId = route?.configId ?? (expectedCli === current.cli ? current.originProfile?.configId ?? null : binding.configId);
  if (expectedCli !== binding.cli || expectedConfigId !== binding.configId) return null;
  if (current.schedulingMode === "event_driven") {
    if (!attemptId || current.loopPlusBlockerKind === "admin_required"
      || !getLoopPlusOrchestrationHost().canResumeInterruptedSubtask(current.id, subtaskId, attemptId)) return null;
  } else {
    if (attemptId || (current.status !== "running" && !(current.status === "stopped" && current.runtimeInterrupted === true))
      || loopOrchestrationOwnership.getCount(current.id) > 0
      || requireLoopOrchestrationHost().isSubtaskRunning(current.id, subtaskId)) return null;
  }
  for (const tab of ensureConversationTabs().tabs) {
    const context = resolveLoopSubtaskConversationContext(tab.cli, tab.id);
    if (context?.taskId === current.id && context.subtaskId === subtaskId && isTabRunActive(tab.id)) return null;
  }
  let context;
  try {
    context = resolveLoopSubtaskConversationContextFromMessages(loadSessionMessages(binding.cli, binding.sessionId));
  } catch {
    return null;
  }
  if (!context || context.taskId !== current.id || context.subtaskId !== subtaskId || context.round !== round
    || (attemptId && context.attemptId !== attemptId) || (!attemptId && context.attemptId)) return null;
  return createHash("sha256").update(JSON.stringify([
    current.id, current.workspaceKey, current.taskStoreFile, current.createdAt, subtaskId, round, attemptId ?? "",
    binding.cli, binding.sessionId, binding.configId,
  ])).digest("hex");
}

function resolveActiveConversationLoopTaskId(): string | null {
  const activeTab = getActiveConversationTab();
  if (!activeTab) {
    return null;
  }
  return resolveConversationTabLoopContext(activeTab).loopTaskId;
}

async function pickLoopGroupChatTask(tasks: LoopTaskRecord[]): Promise<LoopTaskRecord | null> {
  const items = tasks.map((task) => ({
    label: task.rootPrompt.split(/\r?\n/g)[0]?.slice(0, 80) || task.id,
    description: `${task.status} · ${task.cli} · ${task.id}`,
    detail: task.taskStoreFile,
    task,
  }));
  const selection = await vscode.window.showQuickPick(items, {
    placeHolder: t("loopGroupChatChat.selectTask"),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return selection?.task ?? null;
}

function listLoopGroupChatTasks(): LoopTaskRecord[] {
  return loopGroupChatChatPanelCoordinator.listGroupChatTasks();
}

function stopLoopRunsForTask(taskId: string, source?: LoopTaskUserStopSource, compactionOnly = false): void {
  if (!compactionOnly && (loopPlusRuntimeAdapter?.host().hasController(taskId)
    || readLoopTaskRecord(taskId)?.schedulingMode === "event_driven")) {
    stopLoopPlusParent(taskId, source);
  }
  if (source) {
    loopMainQuestionQueue.cancelCompactionsForTask(taskId);
    if (!compactionOnly) classicLoopOrphanWake.finish(taskId);
  }
  if (compactionOnly || !collectRunningLoopTaskIds().has(taskId)) return;

  const parallelTabIds = Array.from(parallelRunsByTabId.entries())
    .filter(([, run]) => resolveLoopConversationTabContextFromParallelRun(run).loopTaskId === taskId)
    .map(([tabId]) => tabId);
  parallelTabIds.forEach((tabId) => {
    stopParallelRunForTab(tabId);
  });

  const interactiveTabIds = Array.from(interactiveRunsByTabId.entries())
    .filter(([, run]) => resolveLoopConversationTabContextFromInteractiveRun(run).loopTaskId === taskId)
    .map(([tabId]) => tabId);
  interactiveTabIds.forEach((tabId) => {
    const run = interactiveRunsByTabId.get(tabId);
    run?.stop();
  });

  const primaryTaskId = resolvePrimaryLoopTaskId();
  if (primaryTaskId === taskId) {
    stopActiveRun();
  }
}

function resolvePrimaryLoopTaskId(): string | null {
  if (!isPrimaryRunActive()) {
    return null;
  }
  return normalizeLoopTaskId(primaryPromptRunController.activeTaskRun?.loopTaskId)
    ?? (Array.isArray(primaryPromptRunController.activeMessageTarget)
      ? resolveLoopConversationTabContextFromMessages(primaryPromptRunController.activeMessageTarget).loopTaskId
      : null);
}

function buildLoopGroupChatMessageAction(taskId: string, round?: number): ChatMessageAction {
  return loopGroupChatChatPanelCoordinator.buildMessageAction(taskId, round);
}

function buildLoopTaskNeedsReviewText(task: LoopTaskRecord): string {
  return buildLoopTaskNeedsReviewTextWithLimit(task, isLoopTaskBlockedByMainAiFailureLimit);
}

function buildLoopSubtaskRetryText(taskId: string, subtaskId: string, retryCount: number): string {
  return buildLoopSubtaskRetryTextWithLimit(
    taskId,
    subtaskId,
    retryCount,
    LOOP_SUBTASK_RETRY_MAX_RETRIES,
  );
}

function ensureLoopMainSubChatTranscript(task: LoopTaskRecord): string {
  return ensureLoopMainSubChatTranscriptWithDeps(task, {
    collectRunningLoopTaskIds,
    readTextFileIfNonEmpty,
    fileExists: (filePath) => fs.existsSync(filePath),
    writeTextFileEnsuringDir,
    getActiveLoopSubtaskIds,
    buildLoopCompletedConclusionAndSummaryMarkdown,
    t,
  });
}

const promptRunModelsHost = createPromptRunModelsHost({
  getActiveConfigIdForCli,
  getSelectedCliModel,
  getSelectedLoopCliModel,
  getSelectedLoopThinkingMode,
  normalizeThinkingModeForCli,
  getEffectiveThinkingMode,
  isThinkingMode,
  resolveOpenCodeRoleModelsForConfig,
});

function resolvePromptRunModelForRole(input: PromptRunInput, role: LoopTaskRole): string | undefined {
  return promptRunModelsHost.resolvePromptRunModelForRole(input, role);
}

function resolvePromptRunThinkingModeForRole(
  input: PromptRunInput,
  cli: CliName,
  role: LoopTaskRole,
  model: string | undefined,
  options: { configId?: string | null } = {},
): ThinkingMode | undefined {
  return promptRunModelsHost.resolvePromptRunThinkingModeForRole(input, cli, role, model, options);
}

async function hydrateOpenCodePromptRoleModels(input: PromptRunInput, cli: CliName): Promise<PromptRunInput> {
  return promptRunModelsHost.hydrateOpenCodePromptRoleModels(input, cli);
}

function logCliStartup(payload: {
  cli: CliName;
  cwd?: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  mode: "one-shot" | "interactive";
}): void {
  void logEssential("cli-startup", payload);
}

function isPrimaryRunActive(): boolean {
  return Boolean(primaryPromptRunController.activeRunId && (primaryPromptRunController.activeProcess || primaryPromptRunController.activeInteractiveStop));
}

function getPrimaryRunTabId(): string | null {
  if (!isPrimaryRunActive()) {
    return null;
  }
  return primaryPromptRunController.activeTabIdForRun;
}

function hasAnyTaskRunning(): boolean {
  return isPrimaryRunActive() || parallelRunsByTabId.size > 0 || interactiveRunsByTabId.size > 0
    || piAutoCompactionRuns.size > 0 || conversationTabStore.tabs.some(tab => tab.loopReview?.running)
    || promptAutoRepairController.hasRepairingRuns();
}

function tabRunActivity(tabId: string | null) {
  if (!tabId) return null;
  if (parallelRunsByTabId.has(tabId)) return "parallel";
  if (interactiveRunsByTabId.has(tabId)) return "interactive";
  const piCompaction = piAutoCompactionRuns.get(tabId);
  if (piCompaction && !piCompaction.closingTab) return "contextCompaction";
  if (promptAutoRepairController.isRepairing(tabId)) return "repair";
  return getPrimaryRunTabId() === tabId ? "primary" : null;
}

function isTabRunActive(tabId: string | null): boolean {
  return loopSubtaskTabStartupTracker.isStarting(tabId) || tabRunActivity(tabId) !== null
    || conversationTabStore.tabs.some(tab => tab.id === tabId && tab.loopReview?.running);
}

function isLoopSubtaskTabRunActive(tabId: string): boolean {
  // Post-run compaction keeps the Tab busy without owning a subtask invocation.
  if (promptAutoRepairController.isRepairing(tabId)) return true;
  const interactive = interactiveRunsByTabId.get(tabId);
  if (interactive) return !interactive.stopped && !interactive.terminal;
  const parallel = parallelRunsByTabId.get(tabId);
  const primary = getPrimaryRunTabId() === tabId;
  const process = parallel?.process ?? (primary ? primaryPromptRunController.activeProcess : null);
  if (!process) return primary;
  return !parallel?.stopped && !isLoopSubtaskProcessLost(process);
}

function getLiveLoopSubtaskRuns(taskId: string) {
  const runs = [...parallelRunsByTabId.values(), ...interactiveRunsByTabId.values()]
    .filter(run => run.taskRole === "subtask" && run.loopTaskId === taskId && !run.stopped && isLoopSubtaskTabRunActive(run.tabId));
  const primaryTabId = getPrimaryRunTabId();
  const primary = primaryPromptRunController.activeTaskRun;
  return primaryTabId && primary?.taskRole === "subtask" && primary.loopTaskId === taskId && isLoopSubtaskTabRunActive(primaryTabId)
    ? [{ ...primary, tabId: primaryTabId }, ...runs] : runs;
}

function getRunningSubtaskTabs(taskId: string): RunningSubtaskTab[] {
  const tabs = ensureConversationTabs().tabs;
  const byId = new Map(tabs.filter(tab => !tab.loopReview).map(tab => [tab.id, tab]));
  const result = new Map<string, RunningSubtaskTab>();
  for (const run of getLiveLoopSubtaskRuns(taskId)) {
    const tab = byId.get(run.tabId);
    const context = tab ? resolveLoopSubtaskConversationContext(tab.cli, tab.id) : null;
    if (run.loopSubtaskId && context?.taskId === taskId && context.subtaskId === run.loopSubtaskId
      && context.attemptId === run.loopAttemptId) {
      result.set(run.tabId, { tabId: run.tabId, subtaskId: run.loopSubtaskId, attemptId: run.loopAttemptId });
    }
  }
  for (const tab of byId.values()) {
    if (result.has(tab.id) || !promptAutoRepairController.isRepairing(tab.id)) continue;
    const context = resolveLoopSubtaskConversationContext(tab.cli, tab.id);
    if (context?.taskId === taskId) result.set(tab.id, { tabId: tab.id, subtaskId: context.subtaskId, attemptId: context.attemptId });
  }
  return [...result.values()];
}

function hasActiveLoopSubtasks(taskId: string): boolean {
  if (getLiveLoopSubtaskRuns(taskId).length) return true;
  return ensureConversationTabs().tabs.some((tab) => {
    if (!isLoopSubtaskTabRunActive(tab.id)) return false;
    const context = resolveConversationTabLoopContext(tab);
    return context.taskRole === "subtask" && context.loopTaskId === taskId;
  });
}

function hasActiveLoopSubtask(taskId: string, subtaskId: string, attemptId?: string): boolean {
  if (getLiveLoopSubtaskRuns(taskId).some(run => run.loopSubtaskId === subtaskId
    && (!attemptId || !run.loopAttemptId || run.loopAttemptId === attemptId))) return true;
  return ensureConversationTabs().tabs.some(tab => {
    if (!promptAutoRepairController.isRepairing(tab.id)) return false;
    const context = resolveLoopSubtaskConversationContext(tab.cli, tab.id);
    return context?.taskId === taskId && context.subtaskId === subtaskId
      && (!attemptId || !context.attemptId || context.attemptId === attemptId);
  });
}

function resolveLoopConversationTabContextFromParallelRun(
  run?: ParallelTabRun
): LoopConversationTabContext {
  return resolveLoopRunConversationTabContext(run);
}

function resolveLoopConversationTabContextFromInteractiveRun(
  run?: InteractiveTabRun
): LoopConversationTabContext {
  return resolveLoopRunConversationTabContext(run);
}

function resolveConversationTabLoopContextForCli(
  tab: ConversationTabRecord,
  cli: CliName,
): LoopConversationTabContext {
  if (tab.loopReview && tab.cli === cli) return { taskRole: "subtask", loopTaskId: tab.loopTaskId ?? null };
  const sessionId = getConversationTabSessionIdForCli(tab, cli);
  const messages = sessionId
    ? loadSessionMessages(cli, sessionId)
    : getPendingSessionDraft(tab.id, cli).messages;
  const context = resolveLoopConversationTabContextFromMessages(messages);
  if (!context.taskRole && !sessionId && cli === tab.cli && tab.pendingLoopMainTaskId && !tab.loopSubtaskId) {
    return { taskRole: "main", loopTaskId: tab.pendingLoopMainTaskId };
  }
  return context;
}

function resolveConversationTabLoopContext(tab: ConversationTabRecord): LoopConversationTabContext {
  const primaryTabId = getPrimaryRunTabId();
  if (primaryTabId === tab.id) {
    const taskRole = primaryPromptRunController.activeTaskRun?.taskRole;
    const loopTaskId = normalizeLoopTaskId(primaryPromptRunController.activeTaskRun?.loopTaskId);
    if ((taskRole === "main" || taskRole === "subtask") && loopTaskId) {
      return {
        taskRole,
        loopTaskId,
      };
    }
  }

  const parallelContext = resolveLoopConversationTabContextFromParallelRun(parallelRunsByTabId.get(tab.id));
  if (parallelContext.taskRole && parallelContext.loopTaskId) {
    return parallelContext;
  }

  const interactiveContext = resolveLoopConversationTabContextFromInteractiveRun(interactiveRunsByTabId.get(tab.id));
  if (interactiveContext.taskRole && interactiveContext.loopTaskId) {
    return interactiveContext;
  }

  const startingSubtask = loopSubtaskTabStartupTracker.getIdentity(tab.id);
  if (startingSubtask && tab.loopTaskId === startingSubtask.taskId && tab.loopSubtaskId === startingSubtask.subtaskId) {
    return { taskRole: "subtask", loopTaskId: startingSubtask.taskId };
  }

  const liveMessages = getLiveMessagesForTab(tab.id);
  if (liveMessages) {
    const liveContext = resolveLoopConversationTabContextFromMessages(liveMessages);
    if (liveContext.taskRole && liveContext.loopTaskId) {
      return liveContext;
    }
  }

  return resolveConversationTabLoopContextForCli(tab, tab.cli);
}

function resolveConversationTabRunContext(tab: ConversationTabRecord): LoopConversationTabContext {
  if (tab.loopReview) return resolveConversationTabLoopContextForCli(tab, tab.cli);
  const loopTaskId = loopPlusRuntimeAdapter?.host().findRunningOrdinaryMainTaskId(activeWorkspaceKey, {
    tabId: tab.id, cli: tab.cli, sessionId: getConversationTabSessionIdForCli(tab, tab.cli), loopSubtaskId: tab.loopSubtaskId,
  });
  return loopTaskId ? { taskRole: "main", loopTaskId } : resolveConversationTabLoopContext(tab);
}

function collectRunningLoopTaskIds(): Set<string> {
  const runningTaskIds = loopModelSwitchResumeCoordinator.collectRunningTaskIds();
  const addTaskId = (value: unknown): void => {
    const taskId = normalizeLoopTaskId(value);
    if (taskId) {
      runningTaskIds.add(taskId);
    }
  };

  loopOrchestrationOwnership.collectTaskIds().forEach(addTaskId);
  loopPlusRuntimeAdapter?.host().collectRunningTaskIds().forEach(addTaskId);

  if (isPrimaryRunActive()) {
    const primaryTaskId = normalizeLoopTaskId(primaryPromptRunController.activeTaskRun?.loopTaskId)
      ?? (Array.isArray(primaryPromptRunController.activeMessageTarget)
        ? resolveLoopConversationTabContextFromMessages(primaryPromptRunController.activeMessageTarget).loopTaskId
        : null);
    addTaskId(primaryTaskId);
  }

  parallelRunsByTabId.forEach((run) => {
    const taskId = normalizeLoopTaskId(run.loopTaskId)
      ?? resolveLoopConversationTabContextFromMessages(run.messageTarget).loopTaskId;
    addTaskId(taskId);
  });

  classicRecoveryStarts.forEach(addTaskId);
  interactiveRunsByTabId.forEach((run) => {
    const taskId = normalizeLoopTaskId(run.loopTaskId)
      ?? resolveLoopConversationTabContextFromMessages(run.messageTarget).loopTaskId;
    addTaskId(taskId);
  });

  return runningTaskIds;
}

function reconcileUnownedLoopTask(task: LoopTaskRecord, source: "group-chat" | "tab-state"): LoopTaskRecord | null {
  if (task.status !== "running") return task;
  if (task.schedulingMode !== "event_driven") {
    if (task.routeCapabilityHold) return task;
    const taskId = task.id;
    if (isExtensionDeactivating || task.workspaceKey !== activeWorkspaceKey || hasRetiredDepartmentIdentity(task)
      || classicRecoveryStarts.has(taskId) || loopOrchestrationOwnership.getCount(taskId)) return task;

    const alreadyOwned = loopPlusHostOwnership.owns(taskId);
    let releaseClaim = false;
    const readCurrent = () => readLoopTaskRecord(taskId, { skipLegacyMigration: true });
    try {
      if (!alreadyOwned) {
        // Acquisition can reclaim a marker only when its recorded host process has exited.
        if (!loopPlusHostOwnership.acquire(taskId)) return task;
        releaseClaim = true;
      }
      const current = readCurrent();
      if (!current || !isSameLoopOrphanNoticeTask(task, current)) return task;
      if (current.status !== "running" || current.updatedAt !== task.updatedAt || current.userStopSource) return current;

      // Let the existing patrol settle receipts and reserve its wake before interrupting the parent.
      loopOrchestrationHost?.checkWaitingTasks();
      const latest = readCurrent();
      if (!latest || !isSameLoopOrphanNoticeTask(current, latest)) return current;
      if (latest.status !== "running" || latest.updatedAt !== current.updatedAt || latest.userStopSource || latest.routeCapabilityHold
        || classicRecoveryStarts.has(taskId) || classicLoopOrphanWake.hasPendingFor(latest) || collectRunningLoopTaskIds().has(taskId)
        || !loopPlusHostOwnership.owns(taskId) || (alreadyOwned && !classicWatchdogClaims.has(taskId))
        || latest.subTasks.some(subtask => loopOrchestrationHost?.isSubtaskRunning(taskId, subtask.id))
        || ensureConversationTabs().tabs.some(tab => (isTabRunActive(tab.id) || promptRunHandoff.isBusy(tab.id))
          && resolveConversationTabLoopContext(tab).loopTaskId === taskId)) return latest;

      const now = Date.now();
      const stopped = updateLoopTaskRecord(taskId, {
        status: "stopped",
        runtimeInterrupted: true,
        subTasks: latest.subTasks.map(subtask => subtask.status === "running"
          ? { ...subtask, status: "blocked", updatedAt: now }
          : subtask),
        updatedAt: now,
      }, { expectedOrdinaryRun: latest });
      if (stopped) {
        releaseClaim = classicWatchdogClaims.delete(taskId) || releaseClaim;
        void logInfo("loop-task-runtime-state-reconciled", {
          taskId, source, previousStatus: "running", nextStatus: stopped.status, reason: "runtime-owner-missing",
        });
        return stopped;
      }
    } catch (error) {
      void logError("loop-classic-runtime-reconcile-failed", { taskId, source, error: errorToMessage(error) });
    } finally {
      // The patrol may have passed this claim to an asynchronous main wake.
      if (releaseClaim && !classicRecoveryStarts.has(taskId) && !loopOrchestrationOwnership.getCount(taskId)) {
        loopPlusHostOwnership.release(taskId);
      }
    }
    const latest = readCurrent();
    return latest && isSameLoopOrphanNoticeTask(task, latest) ? latest : task;
  }
  if (loopPlusHostOwnership.owns(task.id)) return markLoopTaskStoppedAfterRuntimeEnded(task, { source, alreadyOwned: true });
  if (!loopPlusHostOwnership.acquire(task.id)) {
    const owner = loopPlusHostOwnership.describe(task.id);
    void logLoopPlusRecoveryDiagnostic("loop-plus-host-ownership", {
      taskId: task.id, change: "claim-rejected", pid: process.pid,
      ownerPid: owner.holderPid, lockAgeMs: owner.lockAgeMs,
    }).catch(() => undefined);
    return task;
  }
  try { return markLoopTaskStoppedAfterRuntimeEnded(task, { source, alreadyOwned: false }); }
  finally { loopPlusHostOwnership.release(task.id); }
}

function readLoopTaskRunState(
  taskId: string,
  runningTaskIds: ReadonlySet<string> = collectRunningLoopTaskIds(),
): { isRunning: boolean; status: LoopTaskRecord["status"] | null } {
  const task = readLoopTaskRecord(taskId);
  if (!task) {
    return { isRunning: runningTaskIds.has(taskId), status: null };
  }
  if (isLoopTaskRunOrphaned(task, runningTaskIds)) {
    const reconciled = reconcileUnownedLoopTask(task, "tab-state");
    return { isRunning: reconciled ? resolveLoopTaskRunControlState(reconciled, runningTaskIds).isRunning : false, status: reconciled?.status ?? null };
  }
  return { isRunning: resolveLoopTaskRunControlState(task, runningTaskIds).isRunning, status: task.status };
}

function readActiveRunForConversationTabFlow(tabId: string): { loopTaskId?: string | null } | null {
  if (!isTabRunActive(tabId)) {
    return null;
  }
  const tab = getConversationTabById(tabId);
  if (tab?.loopReview) return { loopTaskId: tab.loopTaskId };
  const interactiveRun = interactiveRunsByTabId.get(tabId);
  if (interactiveRun) {
    return { loopTaskId: interactiveRun.loopTaskId ?? null };
  }
  const parallelRun = parallelRunsByTabId.get(tabId);
  if (parallelRun) {
    return { loopTaskId: parallelRun.loopTaskId ?? null };
  }
  if (getPrimaryRunTabId() === tabId) {
    return { loopTaskId: primaryPromptRunController.activeTaskRun?.loopTaskId ?? null };
  }
  return { loopTaskId: null };
}

function reconcileRunningConversationTabs(requestedAt?: number): void {
  const runningTaskIds = collectRunningLoopTaskIds();
  const checks: ConversationTabRunningFlowCheck[] = ensureConversationTabs().tabs.map((tab) => {
    const { taskRole, loopTaskId: taskId } = resolveConversationTabRunContext(tab);
    const task = taskId ? readLoopTaskRecord(taskId) : null;
    return {
      tabId: tab.id,
      taskRole,
      loopTaskId: taskId,
      hasLoopTaskOwner: Boolean(taskId && runningTaskIds.has(taskId)),
      task: task
        ? {
          id: task.id,
          status: task.status,
          loopPlus: readConversationTabRunningFlowLoopPlus(task.loopPlus),
        }
        : null,
      activeRun: readActiveRunForConversationTabFlow(tab.id),
    };
  });
  sendPanelMessage({
    type: "runningConversationTabsReconciled",
    requestedAt,
    tabs: checks.map(projectConversationTabRunningFlow),
  });
}

function getConversationTabModelConfiguration(tabId: string) {
  const tab = getConversationTabById(tabId);
  if (!tab || tab.loopReview) return null;
  const context = resolveConversationTabLoopContext(tab);
  const sessionId = getConversationTabSessionIdForCli(tab, tab.cli);
  return resolveConversationTabConfiguration({
    cli: tab.cli,
    taskRole: context.taskRole,
    task: context.loopTaskId ? readLoopTaskRecord(context.loopTaskId) : null,
    messages: getLiveMessagesForTab(tabId)
      ?? (sessionId ? loadSessionMessages(tab.cli, sessionId) : getPendingSessionDraft(tabId, tab.cli).messages),
  });
}

function recordConversationTabModelSelection(
  role: ConversationModelRole,
  configId: string | null,
  selection: CodexTabSelection,
): void {
  const tab = getActiveConversationTab();
  if (tab?.cli !== "codex") return;
  conversationTabSelectionDrafts.set(activeWorkspaceKey, tab.id, role, configId, selection);
}

function applyCodexConversationTabConfiguration(state: PanelState): void {
  if (state.currentCli !== "codex") return;
  const tab = getActiveConversationTab();
  if (!tab || tab.cli !== "codex") return;
  const configuration = getConversationTabModelConfiguration(tab.id);
  if (!configuration) return;
  const configId = state.modelState.activeConfigIdByCli?.codex
    ?? state.configStateByCli?.codex?.activeConfigId
    ?? state.configState.activeConfigId;
  const mainRole = configuration.mainRole ?? "vibe";
  const mainSelection = resolveCodexTabSelection(
    configuration.main,
    configId,
    conversationTabSelectionDrafts.get(activeWorkspaceKey, tab.id, mainRole, configId),
  );
  if (mainSelection) {
    projectCodexTabSelection(state, mainRole, mainSelection, (model) => getEffectiveThinkingMode("codex", model));
  }
  if (configuration.subtask?.cli === "codex") {
    const subtaskSelection = resolveCodexTabSelection(
      configuration.subtask,
      configId,
      conversationTabSelectionDrafts.get(activeWorkspaceKey, tab.id, "subtask", configId),
    );
    if (subtaskSelection) {
      projectCodexTabSelection(state, "subtask", subtaskSelection, (model) => getEffectiveThinkingMode("codex", model));
    }
  }
}

const restoreConversationTabConfiguration = createConversationTabConfigurationRestorer({
  getActiveTabId: getActiveConversationTabId,
  getWorkspaceKey: () => activeWorkspaceKey,
  getConfiguration: getConversationTabModelConfiguration,
  configExists: async (cli, configId) => Boolean(await configService.getConfigById(cli, configId)),
  waitForConfigApply: (cli) => configApplyQueue.waitForIdle(cli),
  getActiveConfigId: getActiveConfigIdForCli,
  applyConfig: applyConfigById,
  getModelOptions: async (cli, configId, role) => {
    if (cli === "opencode") {
      const config = await configService.getConfigById(cli, configId);
      const parsed = parseOpenCodeConfigModels(config?.content ?? "{}");
      return parsed.candidates
        .filter((candidate) => validateOpenCodeModelOverride(parsed, role === "subtask" ? "subtask" : "main", candidate.value).ok)
        .map((candidate) => candidate.value);
    }
    if (cli === "grok") {
      const config = await configService.getConfigById(cli, configId);
      const parsed = parseGrokConfigModels(config?.content ?? "");
      modelSettingsHost.cacheGrokConfigModels(configId, parsed);
      return parsed.models;
    }
    if (cli === "kimi-code") {
      const config = await configService.getConfigById(cli, configId);
      const parsed = parseKimiCodeConfigModels(config?.configContent ?? config?.content ?? "");
      modelSettingsHost.cacheKimiCodeConfigModels(configId, parsed);
      return parsed.models;
    }
    return role === "vibe" || cli === "pi"
      ? getModelOptionsForCli(cli, configId)
      : getLoopModelOptionsForCliFromStore(modelStore, cli, role, configId);
  },
  selectModel: (route, role) => {
    if (route.cli === "opencode") {
      selectCliLoopModel(route.cli, role === "subtask" ? "subtask" : "main", route.model ?? null, route.configId);
    } else if (role === "vibe") {
      selectCliModel(route.cli, route.model ?? null, route.configId);
    } else {
      selectCliLoopModel(route.cli, role, route.model ?? null, route.configId);
    }
  },
  restoreThinking: (route, role) => {
    if (route.cli === "opencode") {
      if (route.openCodeVariant === null || isOpenCodeThinkingEffort(route.openCodeVariant)) {
        updateOpenCodeVariantForConfig(role === "subtask" ? "subtask" : "main", route.openCodeVariant, route.configId, route.model ?? null);
      }
    } else if (route.thinkingMode && isThinkingMode(route.thinkingMode)
      && normalizeThinkingModeForCli(route.cli, route.thinkingMode) === route.thinkingMode) {
      if (role === "vibe" || (route.cli === "claude" && role === "main")) {
        setCliModelThinkingMode(route.cli, route.model ?? null, route.thinkingMode);
      } else {
        setSelectedLoopThinkingMode(route.cli, role, route.model, route.thinkingMode, route.configId);
      }
    }
  },
  selectSubtaskCli: selectLoopSubtaskCli,
  onError: (error) => { void logError("conversation-tab-configuration-restore-failed", { error: String(error) }); },
});

function resolveAutoInteractiveModeForConversationTab(
  tab: ConversationTabRecord | null
): InteractiveMode {
  if (!tab) {
    return getWorkspaceInteractiveMode(currentCli);
  }
  const context = resolveConversationTabLoopContext(tab);
  const actual = context.loopTaskId ? readLoopTaskRecord(context.loopTaskId) : null;
  return resolveConversationTabAutoInteractiveMode({
    taskRole: context.taskRole,
    loopTaskId: context.loopTaskId,
    schedulingMode: actual?.schedulingMode,
  });
}

function isLoopMainTabCloseLocked(tabId: string | null): boolean {
  if (!tabId) {
    return false;
  }
  const tab = getConversationTabById(tabId);
  if (!tab) {
    return false;
  }
  const context = resolveConversationTabRunContext(tab);
  if (context.taskRole !== "main" || !context.loopTaskId) {
    return false;
  }
  const runningTaskIds = collectRunningLoopTaskIds();
  return readLoopTaskRunState(context.loopTaskId, runningTaskIds).isRunning;
}

function hasOtherTabRun(activeTabId: string | null): boolean {
  if (!activeTabId) {
    return hasAnyTaskRunning();
  }
  if (parallelRunsByTabId.size > 0) {
    for (const tabId of parallelRunsByTabId.keys()) {
      if (tabId !== activeTabId) {
        return true;
      }
    }
  }
  if (interactiveRunsByTabId.size > 0) {
    for (const tabId of interactiveRunsByTabId.keys()) {
      if (tabId !== activeTabId) {
        return true;
      }
    }
  }
  const primaryTabId = getPrimaryRunTabId();
  return Boolean(primaryTabId && primaryTabId !== activeTabId);
}

function getActiveConversationTabBinding(cli?: CliName): InteractiveSessionBinding | null {
  const activeTab = getActiveConversationTab();
  if (!activeTab) {
    return null;
  }
  const targetCli = cli ?? activeTab.cli;
  return {
    cli: targetCli,
    sessionId: getConversationTabSessionIdForCli(activeTab, targetCli),
  };
}

function getInteractiveSessionBindingsForTab(tab: ConversationTabRecord): InteractiveSessionBinding[] {
  return INTERACTIVE_RUNNER_CLIS.map((cli) => ({
    cli,
    sessionId: getConversationTabSessionIdForCli(tab, cli),
  }));
}

function buildActiveInteractiveSessionKeys(): Set<string> {
  const bindings: InteractiveSessionBinding[] = [];
  interactiveRunsByTabId.forEach((run) => {
    bindings.push({
      cli: run.cli,
      sessionId: run.sessionId,
    });
  });
  if (primaryPromptRunController.activeInteractiveStop && primaryPromptRunController.activeCliForRun && primaryPromptRunController.activeSessionId) {
    bindings.push({
      cli: primaryPromptRunController.activeCliForRun,
      sessionId: primaryPromptRunController.activeSessionId,
    });
  }
  return collectInteractiveSessionKeys(bindings);
}

function buildReferencedInteractiveSessionKeys(): Set<string> {
  const state = ensureConversationTabs();
  return collectReferencedInteractiveSessionKeys(state.tabs.map((tab) => tab.sessionIdByCli));
}

function disposeInteractiveRunnerIfUnused(binding: InteractiveSessionBinding | null): void {
  if (!binding || !interactiveRunnerManager) {
    return;
  }
  if (loopSubtaskAutoCompactions.has(binding.cli, binding.sessionId ?? null)) {
    return;
  }
  if (!shouldDisposeInteractiveSession(binding, {
    referencedSessionKeys: buildReferencedInteractiveSessionKeys(),
    activeSessionKeys: buildActiveInteractiveSessionKeys(),
  })) {
    return;
  }
  interactiveRunnerManager.disposeIfMatches(binding.cli, binding.sessionId ?? null);
}

// Prompt run target helpers moved to extensionHost/promptRunRuntime.ts.

function resolveLoopResumeTaskFromPrompt(
  prompt: string,
  targetTabId: string | null | undefined
): LoopTaskRecord | null {
  if (!normalizeLoopResumePrompt(prompt)) {
    return null;
  }
  const target = resolvePromptRunTarget(targetTabId ?? null);
  if (!target) {
    return null;
  }
  return findResumableLoopTaskForTarget(target);
}

function resolveAdminBlockedLoopPlusTask(tabId: string): LoopTaskRecord | null {
  const tab = getConversationTabById(tabId);
  const target = resolvePromptRunTarget(tabId);
  if (!tab || !target || tab.loopSubtaskId || tab.cli !== target.cli
    || tab.sessionIdByCli?.[tab.cli] !== target.sessionId) return null;
  const context = resolveConversationTabLoopContext(tab);
  if (context.taskRole !== "main" || !context.loopTaskId) return null;
  const task = readLoopTaskRecord(context.loopTaskId, { skipLegacyMigration: true });
  return task?.schedulingMode === "event_driven" && task.loopPlusBlockerKind === "admin_required"
    && task.status === "needs-review" && isLoopTaskCompatibleWithTarget(task, target) ? task : null;
}

function sendRunStatusForTab(
  tabId: string,
  status: "start" | "end" | "error" | "stopped",
  options: {
    message?: string;
    prompt?: string;
    startedAt?: number;
  } = {}
): void {
  if (status === "start") {
    markConversationTabRunStarted(tabId);
    clearTaskListForRunStart(tabId);
  } else {
    loopSubtaskTabStartupTracker.clear(tabId);
    latestOpenCodeTaskListByTabId.delete(tabId);
  }
  sendPanelMessage({
    type: "runStatus",
    status,
    message: options.message,
    prompt: status === "start" ? options.prompt : undefined,
    startedAt: status === "start" ? options.startedAt : undefined,
    tabId,
  });
}

function markConversationTabRunStarted(tabId: string | null): void {
  const tab = tabId ? getConversationTabById(tabId) : null;
  if (tab) conversationTabRunRevisions.set(tab, {});
}

function clearTaskListForRunStart(tabId: string | null | undefined): void {
  const normalizedTabId = typeof tabId === "string" && tabId.trim() ? tabId : null;
  if (!normalizedTabId) {
    return;
  }
  latestOpenCodeTaskListByTabId.delete(normalizedTabId);
  sendPanelMessage({
    type: "taskListUpdate",
    items: [],
    tabId: normalizedTabId,
  });
}

function sendOpenCodeTaskListUpdate(
  items: readonly OpenCodeTaskListItem[],
  options: {
    source: "primary-stream" | "parallel-stream";
    tabId?: string | null;
  }
): void {
  const normalizedItems = items.map((item) => ({
    text: item.text,
    done: item.done,
  }));
  const tabId = options.tabId ?? primaryPromptRunController.activeTabIdForRun ?? getActiveConversationTabId();
  if (tabId) {
    latestOpenCodeTaskListByTabId.set(tabId, normalizedItems);
  }
  sendPanelMessage({
    type: "taskListUpdate",
    items: normalizedItems,
    ...(tabId ? { tabId } : {}),
  });
  void logDebug("opencode-task-list-forwarded", {
    source: options.source,
    tabId: tabId ?? null,
    itemCount: normalizedItems.length,
    completedCount: normalizedItems.filter((item) => item.done).length,
  });
}

function replayOpenCodeTaskLists(): void {
  if (!viewProvider) {
    return;
  }
  const tabIds = new Set(conversationTabStore.tabs.map((tab) => tab.id));
  for (const [tabId, items] of latestOpenCodeTaskListByTabId.entries()) {
    if (!tabIds.has(tabId)) {
      latestOpenCodeTaskListByTabId.delete(tabId);
      continue;
    }
    viewProvider.postMessage({
      type: "taskListUpdate",
      items,
      tabId,
    });
  }
}

function persistMessagesForTab(cli: CliName, sessionId: string | null, tabId: string, messages: ChatMessage[]): void {
  if (sessionId) {
    saveSessionMessages(cli, sessionId, messages);
    return;
  }
  updatePendingSessionDraft(tabId, { messages }, cli);
  ensureLocalSession(cli, tabId);
}

function getLiveMessagesForTab(tabId: string, target?: PromptRunTarget): ChatMessage[] | null {
  const review = getConversationTabById(tabId)?.loopReview;
  if (review) return target ? null : review.messages;
  const parallelRun = parallelRunsByTabId.get(tabId);
  if (parallelRun?.messageTarget && (!target || (parallelRun.cli === target.cli && parallelRun.sessionId === target.sessionId))) {
    return parallelRun.messageTarget;
  }
  const interactiveRun = interactiveRunsByTabId.get(tabId);
  if (interactiveRun?.messageTarget && (!target || (interactiveRun.cli === target.cli && interactiveRun.sessionId === target.sessionId))) {
    return interactiveRun.messageTarget;
  }
  if (getPrimaryRunTabId() === tabId && primaryPromptRunController.activeMessageTarget
    && (!target || (primaryPromptRunController.activeCliForRun === target.cli
      && primaryPromptRunController.activeSessionId === target.sessionId))) {
    return primaryPromptRunController.activeMessageTarget;
  }
  return null;
}


function stopLoopPlusInvocationRunner(tabId: string): boolean {
  const interactiveRun = interactiveRunsByTabId.get(tabId);
  if (interactiveRun) {
    interactiveRun.stop();
    return true;
  }
  if (stopParallelRunForTab(tabId)) {
    return true;
  }
  if (getPrimaryRunTabId() === tabId) {
    stopActiveRun();
    return true;
  }
  return false;
}

function cancelClassicMainInvocation(tabId: string): boolean {
  const reason = "收到补充需求，当前 JSON 决策已作废，正在重新判断。";
  const interactiveRun = interactiveRunsByTabId.get(tabId);
  if (interactiveRun) {
    interactiveRun.stop(reason);
    return true;
  }
  if (stopParallelRunForTab(tabId, reason)) return true;
  if (getPrimaryRunTabId() !== tabId) return false;
  stopActiveRun(reason);
  return true;
}

function cancelLoopPlusInvocation(tabId: string | null): boolean {
  if (!tabId) {
    return false;
  }
  return stopLoopPlusInvocationRunner(tabId);
}

function stopRunForTab(tabId: string | null, source: LoopTaskUserStopSource | null = "ai-panel"): void {
  if (!tabId) {
    return;
  }
  vibeDelegationHost.stop(tabId);
  const review = getConversationTabById(tabId)?.loopReview;
  if (review) {
    review.stop();
    return;
  }
  const piCompaction = piAutoCompactionRuns.get(tabId);
  if (piCompaction?.isolated && !piCompaction.closingTab) {
    piCompaction.stop();
    return;
  }
  const parentStop = resolveLoopPlusParentStopContext(tabId);
  const closeParentGate = parentStop && shouldCloseLoopPlusParentGateBeforeAbort({
    schedulingMode: parentStop.schedulingMode,
    taskRole: parentStop.taskRole,
    gateAlreadyClosing: loopPlusParentGateDepth > 0,
  }) && (parentStop.running || parentStop.hasController || (source && parentStop.canSuppressWake));
  const loopTaskId = parentStop?.taskRole === "main" && (closeParentGate || parentStop.running) ? parentStop.taskId : null;
  try {
    if (closeParentGate) stopLoopPlusParent(parentStop.taskId, source ?? undefined);
    if (source && !closeParentGate) loopMainQuestionQueue.cancelCompaction(tabId);
    if (closeParentGate && source) loopMainQuestionQueue.cancelCompactionsForTask(parentStop.taskId);
    const wasRepairing = promptAutoRepairController.isRepairing(tabId);
    promptAutoRepairController.cancel(tabId);
    if (wasRepairing) sendRunStatusForTab(tabId, "stopped");
    if (loopTaskId && !closeParentGate) stopLoopRunsForTask(loopTaskId, source ?? undefined);
    else stopLoopPlusInvocationRunner(tabId);
  } finally {
    if (loopTaskId) {
      if (source) markLoopTaskStoppedByUser(loopTaskId, source);
      else if (!closeParentGate) markLoopTaskStopped(loopTaskId);
      void postPanelState();
    }
  }
}

function stopOtherRunsExceptTab(tabId: string | null): void {
  const parallelTabIds = Array.from(parallelRunsByTabId.keys());
  parallelTabIds.forEach((parallelTabId) => {
    if (parallelTabId !== tabId) {
      stopParallelRunForTab(parallelTabId);
    }
  });

  for (const [interactiveTabId, interactiveRun] of interactiveRunsByTabId.entries()) {
    if (interactiveTabId !== tabId) {
      interactiveRun.stop();
    }
  }

  const primaryTabId = getPrimaryRunTabId();
  if (primaryTabId && primaryTabId !== tabId) {
    stopActiveRun();
  }
}

function buildOpenCodeMissingFinalOutputMessage(statusText?: string | null): string {
  const status = statusText && statusText.trim() ? statusText.trim() : null;
  return status
    ? `OpenCode 已成功退出，但没有返回助手回答。最后状态：${status}`
    : "OpenCode 已成功退出，但没有返回助手回答。请检查 OpenCode provider/model 配置，或运行 `opencode run --format json` 验证。";
}

function buildOpenCodeMissingFinalConclusionMessage(output: ReturnType<typeof parseOpenCodeRunOutput>): string {
  if (output.errorText) {
    return output.errorText;
  }
  if (output.finalText?.trim()) {
    return "OpenCode 已返回助手答复，但正文未包含 `[final_answer]`，因此未通过严格最终答复判定。";
  }
  return buildOpenCodeMissingFinalOutputMessage(output.statusText);
}

function buildOpenCodeFailureMessage(
  output: ReturnType<typeof parseOpenCodeRunOutput>,
  fallbackMessage: string,
): string {
  return buildOpenCodeRunFailureMessage(output, fallbackMessage, {
    missingFinalOutputMessage: buildOpenCodeMissingFinalOutputMessage(),
    missingFinalOutputWithStatusMessage: buildOpenCodeMissingFinalOutputMessage,
  });
}

function buildSubagentProgressLabels(): SubagentProgressLabels {
  return {
    provider: {
      opencode: "OpenCode",
      codex: "Codex",
      loop: "Loop",
    },
    subagent: t("run.subagent.label"),
    status: {
      running: t("run.subagent.running"),
      completed: t("run.subagent.completed"),
      failed: t("run.subagent.failed"),
      interrupted: t("run.subagent.interrupted"),
    },
    errorPrefix: t("run.subagent.errorPrefix"),
  };
}

// Parallel prompt runtime moved to extensionHost/promptParallelRuntime.ts.


let loopPlusRuntimeAdapter: ReturnType<typeof createLoopPlusRuntimeAdapter> | null = null;

function isRetiredDepartmentContinuation(tabId: string | null): boolean {
  const tab = tabId ? getConversationTabById(tabId) : null;
  if (!tab) return false;
  const context = resolveConversationTabLoopContext(tab);
  return isRetiredDepartmentTab(tab, context.loopTaskId, isRetiredDepartmentTaskId);
}

function isRetiredDepartmentTaskId(taskId: string): boolean {
  return inspectLoopTaskIdentityOwnership(taskId) === "department-owned"
    || hasRetiredDepartmentIdentity(readLoopTaskRecord(taskId, { skipLegacyMigration: true }));
}

function assertPromptTargetAvailable(tabId: string | null, taskId?: string): void {
  if (isRetiredDepartmentContinuation(tabId) || (taskId && isRetiredDepartmentTaskId(taskId))) {
    throw new Error(RETIRED_DEPARTMENT_TASK_MESSAGE);
  }
}

let loopPlusParentGateDepth = 0;

function persistLoopPlusTaskUpdate(taskId: string, patch: Partial<LoopTaskRecord>, deferRefresh?: boolean,
  expectedOrdinaryRun?: OrdinaryLoopTaskVersion): LoopTaskRecord | null {
  const refresh = (id: string) => {
    refreshOpenLoopGroupChatPanelForTask(id);
    return postPanelState();
  };
  return createLoopPlusPersistedTaskRefresher<Partial<LoopTaskRecord>>({
    updateTask: (id, nextPatch) => updateLoopTaskRecord(id, nextPatch, {
      expectedOrdinaryRun, throwOnIdentityLock: !!expectedOrdinaryRun,
    }),
    refreshTaskSurfaces: (id) => deferRefresh ? Promise.resolve().then(() => refresh(id)) : refresh(id),
  })(taskId, patch);
}

function canAutoResumeLoopPlusMain(task: LoopTaskRecord, target: LoopPlusPromptTarget, nativeSessionId: string | undefined): boolean {
  if (isExtensionDeactivating || task.workspaceKey !== activeWorkspaceKey || target.cli !== "codex"
    || !target.sessionId || !nativeSessionId) return false;
  const tab = getConversationTabById(target.tabId);
  if (!tab || tab.cli !== target.cli || tab.sessionId !== target.sessionId) return false;
  const context = resolveConversationTabRunContext(tab);
  if (context.taskRole !== "main" || context.loopTaskId !== task.id) return false;
  const thread = resolveInteractiveMappedId(target.cli, target.sessionId)
    ?? (isLocalSessionId(target.sessionId) ? null : target.sessionId);
  return thread === nativeSessionId;
}

const loopPlusReviewRoutes = createLoopPlusReviewRoutes({
  workspaceKey: () => activeWorkspaceKey,
  workspaceRoot: resolveWorkspaceCwd,
  getTab: getConversationTabById,
  tabContext: resolveConversationTabRunContext,
  mappedThread: resolveInteractiveMappedId,
  readTask: readLoopTaskRecord,
  isDeactivating: () => isExtensionDeactivating,
  reviewEnabled: () => readToolSettings().loopPlusCloneReviewEnabled !== false,
  activeCompaction: tabId => loopMainQuestionQueue.getActiveCompaction(tabId),
  compactionTimeoutMs: AUTO_COMPACT_AFTER_RUN_TIMEOUT_MS,
}, {
  codex: {
    runner: session => interactiveRunnerManager.getCodexRunner(session),
    selection: session => interactiveRunnerManager.getCodexRunnerSelection(session),
  },
  grok: {
    entry: session => interactiveRunnerManager.getGrokReviewEntry(session),
    readProvider: (model, onReadError) => readGrokReviewProvider(model, process.env, onReadError),
  },
  pi: {
    runner: session => interactiveRunnerManager.getPiRunner(session),
    readBinding: readPiReviewBinding,
    verifyBinding: verifyPiReviewBinding,
    realpath: root => fs.promises.realpath(root),
  },
});

const loopPlusReviewMaterials = createLoopPlusReviewMaterials({ readRuns: () => readTaskStore().runs, readMessages: loadSessionMessages });

function getLoopPlusRuntimeAdapter(): ReturnType<typeof createLoopPlusRuntimeAdapter> {
  if (!loopPlusRuntimeAdapter) {
    loopPlusRuntimeAdapter = createLoopPlusRuntimeAdapter({
      createPerformanceTrace,
      prepareReviewPermit: (task, target, scope) => prepareLoopPlusReviewPermit({
        enabled: () => !isExtensionDeactivating && readToolSettings().loopPlusCloneReviewEnabled !== false,
        workspaceRoot: resolveWorkspaceCwd,
        readTask: readLoopTaskRecord,
        resolveTarget: parent => resolveLoopMainPromptTarget(parent, { createIfMissing: false }),
        thread: main => resolveInteractiveMappedId(main.cli, main.sessionId) ?? main.sessionId,
        runner: loopPlusReviewRoutes.readPermitRunner,
        currentRoute: loopPlusReviewRoutes.readRoute,
        refresh: loopPlusReviewRoutes.refresh,
        materials: loopPlusReviewMaterials,
      }, task, target, scope),
      observeNativeCloneReviewCompletion: (request, run) => {
        const task = readLoopTaskRecord(request.taskId, { waitForIdentityLock: true });
        if (task) loopPlusReviewMaterials.observeCompletion(request, run, task);
      },
      revokeCloneReviewScope: loopPlusReviewMaterials.revoke,
      cloneReview: {
        openReviewerTab: sessionTabsHost.openReviewerTab,
        needsRecoveryBinding: ({ taskId, target }) => {
          if (!target.sessionId || !loopPlusReviewMaterials.hasPermit(taskId)) return true;
          if (target.cli === "grok") return !interactiveRunnerManager.getGrokReviewEntry(target.sessionId);
          if (target.cli === "pi") return !readPiReviewBinding(interactiveRunnerManager.getPiRunner(target.sessionId));
          const runner = interactiveRunnerManager.getCodexRunner(target.sessionId);
          return !runner || runner.cloneReviewContextFailure(resolveInteractiveMappedId("codex", target.sessionId) ?? target.sessionId) === "binding-context-missing";
        },
        observeVersion: true,
        diagnosticSink: logLoopPlusCloneReviewDiagnostic,
        awaitRouteVerification: async (owner, reportDiagnostic, signal) => !!await loopPlusReviewRoutes.refresh(owner, reportDiagnostic, signal),
        readEnabled: () => readToolSettings().loopPlusCloneReviewEnabled !== false,
        refreshRoute: async (owner, reportDiagnostic, signal, onVerified) => {
          const binding = await loopPlusReviewRoutes.refresh(owner, reportDiagnostic, signal);
          if (binding) onVerified?.(binding);
          return !!binding;
        },
        readEffective: (owner: CloneReviewOwner, report) => {
          const task = readLoopTaskRecord(owner.taskId, { waitForIdentityLock: true,
            onUnavailable: reason => report?.(reviewTaskReadFailure(reason)) });
          const workspaceRoot = resolveWorkspaceCwd();
          if (!task) return undefined;
          if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) { report?.("task-inactive"); return; }
          if (!workspaceRoot) { report?.("permit-workspace-changed"); return; }
          if (!owner.target.sessionId) { report?.("session-unavailable"); return; }
          const mainTarget = owner.target;
          const verified = loopPlusReviewRoutes.readRoute(task, mainTarget, report);
          if (!verified) return;
          const { route } = verified;
          const transport = verified.cli === "pi" ? createPiReviewTransport(verified.binding, {
            readEvidence: loopPlusReviewMaterials.readEvidence,
            beforeFork: loopPlusReviewRoutes.preparePiFork(owner, verified, workspaceRoot),
          }) : verified.cli === "grok" ? createGrokReviewTransport(verified.binding, route, loopPlusReviewMaterials.readEvidence) : createCodexReviewTransport(verified.binding, {
            readEvidence: loopPlusReviewMaterials.readEvidence,
            beforeFork: loopPlusReviewRoutes.prepareCodexFork(owner, verified, workspaceRoot),
          });
          return {
            taskId: task.id, currentRoute: route, verified: { route, confinement: "frozen-input-only/no-writes" as const }, transport,
            observeVersion: async (request, currentOwner, reportDiagnostic, eventIds) => {
              const latest = readLoopTaskRecord(task.id, { waitForIdentityLock: true });
              const root = resolveWorkspaceCwd();
              return !!latest && !!root && loopPlusReviewMaterials.observeVersion(request,
                { taskId: currentOwner.taskId, target: mainTarget }, latest, root, reportDiagnostic, eventIds);
            },
            readApprovedMaterial: (request, currentOwner, report) => {
              const latest = readLoopTaskRecord(task.id, { waitForIdentityLock: true,
                onUnavailable: reason => report?.(reason === "identity-lock-present" ? reason : "task-read-unavailable") });
              const root = resolveWorkspaceCwd();
              return latest && root ? loopPlusReviewMaterials.readApprovedMaterial(request,
                { taskId: currentOwner.taskId, target: mainTarget }, latest, root, report) : undefined;
            },
          };
        },
      },
      isInvocationActive: isLoopSubtaskTabRunActive,
      getOpenTabCount: () => conversationTabStore.tabs.length,
      hasActiveSubtasks: hasActiveLoopSubtasks,
      hasActiveSubtask: hasActiveLoopSubtask,
      getRunningSubtaskTabs,
      hasRunningSubtaskTab: (taskId, subtaskId, attemptId) => Boolean(findRunningLoopSubtaskConversationTabId(
        { taskId, subtaskId, attemptId }, { getTabs: () => ensureConversationTabs().tabs,
          resolveContext: tab => resolveLoopSubtaskConversationContext(tab.cli, tab.id), isTabRunActive: isLoopSubtaskTabRunActive })),
      deliverOrphanNotice: (task, notice) => deliverLoopOrphanNotice(task, notice),
      getActiveConfigIdForCli,
      assertNewTaskModeAvailable: () => assertModeAvailable("loop_plus", readToolSettings()),
      decisionSubtaskMax: (taskId) => getEffectiveLoopPlusDecisionSubtaskMax(taskId ? readLoopTaskRecord(taskId) : null),
      loadedExtensionInstallPath: () => extensionContext.extensionPath,
      readTask: readLoopTaskRecord,
      readMainRecoveryTask: readKnownOrdinaryLoopTaskRecord,
      durableWake: {
        openMainTabs: () => {
          const targets = new Map<string, LoopPlusPromptTarget>();
          const scan = { tabsScanned: 0, excludedSubtaskTabs: 0, missingTaskIdentity: 0, roleMismatch: 0, staleTaskBinding: 0 };
          const tabs = ensureConversationTabs().tabs;
          scan.tabsScanned = tabs.length;
          for (const tab of tabs) {
            if (tab.loopSubtaskId) { scan.excludedSubtaskTabs++; continue; }
            const context = resolveConversationTabRunContext(tab);
            if (context.taskRole !== "main") { scan.roleMismatch++; continue; }
            if (!context.loopTaskId) { scan.missingTaskIdentity++; continue; }
            if (tab.loopTaskId && tab.loopTaskId !== context.loopTaskId) { scan.staleTaskBinding++; continue; }
            targets.set(context.loopTaskId, { tabId: tab.id, cli: tab.cli, sessionId: getConversationTabSessionIdForCli(tab, tab.cli) });
          }
          const now = Date.now();
          if (targets.size === 0 && now - lastEmptyLoopPlusPatrolDiagnosticAt >= 15 * 60 * 1000) {
            lastEmptyLoopPlusPatrolDiagnosticAt = now;
            void logLoopPlusRecoveryDiagnostic("loop-plus-main-recovery-patrol", {
              pid: process.pid, reason: "no-open-main-tabs", candidateCount: 0, ...scan,
            }).catch(() => undefined);
          }
          return targets;
        },
        isTabBusy: isTabRunActive,
        tabActivity: tabRunActivity,
        owns: loopPlusHostOwnership.owns,
        describeOwner: loopPlusHostOwnership.describe,
        acquire: loopPlusHostOwnership.acquire,
        release: loopPlusHostOwnership.release,
        commit: (expected, patch) => persistLoopPlusTaskUpdate(expected.id, patch, true,
          { taskStoreFile: expected.taskStoreFile, updatedAt: expected.updatedAt, wakeFrom: expected.status }),
      },
      canAutoResumeMain: canAutoResumeLoopPlusMain,
      createTask: ({ cli, rootPrompt, sessionId, snapshot, prompt, newTaskExecutionSnapshot }) => {
        const modeField = readLoopSubtaskModeField(prompt.loopSubtaskMode);
        if (modeField === null) throw new Error("子任务模式无效，不能创建 Loop+ 任务。");
        let task = createLoopTaskRecord(cli, rootPrompt, { sessionId });
        try {
          const loopSubtaskMode = newTaskExecutionSnapshot?.loopSubtaskMode ?? modeField ?? "fullstack";
          const modelRouting = newTaskExecutionSnapshot?.modelRouting
            ?? loopModelRoutingFromPromptInput(prompt, { mainCli: cli });
          const originProfile = newTaskExecutionSnapshot?.originProfile ?? captureLoopOriginProfile({
            cli,
            configId: getActiveConfigIdForCli(cli),
            mainModel: modelRouting?.main.model,
            subtaskModel: modelRouting?.subtask.model,
            subtaskCli: modelRouting?.subtask.cli ?? prompt.loopSubtaskCli,
            subtaskConfigId: modelRouting?.subtask.configId ?? prompt.loopSubtaskConfigId,
            frontendModel: modelRouting?.subtaskFrontend?.model ?? prompt.loopSubtaskFrontendModel,
            frontendCli: modelRouting?.subtaskFrontend?.cli ?? prompt.loopSubtaskFrontendCli,
            frontendConfigId: modelRouting?.subtaskFrontend?.configId ?? prompt.loopSubtaskFrontendConfigId,
            mainThinkingMode: prompt.loopMainThinkingMode,
            subtaskThinkingMode: prompt.loopSubtaskThinkingMode,
            subtaskFrontendThinkingMode: prompt.loopSubtaskFrontendThinkingMode,
            fullstackModel: modelRouting?.subtaskFullstack?.model ?? prompt.loopSubtaskFullstackModel,
            fullstackCli: modelRouting?.subtaskFullstack?.cli ?? prompt.loopSubtaskFullstackCli,
            fullstackConfigId: modelRouting?.subtaskFullstack?.configId ?? prompt.loopSubtaskFullstackConfigId,
            subtaskFullstackThinkingMode: prompt.loopSubtaskFullstackThinkingMode,
          });
          const acceptancePlan = normalizeLoopPlusAcceptancePlanSnapshotForStorage(prompt.loopPlusAcceptancePlan);
          task = persistLoopPlusTaskUpdate(task.id, {
            schedulingMode: "event_driven",
            loopPlus: snapshot,
            loopPlusMainPhase: "decomposing",
            loopSubtaskMode,
            ...(acceptancePlan ? { loopPlusAcceptancePlan: acceptancePlan } : {}),
            ...(modelRouting ? { modelRouting } : {}),
            ...(originProfile ? { originProfile } : {}),
            updatedAt: Date.now(),
          }) ?? {
            ...task,
            schedulingMode: "event_driven",
            loopPlus: snapshot,
            loopPlusMainPhase: "decomposing",
            loopSubtaskMode,
            ...(acceptancePlan ? { loopPlusAcceptancePlan: acceptancePlan } : {}),
            ...(modelRouting ? { modelRouting } : {}),
            ...(originProfile ? { originProfile } : {}),
          };
          ensureLoopMainSubChatTranscript(task);
          return readLoopTaskRecord(task.id) ?? task;
        } catch (error) {
          try {
            updateLoopTaskRecord(task.id, {
              status: "error", runtimeInterrupted: true,
              finalSummary: "Loop+ 在执行前准备任务记录失败。", updatedAt: Date.now(),
            });
          } catch (settleError) {
            void logError("loop-plus-startup-settlement-failed", {
              taskId: task.id, error: errorToMessage(settleError),
            });
          }
          throw error;
        }
      },
      updateTask: (taskId, patch) => persistLoopPlusTaskUpdate(taskId, patch),
      commitOrdinaryRun: (expected, patch, retainedStatus) => persistLoopPlusTaskUpdate(expected.id, patch, true,
        { taskStoreFile: expected.taskStoreFile, updatedAt: expected.updatedAt, retainedStatus }),
      commitExplicitResume: (expected, patch) => persistLoopPlusTaskUpdate(expected.id, patch, true,
        { taskStoreFile: expected.taskStoreFile, updatedAt: expected.updatedAt, explicitResumeFrom: expected.status }),
      commitConfigLockResume: (taskId, patch) => persistLoopPlusTaskUpdate(taskId, patch, true),
      appendHostMessage: (target, message, taskId) => {
        appendSystemMessageForLoop(target, loopPlusHostMessage(message, taskId), {
          taskRole: "main",
          loopTaskId: taskId,
          merge: false,
          actions: [buildLoopGroupChatMessageAction(taskId)],
        });
      },
      appendCompletionMessages: (target, task) => {
        appendLoopAnswerConclusionMessage(target, task);
        appendLoopFinalSummaryMessage(target, task);
      },
      onTaskCompleted: (taskId) => {
        const task = readLoopTaskRecord(taskId);
        if (task) {
          notifyLoopTaskCompletion(humanInteractionAttention, task);
        }
      },
      onMainActivityChange: refreshOpenLoopGroupChatPanelForTask,
      appendSubtaskChat: (target, notice) => {
        appendLoopPlusSubtaskChat(target, notice);
      },
      archiveReviewerReport: archiveLoopPlusReviewerReport,
      writeReviewReport: ensureLoopPlusReviewReport,
      appendAcceptancePlanChat: appendLoopGroupChatSection,
      appendMainRetryChat: (taskId, attempt, reason) => appendLoopGroupChatSection(taskId, buildLoopMainRetryChatSection(attempt, reason)),
      appendSupplementalRequirementToCommunication: appendLoopSupplementalRequirementToCommunication,
      recordPause: (task, message) => {
        recordLoopPlusPause(task, message);
        refreshOpenLoopGroupChatPanelForTask(task.id);
      },
      prepareCommunication: (task, subtask, round) => prepareLoopSubtaskCommunicationFile(task, subtask, round, 0),
      appendAttemptReport: (filePath, content) => {
        appendTextFileEnsuringDir(filePath, content);
      },
      log: (event, payload) => {
        logLoopPlusRuntimeEvent(event, payload);
      },
      logRecoveryDiagnostic: (event, payload) => {
        void logLoopPlusRecoveryDiagnostic(event, payload).catch(() => undefined);
      },
      revealClarification: (taskId) => { void openLoopGroupChatPanel(taskId, { focus: true }); },
      removeClarificationResponse: updateLoopPlusDecisionResponse,
      replaceDecisionReceipt: updateLoopPlusDecisionResponse,
      waitForClarification: waitForOrchestratorClarificationWithAttention,
      recordInteractionHistory: recordOrchestratorInteractionResponse,
      runPrompt: (input, options) => runPrompt(input, options),
      getMessages: (target) => getLoopMessagesForTarget(target),
      readRuns: () => readTaskStore().runs,
      subscribeRunCompletion: (listener) => {
        const subscription = taskRunCompletionEmitter.event(listener);
        return () => subscription.dispose();
      },
      resolveThinkingMode: (input, cli, role, model) => resolvePromptRunThinkingModeForRole(
        input,
        cli,
        role,
        model,
        {
          configId: role === "subtask" ? input.loopSubtaskConfigId : undefined,
        },
      ),
      findLegacyGrokExecutionCwd: async (sessionId) => {
        const workspaceCwd = resolveWorkspaceCwd();
        return workspaceCwd ? findLegacyGrokLoopCwd(workspaceCwd, sessionId) : null;
      },
      createExecutionRoot: (grokExecutionRootId, useWorkspaceCwd, grokExecutionCwd) => {
        const workspaceCwd = resolveWorkspaceCwd();
        if (!workspaceCwd) return null;
        return useWorkspaceCwd
          ? { cwd: workspaceCwd, isolateProjectInstructions: false, dispose: () => undefined }
          : createWorkspaceLoopSubtaskExecutionRoot(workspaceCwd, grokExecutionRootId, grokExecutionCwd);
      },
      createSubtaskTarget: (cli, options) => createLoopSubtaskRunTarget(cli, options),
      onSubtaskPreparationFailed: (tabId, status) => sendRunStatusForTab(tabId, status),

      closeSubtaskTab: (tabId) => closeLoopSubtaskTabAndRefreshPanel(tabId),
      prepareSubtaskTabClose: prepareLoopSubtaskTabClose,
      closeSubtaskTabs: (taskId, subtaskId, attemptId) => closeLoopSubtaskTabs(taskId, subtaskId, undefined, attemptId),
      cancelInvocation: (tabId) => {
        cancelLoopPlusInvocation(tabId);
      },
      resolveSessionId: (target) => resolveLoopTaskSessionId(target),
      activeWorkspaceKey: () => activeWorkspaceKey,
      isSubtaskConversation: (target) => Boolean(resolveLoopSubtaskConversationContext(target.cli, target.tabId)),
      isTaskCompatible: (task, target) => isLoopTaskCompatibleWithTarget(task, target, { allowMissingTaskSessionId: true }),
      bindResumeTarget: (taskId, cli, sessionId) => bindLoopTaskToRuntimeTarget(taskId, cli, sessionId),
      hiddenContinuePrompt: () => t("run.hiddenContinuePrompt"),
      normalizeContinuePrompt: (prompt) => normalizeLoopContinuePromptForPrompt(prompt),
      appendRefusal: (target, kind) => {
        if (kind === "retired-task") {
          void showErrorWithActions("任务模式不可用", RETIRED_DEPARTMENT_TASK_MESSAGE);
          return;
        }
        const content = kind === "nested"
          ? t("run.loopPlusNestedRefused")
          : kind === "original-unavailable"
            ? t("loopGroupChatChat.originalRuntimeUnavailable")
            : t("run.loopResumeUnavailableStartNew");
        appendSystemMessageForLoop(target, content);
      },
    });
  }
  return loopPlusRuntimeAdapter;
}

function getLoopPlusOrchestrationHost(): ReturnType<ReturnType<typeof createLoopPlusRuntimeAdapter>["host"]> {
  return getLoopPlusRuntimeAdapter().host();
}

function createAcceptancePlanSettingsHost() {
  return {
    getWorkspaceSettings: () => workspaceSettings,
    setWorkspaceSettings: (settings: WorkspaceSettings) => {
      workspaceSettings = settings;
    },
    saveWorkspaceSettings: (settings: WorkspaceSettings) => {
      const result = trySaveWorkspaceSettingsToStore(settings, getWorkspaceSettingsStoreOptions());
      return result.ok ? { ok: true as const } : { ok: false as const, error: result.error };
    },
  };
}

function stopLoopPlusParent(taskId: string, source?: LoopTaskUserStopSource): void {
  loopPlusParentGateDepth += 1;
  try {
    getLoopPlusOrchestrationHost().stopParent(taskId, source);
  } finally {
    loopPlusParentGateDepth -= 1;
  }
}

function resolveLoopPlusParentStopContext(tabId: string): {
  taskId: string;
  taskRole: "main" | "subtask";
  schedulingMode: unknown;
  running: boolean;
  hasController: boolean;
  canSuppressWake: boolean;
} | null {
  const tab = getConversationTabById(tabId);
  if (!tab) {
    return null;
  }
  const context = resolveConversationTabRunContext(tab);
  if ((context.taskRole !== "main" && context.taskRole !== "subtask") || !context.loopTaskId) {
    return null;
  }
  const hasController = loopPlusRuntimeAdapter?.host().hasController(context.loopTaskId) ?? false;
  const task = readLoopTaskRecord(context.loopTaskId);
  return {
    taskId: context.loopTaskId,
    taskRole: context.taskRole,
    schedulingMode: hasController ? "event_driven" : task?.schedulingMode,
    running: task?.status === "running",
    canSuppressWake: !!task && isLoopPlusWakeEnabled(task),
    hasController,
  };
}

async function handleLoopPlusSubtaskContinuation(context: { taskId: string; subtaskId: string; round: number; attemptId?: string }, tabId: string): Promise<void> {
  const trace = (reason: string, run?: TaskRunRecord | null) => logLoopPlusRuntimeEvent("loop-plus-subtask-close-decision", {
    ...context, tabId, source: "continuation", reason, runId: run?.id, runStatus: run?.status,
  });
  const target = resolvePromptRunTarget(tabId);
  if (!target) {
    trace("tab-target-missing");
    return;
  }
  const run = getLatestLoopRoundRunRecord(context.taskId, context.round, "subtask", context.subtaskId, context.attemptId);
  if (!run || run.status !== "end") {
    trace(run ? "run-not-ended" : "run-missing", run);
    return;
  }
  const summary = selectLoopPlusContinuationDetail(getLoopMessagesForTarget(target), run, {
    taskId: context.taskId,
    round: context.round,
    role: "subtask",
    subtaskId: context.subtaskId,
    attemptId: context.attemptId,
  });
  const task = readLoopTaskRecord(context.taskId);
  if (!task || task.workspaceKey !== activeWorkspaceKey) {
    trace(task ? "workspace-changed" : "parent-missing", run);
    return;
  }
  trace("notify-parent", run);
  const host = getLoopPlusOrchestrationHost();
  let closeTab: () => Promise<void>;
  try {
    closeTab = prepareLoopSubtaskTabClose(tabId, { completed: true, expected: context });
  } catch (error) {
    closeTab = async () => { throw error; };
  }
  const mainTarget = host.hasController(task.id) ? null : resolveLoopMainPromptTarget(task, { createIfMissing: true });
  host.notifySubtaskContinuation(context.taskId, context.subtaskId, "completed", summary,
    mainTarget?.tabId ? {
      target: { ...mainTarget, tabId: mainTarget.tabId },
      input: applyLoopModelRoutingToPrompt({
        displayPrompt: task.rootPrompt,
        modelPrompt: task.rootPrompt,
        contextTags: [],
      }, task.modelRouting, task.originProfile),
  } : undefined, () => closeLoopPlusSubtaskTab(tabId, {
      ...context, attemptId: context.attemptId, source: "continuation",
    }, closeTab), context.attemptId);
}

async function closeLoopPlusSubtaskTab(
  tabId: string,
  event: { taskId: string; round: number; subtaskId: string; attemptId?: string; source: "continuation" },
  closeTab: () => Promise<void>,
): Promise<void> {
  const closeAttempt = await retryLoopSubtaskTabClose(closeTab, (error, attempt, retrying) => {
    logLoopPlusRuntimeEvent("loop-plus-subtask-tab-auto-close-error", {
      ...event,
      tabId,
      closeAttempt: attempt,
      retrying,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  logLoopPlusRuntimeEvent("loop-plus-subtask-tab-auto-closed", { ...event, tabId, closeAttempt });
}

function appendLoopGroupChatSection(taskId: string, section: { heading: string; body: string }): void {
  const task = readLoopTaskRecord(taskId);
  if (!task) return;
  const chatFile = ensureLoopMainSubChatTranscript(task);
  appendTextFileEnsuringDir(chatFile, `\n## ${section.heading}\n${section.body.trim()}\n`);
  refreshOpenLoopGroupChatPanelForTask(task.id);
}

function appendLoopPlusSubtaskChat(
  target: Parameters<typeof appendSystemMessageForLoop>[0],
  notice: LoopPlusSubtaskChatNotice,
): void {
  const task = readLoopTaskRecord(notice.taskId);
  if (task) {
    const index = task.subTasks.findIndex((subtask) => subtask.id === notice.subtaskId);
    const recorded = index >= 0 ? task.subTasks[index] : undefined;
    const displayTitle = getLoopSubtaskDisplayTitle(index, {
      title: recorded?.title || notice.title,
    });
    const section = buildLoopPlusGroupChatSection(notice, displayTitle);
    const chatFile = ensureLoopMainSubChatTranscript(task);
    appendTextFileEnsuringDir(chatFile, `\n## ${section.heading}\n${section.body.trim()}\n`);
    refreshOpenLoopGroupChatPanelForTask(task.id);
  }
  appendSystemMessageForLoop(target, buildLoopPlusSubtaskParentMessage(notice), {
    taskRole: "main",
    loopTaskId: notice.taskId,
    loopRound: notice.round,
    loopSubtaskId: notice.subtaskId,
    merge: false,
    actions: [buildLoopGroupChatMessageAction(notice.taskId)],
  });
}

function loopPlusHostMessage(message: string, taskId: string): string {
  const task = readLoopTaskRecord(taskId);
  const file = task?.taskStoreFile ?? "";
  if (message === "loop-plus-started") {
    return t("run.loopPlusStarted", { taskId, file });
  }
  if (message === "loop-plus-resumed") {
    return t("run.loopPlusResumed", { taskId, file });
  }
  if (message === "loop-plus-waiting") {
    return t("run.loopPlusWaiting");
  }
  if (message === "loop-plus-user-messages") {
    return t("run.loopPlusUserMessages");
  }
  if (message === "loop-plus-stopped") {
    return t("run.loopPlusStopped");
  }
  if (message === "loop-plus-completed") {
    return t("run.loopPlusCompleted", { taskId });
  }
  if (message === "loop-plus-block-review") {
    return "Loop+ 正在复核剩余要求，检查是否还有可独立推进的工作；本次复核不会放宽安全门槛。";
  }
  if (["loop-plus-blocked", "loop-plus-main-failure-limit", "loop-plus-main-non-retryable", "loop-plus-main-recovery-exhausted", "loop-plus-protocol-paused"].includes(message) && task) {
    return buildLoopPlusPauseText(task, message);
  }
  if (message === "loop-plus-resume-blocked") {
    return t("run.loopPlusPaused", { detail: "上次停止的子任务仍在结束执行或等待资源释放。请等待收尾完成后再次继续；当前不会重复派发这些子任务。" });
  }
  return t("run.loopPlusPaused", { detail: message });
}

/** A selected/visible tab is not required; the binding and native session are. */
function wakeClassicTaskFromPersistence(taskId: string): void {
  if (isExtensionDeactivating || classicRecoveryStarts.has(taskId) || loopOrchestrationOwnership.getCount(taskId) > 0) return;
  const task = readLoopTaskRecord(taskId, { skipLegacyMigration: true });
  const canStart = (candidate: LoopTaskRecord): boolean => candidate.workspaceKey === activeWorkspaceKey
    && candidate.schedulingMode !== "event_driven" && candidate.status === "running"
    && !candidate.userStopSource && !candidate.runtimeInterrupted && !candidate.pendingClarification
    && !candidate.routeCapabilityHold && !isLoopTaskBlockedByMainAiFailureLimit(candidate) && !getActiveLoopSubtaskIds(candidate).length;
  if (!task || !canStart(task)) return;
  const orphanWake = classicLoopOrphanWake.hasPending(taskId);
  if (orphanWake && !classicLoopOrphanWake.hasPendingFor(task)) return;
  const target = orphanWake
    ? resolveOrphanNoticeMainTarget(task)
    : resolveLoopMainPromptTarget(task, { createIfMissing: true });
  if (!target || isTabRunActive(target.tabId) || promptRunHandoff.isBusy(target.tabId)) return;
  const resumePrompt = t("run.hiddenContinuePrompt");
  const input = applyLoopModelRoutingToPrompt({
    displayPrompt: resumePrompt,
    modelPrompt: resumePrompt,
    loopContinuePrompt: resumePrompt,
    contextTags: [],
  }, task.modelRouting, task.originProfile);
  const pendingAtStart = new Set(classicLoopOrphanWake.pendingKeys(taskId));
  classicRecoveryStarts.add(taskId);
  void runLoopPrompt(input, {
    targetTabId: target.tabId,
    resumeTaskId: task.id,
    resumeRequested: true,
    preserveLoopOrigin: true,
    automaticClassicWake: candidate => {
      if (isExtensionDeactivating || !canStart(candidate) || !isSameLoopOrphanNoticeTask(task, candidate)
        || (orphanWake && !classicLoopOrphanWake.hasPendingFor(candidate))
        || loopOrchestrationOwnership.getCount(taskId) > 0
        || isTabRunActive(target.tabId) || promptRunHandoff.isBusy(target.tabId)) return false;
      const currentTarget = orphanWake
        ? resolveOrphanNoticeMainTarget(candidate)
        : resolveLoopMainPromptTarget(candidate, { createIfMissing: false });
      return currentTarget?.tabId === target.tabId && currentTarget.cli === target.cli
        && currentTarget.sessionId === target.sessionId;
    },
  }).catch(error => {
    void logError("loop-classic-persisted-wake-failed", { taskId, error: errorToMessage(error) });
  }).finally(() => {
    classicRecoveryStarts.delete(taskId);
    handOffClassicOrphanWakeAfterExit(taskId, pendingAtStart);
  });
}

function handOffClassicOrphanWakeAfterExit(taskId: string, attempted?: ReadonlySet<string>): void {
  if (loopOrchestrationOwnership.getCount(taskId) || classicRecoveryStarts.has(taskId)
    || !classicLoopOrphanWake.hasPending(taskId)) return;
  try {
    const shouldHandOff = !attempted || classicLoopOrphanWake.pendingKeys(taskId).some(key => !attempted.has(key));
    if (shouldHandOff) wakeClassicTaskFromPersistence(taskId);
  } catch (error) {
    void logError("loop-classic-orphan-wake-handoff-failed", { taskId, error: errorToMessage(error) });
  } finally {
    if (!classicRecoveryStarts.has(taskId)) classicLoopOrphanWake.finish(taskId);
  }
}

function resolveOrphanNoticeMainTarget(
  task: LoopTaskRecord,
  options: { allowNeedsReview?: boolean; createIfMissing?: boolean } = {},
): PromptRunTarget | null {
  if (task.workspaceKey !== activeWorkspaceKey || (task.status !== "running"
    && !(options.allowNeedsReview && task.status === "needs-review")) || task.userStopSource
    || task.runtimeInterrupted || task.pendingClarification || task.loopPlusBlockReview) return null;
  const target = resolveLoopMainPromptTarget(task, { createIfMissing: options.createIfMissing === true });
  if (!target || target.cli !== task.cli || target.sessionId !== (task.sessionId ?? null)) return null;
  const tab = getConversationTabById(target.tabId);
  if (!tab || tab.loopSubtaskId || tab.loopReview) return null;
  const context = resolveConversationTabRunContext(tab);
  if (context.taskRole === "main" && context.loopTaskId === task.id) return target;
  return options.createIfMissing === true && tab.pendingLoopMainTaskId === task.id ? target : null;
}

async function deliverLoopOrphanNotice(task: LoopTaskRecord, notice: LoopOrphanNotice): Promise<boolean> {
  const receiver = createLoopOrphanNoticeReceiver({
    eligible: parent => {
      const current = readLoopTaskRecord(parent.id, { skipLegacyMigration: true });
      return Boolean(current && isSameLoopOrphanNoticeTask(parent, current)
        && resolveOrphanNoticeMainTarget(current) && loopPlusHostOwnership.owns(current.id));
    },
    readMessages: parent => {
      const target = resolveOrphanNoticeMainTarget(parent);
      return target ? getLoopMessagesForTarget(target) : [];
    },
    persistMessages: (parent, messages) => {
      const target = resolveOrphanNoticeMainTarget(parent);
      const message = messages[messages.length - 1];
      if (!target || message?.id !== notice.key) return;
      const live = parent.schedulingMode === "event_driven" ? null : getLiveMessagesForTab(target.tabId, target);
      const stored = messages.slice(0, -1);
      const liveIds = new Set(live?.map(item => item.id));
      const next = live ? [...stored.filter(item => !liveIds.has(item.id)), ...live, message] : messages;
      persistLoopMessagesForTarget(target, next);
      if (!getLoopMessagesForTarget(target).some(item => item.id === notice.key)) return;
      // The runner can still hold the previous message array after the session
      // cache accepted a new one. Its next flush must retain the notice.
      if (live && !live.some(item => item.id === notice.key)) live.push(message);
      sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
    },
    wake: parent => {
      if (parent.schedulingMode === "event_driven") {
        // The same transaction queued the text with the unconfirmed event.
        // checkWaitingTasks/checkDurableMainTasks drives the existing pump.
        return true;
      }
      return classicLoopOrphanWake.request(parent, notice, () => {
        // The host also calls wakeClassicTaskFromPersistence when there is no owner.
        requireLoopOrchestrationHost().wakeClassicLoop(parent.id);
        if (!loopOrchestrationOwnership.getCount(parent.id) && !classicRecoveryStarts.has(parent.id)) {
          classicLoopOrphanWake.finish(parent.id);
        }
      });
    },
  });
  return receiver(task, notice);
}

type LoopPromptOptions = { targetTabId?: string | null; resumeTaskId?: string | null; resumeRequested?: boolean;
  resumeFromClassicChildren?: boolean;
  recoveredClassicBatch?: ClassicLoopRecoveryBatch;
  classicResumeSource?: LoopTaskRecord;
  resumeCandidate?: LoopTaskRecord | null;
  wakeMainOnResume?: boolean;
  resumeUserMessage?: string; preserveLoopOrigin?: boolean; schedulingMode?: "classic" | "event_driven";
  newTaskExecutionSnapshot?: Pick<LoopTaskRecord, "modelRouting" | "originProfile" | "loopSubtaskMode">;
  onTaskCreated?: (taskId: string, target: PromptRunTarget) => void;
  configLockRecovery?: ConfigLockResumeRequest;
  onTaskStarted?: () => void;
  automaticClassicWake?: (current: LoopTaskRecord) => boolean;
  blockedReviewVersion?: Pick<LoopTaskRecord, "taskStoreFile" | "updatedAt">;
};

async function runEventDrivenLoopPrompt(
  input: PromptRunInput,
  options: LoopPromptOptions,
  target: PromptRunTarget,
  onTaskOwnershipAcquired?: (taskId: string, target: PromptRunTarget) => void | Promise<void>,
): Promise<boolean> {
  return getLoopPlusRuntimeAdapter().runEventDriven(input, options, target, onTaskOwnershipAcquired);
}
async function runLoopPrompt(
  input: PromptRunInput,
  options: LoopPromptOptions = {}
): Promise<void> {
  let preflightClassicTaskId: string | null = null;
  let reservedClassicStart = false;
  const ownership: {
    taskId: string | null;
    target: PromptRunTarget | null;
    release: (() => void) | null;
  } = {
    taskId: null,
    target: null,
    release: null,
  };
  try {
    recoverLoopTaskStoreIdentityCatalog();
    if (options.resumeTaskId) {
      const parent = readLoopTaskRecord(options.resumeTaskId);
      if (options.automaticClassicWake && (!parent || !options.automaticClassicWake(parent))) return;
      if (parent && parent.schedulingMode !== "event_driven") {
        if (parent.routeCapabilityHold && loopOrchestrationOwnership.getCount(parent.id)) return;
        if (!options.automaticClassicWake && classicRecoveryStarts.has(parent.id)) return;
        if (!loopPlusHostOwnership.acquire(parent.id)) return;
        preflightClassicTaskId = parent.id;
        if (!options.automaticClassicWake) {
          classicRecoveryStarts.add(parent.id);
          reservedClassicStart = true;
        }
      }
    }
    await runLoopPromptOrchestration(input, { ...options, onTaskCreated: (taskId, target) => {
      // Publish the new classic task only after its host owns the start.
      if (!loopPlusHostOwnership.acquire(taskId)) throw new Error("另一个宿主持有此 Loop 任务执行权。");
      ownership.taskId = taskId;
      ownership.target = target;
    } }, (taskId, target) => {
      ownership.taskId = taskId;
      ownership.target = target;
      const parent = readLoopTaskRecord(taskId);
      if (parent?.schedulingMode !== "event_driven" && !loopPlusHostOwnership.acquire(taskId)) {
        throw new Error("另一个宿主持有此 Loop 任务执行权。");
      }
      ownership.taskId = taskId;
      if (options.automaticClassicWake && (!parent || !options.automaticClassicWake(parent))) {
        throw new Error("classic-loop-auto-wake-obsolete");
      }
      ownership.target = target;
      ownership.release = loopOrchestrationOwnership.acquire(taskId);
      if (reservedClassicStart && preflightClassicTaskId === taskId) {
        classicRecoveryStarts.delete(taskId);
        reservedClassicStart = false;
      }
      const tab = target.tabId && getConversationTabById(target.tabId);
      if (tab && tab.cli === target.cli && !tab.sessionId && !tab.loopSubtaskId && tab.pendingLoopMainTaskId !== taskId) {
        tab.pendingLoopMainTaskId = taskId;
        persistConversationTabsToWorkspaceSettings();
      }
      options.onTaskStarted?.();
    });
  } catch (error) {
    if (options.automaticClassicWake && error instanceof Error && error.message === "classic-loop-auto-wake-obsolete") return;
    if (options.configLockRecovery && !ownership.taskId) throw error;
    const failureMessage = errorToMessage(error);
    const failureTarget = ownership.target ?? resolvePromptRunTarget(options.targetTabId ?? getActiveConversationTabId());
    if (failureTarget) {
      try { appendSystemMessageForLoop(failureTarget, `循环任务启动或执行失败：${failureMessage}`); }
      catch { /* The visible error below is independent of transcript persistence. */ }
    }
    void showErrorWithActions("循环任务运行失败", failureMessage);
    void logError("loop-orchestration-unhandled-error", {
      taskId: ownership.taskId,
      tabId: ownership.target?.tabId ?? null,
      error: failureMessage,
    });
    if (ownership.taskId && ownership.target && loopPlusHostOwnership.owns(ownership.taskId)
      && readLoopTaskRecord(ownership.taskId)?.status === "running") {
      markLoopTaskInterrupted(ownership.taskId, "error", ownership.target, {
        source: "main",
        failureMessage,
      });
    } else if (ownership.taskId && !loopOrchestrationOwnership.getCount(ownership.taskId)
      && readLoopTaskRecord(ownership.taskId)?.status === "running") {
      try {
        updateLoopTaskRecord(ownership.taskId, {
          status: "error", runtimeInterrupted: true,
          finalSummary: `循环任务在执行前启动失败：${failureMessage}`,
          updatedAt: Date.now(),
        });
      } catch (settleError) {
        void logError("loop-orchestration-startup-settlement-failed", {
          taskId: ownership.taskId, error: errorToMessage(settleError),
        });
      }
    }
  } finally {
    ownership.release?.();
    if (reservedClassicStart && preflightClassicTaskId) classicRecoveryStarts.delete(preflightClassicTaskId);
    if (preflightClassicTaskId && loopOrchestrationOwnership.getCount(preflightClassicTaskId) === 0) {
      loopPlusHostOwnership.release(preflightClassicTaskId);
    }
    if (ownership.taskId && readLoopTaskRecord(ownership.taskId)?.schedulingMode !== "event_driven"
      && loopOrchestrationOwnership.getCount(ownership.taskId) === 0) loopPlusHostOwnership.release(ownership.taskId);
    if (ownership.taskId && loopOrchestrationOwnership.getCount(ownership.taskId) === 0) {
      handOffClassicOrphanWakeAfterExit(ownership.taskId);
      const task = readLoopTaskRecord(ownership.taskId);
      if (task?.schedulingMode === "event_driven" && task.cli === "codex" && task.status === "needs-review"
        && isLoopTaskBlockedByMainAiFailureLimit(task)
        && isLoopMainStartupConfigLockTimeout(task)) refreshOpenLoopGroupChatPanelForTask(task.id);
    }
    await postPanelState();
  }
}

async function waitForLoopTaskClarification(task: LoopTaskRecord, target: PromptRunTarget): Promise<boolean> {
  const request = task.pendingClarification;
  if (!request) {
    return true;
  }
  void openLoopGroupChatPanel(task.id, { focus: true });
  const submission = await waitForOrchestratorClarificationWithAttention(loopClarificationScope(task.id), request, {
    timeoutMs: readHumanInteractionTimeoutMs(),
    recordHistory: recordOrchestratorInteractionResponse,
  });
  const latest = readLoopTaskRecord(task.id) ?? task;
  if (latest.status === "stopped" || latest.status === "error") {
    return false;
  }
  if (submission.status !== "completed") {
    const paused = updateLoopTaskRecord(task.id, {
      status: "needs-review",
      pendingClarification: undefined,
      activeSubtaskId: null,
      activeSubtaskIds: [],
      finalSummary: "用户拒绝了主任务澄清，任务已暂停。",
      updatedAt: Date.now(),
    }) ?? latest;
    appendSystemMessageForLoop(target, buildLoopTaskNeedsReviewText(paused));
    refreshOpenLoopGroupChatPanelForTask(task.id);
    return false;
  }
  const answer = formatOrchestratorClarificationAnswer(submission, request.formFields);
  const nextRequirements = appendLoopSupplementalRequirement(latest.supplementalRequirements, answer);
  updateLoopTaskRecord(task.id, {
    supplementalRequirements: nextRequirements,
    pendingClarification: undefined,
    updatedAt: Date.now(),
  });
  appendLoopSupplementalRequirementToCommunication(latest, answer);
  appendTextFileEnsuringDir(
    buildLoopMainSubChatTranscriptFile(latest.communicationDir),
    `\n## 用户补充澄清\n${answer}\n`,
  );
  refreshOpenLoopGroupChatPanelForTask(task.id);
  return true;
}

async function runLoopPromptOrchestration(
  input: PromptRunInput,
  options: LoopPromptOptions = {},
  onTaskOwnershipAcquired?: (taskId: string, target: PromptRunTarget) => void | Promise<void>,
): Promise<void> {
  const target = resolvePromptRunTarget(options.targetTabId ?? getActiveConversationTabId());
  if (!target || !input.displayPrompt.trim()) {
    if (options.configLockRecovery) throw new Error(options.configLockRecovery.unavailableMessage);
    return;
  }
  const resumeTaskId = options.resumeTaskId?.trim() || null;
  const rejectRetiredTask = (): boolean => {
    if (!isRetiredDepartmentContinuation(target.tabId) && !(resumeTaskId && isRetiredDepartmentTaskId(resumeTaskId))) return false;
    if (options.configLockRecovery) throw new Error(options.configLockRecovery.unavailableMessage);
    void showErrorWithActions("任务模式不可用", RETIRED_DEPARTMENT_TASK_MESSAGE);
    return true;
  };
  if (rejectRetiredTask()) return;
  if (target.cli === "opencode") input = await hydrateOpenCodePromptRoleModels(input, target.cli);
  if (target.cli === "opencode" && rejectRetiredTask()) return;
  if (!options.automaticClassicWake && await runEventDrivenLoopPrompt(input, options, target, onTaskOwnershipAcquired)) {
    return;
  }
  if (options.configLockRecovery) throw new Error(options.configLockRecovery.unavailableMessage);

  const resumeRequested = options.resumeRequested === true;
  const preserveLoopOrigin = options.preserveLoopOrigin === true;

  let task: LoopTaskRecord | null = null;
  let blockedReviewSummary: string | undefined;
  let commitClassicResume: (() => LoopTaskRecord | null) | undefined;
  let routeResumeHeld = false;
  let routeRecoveryIds: string[] = [];
  let round = 1;
  let resumeReadUnavailableReason: string | undefined;
  const canTakeOverResumedChildren = (candidate: LoopTaskRecord) => shouldWakeLoopMainAfterSubtaskCompletion(candidate)
    && !loopOrchestrationOwnership.getCount(candidate.id) && !isTabRunActive(target.tabId);
  const childHandoff = options.resumeFromClassicChildren || Boolean(options.recoveredClassicBatch);
  const explicitClassic = !!(options.recoveredClassicBatch || options.classicResumeSource);
  const matchesClassicSource = (candidate: LoopTaskRecord) => {
    const source = options.classicResumeSource;
    return !source || (isSameLoopOrphanNoticeTask(source, candidate)
      && source.status === candidate.status && source.updatedAt === candidate.updatedAt
      && source.userStopSource === candidate.userStopSource);
  };
  const canResumeMainDecision = (candidate: LoopTaskRecord) => options.recoveredClassicBatch
    ? options.recoveredClassicBatch.isCurrent(candidate) && !isTabRunActive(target.tabId)
    : canTakeOverResumedChildren(candidate);

  if (resumeTaskId) {
    let existingTask = readLoopTaskRecord(resumeTaskId, {
      skipLegacyMigration: true,
      onUnavailable: (reason) => { resumeReadUnavailableReason = reason; },
    });
    if (options.blockedReviewVersion && (!existingTask || !isClassicLoopBlockedReviewDue(existingTask)
      || existingTask.taskStoreFile !== options.blockedReviewVersion.taskStoreFile
      || existingTask.updatedAt !== options.blockedReviewVersion.updatedAt)) return;
    // Resume can rebind/reset persisted state below; reject a foreign owner
    // before any of those writes, as well as at the execution handoff.
    if (existingTask && existingTask.schedulingMode !== "event_driven"
      && loopPlusHostOwnership.hasForeignClaim(existingTask.id)) return;
    if (explicitClassic && (!existingTask || !matchesClassicSource(existingTask)
      || existingTask.status === "completed" || isTabRunActive(target.tabId))) return;
    if (childHandoff
      && (!existingTask || !canResumeMainDecision(existingTask)
      || !isLoopTaskCompatibleWithTarget(existingTask, target, { allowMissingTaskSessionId: true }))) return;
    if (hasRetiredDepartmentIdentity(existingTask)) {
      void showErrorWithActions("任务模式不可用", RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    if (!existingTask) {
      const ownership = inspectLoopTaskIdentityOwnership(resumeTaskId);
      if (ownership !== "ordinary" || (resumeReadUnavailableReason && resumeReadUnavailableReason !== "task-not-found")) {
        appendSystemMessageForLoop(target, t("loopGroupChatChat.originalRuntimeUnavailable"));
        void logInfo("loop-task-resume-identity-rejected", {
          taskId: resumeTaskId,
          reason: ownership === "ordinary" ? resumeReadUnavailableReason : ownership,
        });
        return;
      }
    }
    if (existingTask && isLoopTaskBlockedByMainAiFailureLimit(existingTask)) {
      appendSystemMessageForLoop(target, buildLoopTaskNeedsReviewText(existingTask));
      return;
    }
    const targetSessionId = resolveLoopTaskSessionId(target);
    if (
      existingTask
      && resumeRequested
      && !preserveLoopOrigin
      && !explicitClassic
      && existingTask.workspaceKey === activeWorkspaceKey
      && (existingTask.cli !== target.cli || existingTask.sessionId !== targetSessionId)
    ) {
      existingTask = bindLoopTaskToRuntimeTarget(
        existingTask.id,
        target.cli,
        targetSessionId,
      ) ?? existingTask;
    }
    const shouldResumeCompletedWithoutCompletionMessages = Boolean(
      existingTask
      && existingTask.status === "completed"
      && !hasCompleteLoopCompletionMessagesForTask(target, existingTask.id)
    );
    if (options.automaticClassicWake) {
      // An automatic wake must preserve the existing run and child reservations.
      if (!existingTask || !options.automaticClassicWake(existingTask)) return;
      task = existingTask;
    } else if (
      !options.automaticClassicWake && existingTask
      && isLoopTaskCompatibleWithTarget(existingTask, target, { allowMissingTaskSessionId: true })
      && (!isLoopTaskCompleted(existingTask) || shouldResumeCompletedWithoutCompletionMessages)
    ) {
      const resumeConfigId = getActiveConfigIdForCli(target.cli);
      blockedReviewSummary = isClassicLoopNeedsReviewRecoveryEligible(existingTask) ? existingTask.finalSummary : undefined;
      const source = existingTask;
      const heldRoute = source.routeCapabilityHold ?? findClassicHeldSubtaskRoute(source.subTasks);
      const commitResume = () => {
        const resumeRouting = resumeRequested && !preserveLoopOrigin ? {
          modelRouting: loopModelRoutingFromPromptInput(input, { mainCli: target.cli }) ?? undefined,
          ...(resumeConfigId ? { originProfile: applyLoopPromptThinkingToOriginProfile({ ...source.originProfile, configId: resumeConfigId }, input) } : {}),
        } : {};
        const routeHold = heldRoute && requireLoopOrchestrationHost().checkClassicSubtaskResumeRoute(
          { ...source, ...resumeRouting }, input, target.cli,
        );
        routeResumeHeld = Boolean(routeHold);
        const sourceActiveIds = getActiveLoopSubtaskIds(source);
        routeRecoveryIds = heldRoute && !routeResumeHeld
          ? source.subTasks.filter(item => (item.routeCapabilityHold || sourceActiveIds.includes(item.id))
            && item.status !== "completed" && item.status !== "skipped").map(item => item.id)
          : [];
        const recoveredIds = routeResumeHeld ? sourceActiveIds : [
          ...new Set([...(options.recoveredClassicBatch?.activeSubtaskIds ?? []), ...routeRecoveryIds]),
        ];
        const task = updateLoopTaskRecord(source.id, {
          status: "running",
          ...(source.userStopSource || blockedReviewSummary !== undefined ? { finalSummary: undefined, loopExternalPrerequisite: undefined } : {}),
          runtimeInterrupted: undefined,
          userStopSource: undefined,
          activeSubtaskId: recoveredIds[0] ?? null,
          activeSubtaskIds: recoveredIds,
          ...resumeRouting,
          ...(heldRoute ? { routeCapabilityHold: routeHold ?? heldRoute } : {}),
          updatedAt: Date.now(),
        }, {
          allowCompletedToRunning: shouldResumeCompletedWithoutCompletionMessages,
          ...(explicitClassic || heldRoute ? {
            expectedOrdinaryRun: {
              taskStoreFile: source.taskStoreFile,
              updatedAt: source.updatedAt,
              explicitResumeFrom: source.status,
            },
          } : source.status === "needs-review" ? {
            expectedOrdinaryRun: {
              taskStoreFile: source.taskStoreFile,
              updatedAt: source.updatedAt,
              ...(resumeRequested && !options.blockedReviewVersion
                ? { explicitResumeFrom: "needs-review" as const } : { wakeFrom: "needs-review" as const }),
            },
          } : {}),
        });
        if (!task || routeResumeHeld) return task;
        const round = resolveLoopResumeRound(task);
        appendSystemMessageForLoop(target, buildLoopTaskResumedText(task, round), (
          {
            taskRole: "main",
            loopTaskId: task.id,
            loopRound: round,
            merge: false,
            actions: [buildLoopGroupChatMessageAction(task.id, round)],
          }
        ));
        void logInfo("loop-task-resumed", {
          taskId: task.id,
          round,
          tabId: target.tabId,
          cli: target.cli,
          completedWithoutCompletionMessages: shouldResumeCompletedWithoutCompletionMessages,
        });
        return task;
      };
      if (explicitClassic || heldRoute) {
        task = source;
        commitClassicResume = commitResume;
      } else {
        task = commitResume();
        if (!task) return;
      }
      if (!input.loopContinuePrompt) {
        input = {
          ...input,
          loopContinuePrompt: normalizeLoopContinuePrompt(input.displayPrompt || input.modelPrompt),
        };
      }
    }
  }

  if (!task && resumeRequested && (preserveLoopOrigin || explicitClassic)) {
    appendSystemMessageForLoop(target, t("loopGroupChatChat.originalRuntimeUnavailable"));
    void logInfo("loop-task-resume-not-found", { tabId: target.tabId, cli: target.cli, preserveLoopOrigin });
    return;
  }

  const loopTaskEntry = await resolveLoopTaskAtCreationBoundary<LoopTaskRecord>({
    candidateId: task?.id ?? resumeTaskId,
    prepareRunner: async () => {
      if (!await configApplyQueue.waitForIdle(target.cli)) {
        throw new Error("配置应用失败，循环任务未启动。");
      }
    },
    readTask: (taskId) => readLoopTaskRecord(taskId, {
      onUnavailable: (reason) => { resumeReadUnavailableReason = reason; },
    }),
    isReusableContinuation: (candidate) => (
      isLoopTaskCompatibleWithTarget(candidate, target, { allowMissingTaskSessionId: true })
      && (!options.automaticClassicWake || options.automaticClassicWake(candidate))
      && (!childHandoff || canResumeMainDecision(candidate))
      && !isLoopTaskBlockedByMainAiFailureLimit(candidate)
      && (!isLoopTaskCompleted(candidate)
        || (candidate.status === "completed" && !hasCompleteLoopCompletionMessagesForTask(target, candidate.id)))
    ),
    allowFallbackCreation: !preserveLoopOrigin && !childHandoff && !explicitClassic,
    isMissingCandidateFallbackAllowed: (taskId) => {
      const ownership = inspectLoopTaskIdentityOwnership(taskId);
      return ownership === "ordinary" && (!resumeReadUnavailableReason || resumeReadUnavailableReason === "task-not-found");
    },
    assertNewTaskAvailable: () => assertModeAvailable(
      options.schedulingMode === "event_driven" ? "loop_plus" : "loop",
      readToolSettings(),
    ),
    beforeFallbackCreation: () => {
      if (resumeRequested) {
        appendSystemMessageForLoop(target, t("run.loopResumeUnavailableStartNew"));
        void logInfo("loop-task-resume-not-found", { tabId: target.tabId, cli: target.cli, preserveLoopOrigin });
      }
    },
    createTask: () => {
      const initialSessionId = resolveLoopTaskSessionId(target);
      let createdTask = createLoopTaskRecord(target.cli, input.displayPrompt, {
        sessionId: initialSessionId,
        beforePersist: taskId => options.onTaskCreated?.(taskId, target),
      });
      const modelRouting = options.newTaskExecutionSnapshot?.modelRouting
        ?? loopModelRoutingFromPromptInput(input, { mainCli: target.cli });
      const originProfile = options.newTaskExecutionSnapshot?.originProfile ?? captureLoopOriginProfile({
        cli: target.cli,
        configId: getActiveConfigIdForCli(target.cli),
        mainModel: modelRouting?.main.model,
        subtaskModel: modelRouting?.subtask.model,
        subtaskCli: modelRouting?.subtask.cli ?? input.loopSubtaskCli,
        subtaskConfigId: modelRouting?.subtask.configId ?? input.loopSubtaskConfigId,
        frontendModel: modelRouting?.subtaskFrontend?.model ?? input.loopSubtaskFrontendModel,
        frontendCli: modelRouting?.subtaskFrontend?.cli ?? input.loopSubtaskFrontendCli,
        frontendConfigId: modelRouting?.subtaskFrontend?.configId ?? input.loopSubtaskFrontendConfigId,
        mainThinkingMode: input.loopMainThinkingMode,
        subtaskThinkingMode: input.loopSubtaskThinkingMode,
        subtaskFrontendThinkingMode: input.loopSubtaskFrontendThinkingMode,
      });
      if (modelRouting || originProfile) {
        createdTask = updateLoopTaskRecord(createdTask.id, {
          ...(modelRouting ? { modelRouting } : {}),
          ...(originProfile ? { originProfile } : {}),
          updatedAt: Date.now(),
        }) ?? {
          ...createdTask,
          ...(modelRouting ? { modelRouting } : {}),
          ...(originProfile ? { originProfile } : {}),
        };
      }
      ensureLoopMainSubChatTranscript(createdTask);
      appendSystemMessageForLoop(target, buildLoopTaskStartedText(createdTask), (
        {
          taskRole: "main",
          loopTaskId: createdTask.id,
          merge: false,
          actions: [buildLoopGroupChatMessageAction(createdTask.id)],
        }
      ));
      return createdTask;
    },
  });
  task = loopTaskEntry.task;
  if (!task) {
    if (!options.automaticClassicWake) appendSystemMessageForLoop(target, t("loopGroupChatChat.originalRuntimeUnavailable"));
    return;
  }
  if (commitClassicResume) {
    if (!loopPlusHostOwnership.owns(task.id) || !matchesClassicSource(task) || isTabRunActive(target.tabId)
      || (childHandoff && !canResumeMainDecision(task))) return;
    task = commitClassicResume();
    if (!task) return;
  }
  if (!loopTaskEntry.created) {
    round = resolveLoopResumeRound(task);
  }

  if (!task) {
    return;
  }
  onTaskOwnershipAcquired?.(task.id, target);
  if (options.automaticClassicWake) {
    appendSystemMessageForLoop(target, buildLoopTaskResumedText(task, round), {
      taskRole: "main", loopTaskId: task.id, loopRound: round, merge: false,
      actions: [buildLoopGroupChatMessageAction(task.id, round)],
    });
  }
  await postPanelState();
  void openLoopGroupChatPanel(task.id);
  if (routeResumeHeld) return;

  const orchestration = requireLoopOrchestrationHost();
  const observation = orchestration.observeClassicLoop(task.id);
  options.recoveredClassicBatch?.release();
  const settledBatches: Array<Awaited<ReturnType<typeof runLoopSubtasksBatchWithRetry>>> = [];
  const taskId = task.id;
  const mainTarget = target;
  let batchesInFlight = 0;
  function launchBatch(batchTask: LoopTaskRecord, batchRound: number, subtasks: LoopSubtaskRecord[]) {
    batchesInFlight++;
    void runLoopSubtasksBatchWithRetry({
      input,
      target: mainTarget,
      task: batchTask,
      round: batchRound,
      subtasks,
    }).then((results) => {
      settledBatches.push(results);
    }, (error) => {
      void logError("loop-subtask-batch-error", { taskId, error: errorToMessage(error) });
      settledBatches.push(subtasks.map((subtask) => ({ subtask, status: "error" })));
    }).finally(() => {
      batchesInFlight--;
      orchestration.wakeClassicLoop(taskId);
    });
  }
  try {
    if (options.recoveredClassicBatch || routeRecoveryIds.length) {
      const latest = readLoopTaskRecord(taskId);
      if (!latest || latest.status !== "running" || latest.userStopSource) return;
      const recoveredIds = new Set([...(options.recoveredClassicBatch?.subtaskIds ?? []), ...routeRecoveryIds]);
      const subtasks = latest.subTasks.filter(child => recoveredIds.has(child.id)
        && child.status !== "completed" && child.status !== "skipped");
      if (subtasks.length) {
        const revision = observation.revision();
        launchBatch(latest, round, subtasks);
        round++;
        if (routeRecoveryIds.length || (!latest.supplementalRequirements?.length
          && !captureClassicProgress(latest, true).reports.length)) await observation.wait(revision);
      }
    }
  while (true) {
    const current = readLoopTaskRecord(task.id);
    if (options.automaticClassicWake && (!current || current.status !== "running" || current.userStopSource)) return;
    const latest: LoopTaskRecord = current ?? task;
    task = latest;
    if (isLoopTaskBlockedByMainAiFailureLimit(latest)) {
      appendSystemMessageForLoop(target, buildLoopTaskNeedsReviewText(latest));
      return;
    }
    if (latest.status === "needs-review" || latest.status === "error" || latest.status === "stopped") {
      return;
    }
    for (const subtaskResults of settledBatches.splice(0)) {
      const interrupted = subtaskResults.find((result) => (result.status === "error" || result.status === "stopped")
        && !result.watchdogRecovered && !result.interruptionReported && !result.routeHeld && !result.skipped && latest.subTasks.find((item) => item.id === result.subtask.id)?.status !== "skipped");
      if (interrupted) {
        appendSystemMessageForLoop(target, interrupted.status === "stopped"
          ? t("run.loopSubtaskStoppedAwaitingCompletion", { title: interrupted.subtask.title })
          : t("run.loopSubtaskFailedAwaitingCompletion", { title: interrupted.subtask.title }));
        return;
      }
      const finished = subtaskResults.filter((result) => result.status === "end").map((result) => result.subtask);
      if (finished.length) appendSystemMessageForLoop(target, buildLoopMainResumeText(taskId, round, finished));
    }
    if (latest.routeCapabilityHold) {
      if (!batchesInFlight) return;
      await observation.wait(observation.revision());
      continue;
    }
    if (latest.pendingClarification) {
      const continued = await waitForLoopTaskClarification(latest, target);
      if (!continued) {
        return;
      }
      continue;
    }
    if (isLoopTaskCompleted(latest)) {
      if (classicLoopOrphanWake.hasPending(latest.id) || hasCompleteLoopCompletionMessagesForTask(target, latest.id)) {
        return;
      }
      const resumed = updateLoopTaskRecord(latest.id, {
        status: "running",
        activeSubtaskId: null,
        activeSubtaskIds: [],
        updatedAt: Date.now(),
      }, { allowCompletedToRunning: true }) ?? latest;
      task = resumed;
      round = resolveLoopResumeRound(resumed);
      appendSystemMessageForLoop(target, buildLoopTaskResumedText(resumed, round), (
        {
          taskRole: "main",
          loopTaskId: resumed.id,
          loopRound: round,
          merge: false,
          actions: [buildLoopGroupChatMessageAction(resumed.id, round)],
        }
      ));
      void logInfo("loop-task-completed-without-final-summary-resumed", {
        taskId: resumed.id,
        round,
        tabId: target.tabId,
        cli: target.cli,
      });
      continue;
    }

    const revision = observation.revision();
    let decisionRunResult: Awaited<ReturnType<LoopOrchestrationHost["runClassicLoopMainDecision"]>>;
    try {
      decisionRunResult = await runClassicLoopMainDecision({
        input,
        target,
        task: latest,
        round,
        blockedReviewSummary,
      });
    } catch (error) {
      void logError("loop-main-decision-run-error", {
        taskId: latest.id,
        round,
        error: errorToMessage(error),
      });
      markLoopTaskInterrupted(latest.id, "error", target, {
        source: "main",
        failureMessage: errorToMessage(error),
      });
      return;
    }
    if (decisionRunResult.status !== "pending-requirements") blockedReviewSummary = undefined;

    if (decisionRunResult.status === "interrupted") {
      markLoopTaskInterrupted(decisionRunResult.task.id, decisionRunResult.runStatus, target, {
        source: "main",
      });
      return;
    }
    if (decisionRunResult.status === "completed") {
      appendSystemMessageForLoop(target, buildLoopTaskCompletedText(decisionRunResult.task));
      appendLoopAnswerConclusionMessage(target, decisionRunResult.task, decisionRunResult.decision);
      appendLoopFinalSummaryMessage(target, decisionRunResult.task, decisionRunResult.decision);
      notifyLoopTaskCompletion(humanInteractionAttention, decisionRunResult.task);
      return;
    }
    if (decisionRunResult.status === "needs-review") {
      appendSystemMessageForLoop(target, buildLoopTaskNeedsReviewText(decisionRunResult.task));
      return;
    }
    if (decisionRunResult.status === "pending-requirements" || decisionRunResult.status === "awaiting-route-change") {
      continue;
    }
    if (decisionRunResult.status === "reconsider") {
      round += 1;
      continue;
    }
    if (decisionRunResult.status === "awaiting-input") {
      continue;
    }
    if (decisionRunResult.status === "waiting") {
      round += 1;
      await observation.wait(revision);
      continue;
    }

    const subtasks = decisionRunResult.subtasks;
    launchBatch(decisionRunResult.task, round, subtasks);
    round += 1;
    await observation.wait(revision);
  }
  } finally {
    observation.dispose();
  }

}

function requireLoopOrchestrationHost(): LoopOrchestrationHost {
  if (!loopOrchestrationHost) {
    throw new Error("loop-orchestration-host-not-initialized");
  }
  return loopOrchestrationHost;
}

function appendLoopMainSubChatMainDecision(...args: Parameters<LoopOrchestrationHost["appendLoopMainSubChatMainDecision"]>): ReturnType<LoopOrchestrationHost["appendLoopMainSubChatMainDecision"]> {
  return requireLoopOrchestrationHost().appendLoopMainSubChatMainDecision(...args);
}

function appendLoopMainSubChatSubtaskFinished(...args: Parameters<LoopOrchestrationHost["appendLoopMainSubChatSubtaskFinished"]>): ReturnType<LoopOrchestrationHost["appendLoopMainSubChatSubtaskFinished"]> {
  return requireLoopOrchestrationHost().appendLoopMainSubChatSubtaskFinished(...args);
}

function appendLoopSupplementalRequirement(...args: Parameters<LoopOrchestrationHost["appendLoopSupplementalRequirement"]>): ReturnType<LoopOrchestrationHost["appendLoopSupplementalRequirement"]> {
  return requireLoopOrchestrationHost().appendLoopSupplementalRequirement(...args);
}

function appendLoopSupplementalRequirementToCommunication(...args: Parameters<LoopOrchestrationHost["appendLoopSupplementalRequirementToCommunication"]>): ReturnType<LoopOrchestrationHost["appendLoopSupplementalRequirementToCommunication"]> {
  return requireLoopOrchestrationHost().appendLoopSupplementalRequirementToCommunication(...args);
}

function appendTextFileEnsuringDir(...args: Parameters<LoopOrchestrationHost["appendTextFileEnsuringDir"]>): ReturnType<LoopOrchestrationHost["appendTextFileEnsuringDir"]> {
  return requireLoopOrchestrationHost().appendTextFileEnsuringDir(...args);
}

function readTextFileIfNonEmpty(...args: Parameters<LoopOrchestrationHost["readTextFileIfNonEmpty"]>): ReturnType<LoopOrchestrationHost["readTextFileIfNonEmpty"]> {
  return requireLoopOrchestrationHost().readTextFileIfNonEmpty(...args);
}

function runClassicLoopMainDecision(...args: Parameters<LoopOrchestrationHost["runClassicLoopMainDecision"]>): ReturnType<LoopOrchestrationHost["runClassicLoopMainDecision"]> {
  return createPerformanceTrace("loop", args[0].target.cli, "main", {
    schedulingMode: "classic", taskId: args[0].task.id, round: args[0].round,
  }).measure("main-decision",
    () => requireLoopOrchestrationHost().runClassicLoopMainDecision(...args),
    (result) => result.status === "interrupted" ? (result.runStatus === "stopped" ? "stopped" : "failed") : "returned");
}

function runLoopSubtasksBatchWithRetry(...args: Parameters<LoopOrchestrationHost["runLoopSubtasksBatchWithRetry"]>): ReturnType<LoopOrchestrationHost["runLoopSubtasksBatchWithRetry"]> {
  return createPerformanceTrace("loop", args[0].target.cli, "subtask", {
    schedulingMode: "classic", taskId: args[0].task.id, round: args[0].round,
  }).measure("subtask-batch",
    () => requireLoopOrchestrationHost().runLoopSubtasksBatchWithRetry(...args));
}

function writeTextFileEnsuringDir(...args: Parameters<LoopOrchestrationHost["writeTextFileEnsuringDir"]>): ReturnType<LoopOrchestrationHost["writeTextFileEnsuringDir"]> {
  return requireLoopOrchestrationHost().writeTextFileEnsuringDir(...args);
}

// Loop prompt run runtime helpers moved to extensionHost/promptRunRuntime.ts.

function resolvePreloadedExecutionModel(input: PromptRunInput, cli: CliName): string | null {
  const loopSubtaskCli = input.taskRole === "subtask" ? parseCliName(input.loopSubtaskCli) : undefined;
  const lookupCli = loopSubtaskCli ?? cli;
  const explicitConfigId = input.taskRole === "subtask" && typeof input.loopSubtaskConfigId === "string"
    ? input.loopSubtaskConfigId.trim()
    : "";
  const configId = explicitConfigId || getActiveConfigIdForCli(lookupCli);
  const recorded = resolveRecordedExecutionModel(input, getSelectedCliModel(lookupCli, configId));
  if (!recorded) {
    return null;
  }
  const displayName = modelSettingsHost.getModelDisplayName(lookupCli, recorded);
  return typeof displayName === "string" && displayName.trim() ? displayName.trim() : recorded;
}

function preloadUserMessageForPrompt(input: PromptRunInput, target: PromptRunTarget, options: { captureTaskSummary?: boolean; messageId?: string } = {}): PromptRunInput {
  if (input.preloadedUserMessageId) {
    return input;
  }
  const tab = getConversationTabById(target.tabId);
  if (options.captureTaskSummary !== false) {
    rememberConversationTaskSummarySubmission(input, target, true);
  }
  const firstExecutionModel = resolveRecordedExecutionModel(input, getSelectedCliModel(target.cli));
  const firstExecutionDisplayModel = resolvePreloadedExecutionModel(input, target.cli);
  const newlyLocked = markConversationTabExecutionLocked(target.tabId, firstExecutionModel);
  if (newlyLocked) {
    void postPanelState();
  }
  const executionModel = newlyLocked
    ? firstExecutionDisplayModel
    : firstExecutionDisplayModel;
  const createdAt = Date.now();
  const messageId = options.messageId ?? createMessageId();
  const executionProfile = buildConversationExecutionProfile(
    input.taskRole === "subtask" ? input.loopSubtaskConfigId ?? getActiveConfigIdForCli(target.cli) : getActiveConfigIdForCli(target.cli),
    firstExecutionModel,
    input.thinkingModeOverride ?? getEffectiveThinkingMode(target.cli, input.model ?? getSelectedCliModel(target.cli)),
  );
  const message = buildUserChatMessage({
    ...input,
    executionModel,
    executionProfile,
  }, createdAt, messageId);
  conversationTabSelectionDrafts.clear(activeWorkspaceKey, target.tabId);
  if (tab) completedLoopSubtaskTabs.forgetRestoredTab(tab);
  const messageTarget = target.sessionId
    ? loadSessionMessages(target.cli, target.sessionId)
    : getPendingSessionDraft(target.tabId, target.cli).messages;
  const messageAlreadyPresent = messageTarget.some((existing) => existing.id === messageId);
  if (!messageAlreadyPresent) {
    appendMessageToStore(messageTarget, message);
    sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
  }
  if (!target.sessionId) {
    updatePendingSessionDraft(target.tabId, { messages: messageTarget }, target.cli);
  }
  return {
    ...input,
    preloadedUserMessageId: messageId,
  };
}

function rememberConversationTaskSummarySubmission(input: PromptRunInput, target: PromptRunTarget, newSubmission = false) {
  if (input.taskRole === "subtask" || input.vibeChild) return undefined;
  const tab = getConversationTabById(target.tabId);
  if (!tab) return undefined;
  const draft = getPendingSessionDraft(target.tabId, target.cli);
  return pendingConversationTaskSummarySubmissions.remember(tab, activeWorkspaceKey, draft, () => {
    const task = input.loopTaskId ? readLoopTaskRecord(input.loopTaskId) : null;
    const requirement = newSubmission ? input.displayPrompt : task?.rootPrompt ?? input.displayPrompt;
    if (!requirement?.trim()) return undefined;
    const configId = getActiveConfigIdForCli(target.cli);
    const model = input.model ?? getSelectedCliModel(target.cli, configId);
    return {
      workspace: activeWorkspaceKey, draft, requirement, model,
      thinkingMode: input.thinkingModeOverride ?? getEffectiveThinkingMode(target.cli, model),
      command: getCliCommand(target.cli),
      args: [...getCliArgs(target.cli)],
      openCodeVariant: target.cli === "opencode" ? normalizeOpenCodeThinkingEffort(
        input.executionProfile?.openCodeVariant ?? input.thinkingModeOverride
          ?? input.loopMainThinkingMode
          ?? getOpenCodeRoleVariantFromStore(modelStore, configId, model, "main"),
      ) : null,
    };
  }, newSubmission);
}

function appendSystemMessageForPromptTarget(target: PromptRunTarget, content: string): void {
  if (!content.trim()) {
    return;
  }
  const messageTarget = target.sessionId
    ? loadSessionMessages(target.cli, target.sessionId)
    : getPendingSessionDraft(target.tabId, target.cli).messages;
  const message: ChatMessage = {
    id: createMessageId(),
    role: "system",
    content,
    createdAt: Date.now(),
  };
  appendMessageToStore(messageTarget, message);
  sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
  persistMessagesForTab(target.cli, target.sessionId, target.tabId, messageTarget);
}

async function getOpenCodeConfigPreflightMessage(): Promise<string | null> {
  try {
    await prepareOpenCodeRuntime();
    return null;
  } catch (error) {
    return errorToMessage(error);
  }
}

function maybePersistLongTermMemoryFromRun(options: {
  status: TaskRunStatus;
  cli: CliName;
  prompt: string;
  messages: readonly ChatMessage[];
  taskRole?: LoopTaskRole;
  loopTaskId?: string;
  loopRound?: number;
  loopSubtaskId?: string;
  skip?: boolean;
}): void {
  if (options.skip) {
    return;
  }
  const runtimeSettings = buildLongTermMemoryRuntimeSettings();
  if (!isMemoryRuntimeOperationAllowed("update", runtimeSettings)) {
    return;
  }
  const paths = getActiveWorkspaceMemoryPaths();
  if (!paths) {
    return;
  }
  const assistantResponse = getLatestAssistantResponseForLongTermMemory(options.messages);
  if (!assistantResponse) {
    return;
  }
  try {
    persistPromptRunSummary(paths, {
      prompt: options.prompt,
      assistantResponse,
      cli: options.cli,
      status: options.status,
      taskRole: options.taskRole,
      loopTaskId: options.loopTaskId,
      loopRound: options.loopRound,
      loopSubtaskId: options.loopSubtaskId,
    });
  } catch (error) {
    void logError("long-term-memory-persist-error", {
      error: String(error),
      workspace: paths.workspaceRoot,
      cli: options.cli,
    });
  }
}


function preemptActivePromptRun(tabId: string): void {
  if (resolveLoopPlusParentStopContext(tabId)?.schedulingMode === "event_driven") {
    cancelLoopPlusInvocation(tabId);
    return;
  }
  if (stopLoopPlusInvocationRunner(tabId)) {
    return;
  }
  stopRunForTab(tabId, null);
}

async function takeOverSessionForTab(target: PromptRunTarget, isAborted?: () => boolean): Promise<boolean> {
  if (isRetiredDepartmentContinuation(target.tabId)) return false;
  return takeOverSessionTab(target, {
    getWorkspaceKey: () => activeWorkspaceKey,
    getTabs: () => ensureConversationTabs().tabs,
    getActiveRuns: () => {
      const runs: PromptRunTarget[] = [...interactiveRunsByTabId.values(), ...parallelRunsByTabId.values()];
      const primaryTabId = getPrimaryRunTabId();
      if (primaryTabId && primaryPromptRunController.activeCliForRun) {
        runs.push({ tabId: primaryTabId, cli: primaryPromptRunController.activeCliForRun,
          sessionId: primaryPromptRunController.activeSessionId });
      }
      return runs;
    },
    stopTab: (tabId) => stopRunForTab(tabId, null),
    requiresManualClose: (tab) => isRetiredDepartmentContinuation(tab.id) || sessionTabsHost.requiresManualClose(tab),
    isTabRunActive,
    closeTab: closeConversationTabAndRefreshPanel,
  }, () => isExtensionDeactivating || isAborted?.() === true);
}

async function closeLoopSubtaskTabs(taskId: string, subtaskId: string, tabId?: string, attemptId?: string): Promise<void> {
  await closeLoopSubtaskConversationTabs({ taskId, subtaskId, tabId, attemptId }, {
    getTabs: () => ensureConversationTabs().tabs,
    resolveContext: (tab) => resolveLoopSubtaskConversationContext(tab.cli, tab.id),
    isTabRunActive,
    closeTab: closeConversationTabAndRefreshPanel,
  });
}

const completedLoopSubtaskTabs = createCompletedLoopSubtaskTabCleanup({
  getWorkspaceKey: () => activeWorkspaceKey,
  getTabs: () => ensureConversationTabs().tabs,
  isTabRunActive: (tabId) => isTabRunActive(tabId) || promptRunHandoff.isBusy(tabId),
  restoredEvidence: {
    readMessages: (cli, sessionId, workspace) => workspace === activeWorkspaceKey
      ? loadSessionMessages(cli, sessionId)
      : [],
    readRuns: () => readTaskStore().runs,
    readRunsRevision: () => {
      const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(TASK_STORE_FILE, { bigint: true });
      return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
    },
    readTask: (taskId) => readLoopTaskRecord(taskId),
  },
  closeTab: async (tab) => {
    const bindings = getInteractiveSessionBindingsForTab(tab);
    const workspace = activeWorkspaceKey;
    try {
      await sessionTabsHost.closeCompletedSubtaskTabAndRefreshPanel(tab);
    } finally {
      if (workspace === activeWorkspaceKey && getConversationTabById(tab.id) !== tab) {
        releaseClosedSubtaskTabBindings(bindings);
      }
    }
  },
});

function releaseClosedSubtaskTabBindings(bindings: InteractiveSessionBinding[]): void {
  for (const binding of bindings) {
    void loopSubtaskAutoCompactions.wait(binding.cli, binding.sessionId ?? null)
      .then(() => disposeInteractiveRunnerIfUnused(binding)).catch(() => undefined);
  }
}

function prepareLoopSubtaskTabClose(tabId: string, options?: LoopSubtaskTabCloseOptions): () => Promise<void> {
  const replaceLastTab = options?.completed === true;
  if (replaceLastTab && options.expected) return completedLoopSubtaskTabs.prepareClose(tabId, options.expected);
  const workspaceKey = activeWorkspaceKey;
  const tab = getConversationTabById(tabId);
  if (!tab && !replaceLastTab) return async () => {};
  if (!tab) return async () => { throw new Error("未找到捕获的子任务标签，未执行自动关闭。"); };
  const cli = tab.cli;
  const sessionId = getConversationTabSessionIdForCli(tab, cli);
  const context = resolveLoopSubtaskConversationContext(cli, tabId);
  const bindings = getInteractiveSessionBindingsForTab(tab);
  if (replaceLastTab && !context) {
    return async () => { throw new Error("子任务标签身份无法核验，未执行自动关闭。"); };
  }
  const close = context ? prepareLoopSubtaskConversationTabClose({ ...context, tabId }, {
    getTabs: () => ensureConversationTabs().tabs,
    resolveContext: (candidate) => resolveLoopSubtaskConversationContext(candidate.cli, candidate.id),
    isTabRunActive,
    closeTab: (candidateTabId) => replaceLastTab
      ? sessionTabsHost.closeCompletedSubtaskTabAndRefreshPanel(getConversationTabById(candidateTabId)!)
      : closeConversationTabAndRefreshPanel(candidateTabId),
    }) : () => closeConversationTabAndRefreshPanel(tabId);
  return async () => {
    if (workspaceKey !== activeWorkspaceKey) throw new Error("工作区已切换，忽略原子任务标签清理。");
    const current = getConversationTabById(tabId);
    if (current && (current !== tab || current.cli !== cli || getConversationTabSessionIdForCli(current, cli) !== sessionId)) {
      throw new Error("子任务标签已被替代或换绑，保留新任务标签。");
    }
    if (replaceLastTab) {
      const currentContext = current ? resolveLoopSubtaskConversationContext(current.cli, current.id) : null;
      if (!currentContext || currentContext.taskId !== context?.taskId || currentContext.subtaskId !== context?.subtaskId
        || currentContext.round !== context.round) {
        throw new Error("子任务或 attempt 身份已变化，保留当前标签。");
      }
    }
    await close();
    if (getConversationTabById(tabId) === tab) throw new Error("子任务标签仍存在，尚未自动关闭。");
    releaseClosedSubtaskTabBindings(bindings);
  };
}

async function closeLoopSubtaskTabAndRefreshPanel(tabId: string): Promise<void> {
  await prepareLoopSubtaskTabClose(tabId)();
}

type RunPromptOptions = { targetTabId?: string | null; isAborted?: () => boolean; signal?: AbortSignal; onStarted?: () => void;
  onClassicSubtaskRunnerObserved?: PromptRunExecutionOptions["onClassicSubtaskRunnerObserved"];
  admitClassicSubtask?: (input: PromptRunInput, cli: CliName, configId: string | null) => Promise<boolean>;
  prepareModelPrompt?: () => Promise<string | null>;
  onTaskHandoff?: () => void;
  isClassicMainParentInactive?: () => boolean;
  mainQueueOwned?: boolean;
  onLoopSubtaskSessionSettled?: (sessionId: string | null) => void;
  performanceMode?: "vibe" | "loop" | "loop_plus";
  performanceTrace?: PerformanceTrace;
  registerQuestionRun?: (runId: string) => void;
  firstMainExecution?: FirstLoopMainExecution };

const prepareSubtaskWorkspace = createSubtaskWorkspacePolicy();

async function runPrompt(
  input: PromptRunInput,
  options: RunPromptOptions = {},
): Promise<void> {
  assertPromptTargetAvailable(options.targetTabId ?? getActiveConversationTabId(), input.loopTaskId);
  const task = input.loopTaskId ? readLoopTaskRecord(input.loopTaskId) : null;
  const mode = options.performanceMode ?? (task?.schedulingMode === "event_driven" ? "loop_plus" : input.loopTaskId ? "loop" : "vibe");
  const isVibeTurn = mode === "vibe" && !input.loopAsk && !input.loopTaskId && !input.vibeChild;
  if (isVibeTurn) {
    input = { ...input, modelPrompt: appendWorkspaceWriteRule(input.modelPrompt, workspaceSettings.worktreeEnabled === true, resolveWorkspaceCwd()) };
  }
  const tabId = options.targetTabId ?? getActiveConversationTabId();
  const tab = tabId ? getConversationTabById(tabId) : null;
  const binding = tab ? resolveCompletedLoopSubtaskTabBinding(task, activeWorkspaceKey, input) : null;
  const settleBinding = tab && completedLoopSubtaskTabs.bindPrompt(tab, binding?.context ?? null, binding?.provisional ? { provisional: true } : undefined);
  let settledSession: string | null | undefined;
  const trace = createPerformanceTrace(mode, tab?.cli, input.taskRole, {
    ...(input.loopTaskId ? { taskId: input.loopTaskId } : {}),
    ...(task ? { schedulingMode: task.schedulingMode === "event_driven" ? "event_driven" : "classic" } : {}),
    ...(input.loopSubtaskId ? { logicalSubtaskId: input.loopSubtaskId } : {}),
    ...(input.loopAttemptId ? { attemptId: input.loopAttemptId } : {}),
    ...(Number.isSafeInteger(input.loopRound) ? { round: input.loopRound } : task ? { round: task.currentRound } : {}),
  });
  const dispatch = trace.start("runner-dispatch");
  let runnerStarted = false;
  const onStarted = options.onStarted;
  options = { ...options, performanceTrace: trace,
    onLoopSubtaskSessionSettled: settleBinding ? (sessionId) => { settledSession = sessionId; } : undefined,
    onStarted: () => { runnerStarted = true; dispatch(); onStarted?.(); } };
  const invocation = trace.measure("invocation", async () => {
    if (options.firstMainExecution && (!task || input.taskRole !== "main")) {
      throw new Error(t("loopGroupChatChat.originalRuntimeUnavailable"));
    }
    return runPromptQueued(input, options);
  });
  void invocation.then(
    () => { if (!runnerStarted) dispatch("stopped"); },
    () => { if (!runnerStarted) dispatch("threw"); },
  ).catch(() => undefined);
  try {
    await invocation;
  } finally {
    if (input.taskRole === "subtask") loopSubtaskTabStartupTracker.clear(tabId);
    if (settleBinding && settledSession !== undefined) settleBinding(settledSession);
  }
}

async function runClassicLoopPromptWithOrphanWake(input: PromptRunInput, options: RunPromptOptions = {}): Promise<void> {
  const { loopTaskId, loopRound } = input;
  const prepareModelPrompt = options.prepareModelPrompt;
  if (input.taskRole !== "main" || !loopTaskId || !prepareModelPrompt) return runPrompt(input, options);
  const invocation: { evidence?: {
    task: LoopTaskRecord; previousRunId?: string; settle: (completed: boolean) => void;
  } } = {};
  const readRun = () => getLatestLoopRoundRunRecord(loopTaskId, loopRound, "main");
  let completed = false;
  try {
    await runPrompt(input, {
      ...options,
      prepareModelPrompt: async () => {
        invocation.evidence?.settle(false);
        invocation.evidence = undefined;
        const prompt = await prepareModelPrompt();
        if (prompt !== null) {
          const task = readLoopTaskRecord(loopTaskId, { skipLegacyMigration: true });
          const notices = task?.loopOrphanNotices?.filter(notice => !notice.delivered
            && (task.sessionId ?? null) === notice.sessionId && prompt.includes(notice.text.trim()));
          if (task && notices?.length) invocation.evidence = {
            task, previousRunId: readRun()?.id, settle: classicLoopOrphanWake.observeInvocation(task, notices),
          };
        }
        return prompt;
      },
    });
    if (invocation.evidence) {
      const { task, previousRunId } = invocation.evidence;
      const run = readRun();
      completed = run?.status === "end" && run.id !== previousRunId && run.cli === task.cli
        && (run.sessionId ?? null) === (task.sessionId ?? null);
    }
  } finally {
    invocation.evidence?.settle(completed);
  }
}

async function runPromptQueued(
  input: PromptRunInput,
  options: RunPromptOptions = {},
): Promise<void> {
  const tabId = options.targetTabId ?? getActiveConversationTabId();
  const target = options.firstMainExecution?.target ?? resolvePromptRunTarget(tabId);
  const track = (run: () => Promise<void>) => loopMainSessionActivity.track(target, run);
  if (options.firstMainExecution) return track(() => runPromptNow(input, options));
  if (input.taskRole === "main" && input.loopTaskId && !input.loopAsk && tabId) {
    const taskId = input.loopTaskId;
    const enqueue = () => loopMainQuestionQueue.runMain(tabId, () => promptRunHandoff.run(tabId, (isAborted) => runPromptNow(input, {
      ...options,
      mainQueueOwned: true,
      targetTabId: tabId,
      isAborted: () => isAborted() || options.isAborted?.() === true
        || (input.loopPlusMainAdmission?.isParentInactive() ?? options.isClassicMainParentInactive?.()
          ?? (readLoopTaskRecord(taskId)?.status !== "running")),
    })));
    return track(enqueue);
  }
  if (tabId) {
    const run = () => promptRunHandoff.run(tabId, (isAborted) => runPromptNow(input, {
      ...options, targetTabId: tabId, isAborted: () => isAborted() || options.isAborted?.() === true,
    }));
    return track(run);
  }
  return runPromptNow(input, options);
}

async function runPromptNow(
  input: PromptRunInput,
  options: RunPromptOptions = {},
): Promise<void> {
  if (isExtensionDeactivating || options.isAborted?.()) {
    return;
  }

  const prompt = input.displayPrompt;
  if (!prompt) {
    return;
  }

  const firstMainExecution = options.firstMainExecution;
  const mainRecovery = input.loopPlusMainRuntime?.recovery;
  const vibeContinuation = input.vibeContinuation;
  const requiresOriginalTarget = Boolean(firstMainExecution || mainRecovery || vibeContinuation);
  const target = firstMainExecution ? { ...firstMainExecution.target } : resolvePromptRunTarget(options.targetTabId ?? getActiveConversationTabId());
  if (!target) {
    return;
  }
  if (vibeContinuation && (target.sessionId !== vibeContinuation.sessionId || isLocalSessionId(vibeContinuation.sessionId))) return;
  const shouldUseInteractive = supportsInteractiveLaunch(target.cli);
  if (input.vibeChild && target.sessionId) {
    throw Object.assign(new Error("委派子任务需要新的独立会话。"), { code: "STALE_OPTIONS" });
  }
  if (input.vibeChild && !shouldUseInteractive) {
    throw Object.assign(new Error("目标 CLI 当前无法强制执行本次委派权限。"), { code: "PERMISSION_UNAVAILABLE" });
  }
  assertPromptTargetAvailable(target.tabId, input.loopTaskId);
  const targetTab = getConversationTabById(target.tabId);
  const executionWorkspaceKey = activeWorkspaceKey;
  let preparingSessionId = targetTab ? getConversationTabSessionIdForCli(targetTab, target.cli) : null;
  const isPreparationAborted = (allowSessionAdoption = false): boolean => isExtensionDeactivating || options.isAborted?.() === true
    || (firstMainExecution !== undefined && !firstMainExecution.isTargetCurrent())
    || (mainRecovery !== undefined && (target.tabId !== mainRecovery.target.tabId || target.cli !== mainRecovery.target.cli
      || target.sessionId !== mainRecovery.target.sessionId))
    || activeWorkspaceKey !== executionWorkspaceKey
    || !targetTab || getConversationTabById(target.tabId) !== targetTab
    || targetTab.cli !== target.cli
    || (!allowSessionAdoption && getConversationTabSessionIdForCli(targetTab, target.cli) !== preparingSessionId);
  if ((!requiresOriginalTarget && !await takeOverSessionForTab(target, isPreparationAborted)) || isPreparationAborted()
    || (mainRecovery && isTabRunActive(target.tabId))) {
    return;
  }
  const summarySubmissionTab = getConversationTabById(target.tabId);
  const summarySubmission = requiresOriginalTarget ? undefined : rememberConversationTaskSummarySubmission(input, target);
  if (!requiresOriginalTarget) promptAutoRepairController.cancel(target.tabId);
  if (!requiresOriginalTarget && shouldAwaitCliCommandAutoRepair(target.cli, {
    [target.cli]: getCliCommand(target.cli),
  })) {
    await waitForCliCommandAutoRepair();
    if (isExtensionDeactivating) {
      return;
    }
  }

  if (!firstMainExecution) {
    if (!options.mainQueueOwned) await loopMainQuestionQueue.getCompaction(target.tabId)?.done;
    if (isPreparationAborted()) return;
    const compactWaitTab = getConversationTabById(target.tabId);
    await loopSubtaskAutoCompactions.wait(target.cli, compactWaitTab ? getConversationTabSessionIdForCli(compactWaitTab, target.cli) : null);
  }

  if (isPreparationAborted()) {
    return;
  }
  if (isTabRunActive(target.tabId)) {
    if (requiresOriginalTarget || input.vibeChild) return;
    preemptActivePromptRun(target.tabId);
  }

  const currentTab = getConversationTabById(target.tabId);
  if (!currentTab || currentTab !== targetTab || currentTab.cli !== target.cli) {
    return;
  }
  const previousSessionId = getConversationTabSessionIdForCli(currentTab, target.cli);
  const currentSummaryTask = Boolean(summarySubmission && activeWorkspaceKey === summarySubmission.workspace
    && currentTab === summarySubmissionTab);
  let loopMainDraftSessionId: string | undefined;
  if (!requiresOriginalTarget) target.sessionId = sessionLifecycleController.prepareSessionForPromptRun(target.cli, previousSessionId, target.tabId, {
    loopMainTaskId: input.taskRole === "main" ? input.loopTaskId : undefined,
    onLoopMainDraft: (sessionId) => { loopMainDraftSessionId = sessionId; },
  });
  preparingSessionId = getConversationTabSessionIdForCli(currentTab, target.cli);

  if (previousSessionId && target.sessionId !== previousSessionId) {
    disposeInteractiveRunnerIfUnused({ cli: target.cli, sessionId: previousSessionId });
    await postPanelState();
  }

  scheduleLogRetentionCleanup();
  let promptInput = input;

  if (target.sessionId && !input.taskRole && !input.loopTaskId && !input.loopAsk && !vibeContinuation && !input.vibeChild) {
    const modelPrompt = buildVibeModeTransitionPrompt(input, loadSessionMessages(target.cli, target.sessionId));
    if (modelPrompt !== input.modelPrompt) {
      promptInput = { ...input, modelPrompt };
    }
  }

  if (target.cli === "opencode") {
    promptInput = preloadUserMessageForPrompt(promptInput, target, { captureTaskSummary: false });
  }

  if (input.taskRole === "subtask") {
    const boundConfigId = getActiveConfigIdForCli(target.cli) ?? "";
    const configExists = boundConfigId
      ? Boolean(await configService.getConfigById(target.cli, boundConfigId))
      : false;
    const configPlan = planBoundSubtaskConfigApply({
      taskRole: input.taskRole,
      targetCli: target.cli,
      loopSubtaskCli: input.loopSubtaskCli,
      loopSubtaskConfigId: boundConfigId,
      activeConfigId: getActiveConfigIdForCli(target.cli),
      configExists,
    });
    if (configPlan.action === "fail") {
      appendSystemMessageForPromptTarget(target, configPlan.message);
      sendRunStatusForTab(target.tabId, "error", { message: configPlan.message });
      if (input.throwOnError) {
        throw new Error(configPlan.message);
      }
      return;
    }
  }

  if (isPreparationAborted()) return;
  const useClassicLoopProjectInstructions = shouldUseClassicLoopProjectInstructions(
    input,
    input.taskRole === "subtask" && input.loopTaskId ? readLoopTaskRecord(input.loopTaskId) : null,
  );
  const subtaskExecutionRoot = input.taskRole === "subtask" && !useClassicLoopProjectInstructions && !input.executionCwd
    ? (() => {
        const workspaceCwd = resolveWorkspaceCwd();
        return workspaceCwd ? createWorkspaceLoopSubtaskExecutionRoot(workspaceCwd) : null;
      })()
    : null;
  const notifyAtRegistration = shouldUseInteractive && (Boolean(options.isClassicMainParentInactive)
    || (input.taskRole === "subtask" && Boolean(input.loopAttemptId)));
  try {
    const executionOptions = {
      loopMainDraftSessionId,
      onRunRegistered: notifyAtRegistration ? () => {
        options.onClassicSubtaskRunnerObserved?.("interactive-runner-registered");
        options.onStarted?.();
      } : undefined,
      onClassicSubtaskRunnerObserved: options.onClassicSubtaskRunnerObserved,
      registerQuestionRun: options.registerQuestionRun,
      requireOriginalSession: requiresOriginalTarget,
      isAborted: () => firstMainExecution?.admitted
        ? isExtensionDeactivating || options.isAborted?.() === true : isPreparationAborted(Boolean(input.vibeChild)),
      signal: options.signal,
      cwd: useClassicLoopProjectInstructions ? resolveWorkspaceCwd() : input.executionCwd ?? subtaskExecutionRoot?.cwd,
      isolateProjectInstructions: useClassicLoopProjectInstructions
        ? false
        : input.isolateProjectInstructions ?? Boolean(subtaskExecutionRoot),
    };
    const workspaceKey = activeWorkspaceKey;
    const startupCommand = getCliCommand(target.cli);
    await promptAutoRepairController.run(promptInput, target, {
      disableRepair: requiresOriginalTarget || Boolean(input.vibeChild),
      execute: async (attemptInput, attemptTarget) => {
        let appliedExecutionConfigId: string | null = null;
        let currentAttemptInput = attemptInput;
        try {
          const waitForConfiguration = () => configApplyQueue.waitForIdle(attemptTarget.cli);
          const ready = await (options.performanceTrace?.measure("config-queue", waitForConfiguration, (value) => value ? "returned" : "denied")
            ?? waitForConfiguration());
          if (!ready) {
            throw new Error("配置应用失败，任务未启动，请重新选择配置后重试。");
          }
          if (attemptInput.loopTaskId) {
            const invocationTask = readLoopTaskRecord(attemptInput.loopTaskId);
            attemptInput = applyLoopInvocationModelRouting(attemptInput, invocationTask);
            if (hasRetiredDepartmentIdentity(invocationTask)) throw new Error(RETIRED_DEPARTMENT_TASK_MESSAGE);
            currentAttemptInput = attemptInput;
          }
          if (firstMainExecution && (!firstMainExecution.isTargetCurrent()
            || !await configService.getConfigById(attemptTarget.cli, firstMainExecution.configId)
            || !firstMainExecution.isTargetCurrent())) {
            throw new Error(firstMainExecution.unavailableMessage);
          }
          const configState = firstMainExecution ? undefined : await loadConfigState(attemptTarget.cli);
          const previousConfigId = attemptInput.taskRole === "subtask"
            ? attemptInput.loopSubtaskConfigId
            : attemptInput.executionProfile?.configId
              ?? (attemptInput.loopTaskId ? readLoopTaskRecord(attemptInput.loopTaskId)?.originProfile?.configId : undefined);
          const executionConfigId = firstMainExecution?.configId
            ?? (configState ? configState.activeConfigId : getActiveConfigIdForCli(attemptTarget.cli));
          if (configState?.configurationError) throw new Error("当前 CLI 配置读取失败，任务未启动。");
          const vibeConfig = attemptInput.vibeParentConfig ?? vibeContinuation;
          if (vibeConfig && (executionConfigId !== vibeConfig.configId
            || (vibeConfig.verifyConfig && !await vibeConfig.verifyConfig()))) return;
          if (attemptInput.vibeChild && executionConfigId !== attemptInput.vibeChild.configId) {
            throw Object.assign(new Error("目标 CLI 激活配置已变化，委派未启动。"), { code: "STALE_OPTIONS" });
          }
          if (configState && executionConfigId !== getActiveConfigIdForCli(attemptTarget.cli)) {
            await postPanelState();
          }
          if (!firstMainExecution && previousConfigId && previousConfigId !== executionConfigId) {
            if (mainRecovery) return;
            const role = attemptInput.taskRole === "subtask" ? "subtask" : "main";
            const model = attemptInput.taskRole
              ? getSelectedLoopCliModel(attemptTarget.cli, role, executionConfigId)
                ?? getSelectedCliModel(attemptTarget.cli, executionConfigId)
              : getSelectedCliModel(attemptTarget.cli, executionConfigId);
            currentAttemptInput = {
              ...attemptInput,
              model: model ?? undefined,
              ...(attemptInput.taskRole === "main" ? { loopMainModel: model ?? undefined, loopMainThinkingMode: undefined } : {}),
              thinkingModeOverride: undefined,
              executionProfile: undefined,
              ...(attemptInput.taskRole === "subtask" ? { loopSubtaskConfigId: executionConfigId ?? undefined } : {}),
            };
          }
          appliedExecutionConfigId = executionConfigId;
          if (attemptTarget.cli === "opencode") {
            const preflightMessage = await getOpenCodeConfigPreflightMessage();
            if (preflightMessage) {
              void logError("opencode-config-preflight-failed", {
                cli: attemptTarget.cli,
                tabId: attemptTarget.tabId,
                error: preflightMessage,
              });
              throw new Error(preflightMessage);
            }
          }
        } catch (error) {
          appendSystemMessageForPromptTarget(attemptTarget, getErrorInfo(error).message);
          throw error;
        }
        let finishFirstMainQueue: (() => void) | undefined;
        let finishRunner: ReturnType<PerformanceTrace["start"]> | undefined;
        const currentClassicFailure = () => {
          if (currentAttemptInput.taskRole !== "subtask" || !currentAttemptInput.loopTaskId
            || !currentAttemptInput.loopSubtaskId || !currentAttemptInput.loopAttemptId) return undefined;
          const currentTask = readLoopTaskRecord(currentAttemptInput.loopTaskId);
          if (!currentTask || currentTask.schedulingMode === "event_driven") return undefined;
          const currentSubtask = currentTask.subTasks.find(item => item.id === currentAttemptInput.loopSubtaskId);
          if (currentSubtask?.classicAttemptId !== currentAttemptInput.loopAttemptId || !currentSubtask.failure) return undefined;
          return {
            failureCode: currentSubtask.failure.code,
            failureCategory: currentSubtask.failure.category,
            routeFingerprint: currentSubtask.failure.routeFingerprint,
          };
        };
        let releaseSubtaskWorkspace: (() => void) | undefined;
        let peer: Awaited<ReturnType<NonNullable<typeof loopPeerCommunication>["prepare"]>> | undefined;
        try {
          if (executionOptions.isAborted() || (input.vibeChild && isPreparationAborted())) {
            return;
          }
          if (summarySubmission) {
            conversationTaskSummaries.request({
              tabId: attemptTarget.tabId,
              eligible: currentSummaryTask && pendingConversationTaskSummarySubmissions.isCurrent(currentTab, summarySubmission),
              submission: summarySubmission,
              capture: () => {
                const model = currentAttemptInput.model ?? summarySubmission.model;
                const execution = captureConversationTaskSummaryExecution({
                  cli: attemptTarget.cli, requirement: summarySubmission.requirement, model,
                  thinkingMode: currentAttemptInput.thinkingModeOverride ?? summarySubmission.thinkingMode,
                  command: summarySubmission.command,
                  args: summarySubmission.args,
                  openCodeVariant: currentAttemptInput.thinkingModeOverride ?? summarySubmission.openCodeVariant,
                  claudeEntrypoint: attemptTarget.cli === "claude" ? resolveClaudeInteractiveEntrypoint(summarySubmission.command) : undefined,
                });
                currentAttemptInput.vibeParentTrace?.("summary-start");
                return execution;
              },
            });
          }
          if (!requiresOriginalTarget && !shouldUseInteractive && !await takeOverSessionForTab(attemptTarget, executionOptions.isAborted)) {
            return;
          }
          if (options.prepareModelPrompt) {
            const modelPrompt = await options.prepareModelPrompt();
            if (modelPrompt === null || executionOptions.isAborted()) return;
            currentAttemptInput = { ...currentAttemptInput, modelPrompt };
          }
          if (currentAttemptInput.taskRole === "subtask" || currentAttemptInput.vibeChild?.permission === "write") {
            const prepared = await prepareSubtaskWorkspace({
              input: currentAttemptInput,
              task: currentAttemptInput.loopTaskId ? readLoopTaskRecord(currentAttemptInput.loopTaskId) : null,
              workspaceKey, cwd: resolveWorkspaceCwd(), enabled: workspaceSettings.worktreeEnabled === true,
              trusted: vscode.workspace.isTrusted,
            });
            releaseSubtaskWorkspace = prepared?.release;
            if (executionOptions.isAborted() || isPreparationAborted()) return;
            if (prepared) currentAttemptInput = { ...currentAttemptInput, modelPrompt: prepared.modelPrompt };
          }
          if (!firstMainExecution && !notifyAtRegistration && !options.admitClassicSubtask) options.onStarted?.();
          assertPromptTargetAvailable(attemptTarget.tabId, currentAttemptInput.loopTaskId);
          options.onTaskHandoff?.();
          let peerRun: InteractiveTabRun | undefined;
          if (((shouldUseInteractive && ["codex", "pi", "claude", "dsh", "grok", "kimi-code", "zcode"].includes(attemptTarget.cli))
            || attemptTarget.cli === "opencode")
            && currentAttemptInput.taskRole === "subtask"
            && currentAttemptInput.loopTaskId && currentAttemptInput.loopSubtaskId && currentAttemptInput.loopAttemptId
            && !currentAttemptInput.vibeChild && !currentAttemptInput.loopAsk && !currentAttemptInput.loopPlusReviewBinding) {
            const isCurrent = () => !options.signal?.aborted && !isPreparationAborted(Boolean(peerRun))
              && buildWorkspaceKey(resolveWorkspaceCwd()) === workspaceKey
              && getActiveConfigIdForCli(attemptTarget.cli) === appliedExecutionConfigId
              && (!peerRun || (interactiveRunsByTabId.get(attemptTarget.tabId) === peerRun
                && !peerRun.stopped && !peerRun.terminal
                && peerRun.sessionId === getConversationTabSessionIdForCli(currentTab, attemptTarget.cli)));
            peer = await loopPeerCommunication?.prepare(currentAttemptInput, {
              cli: attemptTarget.cli,
              nativeWake: attemptTarget.cli === "codex" || attemptTarget.cli === "pi",
              isCurrent, signal: options.signal,
            });
            if (options.signal?.aborted || executionOptions.isAborted()) return;
            if (peer) currentAttemptInput = peer.input;
          }
          if (options.admitClassicSubtask) {
            if (!await options.admitClassicSubtask(currentAttemptInput, attemptTarget.cli, appliedExecutionConfigId)
              || executionOptions.isAborted()) return;
            if (!notifyAtRegistration) options.onStarted?.();
          } else if (currentAttemptInput.taskRole === "subtask" && currentAttemptInput.loopTaskId
            && currentAttemptInput.loopSubtaskId && !currentAttemptInput.loopAsk) {
            const parent = readLoopTaskRecord(currentAttemptInput.loopTaskId);
            if (parent && parent.schedulingMode !== "event_driven" && (parent.routeCapabilityHold || parent.routeCapabilityBlocks?.length)
              && !await requireLoopOrchestrationHost().admitClassicSubtaskContinuation(
                parent, currentAttemptInput, attemptTarget.cli, appliedExecutionConfigId, executionOptions.isAborted,
              )) return;
          }
          finishRunner = options.performanceTrace?.start("runner");
          if (firstMainExecution) {
            if (!shouldUseInteractive) throw new Error(firstMainExecution.unavailableMessage);
            await runPromptInteractive(currentAttemptInput, attemptTarget, {
              ...executionOptions,
              originalSessionPreparationSignal: options.signal,
              onOriginalTurnStartRejected: () => { firstMainExecution.startRejected = true; },
              prepareOriginalSession: {
                configId: firstMainExecution.configId,
                codexConfigEvidence: firstMainExecution.codexConfigEvidence,
                isConfigCurrent: () => firstMainExecution.isTargetCurrent(),
                prepare: async () => {
                  const verifyNotAborted = () => {
                    if (isPreparationAborted()) {
                      throw new Error(firstMainExecution.unavailableMessage);
                    }
                  };
                  verifyNotAborted();
                  const prepared = await firstMainExecution.prepare();
                  return {
                    ...prepared,
                    commit: () => { verifyNotAborted(); prepared.commit(); },
                    afterSend: () => {
                      void loopMainQuestionQueue.runMain(attemptTarget.tabId, () => new Promise<void>((resolve) => {
                        finishFirstMainQueue = resolve;
                      }));
                      try { prepared.afterSend(); }
                      finally { options.onStarted?.(); }
                    },
                  };
                },
              },
            });
          } else if (shouldUseInteractive) {
            await runPromptInteractive(currentAttemptInput, attemptTarget, peer ? {
              ...executionOptions,
              isAborted: () => options.signal?.aborted === true || isPreparationAborted(Boolean(peerRun)),
              loopPeerMcp: peer.mcp,
              loopPeerPi: peer.pi,
              loopPeerTool: peer.tool,
              onRunRegistered: () => {
                executionOptions.onRunRegistered?.();
                const registered = interactiveRunsByTabId.get(attemptTarget.tabId);
                if (registered?.taskRole === "subtask" && registered.loopTaskId === currentAttemptInput.loopTaskId
                  && registered.loopSubtaskId === currentAttemptInput.loopSubtaskId
                  && registered.loopAttemptId === currentAttemptInput.loopAttemptId) {
                  peerRun = registered;
                  peer?.markReady();
                }
              },
            } : executionOptions);
          } else if (resolvePromptExecutionMode(attemptTarget.cli, hasOtherTabRun(attemptTarget.tabId)) === "parallel") {
            await runPromptParallel(currentAttemptInput, attemptTarget, peer ? { ...executionOptions, loopPeerMcp: peer.mcp } : executionOptions);
          } else {
            await runPromptOneShot(currentAttemptInput, attemptTarget, peer ? { ...executionOptions, loopPeerMcp: peer.mcp } : executionOptions);
          }
        } catch (error) {
          finishRunner?.("threw", currentClassicFailure());
          throw error;
        } finally {
          peer?.dispose();
          releaseSubtaskWorkspace?.();
          const failure = currentClassicFailure();
          finishRunner?.(failure ? "failed" : undefined, failure);
          finishFirstMainQueue?.();
        }
        if (attemptInput.taskRole === "subtask" && attemptInput.loopTaskId && attemptInput.loopSubtaskId) {
          const task = readLoopTaskRecord(attemptInput.loopTaskId);
          const current = getConversationTabById(attemptTarget.tabId);
          const currentSession = resolvePromptRunTargetSessionId(attemptTarget);
          if (activeWorkspaceKey === workspaceKey && current === targetTab && current?.cli === attemptTarget.cli) {
            options.onLoopSubtaskSessionSettled?.(currentSession);
          }
          const sessionId = currentSession
            ?? getLatestLoopRoundRunRecord(attemptInput.loopTaskId, attemptInput.loopRound ?? 1, "subtask", attemptInput.loopSubtaskId, attemptInput.loopAttemptId)?.sessionId;
          if (task && sessionId) {
            updateLoopTaskRecord(task.id, { subTasks: bindLoopSubtaskSession(task.subTasks, attemptInput.loopSubtaskId, { cli: attemptTarget.cli, sessionId, configId: appliedExecutionConfigId }) });
          }
        }
      },
      isTargetCurrent: () => !isPreparationAborted() && activeWorkspaceKey === workspaceKey,
      onRepairStarted: () => {
        const tab = getConversationTabById(target.tabId);
        appendSystemMessageForPromptTarget({
          ...target,
          sessionId: tab ? getConversationTabSessionIdForCli(tab, target.cli) : target.sessionId,
        }, t("cliRepair.taskRepairStarted", { cli: target.cli }));
        sendRunStatusForTab(target.tabId, "start", { prompt });
      },
      repairCommand: async (error) => {
        await waitForCliCommandAutoRepair();
        const command = getCliCommand(target.cli);
        if (!inspectUnresolvedCliCommands({ [target.cli]: command }).some((issue) => issue.cli === target.cli)
          && !isCliShellCommandNotFoundError(error)) {
          return command !== startupCommand;
        }
        if (command !== startupCommand) {
          return !inspectUnresolvedCliCommands({ [target.cli]: command }).some((issue) => issue.cli === target.cli);
        }
        // A login shell can lose a bare command even when the host PATH resolves
        // it. Pin the discovered executable for the single repair attempt.
        const executablePath = await locateCliExecutableForRepair(command, target.cli);
        if (!executablePath) {
          return false;
        }
        if (getCliCommand(target.cli) !== command) {
          return !inspectUnresolvedCliCommands({ [target.cli]: getCliCommand(target.cli) })
            .some((issue) => issue.cli === target.cli);
        }
        const repairedCommand = buildRepairedCliCommand(command, target.cli, executablePath);
        if (repairedCommand === command) {
          return false;
        }
        await persistCliCommand(target.cli, repairedCommand);
        void logInfo("task-cli-command-auto-repaired", { cli: target.cli, tabId: target.tabId });
        return true;
      },
      startFreshSession: async () => {
        const tab = getConversationTabById(target.tabId);
        if (!tab) {
          return;
        }
        const failedSessionId = getConversationTabSessionIdForCli(tab, target.cli);
        sessionLifecycleController.prepareSessionForPromptRun(target.cli, failedSessionId, target.tabId, { forceNewSession: true });
        preparingSessionId = getConversationTabSessionIdForCli(tab, target.cli);
        if (failedSessionId) {
          disposeInteractiveRunnerIfUnused({ cli: target.cli, sessionId: failedSessionId });
        }
        target.sessionId = null;
        appendSystemMessageForPromptTarget(target, t("cliRepair.taskRetryStarted", { cli: target.cli }));
        await postPanelState();
      },
      onRepairFailed: (error) => {
        void logError("task-cli-command-auto-repair-failed", { cli: target.cli, error: getErrorInfo(error).message });
      },
    });
  } catch (error) {
    if (firstMainExecution && (!firstMainExecution.admitted || firstMainExecution.startRejected)) throw error;
    const info = getErrorInfo(error);
    if (isAbortErrorInfo(info) && (!firstMainExecution || options.isAborted?.())) {
      void logInfo("runPrompt-abort-ignored", { cli: target.cli, error: info.message });
      return;
    }
    void logError("runPrompt-failed", {
      cli: target.cli,
      tabId: target.tabId,
      taskRole: promptInput.taskRole,
      loopTaskId: promptInput.loopTaskId,
      loopSubtaskId: promptInput.loopSubtaskId,
      loopAttemptId: promptInput.loopAttemptId,
      error: info.message,
      errorCode: info.code,
    });
    if (!isTabRunActive(target.tabId)) {
      if (info.code === "SESSION_RUN_ACTIVE") {
        appendSystemMessageForPromptTarget(target, info.message);
      }
      sendRunStatusForTab(target.tabId, "error", { message: info.message });
    }
    if (promptInput.throwOnError) {
      throw error;
    }
  } finally {
    subtaskExecutionRoot?.dispose();
  }
}
// One-shot prompt runtime moved to extensionHost/promptOneShotRuntime.ts.


type TraceMessageOptions = {
  merge?: boolean;
  persist?: boolean;
  forceTraceBubble?: boolean;
  taskListItems?: OpenCodeTaskListItem[];
};

function appendTraceMessage(
  content: string,
  kind?: TraceMessageKind,
  options: TraceMessageOptions = {}
): void {
  if (!primaryPromptRunController.activeMessageTarget) {
    return;
  }
  const projection = projectTraceMessage(content, primaryPromptRunController.activeCliForRun, { kind, merge: options.merge });
  if (!projection.content.trim()) {
    return;
  }
  if (projection.kind === "thinking" && options.forceTraceBubble !== true) {
    appendAssistantChunk(`${projection.content}\n`, "thinking");
    return;
  }
  const message: ChatMessage = {
    id: createMessageId(),
    role: "trace",
    createdAt: Date.now(),
    ...projection,
  };
  if (options.persist !== false) {
    appendMessageToStore(primaryPromptRunController.activeMessageTarget, message);
  }
  sendPanelMessage({
    type: "traceSegment",
    id: message.id,
    createdAt: message.createdAt,
    sequence: message.sequence,
    ...projection,
    ...(Array.isArray(options.taskListItems) ? { taskListItems: options.taskListItems } : {}),
  });
}

function appendSystemMessage(content: string): void {
  if (!primaryPromptRunController.activeMessageTarget) {
    return;
  }
  if (!content.trim()) {
    return;
  }
  const message: ChatMessage = {
    id: createMessageId(),
    role: "system",
    content,
    createdAt: Date.now(),
  };
  appendMessageToStore(primaryPromptRunController.activeMessageTarget, message);
  sendPanelMessage({ type: "appendMessage", message });
}

function appendSystemMessageForCli(cli: CliName, sessionId: string | null, content: string): void {
  const message: ChatMessage = {
    id: createMessageId(),
    role: "system",
    content,
    createdAt: Date.now(),
  };
  if (sessionId) {
    const target = loadSessionMessages(cli, sessionId);
    appendMessageToStore(target, message);
    saveSessionMessages(cli, sessionId, target);
  } else {
    const tabId = getActiveConversationTabId();
    if (!tabId) {
      return;
    }
    getPendingSessionDraft(tabId, cli).messages.push(message);
  }
  sendPanelMessage({ type: "appendMessage", message });
}

function appendUserMessageForCli(
  cli: CliName,
  sessionId: string | null,
  content: string,
  options: { merge?: boolean } = {}
): void {
  const message: ChatMessage = {
    id: createMessageId(),
    role: "user",
    content,
    createdAt: Date.now(),
    ...(options.merge === false ? { merge: false } : {}),
  };
  if (sessionId) {
    const target = loadSessionMessages(cli, sessionId);
    appendMessageToStore(target, message);
    saveSessionMessages(cli, sessionId, target);
  } else {
    const tabId = getActiveConversationTabId();
    if (!tabId) {
      return;
    }
    getPendingSessionDraft(tabId, cli).messages.push(message);
  }
  sendPanelMessage({ type: "appendMessage", message });
}

async function resolveInteractiveSessionForResume(
  cli: CliName,
  sessionId: string | null,
  tabId: string | null,
): Promise<string | null | undefined> {
  if (!sessionId) {
    return sessionId;
  }
  const repairedSessionId = repairSupersededLocalSession(cli, sessionId, { source: "resume" });
  if (repairedSessionId !== sessionId) {
    return repairedSessionId;
  }
  const mappedId = resolveInteractiveMappedId(cli, repairedSessionId);
  if (isLocalSessionId(repairedSessionId) && !mappedId) {
    const detail = t("session.resumeUnavailableNoRemote");
    void logError("interactive-session-resume-blocked", {
      cli,
      sessionId: repairedSessionId,
      tabId,
      reason: "missing-remote-id",
    }).catch(() => undefined);
    await showErrorWithActions(t("session.resumeUnavailableTitle"), detail);
    return undefined;
  }
  return repairedSessionId;
}

function persistAutoCompactMessagesPreservingConcurrentTranscript(): void {
  if (!primaryPromptRunController.activeCliForRun || !primaryPromptRunController.activeMessageTarget || !primaryPromptRunController.activeSessionId) {
    persistActiveMessages();
    return;
  }
  const live = sessionMessageCache.get(getSessionKey(activeWorkspaceKey, primaryPromptRunController.activeCliForRun, primaryPromptRunController.activeSessionId));
  if (!live || live === primaryPromptRunController.activeMessageTarget) {
    persistActiveMessages();
    return;
  }
  saveSessionMessages(
    primaryPromptRunController.activeCliForRun,
    primaryPromptRunController.activeSessionId,
    mergeCompactTranscriptIntoLive(live, primaryPromptRunController.activeMessageTarget),
  );
}

async function runContextCompaction(
  options: ContextCompactionOptions = {},
  isolatedRun = false,
): Promise<boolean> {
  const tabId = options.tabId ?? getActiveConversationTabId();
  const deps: ContextCompactionRunDeps = {
    getCurrentCli: () => currentCli,
    getActiveConversationTabId,
    isInteractiveSupported,
    appendSystemMessageForCli,
    getCurrentSessionId,
    hasActiveProcessOrInteractiveStop: () => Boolean(primaryPromptRunController.activeProcess || primaryPromptRunController.activeInteractiveStop),
    resolveInteractiveSessionForResume,
    resolveWorkspaceCwd,
    getActiveConfigIdForCli,
    getSelectedCliModel,
    readReviewTurnSelection: (cli, session, configId) => {
      if (cli === "codex") {
        if (interactiveRunnerManager.getCodexRunnerSelection(session)?.configId !== configId) return undefined;
        return interactiveRunnerManager.getCodexRunner(session)?.readCloneReviewTurnSelection(resolveInteractiveMappedId(cli, session) ?? session);
      }
      if (cli === "grok") {
        const entry = interactiveRunnerManager.getGrokReviewEntry(session);
        if (!entry || (entry.configId ?? null) !== configId) return undefined;
        const identity = entry.runner.readReviewIdentity(resolveInteractiveMappedId(cli, session) ?? session);
        if (identity) return { model: identity.model, thinkingMode: entry.thinkingMode };
      }
      return undefined;
    },
    getEffectiveThinkingMode,
    getWorkspaceInteractiveMode,
    applyThinkingWorkspaceFiles,
    getEffectiveCliArgs,
    getCliCommand,
    resolveClaudeInteractiveEntrypoint,
    logCliStartup,
    loadSessionMessages,
    createMessageId,
    beginActiveRunState: ({ runId, cli, sessionId, tabId, messageTarget }) => {
      primaryPromptRunController.begin({
        runId,
        cli,
        sessionId,
        tabId,
        messageTarget,
      });
      applyProcessTitle(runId, cli, sessionId);
      startTaskRun(runId, cli, sessionId, t("common.compactContext"));
    },
    getActiveRunId: () => primaryPromptRunController.activeRunId,
    getContextCompactionTabState: (tabId) => {
      const tab = getConversationTabById(tabId);
      if (!tab) return undefined;
      return {
        cli: tab.cli,
        sessionId: tab.sessionId,
        runId: interactiveRunsByTabId.get(tabId)?.runId
          ?? parallelRunsByTabId.get(tabId)?.runId
          ?? (primaryPromptRunController.activeTabIdForRun === tabId ? primaryPromptRunController.activeRunId : undefined),
        runRevision: conversationTabRunRevisions.get(tab) ?? tab,
      };
    },
    setActiveInteractiveStop: (stop) => {
      primaryPromptRunController.activeInteractiveStop = stop;
    },
    isActiveInteractiveStop: (stop) => primaryPromptRunController.activeInteractiveStop === stop,
    appendStopMessageToStore,
    killActiveProcess: () => {
      primaryPromptRunController.activeProcess?.kill();
    },
    sendRunStatus,
    appendCompletionMessage: (status) => appendCompletionMessage(status, { notifyCompletion: false }),
    persistActiveMessages: options.allowActiveRun === true
      ? persistAutoCompactMessagesPreservingConcurrentTranscript
      : persistActiveMessages,
    clearActiveRun,
    interactiveRunnerManager,
    resolveInteractiveMappedId,
    appendSystemMessage,
    upsertInteractiveMapping,
    sendRawStreamDelta,
    sendPanelMessage: (message) => sendPanelMessage(message),
    updateProcessTitle,
    appendTraceMessage,
    resolveKimiModelWireForRun: (model) => modelSettingsHost.resolveKimiModelWireForRun(model),
    readRuntimeConfigFingerprint: configService.readRuntimeConfigFingerprint,
    prepareOpenCodeRunProfile: async (selectedModel, _cwd, cli) => {
      if (cli !== "opencode") {
        return { model: selectedModel };
      }
      const configId = getActiveConfigIdForCli("opencode");
      const runtimePreparation = await prepareOpenCodeRuntime({
        configId,
        role: "main",
        model: selectedModel ?? null,
      });
      return {
        openCodeVariant: runtimePreparation.effectiveVariant,
        openCodeSmallVariant: runtimePreparation.subtaskVariant,
        model: runtimePreparation.effectiveModel,
        openCodeSmallModel: runtimePreparation.subtaskModel,
        openCodeConfigContent: runtimePreparation.configContent,
        envOverrides: runtimePreparation.envOverrides,
      };
    },
    setActiveProcess: (process) => {
      primaryPromptRunController.activeProcess = process;
    },
    appendAssistantChunk,
    adoptSessionId,
  };
  const port = isolatedRun ? createIsolatedContextCompactionDeps(deps, {
    saveMessages: saveSessionMessages,
    publishMessage: (message, tabId) => sendPanelMessage({ type: "appendMessage", message, tabId: tabId ?? undefined }),
    publishPanelMessage: sendPanelMessage,
    sendRunStatus: (tabId, status, message, runOptions) => {
      if (status === "start") markConversationTabRunStarted(tabId);
      sendPanelMessage({
        type: "runStatus",
        tabId: tabId ?? undefined,
        status,
        message,
        activity: status === "start" ? runOptions?.activity : undefined,
      });
    },
  }) : deps;
  const cli = options.cli ?? currentCli;
  const sessionId = options.sessionId ?? (cli === "pi" && tabId ? deps.getContextCompactionTabState?.(tabId)?.sessionId ?? null : getCurrentSessionId(cli));
  return loopMainSessionActivity.track({ cli, sessionId }, () => runContextCompactionWithDeps(port, options));
}

function shouldAutoCompactContextAfterRunForTarget(target: PromptRunTarget): boolean {
  if (!getGlobalAutoCompactContextAfterRun()) {
    return false;
  }
  if (!isAutoContextCompactionCli(target.cli)) {
    return false;
  }
  if (!target.sessionId) {
    return false;
  }
  return true;
}

function reserveLoopMainAutoCompactRun(
  target: PromptRunTarget,
  sessionId: string,
): LoopMainAutoCompactReservation {
  const runId = createMessageId();
  let released = false;
  let adoptedStop: (() => void) | null = null;
  let stopRequested = false;
  const placeholder = (): void => {
    stopRequested = true;
    adoptedStop?.();
  };
  primaryPromptRunController.activeRunId = runId;
  primaryPromptRunController.activeTabIdForRun = target.tabId;
  primaryPromptRunController.activeCliForRun = target.cli;
  primaryPromptRunController.activeSessionId = sessionId;
  primaryPromptRunController.activeInteractiveStop = placeholder;
  return {
    adoptStop: (stop) => {
      adoptedStop = stop;
      if (primaryPromptRunController.activeInteractiveStop === placeholder) {
        primaryPromptRunController.activeInteractiveStop = stop;
      }
      if (stopRequested) {
        stop();
      }
    },
    release: () => {
      if (released) {
        return;
      }
      released = true;
      if (primaryPromptRunController.activeInteractiveStop === placeholder && primaryPromptRunController.activeRunId === runId) {
        clearActiveRun();
      }
    },
  };
}

async function runAutoCompactContextAfterPromptSuccess(
  target: PromptRunTarget,
  sessionId: string,
  request: LoopMainAutoCompactRunRequest & Pick<LoopMainAutoCompactRequest, "isolatedRun" | "piRun">,
  signal?: AbortSignal,
): Promise<void> {
  const { tabId, cli } = target;
  if (signal?.aborted || (cli === "pi" && (isExtensionDeactivating || !request.piRun?.isCurrent()))) return;
  const isolatedPi = cli === "pi" && request.isolatedRun === true;
  if (cli === "pi" && piAutoCompactionRuns.has(tabId)) return;
  let compacted: boolean;
  let stopCompaction: (() => void) | undefined;
  const abortCompaction = () => stopCompaction?.();
  try {
    compacted = await runContextCompaction({
      silent: true,
      cli,
      tabId,
      sessionId,
      piExecutionCwd: request.piRun?.cwd,
      timeoutMs: AUTO_COMPACT_AFTER_RUN_TIMEOUT_MS,
      allowActiveRun: request.allowActiveRun,
      onStopReady: (stop) => {
        stopCompaction = stop;
        if (cli === "pi") piAutoCompactionRuns.set(tabId, { stop, isolated: isolatedPi, closingTab: false });
        if (!isolatedPi) request.onStopReady?.(stop);
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", abortCompaction, { once: true });
      },
      onStarted: request.onStarted,
    }, request.isolatedRun);
  } finally {
    signal?.removeEventListener("abort", abortCompaction);
    const piCompaction = piAutoCompactionRuns.get(tabId);
    if (piCompaction && piCompaction.stop === stopCompaction) {
      const release = () => {
        piAutoCompactionRuns.delete(tabId);
        applyPendingWorkspaceSessionStore();
      };
      if (isolatedPi) {
        // Permit closing the old Tab, but hold workspace switches until the close settles.
        piCompaction.closingTab = true;
        void loopSubtaskAutoCompactions.wait(cli, sessionId).then(release);
      } else {
        release();
      }
    }
  }
  void logInfo("auto-context-compact-after-run-finished", {
    cli: target.cli,
    tabId: target.tabId,
    sessionId,
    compacted,
    overlappedLoopDispatch: request.allowActiveRun,
  });
}

async function maybeAutoCompactContextAfterPromptSuccess(
  target: PromptRunTarget,
  sessionId: string | null,
  durationMs: number | null | undefined,
  options: LoopMainAutoCompactRequest = {},
): Promise<void> {
  if (!shouldAutoCompactContextAfterRunForTarget(target) || !sessionId) {
    return;
  }
  if (typeof durationMs !== "number" || durationMs <= AUTO_COMPACT_AFTER_RUN_MIN_DURATION_MS) {
    void logInfo("auto-context-compact-after-run-skipped-short-task", {
      cli: target.cli,
      tabId: target.tabId,
      sessionId,
      durationMs: typeof durationMs === "number" ? durationMs : null,
      minDurationMs: AUTO_COMPACT_AFTER_RUN_MIN_DURATION_MS,
    });
    return;
  }
  if (options.isolatedRun) {
    await runAutoCompactContextAfterPromptSuccess(target, sessionId, { ...options, allowActiveRun: false });
    return;
  }
  const overlapLoopDispatch = options.overlapLoopDispatch === true;
  if (overlapLoopDispatch) {
    void logInfo("auto-context-compact-after-run-overlap-loop-dispatch", {
      cli: target.cli,
      tabId: target.tabId,
      sessionId,
    });
  }
  await settleAutoCompactAfterPrompt({
    overlapLoopDispatch,
    canOverlap: () => !isPrimaryRunActive(),
    onStarted: options.onStarted,
    run: (request, signal) => runAutoCompactContextAfterPromptSuccess(target, sessionId, { ...request, piRun: options.piRun }, signal),
    reserve: () => reserveLoopMainAutoCompactRun(target, sessionId),
    enqueue: (run) => {
      const workspace = activeWorkspaceKey;
      const tab = getConversationTabById(target.tabId);
      const taskId = options.loopTaskId;
      const compact = () => loopMainQuestionQueue.runCompaction(target.tabId, async (signal) => {
        if (isExtensionDeactivating || activeWorkspaceKey !== workspace || !tab || getConversationTabById(target.tabId) !== tab
          || tab.cli !== target.cli || getConversationTabSessionIdForCli(tab, target.cli) !== sessionId) return;
        await run(signal);
      }, options.afterReviewCreation, taskId);
      void loopMainSessionActivity.track({ cli: target.cli, sessionId }, compact)
        .catch((error) => logError("loop-main-auto-compact-failed", { cli: target.cli, error: errorToMessage(error) }));
      if (taskId) {
        refreshOpenLoopGroupChatPanelForTask(taskId);
        const flight = loopMainQuestionQueue.getCompaction(target.tabId);
        void flight?.done.then(() => refreshOpenLoopGroupChatPanelForTask(taskId));
      }
    },
  });
}

async function runContextCompactionCommand(): Promise<void> {
  await runContextCompaction();
}

// Interactive prompt runtime moved to extensionHost/promptInteractiveRuntime.ts.
async function promptInstallMissingCli(cli: CliName, command: string): Promise<void> {
  const installLabel = t("cli.install.actionInstall");
  const openSettingsLabel = t("common.openSettings");
  const message = [
    t("cli.install.prompt", { cli: getCliDisplayName(cli), command }),
    buildCliCommandNotFoundMessage(cli, command, process.platform, t),
  ].join("\n\n");
  const selection = await vscode.window.showWarningMessage(
    message,
    { modal: true },
    installLabel,
    openSettingsLabel
  );
  if (selection === installLabel) {
    const installCommand = getCliInstallCommand(cli);
    if (!installCommand.trim()) {
      void vscode.commands.executeCommand(
        "workbench.action.openSettings",
        `sinitek-cli-tools.commands.${cli}`
      );
      return;
    }
    const terminal = vscode.window.createTerminal({
      name: `${CLI_INSTALL_TERMINAL_PREFIX}: ${cli}`,
    });
    terminal.show();
    terminal.sendText(installCommand);
    cliInstallStatuses[cli] = null;
    void vscode.window.showInformationMessage(
      t("cli.install.started", { command: installCommand })
    );
    return;
  }
  if (selection === openSettingsLabel) {
    void vscode.commands.executeCommand(
      "workbench.action.openSettings",
      `sinitek-cli-tools.commands.${cli}`
    );
  }
}

function stopActiveRun(reason?: string): void {
  if (primaryPromptRunController.activeInteractiveStop) {
    primaryPromptRunController.activeInteractiveStop(reason);
    return;
  }
  if (!primaryPromptRunController.activeProcess) {
    return;
  }
  const removedPlaceholder = removeActiveAssistantPlaceholder();
  appendStopMessageToStore(reason);
  primaryPromptRunController.activeProcess.kill();
  void logInfo("runPrompt-stopped", { cli: currentCli });
  sendRunStatus("stopped", reason ?? t("run.stoppedByUser"));
  if (currentCli === "codex" || currentCli === "opencode") {
    flushTraceBuffer();
  }
  appendCompletionMessage("stopped");
  if (removedPlaceholder && primaryPromptRunController.activeAssistantMessageId) {
    sendPanelMessage({ type: "removeMessage", id: primaryPromptRunController.activeAssistantMessageId });
  }
  persistActiveMessages();
  clearActiveRun();
}

function clearActiveRun(): void {
  if (primaryPromptRunController.activeCliForRun === "opencode" && primaryPromptRunController.activeTabIdForRun) {
    latestOpenCodeTaskListByTabId.delete(primaryPromptRunController.activeTabIdForRun);
  }
  restoreProcessTitle();
  primaryPromptRunController.clear();
  resetTraceLineFilterState(activeTraceLineFilterState);
  applyPendingWorkspaceSessionStore();
}

function applyPendingWorkspaceSessionStore(): void {
  if (!isExtensionDeactivating && pendingWorkspaceKey && !hasAnyTaskRunning()) {
    const nextKey = pendingWorkspaceKey;
    pendingWorkspaceKey = null;
    applyWorkspaceSessionStore(nextKey);
    void postPanelState();
  }
}

function removeActiveAssistantPlaceholder(): boolean {
  if (!primaryPromptRunController.activeMessageTarget || primaryPromptRunController.activeMessageIndex === null) {
    return false;
  }
  const message = primaryPromptRunController.activeMessageTarget[primaryPromptRunController.activeMessageIndex];
  if (!message || message.role !== "assistant") {
    return false;
  }
  if (message.content.trim()) {
    return false;
  }
  primaryPromptRunController.activeMessageTarget.splice(primaryPromptRunController.activeMessageIndex, 1);
  primaryPromptRunController.activeMessageIndex = primaryPromptRunController.activeMessageTarget.length ? primaryPromptRunController.activeMessageTarget.length - 1 : null;
  return true;
}

function appendStopMessageToStore(content = t("run.stoppedByUser")): void {
  if (!primaryPromptRunController.activeMessageTarget) {
    return;
  }
  appendMessageToStore(primaryPromptRunController.activeMessageTarget, {
    id: createMessageId(),
    role: "system",
    content,
    createdAt: Date.now(),
  });
}

function normalizeAssistantKind(kind?: ChatMessage["kind"]): "thinking" | "normal" {
  return kind === "thinking" ? "thinking" : "normal";
}

function hasSameAssistantKind(message: ChatMessage | undefined, kind?: ChatMessage["kind"]): boolean {
  return normalizeAssistantKind(message?.kind) === normalizeAssistantKind(kind);
}

function appendAssistantChunk(chunk: string, kind?: ChatMessage["kind"]): ChatMessage | undefined {
  ensureAssistantMessage(kind);
  if (!primaryPromptRunController.activeAssistantMessageId) {
    return;
  }
  sendPanelMessage({
    type: "assistantDelta",
    id: primaryPromptRunController.activeAssistantMessageId,
    content: chunk,
    kind,
  });
  appendAssistantChunkToStore(primaryPromptRunController.activeMessageTarget, primaryPromptRunController.activeMessageIndex, chunk, kind);
  const index = primaryPromptRunController.activeMessageIndex;
  return index === null ? undefined : primaryPromptRunController.activeMessageTarget?.[index];
}

function ensureAssistantMessage(kind?: ChatMessage["kind"]): void {
  if (!primaryPromptRunController.activeMessageTarget) {
    return;
  }
  const last = primaryPromptRunController.activeMessageTarget[primaryPromptRunController.activeMessageTarget.length - 1];
  if (
    primaryPromptRunController.activeAssistantMessageId &&
    last &&
    last.role === "assistant" &&
    last.id === primaryPromptRunController.activeAssistantMessageId &&
    hasSameAssistantKind(last, kind)
  ) {
    return;
  }
  const assistantId = createMessageId();
  primaryPromptRunController.activeAssistantMessageId = assistantId;
  const message: ChatMessage = {
    id: assistantId,
    role: "assistant",
    content: "",
    createdAt: Date.now(),
    ...(kind === "thinking" ? { kind: "thinking" } : {}),
    taskRole: primaryPromptRunController.activeTaskRun?.taskRole,
    loopTaskId: primaryPromptRunController.activeTaskRun?.loopTaskId,
    loopRound: primaryPromptRunController.activeTaskRun?.loopRound,
    loopSubtaskId: primaryPromptRunController.activeTaskRun?.loopSubtaskId,
    loopAttemptId: primaryPromptRunController.activeTaskRun?.loopAttemptId,
  };
  appendMessageToStore(primaryPromptRunController.activeMessageTarget, message);
  primaryPromptRunController.activeMessageIndex = primaryPromptRunController.activeMessageTarget.length - 1;
  sendPanelMessage({
    type: "appendMessage",
    message,
  });
}

function startTraceMessage(cli: CliName): void {
  if (cli !== "codex" && cli !== "opencode") {
    primaryPromptRunController.activeTraceMessageId = undefined;
    return;
  }
  primaryPromptRunController.activeTraceMessageId = createMessageId();
}

function appendTraceLines(chunk: string): void {
  if (!primaryPromptRunController.activeTraceMessageId) {
    return;
  }
  if (primaryPromptRunController.activeCompletionSent) {
    return;
  }
  const normalized = chunk.replace(/\r\n/g, "\n");
  const combined = primaryPromptRunController.activeTraceBuffer + normalized;
  const lines = combined.split("\n");
  primaryPromptRunController.activeTraceBuffer = lines.pop() ?? "";
  lines.forEach((line) => {
    if (shouldIgnoreTraceLine(activeTraceLineFilterState, line, primaryPromptRunController.activeTraceSegmentLines.length > 0, primaryPromptRunController.activeCliForRun)) {
      return;
    }
    if (isTraceSegmentStart(line) && primaryPromptRunController.activeTraceSegmentLines.length) {
      flushTraceSegment();
    }
    primaryPromptRunController.activeTraceSegmentLines.push(line);
  });
}

function flushTraceBuffer(): void {
  if (!primaryPromptRunController.activeTraceMessageId) {
    return;
  }
  const line = primaryPromptRunController.activeTraceBuffer.trim();
  if (line && !shouldIgnoreTraceLine(activeTraceLineFilterState, line, primaryPromptRunController.activeTraceSegmentLines.length > 0, primaryPromptRunController.activeCliForRun)) {
    primaryPromptRunController.activeTraceSegmentLines.push(line);
  }
  flushTraceSegment();
  primaryPromptRunController.activeTraceBuffer = "";
}

function flushTraceSegment(): void {
  if (!primaryPromptRunController.activeTraceMessageId) {
    return;
  }
  if (!primaryPromptRunController.activeTraceSegmentLines.length) {
    return;
  }
  const content = primaryPromptRunController.activeTraceSegmentLines.join("\n");
  const projection = projectTraceMessage(content, primaryPromptRunController.activeCliForRun, {
    kind: getTraceSegmentKind(content),
  });
  primaryPromptRunController.activeTraceSegmentLines = [];
  if (projection.kind === "thinking") {
    appendAssistantChunk(`${projection.content}\n`, "thinking");
    return;
  }
  const message: ChatMessage = {
    id: createMessageId(),
    role: "trace",
    createdAt: Date.now(),
    ...projection,
  };
  if (primaryPromptRunController.activeMessageTarget) {
    appendMessageToStore(primaryPromptRunController.activeMessageTarget, message);
  }
  sendPanelMessage({
    type: "traceSegment",
    id: message.id,
    createdAt: message.createdAt,
    sequence: message.sequence,
    ...projection,
  });
}

function startTaskRun(
  runId: string,
  cli: CliName,
  sessionId: string | null,
  prompt: string,
  options: { taskRole?: LoopTaskRole; loopTaskId?: string; loopRound?: number; loopSubtaskId?: string; loopAttemptId?: string } = {}
): void {
  primaryPromptRunController.activeTaskRun = {
    id: runId,
    cli,
    sessionId,
    prompt,
    startedAt: Date.now(),
    taskRole: options.taskRole,
    loopTaskId: options.loopTaskId,
    loopRound: options.loopRound,
    loopSubtaskId: options.loopSubtaskId,
    loopAttemptId: options.loopAttemptId,
  };
}

function appendCompletionMessage(
  status: TaskRunStatus,
  options: { notifyCompletion?: boolean; failureDetail?: string; failure?: LoopSubtaskFailure; holdVibeTurn?: boolean } = {},
): void {
  if (primaryPromptRunController.activeCompletionSent) {
    return;
  }
  const taskRecord = finalizeTaskRun(
    primaryPromptRunController.activeRunId, status, options.holdVibeTurn ? { ...options, notifyCompletion: false } : options,
  );
  const message = {
    id: createMessageId(),
    role: "system" as const,
    content: buildTaskRunCompletionText(status, taskRecord?.durationMs ?? null, taskRecord ?? undefined, primaryPromptRunController.activeMessageTarget ?? undefined),
    createdAt: Date.now(),
    ...(options.notifyCompletion !== false && status === "end" && taskRecord && isVibeTaskRunRecord(taskRecord)
      ? { vibeTaskCompleted: true as const } : {}),
  };
  primaryPromptRunController.activeCompletionSent = true;
  if (options.holdVibeTurn || !primaryPromptRunController.activeMessageTarget) {
    return;
  }
  appendMessageToStore(primaryPromptRunController.activeMessageTarget, message);
  sendPanelMessage({ type: "appendMessage", message });
}

function sendRunStatus(
  status: "start" | "end" | "error" | "stopped",
  message?: string,
  options: { activity?: RunActivity } = {}
): void {
  if (status === "start") {
    markConversationTabRunStarted(primaryPromptRunController.activeTabIdForRun);
    clearTaskListForRunStart(primaryPromptRunController.activeTabIdForRun);
  } else if (primaryPromptRunController.activeCliForRun === "opencode" && primaryPromptRunController.activeTabIdForRun) {
    latestOpenCodeTaskListByTabId.delete(primaryPromptRunController.activeTabIdForRun);
  }
  sendPanelMessage({
    type: "runStatus",
    status,
    message,
    prompt: status === "start" ? primaryPromptRunController.activeTaskRun?.prompt : undefined,
    startedAt: status === "start" ? primaryPromptRunController.activeTaskRun?.startedAt : undefined,
    activity: status === "start" ? options.activity : undefined,
  });
}

function buildTaskRunCompletionText(status: TaskRunStatus, durationMs?: number | null, record?: TaskRunRecord, messages?: readonly ChatMessage[]): string {
  const task = record?.loopTaskId ? readLoopTaskRecord(record.loopTaskId) : undefined;
  const loopPlus = task?.schedulingMode === "event_driven";
  const isLoopPlusSubtaskEnd = loopPlus && record?.taskRole === "subtask" && record.status === "end";
  const hasFinalResponse = isLoopPlusSubtaskEnd
    ? Boolean(messages && selectLoopPlusContinuationDetail(messages, record!, {
      taskId: record.loopTaskId!,
      round: record.loopRound ?? 1,
      role: "subtask",
      subtaskId: record.loopSubtaskId ?? "",
      attemptId: record.loopAttemptId,
    })?.trim())
    : true;
  let requiresAcceptance: boolean | undefined;
  if (loopPlus && record?.taskRole === "subtask" && record.loopAttemptId) {
    try {
      requiresAcceptance = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot().seenAttempts
        .find((attempt) => attempt.attemptId === record.loopAttemptId && attempt.subtaskId === record.loopSubtaskId)
        ?.requiresAcceptance;
    } catch {
      // 无法核对本次 attempt 时保留默认验收文案，不沿用其它 attempt 的免验收标记。
    }
  }
  const displayStatus = loopPlus && record?.taskRole === "subtask" && status === "end" && !hasFinalResponse
    ? "error"
    : status;
  return buildTaskRunCompletionTextWithLabels(displayStatus, durationMs, {
    failed: t("run.failed"),
    stopped: t("run.stopped"),
    completed: t("run.completed"),
    failedWithDuration: (duration) => t("run.failedWithDuration", { duration }),
    stoppedWithDuration: (duration) => t("run.stoppedWithDuration", { duration }),
    completedWithDuration: (duration) => t("run.completedWithDuration", { duration }),
    loopMain: "本轮调度已结束，整体任务状态以 Loop+ 主任务为准。",
    loopMainWithDuration: (duration) => `本轮调度已结束，用时 ${duration}；整体任务状态以 Loop+ 主任务为准。`,
    loopSubtask: "子任务执行结束，等待主任务验收。",
    loopSubtaskWithDuration: (duration) => `子任务执行结束，用时 ${duration}，等待主任务验收。`,
    loopSubtaskNoAcceptance: "子任务执行结束，无需验收。",
    loopSubtaskNoAcceptanceWithDuration: (duration) => `子任务执行结束，用时 ${duration}，无需验收。`,
    loopSubtaskInterrupted: "任务中断，等待主任务重新派发。",
    loopSubtaskInterruptedWithDuration: (duration) => `任务中断，用时 ${duration}，等待主任务重新派发。`,
  }, { loopPlus, taskRole: record?.taskRole, requiresAcceptance });
}

function sendRawStreamDelta(
  content: unknown,
  options: { stream?: "stdout" | "stderr" | "event"; appendNewline?: boolean } = {}
): void {
  let normalized = normalizeRawStreamContent(content);
  if (!normalized) {
    return;
  }
  if (options.appendNewline && !normalized.endsWith("\n")) {
    normalized += "\n";
  }
  sendPanelMessage({
    type: "rawStreamDelta",
    content: normalized,
    stream: options.stream ?? "stdout",
  });
}

function sendPanelMessage(payload: Record<string, unknown>): void {
  const activeTabId = primaryPromptRunController.activeTabIdForRun;
  sendPanelMessageWithActiveTab(payload, activeTabId, (message) => {
    if (message.type === "rawStreamDelta" && typeof message.tabId === "string" && typeof message.content === "string"
      && (message.stream === "event" || message.stream === "stdout" || message.stream === "stderr")) {
      const tabId = message.tabId;
      const run = interactiveRunsByTabId.get(tabId) ?? parallelRunsByTabId.get(tabId)
        ?? (tabId === activeTabId ? primaryPromptRunController.activeTaskRun : null);
      if (run?.loopTaskId && run.taskRole) {
        logLoopReplay(activeWorkspaceKey, run.loopTaskId, run, tabId, message.stream, message.content);
      }
    }
    viewProvider?.postMessage(message);
  });
}

function finalizeTaskRun(
  runId: string | undefined,
  status: TaskRunStatus,
  options: { notifyCompletion?: boolean; failureDetail?: string; failure?: LoopSubtaskFailure } = {},
): TaskRunRecord | null {
  if (!runId || !primaryPromptRunController.activeTaskRun || primaryPromptRunController.activeTaskRun.id !== runId) {
    return null;
  }
  const endedAt = Date.now();
  const durationMs = Math.max(0, endedAt - primaryPromptRunController.activeTaskRun.startedAt);
  const record: TaskRunRecord = {
    ...primaryPromptRunController.activeTaskRun,
    endedAt,
    durationMs,
    status,
    ...(status === "error" && primaryPromptRunController.activeTaskRun.taskRole === "subtask" && options.failureDetail
      ? { failureDetail: normalizeLoopSubtaskFailure(options.failureDetail) } : {}),
    ...(status === "error" && primaryPromptRunController.activeTaskRun.taskRole === "subtask" && options.failure
      ? { failure: options.failure } : {}),
  };
  primaryPromptRunController.activeTaskRun = null;
  appendTaskRun(record, options);
  return record;
}

function appendTaskRun(record: TaskRunRecord, options: { notifyCompletion?: boolean } = {}): void {
  const taskId = record.loopTaskId;
  if (record.taskRole === "subtask" && taskId) queueMicrotask(() => refreshOpenLoopGroupChatPanelForTask(taskId));
  taskRunCompletionEmitter.fire(record);
  const persisted = appendTaskRunToStore(record, getTaskStoreDeps());
  if (persisted && options.notifyCompletion !== false) {
    notifyTaskRunCompletion(humanInteractionAttention, record, hasPendingPromptQueue);
  }
}

function getTaskStoreDeps() {
  return {
    taskStoreFile: TASK_STORE_FILE,
    isCliName,
    isLoopTaskRole,
    isTimestampWithinHistoryRetention,
    logError: (event: string, payload?: unknown) => void logError(event, payload),
  };
}

function readTaskStore(): TaskStore {
  return readTaskStoreWithDeps(getTaskStoreDeps());
}

function writeTaskStore(store: TaskStore): void {
  writeTaskStoreWithDeps(store, getTaskStoreDeps());
}

function cleanupTaskStoreRetention(): void {
  cleanupTaskStoreRetentionWithDeps(getTaskStoreDeps());
}

function createLoopTaskRecord(
  cli: CliName,
  rootPrompt: string,
  options: {
    sessionId?: string | null;
    beforePersist?: (taskId: string) => void;
  } = {}
): LoopTaskRecord {
  const now = Date.now();
  const id = createMessageId();
  const communication = getLoopCommunicationPaths(id);
  const sessionId = typeof options.sessionId === "string" && options.sessionId.trim()
    ? options.sessionId
    : null;
  const taskStoreFile = buildLoopTaskStoreFile(cli, activeWorkspaceKey, sessionId, id);
  ensureLoopCommunicationFiles(id, rootPrompt);
  const record: LoopTaskRecord = {
    id,
    cli,
    workspaceKey: activeWorkspaceKey,
    taskStoreFile,
    rootPrompt,
    worktreeEnabled: workspaceSettings.worktreeEnabled === true,
    status: "running",
    createdAt: now,
    updatedAt: now,
    maxRounds: LOOP_DEFAULT_MAX_ROUNDS,
    currentRound: 0,
    communicationDir: communication.dir,
    mainCommunicationFile: communication.mainFile,
    sessionId,
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    ...buildResetLoopMainAiFailureState(),
    supplementalRequirements: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
  };
  options.beforePersist?.(id);
  appendLoopTaskRecord(taskStoreFile, record);
  return record;
}


function attachPendingMessages(cli: CliName, tabId: string, sessionId: string): void {
  sessionLifecycleController.attachPendingMessages(cli, tabId, sessionId);
}

function getSessionStoreKey(workspaceKey: string = activeWorkspaceKey): string {
  return `${SESSION_STORE_KEY}:${workspaceKey}`;
}

function getSessionMetaFilePath(workspaceKey: string = activeWorkspaceKey): string {
  if (workspaceKey === WORKSPACE_KEY_FALLBACK) {
    return path.join(DATA_DIR, "sessions.meta.json");
  }
  return path.join(SESSION_DIR, `${workspaceKey}.meta.json`);
}

function readSessionMetaStore(workspaceKey: string = activeWorkspaceKey): ReturnType<typeof readSessionMeta> {
  return readSessionMeta(getSessionMetaFilePath(workspaceKey));
}

function writeSessionMetaStore(
  meta: ReturnType<typeof readSessionMeta>,
  workspaceKey: string = activeWorkspaceKey
): void {
  writeSessionMeta(getSessionMetaFilePath(workspaceKey), meta);
}

function replaceConversationTabSessionReferences(
  cli: CliName,
  fromSessionId: string,
  toSessionId: string,
): void {
  sessionLifecycleController.replaceConversationTabSessionReferences(cli, fromSessionId, toSessionId);
}

function deleteSessionMessageArtifacts(cli: CliName, sessionId: string): void {
  sessionLifecycleController.deleteSessionMessageArtifacts(cli, sessionId);
}

function migrateLocalSessionToTargetSession(
  cli: CliName,
  localSessionId: string,
  targetSessionId: string,
  options: SessionPromotionOptions = {}
): boolean {
  return sessionLifecycleController.migrateLocalSessionToTargetSession(cli, localSessionId, targetSessionId, options);
}

function findSupersedingLocalSessionTarget(cli: CliName, sessionId: string): string | null {
  return sessionLifecycleController.findSupersedingLocalSessionTarget(cli, sessionId);
}

function repairSupersededLocalSession(cli: CliName, sessionId: string, options: SessionPromotionOptions = {}): string {
  return sessionLifecycleController.repairSupersededLocalSession(cli, sessionId, options);
}

function repairSupersededLocalSessions(options: SessionPromotionOptions = {}): void {
  sessionLifecycleController.repairSupersededLocalSessions(options);
}

function resolveInteractiveMappedId(cli: CliName, sessionId: string): string | null {
  return sessionLifecycleController.resolveInteractiveMappedId(cli, sessionId);
}

function resolveCodexInteractiveSelection(sessionId: string): CodexRunSelection | null {
  return sessionLifecycleController.resolveCodexInteractiveSelection(sessionId);
}

function upsertInteractiveMapping(
  cli: CliName,
  sessionId: string,
  mappedId: string,
  options: { freezePrevious?: string; codexSelection?: CodexRunSelection | null; piConversationId?: string } = {}
): void {
  sessionLifecycleController.upsertInteractiveMapping(cli, sessionId, mappedId, options);
}

function deleteInteractiveMapping(cli: CliName, sessionId: string): void {
  sessionLifecycleController.deleteInteractiveMapping(cli, sessionId);
}

function loadSessionMessages(cli: CliName, sessionId: string): ChatMessage[] {
  return sessionLifecycleController.loadSessionMessages(cli, sessionId);
}

function saveSessionMessages(cli: CliName, sessionId: string, messages: ChatMessage[]): void {
  sessionLifecycleController.saveSessionMessages(cli, sessionId, messages);
}

function sendSessionLoadErrorToPanel(
  cli: CliName,
  sessionId: string | null,
  detail: string,
  tabId: string | null
): void {
  sessionLifecycleController.sendSessionLoadErrorToPanel(cli, sessionId, detail, tabId);
}

function sendSessionMessagesToPanel(
  cli: CliName,
  sessionId: string | null,
  tabId: string | null = getActiveConversationTabId()
): void {
  sessionLifecycleController.sendSessionMessagesToPanel(cli, sessionId, tabId);
}

function deleteSession(cli: CliName, sessionId: string): void {
  sessionLifecycleController.deleteSession(cli, sessionId);
}

function clearAllSessions(): void {
  sessionLifecycleController.clearAllSessions();
}

function applyProcessTitle(runId: string, cli: CliName, sessionId: string | null): void {
  sessionLifecycleController.applyProcessTitle(runId, cli, sessionId);
}

function updateProcessTitle(cli: CliName, sessionId: string): void {
  sessionLifecycleController.updateProcessTitle(cli, sessionId);
}

function restoreProcessTitle(): void {
  sessionLifecycleController.restoreProcessTitle();
}

function syncPendingDraftMessagesForSessionAdoption(cli: CliName, tabId: string | null): void {
  sessionLifecycleController.syncPendingDraftMessagesForSessionAdoption(cli, tabId);
}

function adoptSessionId(cli: CliName, sessionId: string, tabId: string | null = null): void {
  sessionLifecycleController.adoptSessionId(cli, sessionId, tabId);
}

function isPathWithinWorkspace(targetPath: string, workspacePath: string): boolean {
  if (!targetPath || !workspacePath) {
    return false;
  }
  const relativePath = path.relative(workspacePath, targetPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function resolveWorkspaceCwd(): string | undefined {
  const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
  const folderPaths = workspaceFolders
    .map((folder) => folder?.uri?.fsPath)
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0);

  const activeEditorPath = (() => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      return "";
    }
    return editor.document.uri.fsPath;
  })();

  if (activeEditorPath) {
    const matchedWorkspace = folderPaths.find((workspacePath) =>
      isPathWithinWorkspace(activeEditorPath, workspacePath)
    );
    if (matchedWorkspace) {
      lastResolvedWorkspaceCwd = matchedWorkspace;
      return matchedWorkspace;
    }
  }

  if (folderPaths.length > 0) {
    lastResolvedWorkspaceCwd = folderPaths[0];
    return folderPaths[0];
  }

  if (activeEditorPath) {
    const activeEditorDir = path.dirname(activeEditorPath);
    lastResolvedWorkspaceCwd = activeEditorDir;
    return activeEditorDir;
  }

  if (lastResolvedWorkspaceCwd) {
    return lastResolvedWorkspaceCwd;
  }

  return undefined;
}

function createMessageId(): string {
  return `msg_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}
