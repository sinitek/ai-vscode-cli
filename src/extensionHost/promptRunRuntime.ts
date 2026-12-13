import type { LoopSubtaskCleanupResult } from "../loopSubtaskExecutionRoot";
import { normalizeLoopSubtaskFailure } from "../loopSubtaskFailure";
import {
  abortOrchestratorClarification,
  loopClarificationScope,
} from "../orchestratorClarification";
import * as fs from "fs";
import * as path from "path";
import type { CliName, ThinkingMode } from "../cli/types";
import { parseCliName } from "../subtaskCliRoute";
import { resolveStoredLoopSubtaskMode } from "../loopPlusSubtaskMode";
import type { ChatMessage, ChatMessageAction } from "../webview/types";
import type { PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import { t } from "../i18n";
import { logError, logInfo, logLoopPlusRecoveryDiagnostic } from "../logger";
import { LoopPlusUpdateUnconfirmedError } from "./loopPlusDiagnostics";
import { buildNextLoopMainAiFailureState, buildResetLoopMainAiFailureState, isLoopMainAiFailureLimitReached } from "../loopMainFailure";
import {
  type ClassicProgressSnapshot,
  buildLoopSubtaskId,
  getActiveLoopSubtaskIds,
  getLoopDecisionSubtasks,
  loopInterruptFailureLimitPatch,
  nextClassicReportAt,
  transitionLoopMainDecision,
  transitionLoopTaskInterrupt,
  transitionLoopTaskStop,
  upsertLoopTransitionSubtask,
} from "./loopTaskStateMachine";
import { resolveLoopAnswerConclusion } from "../loopGroupChat";
import {
  normalizeLoopAcceptance as normalizeClassicLoopAcceptance,
  normalizeLoopMainDecision as normalizeClassicLoopMainDecision,
  normalizeLoopRoundSummaries as normalizeClassicLoopRoundSummaries,
  normalizeLoopSubtaskDecisions as normalizeClassicLoopSubtaskDecisions,
  normalizeSingleLoopSubtaskDecision as normalizeClassicLoopSingleSubtaskDecision,
  parseLoopMainDecision as parseClassicLoopMainDecision,
  type LoopMainDecisionParseOptions,
} from "../loopMainDecision";
import { LOOP_PLUS_RUNTIME_INTERRUPTED_SUMMARY, readLoopPlusInterruptionPhase } from "../loopPlusInterruptionSource";
import {
  normalizeLoopAcceptanceChecks,
  normalizeLoopEstimatedRemainingRounds,
  normalizeSingleLoopRoundSummary,
} from "../loopCompletionFields";
import { buildLoopAnswerConclusionMarkdown, buildLoopFinalSummaryMarkdown } from "../loopFinalSummary";
import { finalizeLoopSubtaskRun as finalizeLoopSubtaskRunWithDeps, hasCurrentLoopSubtaskExecutionReport, shouldDelegateSubtaskContinuationToLoopPlus, shouldWakeLoopMainAfterSubtaskCompletion, type LoopSubtaskCompletionOptions, type LoopSubtaskReportResult, type LoopSubtaskReportIdentity, type LoopSubtaskTabCloseOptions } from "../loopSubtaskLifecycle";
import { getLoopTaskStoreSessionFile, readLoopTaskRecord, readLoopTaskStore, updateLoopTaskRecord, OrdinaryUpdateIdentityLockBusy, OrdinaryUpdateVersionChanged, type LoopAcceptance, type LoopMainDecision, type LoopRoundSummary, type LoopSubtaskDecision, type LoopSubtaskRecord, type LoopTaskRecord, type LoopTaskUserStopSource } from "../loopTaskStore";
import { appendMessageToStore, isLoopTaskCompleted, type LoopTaskRole, type TaskRunRecord, type TaskRunStatus, type TaskStore } from "../promptRunState";
import { buildLoopMainResumeText, buildLoopTaskNeedsReviewText as buildLoopTaskNeedsReviewTextWithLimit, formatLoopEstimatedRemainingRounds, formatLoopWriteFiles, resolveLoopSubtaskConversationContextFromMessages, type LoopSubtaskConversationContext } from "../panelStateBuilder";
import { resolveLoopResumeRound } from "../webviewCommandCoordinator";
import { collectRecentLoopTaskIdsFromMessages, detectLoopVerificationSignals, formatLoopVerificationState, hasCompleteLoopCompletionMessages, isCompleteLoopFinalSummaryContent, isLoopAnswerConclusionMessageForTask, isLoopFinalSummaryMessageForTask, isLoopTaskPromptResumeCandidate, isLoopTaskSessionCompatible } from "../loopTaskMessagePolicy";
import { findConversationTabForLoopResume, getConversationTabSessionIdForCli, sanitizeConversationTabSessionIdMap, setConversationTabSessionIdForCli, switchConversationTabCli, type ConversationTabRecord } from "../sessionTabs";
import { extractJsonObjectText, extractJsonObjectTexts } from "../shared/jsonObjectText";
import { resolveLoopConversationTabContextFromMessages } from "../loopConversationPresentation";
import { resolveLoopRuntimeDecisionSubtaskMax } from "../loopPlusDecision";
import { hasRetiredDepartmentIdentity } from "../retiredDepartmentIdentity";

export type LoopPlusPromptRoleBinding = {
  model?: string;
  loopMainModel?: string;
  loopSubtaskModel?: string;
  loopSubtaskCli?: CliName;
  loopSubtaskConfigId?: string;
  loopMainThinkingMode?: ThinkingMode;
  loopSubtaskThinkingMode?: ThinkingMode;
  loopSubtaskFrontendModel?: string;
  loopSubtaskFrontendCli?: CliName;
  loopSubtaskFrontendConfigId?: string;
  loopSubtaskFrontendThinkingMode?: ThinkingMode;
  loopSubtaskFullstackModel?: string;
  loopSubtaskFullstackCli?: CliName;
  loopSubtaskFullstackConfigId?: string;
  loopSubtaskFullstackThinkingMode?: ThinkingMode;
  /** 本次子任务实际执行角色。缺省保持原有子模型绑定。 */
  executionRole?: "backend" | "frontend" | "general";
};

export function createLoopPlusPersistedTaskRefresher<TPatch>(deps: {
  updateTask: (taskId: string, patch: TPatch) => LoopTaskRecord | null;
  refreshTaskSurfaces: (taskId: string) => void | Promise<void>;
}): (taskId: string, patch: TPatch) => LoopTaskRecord {
  return (taskId, patch) => {
    const updated = deps.updateTask(taskId, patch);
    if (!updated) {
      throw new LoopPlusUpdateUnconfirmedError(taskId);
    }
    // Surface updates are a projection of the committed record, not part of its commit.
    const reportRefreshFailure = (error: unknown) => {
      void logError("loop-plus-refresh-failed", { taskId, error: String(error) }).catch(() => undefined);
    };
    try {
      const refresh = deps.refreshTaskSurfaces(taskId);
      if (refresh) {
        void refresh.catch(reportRefreshFailure);
      }
    } catch (error) {
      reportRefreshFailure(error);
    }
    return updated;
  };
}

export { resolveLoopPlusAttemptOutcome } from "./loopPlusAttemptOutcome";

export function shouldCloseLoopPlusParentGateBeforeAbort(input: {
  schedulingMode: unknown;
  taskRole: "main" | "subtask" | null | undefined;
  gateAlreadyClosing: boolean;
}): boolean {
  return !input.gateAlreadyClosing
    && input.taskRole === "main"
    && input.schedulingMode === "event_driven";
}

export function shouldBindLoopPlusResumeTarget(input: {
  resumeRequested: boolean;
  preserveLoopOrigin: boolean;
  sameWorkspace: boolean;
  runtimeTargetDiffers: boolean;
}): boolean {
  return input.resumeRequested
    && !input.preserveLoopOrigin
    && input.sameWorkspace
    && input.runtimeTargetDiffers;
}

export function loopPlusResumeRefusal(input: {
  hasExistingTask: boolean;
  resumeRequested: boolean;
  preserveLoopOrigin: boolean;
  compatible: boolean;
}): "original-unavailable" | "incompatible" | null {
  if (!input.resumeRequested) {
    return null;
  }
  if (!input.hasExistingTask) {
    return input.preserveLoopOrigin ? "original-unavailable" : null;
  }
  if (!input.compatible) {
    return input.preserveLoopOrigin ? "original-unavailable" : "incompatible";
  }
  return null;
}

export function mergeLoopPlusResumeContinueInstruction(
  existing: readonly string[] | undefined,
  continuePrompt: string | null | undefined,
  hiddenContinuePrompt: string,
): string[] | null {
  const normalized = typeof continuePrompt === "string" ? continuePrompt.trim() : "";
  const hidden = hiddenContinuePrompt.trim();
  if (!normalized || normalized === hidden) {
    return null;
  }
  const current = Array.isArray(existing)
    ? existing.map((item) => String(item).trim()).filter(Boolean)
    : [];
  if (current[current.length - 1] === normalized) {
    return null;
  }
  return [...current, normalized];
}

function normalizeLoopPlusModelName(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function resolveLoopPlusPromptRoleBinding(input: {
  role: "main" | "subtask";
  task: Pick<LoopTaskRecord, "cli" | "modelRouting" | "originProfile" | "loopSubtaskMode" | "loopSubtaskModeInvalid"> | null;
  executionRole?: "backend" | "frontend" | "general";
  live?: {
    model?: string;
    loopMainModel?: string;
    loopSubtaskModel?: string;
    loopSubtaskCli?: CliName;
    loopSubtaskConfigId?: string;
    loopMainThinkingMode?: ThinkingMode;
    loopSubtaskThinkingMode?: ThinkingMode;
    loopSubtaskFrontendModel?: string;
    loopSubtaskFrontendCli?: CliName;
    loopSubtaskFrontendConfigId?: string;
    loopSubtaskFrontendThinkingMode?: ThinkingMode;
    loopSubtaskFullstackModel?: string;
    loopSubtaskFullstackCli?: CliName;
    loopSubtaskFullstackConfigId?: string;
    loopSubtaskFullstackThinkingMode?: ThinkingMode;
  } | null;
}): LoopPlusPromptRoleBinding {
  const live = input.live ?? null;
  const mainModel = normalizeLoopPlusModelName(live?.loopMainModel)
    ?? normalizeLoopPlusModelName(live?.model)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.main.model);
  const subtaskCli = parseCliName(live?.loopSubtaskCli) ?? parseCliName(input.task?.modelRouting?.subtask.cli);
  const crossCli = Boolean(subtaskCli && input.task?.cli && subtaskCli !== input.task.cli);
  const subtaskConfigId = normalizeLoopPlusModelName(live?.loopSubtaskConfigId)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.subtask.configId);
  const subtaskModel = normalizeLoopPlusModelName(live?.loopSubtaskModel)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.subtask.model)
    ?? (crossCli ? undefined : mainModel);
  const frontendCli = parseCliName(live?.loopSubtaskFrontendCli) ?? parseCliName(input.task?.modelRouting?.subtaskFrontend?.cli);
  const frontendCrossCli = Boolean(frontendCli && input.task?.cli && frontendCli !== input.task.cli);
  const frontendConfigId = normalizeLoopPlusModelName(live?.loopSubtaskFrontendConfigId)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.subtaskFrontend?.configId);
  const frontendModel = normalizeLoopPlusModelName(live?.loopSubtaskFrontendModel)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.subtaskFrontend?.model);
  const fullstackCli = parseCliName(live?.loopSubtaskFullstackCli) ?? parseCliName(input.task?.modelRouting?.subtaskFullstack?.cli);
  const fullstackCrossCli = Boolean(fullstackCli && input.task?.cli && fullstackCli !== input.task.cli);
  const fullstackConfigId = normalizeLoopPlusModelName(live?.loopSubtaskFullstackConfigId)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.subtaskFullstack?.configId);
  const fullstackModel = normalizeLoopPlusModelName(live?.loopSubtaskFullstackModel)
    ?? normalizeLoopPlusModelName(input.task?.modelRouting?.subtaskFullstack?.model);
  const fullstackThinking = live?.loopSubtaskFullstackThinkingMode ?? input.task?.originProfile?.subtaskFullstackThinkingMode;
  const storedMode = resolveStoredLoopSubtaskMode({
    loopSubtaskMode: input.task?.loopSubtaskMode,
    loopSubtaskModeInvalid: input.task?.loopSubtaskModeInvalid,
    frontendRoute: input.task?.modelRouting?.subtaskFrontend,
  });
  const legacyAtomic = storedMode === "fullstack"
    && !input.task?.loopSubtaskMode
    && !input.task?.modelRouting?.subtaskFullstack;
  const role = input.executionRole;
  const selectedModel = role === "general"
    ? mainModel
    : role === "frontend"
      ? frontendModel
      : subtaskModel;
  const binding: LoopPlusPromptRoleBinding = {
    model: input.role === "subtask" ? selectedModel : mainModel,
    loopMainModel: mainModel,
    loopSubtaskModel: subtaskModel,
    ...(crossCli && subtaskCli ? { loopSubtaskCli: subtaskCli } : {}),
    ...(subtaskConfigId ? { loopSubtaskConfigId: subtaskConfigId } : {}),
    ...(frontendModel ? { loopSubtaskFrontendModel: frontendModel } : {}),
    ...(frontendCli ? { loopSubtaskFrontendCli: frontendCli } : {}),
    ...(frontendConfigId ? { loopSubtaskFrontendConfigId: frontendConfigId } : {}),
    ...(fullstackModel ? { loopSubtaskFullstackModel: fullstackModel } : {}),
    ...(fullstackCli ? { loopSubtaskFullstackCli: fullstackCli } : {}),
    ...(fullstackConfigId ? { loopSubtaskFullstackConfigId: fullstackConfigId } : {}),
    loopMainThinkingMode: live?.loopMainThinkingMode ?? input.task?.originProfile?.mainThinkingMode,
    loopSubtaskThinkingMode: live?.loopSubtaskThinkingMode ?? input.task?.originProfile?.subtaskThinkingMode,
    loopSubtaskFrontendThinkingMode: live?.loopSubtaskFrontendThinkingMode ?? input.task?.originProfile?.subtaskFrontendThinkingMode,
    loopSubtaskFullstackThinkingMode: fullstackThinking,
    ...(role ? { executionRole: role } : {}),
  };
  if (input.role === "subtask" && storedMode === "fullstack" && !legacyAtomic && role !== "general") {
    binding.model = fullstackModel;
    binding.loopSubtaskModel = fullstackModel;
    if (fullstackCrossCli && fullstackCli) {
      binding.loopSubtaskCli = fullstackCli;
    } else {
      delete binding.loopSubtaskCli;
    }
    binding.loopSubtaskConfigId = fullstackConfigId ?? normalizeLoopPlusModelName(input.task?.originProfile?.configId);
    binding.loopSubtaskThinkingMode = fullstackThinking;
    return binding;
  }
  if (input.role === "subtask" && role === "general") {
    binding.model = mainModel;
    delete binding.loopSubtaskCli;
    binding.loopSubtaskConfigId = normalizeLoopPlusModelName(input.task?.originProfile?.configId);
  } else if (input.role === "subtask" && role === "frontend") {
    binding.model = frontendModel;
    if (frontendCrossCli && frontendCli) {
      binding.loopSubtaskCli = frontendCli;
    } else {
      delete binding.loopSubtaskCli;
    }
    binding.loopSubtaskConfigId = frontendConfigId ?? normalizeLoopPlusModelName(input.task?.originProfile?.configId);
    binding.loopSubtaskModel = frontendModel;
    binding.loopSubtaskThinkingMode = binding.loopSubtaskFrontendThinkingMode;
  }
  return binding;
}

export async function withLoopPlusExecutionRoot<TRoot extends { dispose: () => void | LoopSubtaskCleanupResult | Promise<void | LoopSubtaskCleanupResult> } | null, T>(
  create: () => TRoot,
  run: (root: TRoot) => Promise<T>,
): Promise<{ ok: true; value: T; cleanupError?: unknown } | { ok: false; error: unknown; cleanupError?: unknown }> {
  let root: TRoot | null = null;
  let created = false;
  try {
    root = create();
    created = true;
  } catch (error) {
    return { ok: false, error };
  }
  let value: T;
  try {
    value = await run(root as TRoot);
  } catch (error) {
    if (!created) return { ok: false, error };
    try {
      const result = await root?.dispose();
      if (result?.ok === false) return { ok: false, error, cleanupError: new Error(`执行目录清理失败：${result.reason}`) };
    } catch (cleanupError) {
      return { ok: false, error, cleanupError };
    }
    return { ok: false, error };
  }
  if (created) {
    try {
      const result = await root?.dispose();
      if (result?.ok === false) return { ok: true, value, cleanupError: new Error(`执行目录清理失败：${result.reason}`) };
    } catch (cleanupError) {
      return { ok: true, value, cleanupError };
    }
  }
  return { ok: true, value };
}


export type LoopMainTargetOptions = {
  createIfMissing?: boolean;
  reuseSharedMainSession?: boolean;
};

export type PromptRunRuntimeHostDeps = {
  decisionSubtaskMax?: (taskId?: string) => number;
  getActiveWorkspaceKey: () => string;
  getConversationTabById: (tabId: string) => ConversationTabRecord | null;
  getConversationTabs: () => ConversationTabRecord[];
  createConversationTabId: () => string;
  persistConversationTabsToWorkspaceSettings: () => void;
  postPanelState: () => Promise<void>;
  loadSessionMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  persistMessagesForTab: (cli: CliName, sessionId: string | null, tabId: string, messages: ChatMessage[]) => void;
  getPendingSessionDraft: (tabId: string, cli?: CliName) => { messages: ChatMessage[] };
  updatePendingSessionDraft: (tabId: string, patch: { messages?: ChatMessage[] }, cli?: CliName) => unknown;
  sendPanelMessage: (payload: Record<string, unknown>) => void;
  createMessageId: () => string;
  readTaskStore: () => TaskStore;
  writeTaskStore: (store: TaskStore) => void;
  appendLoopMainSubChatMainDecision: (task: LoopTaskRecord, decision: LoopMainDecision, subtasks?: LoopSubtaskRecord[]) => void;
  buildLoopGroupChatMessageAction: (taskId: string, round?: number) => ChatMessageAction;
  runLoopPrompt: (input: PromptRunInput, options?: { targetTabId?: string | null; resumeTaskId?: string; resumeRequested?: boolean; schedulingMode?: "classic" | "event_driven" }) => Promise<void>;
  isTabRunActive: (tabId: string | null) => boolean;
  isSharedLoopMainSessionBusy?: (tabId: string, otherTaskId: string) => boolean;
  refreshOpenLoopGroupChatPanelForTask: (taskId: string) => void;
  resolveConversationTabLoopContext: (tab: ConversationTabRecord) => { taskRole?: LoopTaskRole | null; loopTaskId?: string | null };
  resolveLoopTaskSessionId: (target: PromptRunTarget) => string | null;
  isLoopTaskBlockedByMainAiFailureLimit: (task: Pick<LoopTaskRecord, "mainAiFailureCount" | "mainAiFailureLimitReached">) => boolean;
  appendLoopMainSubChatSubtaskFinished: (task: LoopTaskRecord, subtask: LoopSubtaskRecord, runStatus: TaskRunStatus, assistantContent: string | null) => void;
  closeConversationTabAndRefreshPanel: (tabId: string) => Promise<void>;
  prepareSubtaskTabClose?: (tabId: string, options?: LoopSubtaskTabCloseOptions) => () => Promise<void>;
  handleLoopPlusSubtaskContinuation?: (context: LoopSubtaskConversationContext, tabId: string) => Promise<void>;
  resumeWaitingClassicBatch?: (taskId: string, subtaskId: string, attemptId: string | undefined,
    legacyCompletion?: { round: number; updatedAt: number }) => boolean;
  stopLoopPlusParent?: (taskId: string) => void;
};

export function createPromptRunRuntimeHost(deps: PromptRunRuntimeHostDeps) {
let activeWorkspaceKey = deps.getActiveWorkspaceKey();
const { getConversationTabById, createConversationTabId, persistConversationTabsToWorkspaceSettings, postPanelState, loadSessionMessages, persistMessagesForTab, getPendingSessionDraft, updatePendingSessionDraft, sendPanelMessage, createMessageId, appendLoopMainSubChatMainDecision, buildLoopGroupChatMessageAction, runLoopPrompt, isTabRunActive, refreshOpenLoopGroupChatPanelForTask, resolveConversationTabLoopContext } = deps;
const readTaskStore = deps.readTaskStore;
const writeTaskStore = deps.writeTaskStore;
const resolveLoopTaskSessionId = deps.resolveLoopTaskSessionId;
const isLoopTaskBlockedByMainAiFailureLimit = deps.isLoopTaskBlockedByMainAiFailureLimit;
const appendLoopMainSubChatSubtaskFinished = deps.appendLoopMainSubChatSubtaskFinished;
const closeConversationTabAndRefreshPanel = deps.closeConversationTabAndRefreshPanel;
const ensureConversationTabs = () => ({ tabs: deps.getConversationTabs() });
const wakingLoopMainTasks = new Set<string>();
const settlingClassicContinuations = new Set<string>();
const buildLoopTaskNeedsReviewText = (task: LoopTaskRecord): string => buildLoopTaskNeedsReviewTextWithLimit(task, isLoopTaskBlockedByMainAiFailureLimit);
function syncFromDeps(): void { activeWorkspaceKey = deps.getActiveWorkspaceKey(); }
function wrap<T extends (...args: any[]) => any>(fn: T): T { return ((...args: Parameters<T>) => { syncFromDeps(); return fn(...args); }) as T; }

function resolvePromptRunTarget(tabId: string | null): PromptRunTarget | null {
  if (!tabId) {
    return null;
  }
  const tab = getConversationTabById(tabId);
  if (!tab || tab.loopReview) {
    return null;
  }
  return {
    tabId: tab.id,
    cli: tab.cli,
    sessionId: tab.sessionId,
  };
}

function collectRecentLoopTaskIdsForTarget(target: PromptRunTarget, limit = 12): string[] {
  return collectRecentLoopTaskIdsFromMessages(getLoopMessagesForTarget(target), limit);
}

function isLoopTaskCompatibleWithTarget(
  task: LoopTaskRecord,
  target: PromptRunTarget,
  options: { allowMissingTaskSessionId?: boolean } = {}
): boolean {
  if (task.cli !== target.cli || task.workspaceKey !== activeWorkspaceKey) {
    return false;
  }
  const targetSessionId = resolveLoopTaskSessionId(target);
  return isLoopTaskSessionCompatible(task, targetSessionId, options);
}

function findResumableLoopTaskForTarget(target: PromptRunTarget): LoopTaskRecord | null {
  const candidates: LoopTaskRecord[] = [];
  const seenTaskIds = new Set<string>();

  const appendCandidate = (
    task: LoopTaskRecord | null | undefined,
    options: { allowMissingTaskSessionId?: boolean } = {}
  ): void => {
    if (
      !task
      || seenTaskIds.has(task.id)
      || !isLoopTaskCompatibleWithTarget(task, target, {
        allowMissingTaskSessionId: options.allowMissingTaskSessionId,
      })
    ) {
      return;
    }
    seenTaskIds.add(task.id);
    candidates.push(task);
  };

  const recentTaskIds = collectRecentLoopTaskIdsForTarget(target);
  recentTaskIds.forEach((taskId) => {
    appendCandidate(readLoopTaskRecord(taskId, { skipLegacyMigration: true }), { allowMissingTaskSessionId: true });
  });

  const targetSessionId = resolveLoopTaskSessionId(target);
  if (targetSessionId) {
    const sessionStoreFile = getLoopTaskStoreSessionFile(activeWorkspaceKey, target.cli, targetSessionId);
    const sessionStore = readLoopTaskStore(sessionStoreFile);
    sessionStore.tasks
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .forEach((task) => {
        appendCandidate(
          task.taskStoreFile === sessionStoreFile ? task : { ...task, taskStoreFile: sessionStoreFile }
        );
      });
  }

  const resumable = candidates
    .filter((task) => !hasRetiredDepartmentIdentity(task) && isLoopTaskPromptResumeCandidate(task, {
      hasCompleteCompletionMessages: hasCompleteLoopCompletionMessagesForTask(target, task.id),
    }))
    .sort((left, right) => right.updatedAt - left.updatedAt);
  return resumable[0] ?? candidates.find(hasRetiredDepartmentIdentity) ?? null;
}

function getLoopMessagesForTarget(target: PromptRunTarget): ChatMessage[] {
  const tab = getConversationTabById(target.tabId);
  const sessionId = tab ? getConversationTabSessionIdForCli(tab, target.cli) : target.sessionId;
  return sessionId
    ? loadSessionMessages(target.cli, sessionId)
    : getPendingSessionDraft(target.tabId, target.cli).messages;
}

function resolveLoopSubtaskConversationContext(
  cli: CliName,
  tabId: string | null | undefined
): LoopSubtaskConversationContext | null {
  if (!tabId) {
    return null;
  }
  const tab = getConversationTabById(tabId);
  if (!tab || tab.cli !== cli) {
    return null;
  }
  const sessionId = getConversationTabSessionIdForCli(tab, cli);
  const messages = sessionId
    ? loadSessionMessages(cli, sessionId)
    : getPendingSessionDraft(tabId, cli).messages;
  return resolveLoopSubtaskConversationContextFromMessages(messages);
}

function isLoopSubtaskConversationTarget(cli: CliName, tabId: string | null | undefined): boolean {
  return Boolean(resolveLoopSubtaskConversationContext(cli, tabId));
}

function getLastLoopAssistantContent(
  target: PromptRunTarget,
  taskId: string,
  round: number,
  role: LoopTaskRole
): string | null {
  const messages = getLoopMessagesForTarget(target);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message.role === "assistant"
      && message.taskRole === role
      && message.loopTaskId === taskId
      && message.loopRound === round
      && message.content.trim()
    ) {
      return message.content;
    }
  }
  return null;
}

function parseLoopMainDecision(content: string | null, options?: LoopMainDecisionParseOptions): LoopMainDecision | null {
  return parseClassicLoopMainDecision(content, classicLoopDecisionParseOptions(options));
}

function normalizeLoopMainDecision(value: unknown, options?: LoopMainDecisionParseOptions): LoopMainDecision | null {
  return normalizeClassicLoopMainDecision(value, classicLoopDecisionParseOptions(options));
}

function normalizeLoopSubtaskDecisions(raw: Partial<LoopMainDecision>, options?: LoopMainDecisionParseOptions): LoopSubtaskDecision[] | null {
  return normalizeClassicLoopSubtaskDecisions(raw, classicLoopDecisionParseOptions(options));
}

function normalizeSingleLoopSubtaskDecision(value: unknown): LoopSubtaskDecision | null {
  return normalizeClassicLoopSingleSubtaskDecision(value);
}

function normalizeLoopRoundSummaries(value: unknown): LoopRoundSummary[] | null {
  return normalizeClassicLoopRoundSummaries(value);
}

function normalizeLoopAcceptance(value: unknown): LoopAcceptance | null {
  return normalizeClassicLoopAcceptance(value);
}

function classicLoopDecisionParseOptions(options?: LoopMainDecisionParseOptions): LoopMainDecisionParseOptions {
  return {
    subtaskMax: options?.subtaskMax ?? resolveLoopRuntimeDecisionSubtaskMax(deps.decisionSubtaskMax?.()),
    ...(options?.requireCurrentFields ? { requireCurrentFields: true } : {}),
    ...(options?.blockedSubtaskIds ? { blockedSubtaskIds: options.blockedSubtaskIds } : {}),
  };
}

function applyLoopMainDecision(
  taskId: string,
  decision: LoopMainDecision,
  progressSnapshot: ClassicProgressSnapshot,
  existing: LoopTaskRecord,
  options: { deferTerminalStatus?: boolean } = {},
): { status: "completed" | "continue" | "blocked" | "clarify"; task: LoopTaskRecord; subtasks?: LoopSubtaskRecord[] } | null {
  if (existing.status !== "running" || existing.userStopSource) return null;
  const transition = transitionLoopMainDecision({
    task: existing,
    decision,
    progressSnapshot,
    deferTerminalStatus: options.deferTerminalStatus,
    now: Date.now(),
  });
  const task = updateLoopTaskRecord(taskId, {
    ...buildResetLoopMainAiFailureState(),
    ...transition.patch,
  }, { expectedOrdinaryRun: existing, throwOnIdentityLock: true });
  if (!task) return null;
  if (transition.appendDecisionMessages) {
    appendLoopMainDecisionSummary(task, decision);
    appendLoopMainSubChatMainDecision(task, decision, transition.subtasks);
  }
  return {
    status: transition.status,
    task,
    ...(transition.subtasks ? { subtasks: transition.subtasks } : {}),
  };
}

function appendLoopMainDecisionSummary(task: LoopTaskRecord, decision: LoopMainDecision): void {
  try {
    fs.mkdirSync(path.dirname(task.mainCommunicationFile), { recursive: true });
    const decisionHeading = task.schedulingMode === "event_driven"
      ? (decision.status === "completed" ? "最终验收" : "复核结论")
      : (decision.status === "completed" ? "完成结论" : "进度判断");
    const lines: string[] = [
      `## 主任务${decisionHeading}`,
      `- 时间：${new Date().toISOString()}`,
      `- 状态：${decision.status}`,
    ];
    if (decision.acceptance?.summary) {
      lines.push(`- 验收摘要：${decision.acceptance.summary}`);
    }
    const remainingRounds = formatLoopEstimatedRemainingRounds(decision.estimatedRemainingRounds);
    if (remainingRounds) {
      lines.push(`- 预计剩余轮次：${remainingRounds}`);
    }
    if (decision.status === "completed") {
      lines.push("");
      lines.push("### 问题回答结论");
      lines.push(resolveLoopAnswerConclusion(task, decision));
    }
    if (decision.finalSummary) {
      lines.push("");
      lines.push("### 整体总结");
      lines.push(decision.finalSummary);
    }
    const decisionSubtasks = getLoopDecisionSubtasks(decision);
    if (decisionSubtasks.length > 0) {
      lines.push("");
      lines.push(decisionSubtasks.length === 1 ? "### 下一步子任务" : "### 下一步并发子任务批次");
      if (decision.parallelReason) {
        lines.push(`- 并发判断：${decision.parallelReason}`);
      }
      decisionSubtasks.forEach((subtask, index) => {
        const prefix = decisionSubtasks.length === 1 ? "" : `${index + 1}. `;
        lines.push(`- ${prefix}子任务 ID：${subtask.id ?? buildLoopSubtaskId(subtask.title)}`);
        lines.push(`- ${prefix}标题：${subtask.title}`);
        if (subtask.conflictGroup) {
          lines.push(`- ${prefix}冲突组：${subtask.conflictGroup}`);
        }
        const writeFiles = formatLoopWriteFiles(subtask.writeFiles);
        if (writeFiles) {
          lines.push(`- ${prefix}预计写入：${writeFiles}`);
        }
        lines.push("");
        lines.push(`#### ${prefix}子任务指令`);
        lines.push(subtask.prompt);
      });
    }
    if (Array.isArray(decision.roundSummaries) && decision.roundSummaries.length > 0) {
      lines.push("");
      lines.push("### 各轮子任务摘要");
      decision.roundSummaries
        .slice()
        .sort((left, right) => left.round - right.round)
        .forEach((item) => {
          const subtaskSuffix = item.subtaskId ? `（${item.subtaskId}）` : "";
          lines.push(`- 第 ${item.round} 轮 ${item.title}${subtaskSuffix}：${item.summary}`);
        });
    }
    if (Array.isArray(decision.requirementCoverage) && decision.requirementCoverage.length > 0) {
      lines.push("");
      lines.push("### 用户需求覆盖清单");
      decision.requirementCoverage.forEach((item) => {
        const detail = item.detail ? `（${item.detail}）` : "";
        lines.push(`- ${item.name}：${item.passed ? "已覆盖" : "未覆盖"}${detail}`);
      });
    }
    fs.appendFileSync(task.mainCommunicationFile, `\n\n${lines.join("\n")}\n`, "utf8");
  } catch (error) {
    void logError("loop-main-summary-write-error", {
      taskId: task.id,
      filePath: task.mainCommunicationFile,
      error: String(error),
    });
  }
}

function buildLoopSubtaskDecisionMarkdown(
  task: LoopTaskRecord,
  round: number,
  subtasks: LoopSubtaskRecord[],
  decision: LoopMainDecision,
): string {
  const acceptanceChecks = Array.isArray(decision.acceptance?.checks) ? decision.acceptance?.checks ?? [] : [];
  const lines: string[] = [
    subtasks.length === 1 ? "## Loop 子任务派发" : "## Loop 并发子任务派发",
    "",
    `- 任务 ID：${task.id}`,
    `- 轮次：${round}`,
    `- 子任务数量：${subtasks.length}`,
    `- 决策状态：${decision.status}`,
  ];

  if (decision.acceptance?.summary) {
    lines.push(`- 本轮复核：${decision.acceptance.summary}`);
  }
  const remainingRounds = formatLoopEstimatedRemainingRounds(decision.estimatedRemainingRounds);
  if (remainingRounds) {
    lines.push(`- 预计剩余轮次：${remainingRounds}`);
  }
  if (decision.parallelReason) {
    lines.push(`- 并发判断：${decision.parallelReason}`);
  }
  if (subtasks.length === 1 && subtasks[0]) {
    lines.push(`- 子任务 ID：${subtasks[0].id}`);
    lines.push(`- 子任务标题：${subtasks[0].title}`);
    if (subtasks[0].conflictGroup) {
      lines.push(`- 冲突组：${subtasks[0].conflictGroup}`);
    }
    const writeFiles = formatLoopWriteFiles(subtasks[0].writeFiles);
    if (writeFiles) {
      lines.push(`- 预计写入：${writeFiles}`);
    }
  }

  if (acceptanceChecks.length > 0) {
    lines.push("");
    lines.push("### 复核检查");
    acceptanceChecks.forEach((check) => {
      const detail = check.detail ? `（${check.detail}）` : "";
      lines.push(`- ${check.name}：${check.passed ? "通过" : "未通过"}${detail}`);
    });
  }

  lines.push("");
  lines.push(subtasks.length === 1 ? "### 子任务指令" : "### 子任务指令批次");
  subtasks.forEach((subtask, index) => {
    if (subtasks.length > 1) {
      lines.push("");
      lines.push(`#### ${index + 1}. ${subtask.title}`);
      lines.push(`- 子任务 ID：${subtask.id}`);
      if (subtask.conflictGroup) {
        lines.push(`- 冲突组：${subtask.conflictGroup}`);
      }
      const writeFiles = formatLoopWriteFiles(subtask.writeFiles);
      if (writeFiles) {
        lines.push(`- 预计写入：${writeFiles}`);
      }
    }
    lines.push(subtask.prompt ?? subtask.title);
  });

  return `${lines.join("\n")}\n`;
}

function upsertLoopSubtask(
  task: LoopTaskRecord,
  subtask: NonNullable<LoopMainDecision["subtask"]>,
): { record: LoopSubtaskRecord; nextSubtasks: LoopSubtaskRecord[] } {
  return upsertLoopTransitionSubtask(task, subtask, Date.now());
}

function upsertLoopSubtasks(
  task: LoopTaskRecord,
  subtasks: LoopSubtaskDecision[],
): { records: LoopSubtaskRecord[]; nextSubtasks: LoopSubtaskRecord[] } {
  let nextSubtasks = [...task.subTasks];
  const records: LoopSubtaskRecord[] = [];
  subtasks.forEach((subtask) => {
    const result = upsertLoopSubtask(
      { ...task, subTasks: nextSubtasks },
      subtask,
    );
    nextSubtasks = result.nextSubtasks;
    records.push(result.record);
  });
  return { records, nextSubtasks };
}

function canSettleClassicContinuation(task: LoopTaskRecord): boolean {
  return task.schedulingMode !== "event_driven" && task.workspaceKey === activeWorkspaceKey
    && (task.status === "running" || (task.status === "stopped" && task.runtimeInterrupted === true))
    && !task.userStopSource && !task.pendingClarification && !isLoopMainAiFailureLimitReached(task);
}

function hasLegacyClassicIdentity(subtask: LoopSubtaskRecord): boolean {
  return !subtask.classicAttemptId && !subtask.classicAttemptPhase && !subtask.launchReservation;
}

function matchesLegacyClassicRun(task: LoopTaskRecord, member: LoopSubtaskRecord, identity: LoopSubtaskReportIdentity): boolean {
  const proof = identity.legacyContinuation;
  if (!proof || task.currentRound !== identity.round || !hasLegacyClassicIdentity(member)
    || member.updatedAt !== identity.expectedSubtaskUpdatedAt) return false;
  const run = getLatestLoopRoundRunRecord(task.id, identity.round, "subtask", member.id);
  const target = resolvePromptRunTarget(proof.tabId);
  if (!run || run.id !== proof.runId || run.status !== "end" || run.loopAttemptId !== undefined
    || !target || isTabRunActive(proof.tabId) || target.cli !== run.cli || !run.sessionId
    || resolveLoopTaskSessionId(target) !== run.sessionId
    || (member.lastStartedAt !== undefined && run.startedAt < member.lastStartedAt)) return false;
  const binding = member.executionSession;
  if (binding && (binding.cli !== run.cli || binding.sessionId !== run.sessionId)) return false;
  const conversation = resolveLoopSubtaskConversationContext(run.cli, proof.tabId);
  return conversation?.taskId === task.id && conversation.round === identity.round
    && conversation.subtaskId === member.id && conversation.attemptId === undefined;
}

function markLoopSubtaskRunFinished(
  taskId: string,
  subtaskId: string,
  runStatus: TaskRunStatus,
  assistantContent: string | null,
  failureDetail?: string,
  identity?: LoopSubtaskReportIdentity,
  onCommitted?: (member: LoopSubtaskRecord) => void,
): LoopSubtaskReportResult {
  if (!identity || identity.taskId !== taskId || identity.subtaskId !== subtaskId
    || !Number.isSafeInteger(identity.round) || identity.round < 1) return "unconfirmed";
  if (identity.source === "preflight" && runStatus === "end") return "unconfirmed";
  const executionFailure = runStatus === "error" ? normalizeLoopSubtaskFailure(failureDetail) : undefined;
  const summary = buildLoopSubtaskCompletionSummary(executionFailure ?? assistantContent);

  for (let retry = 0; retry < 2; retry += 1) {
    const task = readLoopTaskRecord(taskId);
    if (!task) return "missing";
    if (task.schedulingMode === "event_driven") return "unconfirmed";
    const subtaskRecord = task.subTasks.find((item) => item.id === subtaskId);
    if (!subtaskRecord) return "missing";
    if (subtaskRecord.status === "skipped") return "skipped";
    const isActiveMember = getActiveLoopSubtaskIds(task).includes(subtaskId);
    const continuation = identity.source === "continuation";
    if (continuation && !canSettleClassicContinuation(task)) return "unconfirmed";
    const legacyContinuation = continuation && identity.attemptId === undefined;
    const unboundLaunchFailure = Boolean(identity.source === "automatic" && runStatus !== "end" && identity.attemptId
      && !subtaskRecord.classicAttemptId && !subtaskRecord.classicAttemptPhase && !subtaskRecord.launchReservation
      && subtaskRecord.status === "pending" && isActiveMember
      && identity.expectedSubtaskUpdatedAt !== undefined
      && subtaskRecord.updatedAt === identity.expectedSubtaskUpdatedAt);
    if (identity.attemptId && !unboundLaunchFailure) {
      if (subtaskRecord.classicAttemptId !== identity.attemptId) return "replaced";
      if (subtaskRecord.status === "completed" && runStatus === "end") return "replayed";
      const blockedContinuation = identity.source === "continuation" && subtaskRecord.status === "blocked"
        && isActiveMember;
      const launchingAttempt = subtaskRecord.status === "pending" && subtaskRecord.classicAttemptPhase === "launching";
      if (subtaskRecord.status !== "running" && !blockedContinuation && !launchingAttempt) return "unconfirmed";
      const detachedFinishingReport = runStatus === "end" && subtaskRecord.status === "running"
        && subtaskRecord.classicAttemptPhase === "finishing" && !isActiveMember
        && hasCurrentLoopSubtaskExecutionReport(subtaskRecord.communicationFile, subtaskRecord.lastStartedAt);
      if (!isActiveMember && !detachedFinishingReport) return "replaced";
    } else if (legacyContinuation) {
      if (runStatus !== "end" || !isActiveMember
        || (subtaskRecord.status !== "running" && subtaskRecord.status !== "blocked")
        || !matchesLegacyClassicRun(task, subtaskRecord, identity)) return "replaced";
    } else if (!identity.attemptId && identity.source === "preflight"
      && !subtaskRecord.classicAttemptId && !subtaskRecord.classicAttemptPhase && !subtaskRecord.launchReservation
      && (subtaskRecord.status === "pending" || (subtaskRecord.status === "running" && subtaskRecord.lastStartedAt === undefined))
      && isActiveMember
      && identity.expectedSubtaskUpdatedAt !== undefined
      && subtaskRecord.updatedAt === identity.expectedSubtaskUpdatedAt) {
      // A dispatched member may still be pending when route/configuration startup fails.
    } else if (unboundLaunchFailure) {
      // A CLI/session admission can fail after allocating a UUID but before its
      // launching state reaches storage. Tie this failure to the dispatch snapshot.
    } else {
      return "replaced";
    }
    const interruptedResume = identity.source === "continuation" && task.status === "stopped"
      && task.runtimeInterrupted === true && !task.userStopSource;
    if ((!interruptedResume && task.status !== "running") || task.userStopSource || task.pendingClarification
      || task.mainAiFailureLimitReached === true) return "unconfirmed";

    const now = legacyContinuation
      ? Math.max(Date.now(), task.updatedAt + 1, (subtaskRecord.updatedAt ?? 0) + 1)
      : Date.now();
    const nextStatus: LoopSubtaskRecord["status"] = runStatus === "end" ? "completed" : "blocked";
    const markProgressWeightObserved = runStatus === "end" && subtaskRecord.progressWeightPercent !== undefined
      && !subtaskRecord.progressCredited;
    const subTasks = task.subTasks.map((item) => item.id !== subtaskId ? item : {
      ...item,
      status: nextStatus,
      classicAttemptPhase: undefined,
      ...(unboundLaunchFailure ? { classicAttemptId: identity.attemptId } : {}),
      ...(markProgressWeightObserved ? { progressCredited: true as const } : {}),
      progressReportedAt: nextClassicReportAt(task, now),
      executionFailure,
      summary: summary ?? (item.executionFailure ? undefined : item.summary),
      updatedAt: now,
    });
    const activeSubtaskIds = runStatus === "end"
      ? getActiveLoopSubtaskIds(task).filter((id) => id !== subtaskId)
      : getActiveLoopSubtaskIds(task);
    let updated: LoopTaskRecord | null = null;
    try {
      updated = updateLoopTaskRecord(taskId, {
        subTasks, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds, updatedAt: now,
      }, { expectedOrdinaryRun: {
        taskStoreFile: task.taskStoreFile, updatedAt: task.updatedAt,
        ...(interruptedResume ? { retainedStatus: "stopped" as const } : {}),
      } });
    } catch (error) {
      if (error instanceof OrdinaryUpdateIdentityLockBusy) return "unconfirmed";
      if (!(error instanceof OrdinaryUpdateVersionChanged)) throw error;
    }
    const savedSubtask = updated?.subTasks.find((item) => item.id === subtaskId);
    const committed = savedSubtask?.status === nextStatus && savedSubtask.classicAttemptId === identity.attemptId
      && (!legacyContinuation || (savedSubtask.updatedAt === now && hasLegacyClassicIdentity(savedSubtask)))
      && (runStatus !== "end" || !getActiveLoopSubtaskIds(updated!).includes(subtaskId));
    if (committed && updated && savedSubtask) {
      onCommitted?.(savedSubtask);
      appendLoopSubtaskCompletionAutoLog(task, subtaskRecord, runStatus, summary, assistantContent, executionFailure);
      appendLoopMainSubChatSubtaskFinished(task, subtaskRecord, runStatus,
        executionFailure ? `CLI 执行错误：${executionFailure}` : assistantContent);
      if (runStatus === "end") refreshOpenLoopGroupChatPanelForTask(taskId);
      return "committed";
    }
    const latest = readLoopTaskRecord(taskId);
    const latestSubtask = latest?.subTasks.find((item) => item.id === subtaskId);
    if (identity.attemptId && latestSubtask?.classicAttemptId !== identity.attemptId) return "replaced";
    if (identity.attemptId && latestSubtask?.status === "completed" && runStatus === "end") return "replayed";
    if (retry === 1 || !latest || latest.status !== task.status || latest.taskStoreFile !== task.taskStoreFile) return "unconfirmed";
  }
  return "unconfirmed";
}

async function finalizeLoopSubtaskRun(options: LoopSubtaskCompletionOptions, completion?: {
  onCommitted: (member: LoopSubtaskRecord) => void;
  isCurrent: () => boolean;
}): Promise<LoopSubtaskReportResult> {
  return finalizeLoopSubtaskRunWithDeps(options, {
    markSubtaskRunFinished: (taskId, subtaskId, status, content, failure, identity) =>
      markLoopSubtaskRunFinished(taskId, subtaskId, status, content, failure, identity, completion?.onCommitted),
    closeSubtaskTab: closeConversationTabAndRefreshPanel,
    prepareSubtaskTabClose: deps.prepareSubtaskTabClose,
    isCompletionCurrent: completion?.isCurrent,
    logSubtaskTabAutoClosed: (event) => { void logInfo("loop-subtask-tab-auto-closed", event); },
  });
}

function buildLoopSubtaskCompletionSummary(content: string | null): string | undefined {
  const normalized = String(content ?? "").trim().replace(/\s+/g, " ");
  if (!normalized) {
    return undefined;
  }
  return normalized.length > 1000 ? `${normalized.slice(0, 1000)}...` : normalized;
}

function appendLoopSubtaskCompletionAutoLog(
  task: LoopTaskRecord,
  subtask: LoopSubtaskRecord | undefined,
  runStatus: TaskRunStatus,
  summary?: string,
  assistantContent?: string | null,
  executionFailure?: string,
): void {
  const filePath = typeof subtask?.communicationFile === "string" && subtask.communicationFile.trim()
    ? subtask.communicationFile
    : null;
  if (!filePath || !subtask) {
    return;
  }

  let existingContent = "";
  try {
    if (fs.existsSync(filePath)) {
      existingContent = fs.readFileSync(filePath, "utf8");
    }
  } catch (error) {
    void logError("loop-subtask-communication-read-error", {
      taskId: task.id,
      subtaskId: subtask.id,
      filePath,
      error: String(error),
    });
  }

  const verification = detectLoopVerificationSignals(`${existingContent}\n${assistantContent ?? ""}`);
  const lines = [
    "",
    `## 扩展自动记录（${new Date().toISOString()}）`,
    `- 子任务 ID：${subtask.id}`,
    `- 子任务标题：${subtask.title}`,
    `- 运行状态：${runStatus === "end" ? "completed" : runStatus}`,
    `- 单测状态：${formatLoopVerificationState(verification.unitTest)}`,
    `- 编译状态：${formatLoopVerificationState(verification.build)}`,
  ];
  if (verification.unitTestEvidence) {
    lines.push(`- 单测依据：${verification.unitTestEvidence}`);
  }
  if (verification.buildEvidence) {
    lines.push(`- 编译依据：${verification.buildEvidence}`);
  }
  if (executionFailure) {
    lines.push(`- CLI 执行错误：${executionFailure}`);
  } else if (summary) {
    lines.push(`- 输出摘要：${summary}`);
  }
  if (verification.unitTest === "unknown" || verification.build === "unknown") {
    lines.push(task.schedulingMode === "event_driven"
      ? "- 备注：当前记录未明确声明全部验证结果，主任务复核时需重点确认。"
      : "- 备注：主任务依据子任务汇报判断完成；仅当用户或项目规则要求时，另派独立子任务完成相关验证。");
  }

  try {
    fs.appendFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  } catch (error) {
    void logError("loop-subtask-communication-append-error", {
      taskId: task.id,
      subtaskId: subtask.id,
      filePath,
      error: String(error),
    });
  }
}

function markLoopTaskInterrupted(
  taskId: string,
  status: "error" | "stopped",
  target: PromptRunTarget,
  options: { source: "main" | "subtask"; failureMessage?: string | null } = { source: "main" }
): void {
  const existing = readLoopTaskRecord(taskId);
  abortOrchestratorClarification(loopClarificationScope(taskId));
  if (existing?.schedulingMode === "event_driven") {
    deps.stopLoopPlusParent?.(taskId);
    const latest = readLoopTaskRecord(taskId) ?? existing;
    const transition = transitionLoopTaskInterrupt("event_driven", {
      task: latest,
      status,
      source: options.source,
      failureMessage: options.failureMessage,
      now: Date.now(),
    });
    if (transition.idempotent) {
      return;
    }
    const record = updateLoopTaskRecord(taskId, {
      ...transition.patch,
      loopPlusInterruptedAt: latest.loopPlusInterruptedAt ?? Date.now(),
    }) ?? latest;
    if (transition.appendNeedsReviewMessage) {
      appendSystemMessageForLoop(target, buildLoopTaskNeedsReviewText(record));
    }
    return;
  }
  const now = Date.now();
  const transition = transitionLoopTaskInterrupt("classic", {
    task: existing,
    status,
    source: options.source,
    failureMessage: options.failureMessage,
    now,
  });
  if (transition.idempotent) {
    return;
  }
  const patch: Partial<LoopTaskRecord> = { ...transition.patch };
  if (transition.applyMainAiFailureCount) {
    const failureState = buildNextLoopMainAiFailureState(existing ?? {}, {
      now,
      failureMessage: options.failureMessage,
    });
    Object.assign(patch, failureState, loopInterruptFailureLimitPatch(failureState, options.failureMessage));
  }
  const record = updateLoopTaskRecord(taskId, patch) ?? existing;
  if (record && transition.appendNeedsReviewMessage) {
    appendSystemMessageForLoop(target, buildLoopTaskNeedsReviewText(record));
  }
}

function isLoopTaskExecutionInterrupted(taskId: string): boolean {
  const status = readLoopTaskRecord(taskId)?.status;
  return status === "needs-review" || status === "error" || status === "stopped";
}

function markLoopTaskStopped(
  taskId: string,
  options: {
    finalSummary?: string;
    subtaskSummary?: string;
    userStopSource?: LoopTaskUserStopSource;
  } = {},
): LoopTaskRecord | null {
  const task = readLoopTaskRecord(taskId);
  if (!task || isLoopTaskCompleted(task)) {
    return task;
  }
  const transition = transitionLoopTaskStop(task.schedulingMode, {
    task,
    userStopSource: options.userStopSource,
    now: Date.now(),
    finalSummary: options.finalSummary,
    subtaskSummary: options.subtaskSummary,
  });
  if (transition.idempotent) {
    return task;
  }
  if (transition.abortClarification) {
    abortOrchestratorClarification(loopClarificationScope(taskId));
  }
  const record = updateLoopTaskRecord(taskId, {
    ...transition.patch,
    runtimeInterrupted: undefined,
    ...(options.userStopSource ? { userStopSource: options.userStopSource } : {}),
  });
  if (transition.refreshGroupChat) {
    refreshOpenLoopGroupChatPanelForTask(taskId);
  }
  return record;
}

function markLoopTaskStoppedByUser(taskId: string, source: LoopTaskUserStopSource): LoopTaskRecord | null {
  const location = source === "ai-panel" ? "AI 面板" : "Loop 群聊";
  return markLoopTaskStopped(taskId, {
    finalSummary: `用户已从 ${location} 中止任务。`,
    subtaskSummary: `用户已从 ${location} 中止该子任务。`,
    userStopSource: source,
  });
}

function markLoopTaskStoppedAfterRuntimeEnded(task: LoopTaskRecord | null, ownership?: {
  source: "group-chat" | "tab-state"; alreadyOwned: boolean;
}): LoopTaskRecord | null {
  if (!task || task.status !== "running") {
    return task;
  }
  const taskId = task.id;
  // Losing host ownership is not a user stop. In particular, do not clear the
  // active IDs or stop the persisted Loop+ scheduler before results can return.
  const loopPlus = task.schedulingMode === "event_driven";
  const phase = readLoopPlusInterruptionPhase((task.loopPlus as { phase?: unknown } | undefined)?.phase);
  const record = updateLoopTaskRecord(taskId, {
    status: "stopped",
    runtimeInterrupted: true,
    ...(loopPlus ? { finalSummary: LOOP_PLUS_RUNTIME_INTERRUPTED_SUMMARY, loopPlusInterruptedAt: task.loopPlusInterruptedAt ?? task.updatedAt } : {}),
    ...(loopPlus && phase ? { loopPlusInterruption: { phase, reason: "runtime-interrupted" as const } } : {}),
    subTasks: task.subTasks.map((subtask) => subtask.status === "running"
      ? {
        ...subtask,
        status: "blocked",
        ...(!loopPlus ? { summary: "扩展宿主失去此子任务的执行状态，尚未核实当前 attempt 是否完成。请核对子任务会话、运行记录和沟通报告后继续。" } : {}),
        updatedAt: Date.now(),
      }
      : subtask),
    updatedAt: Date.now(),
  }, loopPlus ? { expectedOrdinaryRun: { taskStoreFile: task.taskStoreFile, updatedAt: task.updatedAt } } : {});
  if (record) {
    void logInfo("loop-task-runtime-state-reconciled", {
      taskId,
      previousStatus: "running",
      nextStatus: record.status,
      reason: "runtime-owner-missing",
      ...(loopPlus ? { ...ownership, pid: process.pid, phase, previousUpdatedAt: task.updatedAt,
        interruptedAt: record.loopPlusInterruptedAt, activeSubtaskCount: task.activeSubtaskIds?.length ?? 0 } : {}),
    });
    if (loopPlus) {
      void logLoopPlusRecoveryDiagnostic("loop-plus-runtime-reconciled", {
        taskId, pid: process.pid, previousStatus: "running", nextStatus: record.status,
        reason: "runtime-owner-missing", source: ownership?.source,
        alreadyOwned: ownership?.alreadyOwned, phase, previousUpdatedAt: task.updatedAt,
        interruptedAt: record.loopPlusInterruptedAt, activeSubtaskCount: task.activeSubtaskIds?.length ?? 0,
      }).catch(() => undefined);
    }
  }
  return record;
}

function resolvePromptRunTargetFromConversationTab(tab: ConversationTabRecord): PromptRunTarget {
  return {
    tabId: tab.id,
    cli: tab.cli,
    sessionId: getConversationTabSessionIdForCli(tab, tab.cli),
  };
}

function alignConversationTabToLoopTask(tab: ConversationTabRecord, task: LoopTaskRecord): void {
  if (task.sessionId) {
    setConversationTabSessionIdForCli(tab, task.cli, task.sessionId);
  }
  if (tab.cli !== task.cli) {
    switchConversationTabCli(tab, task.cli);
  }
}

function findLoopMainContinuationTab(
  tabs: readonly ConversationTabRecord[],
  task: LoopTaskRecord,
  options: LoopMainTargetOptions,
): ConversationTabRecord | null {
  const original = findConversationTabForLoopResume(tabs, task, resolveConversationTabLoopContext);
  if (original || !options.reuseSharedMainSession || !task.sessionId || task.workspaceKey !== activeWorkspaceKey) {
    return original;
  }

  // The last main message identifies the most recent task in the conversation.
  // An explicit continuation already has its own task and persisted session.
  const matching = tabs.filter(tab => getConversationTabSessionIdForCli(tab, task.cli) === task.sessionId);
  if (matching.length !== 1) return null;
  const [tab] = matching;
  if (tab.loopSubtaskId || tab.loopReview || tab.pendingLoopMainTaskId || (tab.loopTaskId && tab.loopTaskId !== task.id)) return null;
  const context = tab.cli === task.cli
    ? resolveConversationTabLoopContext(tab)
    : resolveLoopConversationTabContextFromMessages(loadSessionMessages(task.cli, task.sessionId));
  if (context.taskRole !== "main" || !context.loopTaskId
    || deps.isSharedLoopMainSessionBusy?.(tab.id, context.loopTaskId) !== false) return null;
  return tab;
}

function prepareLoopOriginContinuationTarget(task: LoopTaskRecord, options: LoopMainTargetOptions = {}): PromptRunTarget | null {
  const chosen = findLoopMainContinuationTab(ensureConversationTabs().tabs, task, options);
  if (chosen) {
    alignConversationTabToLoopTask(chosen, task);
    persistConversationTabsToWorkspaceSettings();
    return resolvePromptRunTargetFromConversationTab(chosen);
  }
  return resolveLoopMainPromptTarget(task, { ...options, createIfMissing: true });
}

function shouldCreateMissingLoopMainTab(
  task: LoopTaskRecord,
  options: { createIfMissing?: boolean },
): boolean {
  if (options.createIfMissing === false) {
    return false;
  }
  if (options.createIfMissing === true) {
    return true;
  }
  return task.status === "running";
}

function resolveLoopMainPromptTarget(
  task: LoopTaskRecord,
  options: LoopMainTargetOptions = {},
): PromptRunTarget | null {
  const state = ensureConversationTabs();
  const chosen = findLoopMainContinuationTab(state.tabs.filter((tab) => tab.cli === task.cli), task, options);
  if (chosen) return resolvePromptRunTargetFromConversationTab(chosen);

  if (!shouldCreateMissingLoopMainTab(task, options)) {
    return null;
  }

  let sessionId = task.sessionId;
  if (!sessionId && options.createIfMissing) {
    if (task.workspaceKey !== activeWorkspaceKey) return null;
    const runs = readTaskStore().runs;
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index];
      if (run.loopTaskId !== task.id || run.taskRole !== "main") continue;
      if (run.cli !== task.cli || run.startedAt < task.createdAt) return null;
      if (run.sessionId) {
        const context = resolveLoopConversationTabContextFromMessages(loadSessionMessages(task.cli, run.sessionId));
        if (context.taskRole !== "main" || context.loopTaskId !== task.id) return null;
        sessionId = run.sessionId;
      }
      break;
    }
  }
  if (sessionId && state.tabs.some((tab) => getConversationTabSessionIdForCli(tab, task.cli) === sessionId)) return null;
  const newTab: ConversationTabRecord = {
    id: createConversationTabId(),
    ...(!sessionId ? { pendingLoopMainTaskId: task.id } : {}),
    cli: task.cli,
    sessionId: sessionId ?? null,
    sessionIdByCli: sanitizeConversationTabSessionIdMap(undefined, task.cli, sessionId ?? null),
    createdAt: Date.now(),
  };
  state.tabs.push(newTab);
  persistConversationTabsToWorkspaceSettings();
  void postPanelState();
  return resolvePromptRunTargetFromConversationTab(newTab);
}

async function maybeWakeLoopMainAfterSubtaskContinuation(
  context: LoopSubtaskConversationContext,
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
): Promise<void> {
  const latestRun = getLatestLoopRoundRunRecord(
    context.taskId,
    context.round,
    "subtask",
    context.subtaskId,
    context.attemptId,
  );
  if (!latestRun || latestRun.endedAt <= options.previousRunEndedAt || latestRun.status !== "end") {
    return;
  }

  const task = readLoopTaskRecord(context.taskId);
  if (shouldDelegateSubtaskContinuationToLoopPlus(task)) {
    await deps.handleLoopPlusSubtaskContinuation?.(context, options.tabId);
    return;
  }
  if (!task || !canSettleClassicContinuation(task) || latestRun.loopAttemptId !== context.attemptId) return;
  const member = task.subTasks.find(item => item.id === context.subtaskId);
  if (!member || (wakingLoopMainTasks.has(context.taskId) && member.status === "completed")) return;

  const legacyContinuation = context.attemptId === undefined
    ? { tabId: options.tabId, runId: latestRun.id }
    : undefined;
  if (legacyContinuation && (!hasLegacyClassicIdentity(member) || !getActiveLoopSubtaskIds(task).includes(member.id))) return;
  const settlementKey = JSON.stringify([context.taskId, context.subtaskId, context.round, context.attemptId, legacyContinuation?.runId]);
  if (settlingClassicContinuations.has(settlementKey)) return;
  settlingClassicContinuations.add(settlementKey);
  try {
    const subtaskTarget = resolvePromptRunTarget(options.tabId);
    const summary = subtaskTarget
      ? getLastLoopAssistantContent(subtaskTarget, context.taskId, context.round, "subtask")
      : null;
    let saved: { updatedAt: number | undefined } | undefined;
    const currentCompletion = (candidate: LoopTaskRecord | null): candidate is LoopTaskRecord => {
      if (!candidate || !saved || candidate.taskStoreFile !== task.taskStoreFile
        || !canSettleClassicContinuation(candidate) || getActiveLoopSubtaskIds(candidate).includes(context.subtaskId)) return false;
      const completed = candidate.subTasks.find(item => item.id === context.subtaskId);
      return completed?.status === "completed" && completed.classicAttemptId === context.attemptId
        && (!legacyContinuation || (candidate.currentRound === context.round && hasLegacyClassicIdentity(completed)
          && completed.updatedAt === saved.updatedAt));
    };
    await finalizeLoopSubtaskRun({
      taskId: context.taskId,
      round: context.round,
      subtaskId: context.subtaskId,
      attemptId: context.attemptId,
      source: "continuation",
      runStatus: "end",
      assistantContent: summary,
      tabId: subtaskTarget?.tabId ?? null,
      legacyContinuation,
      expectedSubtaskUpdatedAt: legacyContinuation ? member.updatedAt : undefined,
    }, {
      onCommitted: completed => { saved = { updatedAt: completed.updatedAt }; },
      isCurrent: () => currentCompletion(readLoopTaskRecord(context.taskId)),
    });

    let latestTask = readLoopTaskRecord(context.taskId);
    if (!currentCompletion(latestTask)) return;
    const legacyCompletion = legacyContinuation && saved?.updatedAt !== undefined
      ? { round: context.round, updatedAt: saved.updatedAt } : undefined;
    const resumeWaitingBatch = (): boolean => context.attemptId === undefined
      ? Boolean(legacyCompletion && deps.resumeWaitingClassicBatch?.(context.taskId, context.subtaskId, undefined, legacyCompletion))
      : Boolean(deps.resumeWaitingClassicBatch?.(context.taskId, context.subtaskId, context.attemptId));
    if (resumeWaitingBatch()) return;
    latestTask = readLoopTaskRecord(context.taskId);
    if (!currentCompletion(latestTask) || getActiveLoopSubtaskIds(latestTask).length !== 0) return;
    if (latestTask.status === "stopped" && latestTask.runtimeInterrupted === true) {
      // The store's retained-status condition preserves stopped during member commits.
      // Use the existing classic parent transition after rechecking the whole batch.
      try {
        latestTask = updateLoopTaskRecord(latestTask.id, { status: "running", runtimeInterrupted: undefined },
          { throwOnIdentityLock: true });
      } catch (error) {
        if (error instanceof OrdinaryUpdateIdentityLockBusy || error instanceof OrdinaryUpdateVersionChanged) return;
        throw error;
      }
    }
    if (!currentCompletion(latestTask) || !shouldWakeLoopMainAfterSubtaskCompletion(latestTask)) return;

    const mainTarget = resolveLoopMainPromptTarget(latestTask);
    if (!mainTarget || isTabRunActive(mainTarget.tabId) || wakingLoopMainTasks.has(latestTask.id)) {
      return;
    }

    wakingLoopMainTasks.add(latestTask.id);
    try {
      const resumedSubtask = latestTask.subTasks.find((item) => item.id === context.subtaskId);
      appendSystemMessageForLoop(
        mainTarget,
        buildLoopMainResumeText(latestTask.id, resolveLoopResumeRound(latestTask), resumedSubtask ? [resumedSubtask] : [])
      );

      const resumePrompt = t("run.hiddenContinuePrompt");
      await runLoopPrompt({
        displayPrompt: resumePrompt,
        modelPrompt: resumePrompt,
        contextTags: [],
        model: options.model,
        loopMainModel: options.loopMainModel,
        loopSubtaskModel: options.loopSubtaskModel,
        ...(options.loopSubtaskCli ? { loopSubtaskCli: options.loopSubtaskCli } : {}),
        ...(options.loopSubtaskConfigId ? { loopSubtaskConfigId: options.loopSubtaskConfigId } : {}),
        loopMainThinkingMode: options.loopMainThinkingMode,
        loopSubtaskThinkingMode: options.loopSubtaskThinkingMode,
      }, {
        targetTabId: mainTarget.tabId,
        resumeTaskId: latestTask.id,
        resumeRequested: true,
      });
    } finally {
      wakingLoopMainTasks.delete(latestTask.id);
    }
  } finally {
    settlingClassicContinuations.delete(settlementKey);
  }
}

function getLoopTargetSessionId(target: PromptRunTarget): string | null {
  const tab = getConversationTabById(target.tabId);
  return tab ? getConversationTabSessionIdForCli(tab, target.cli) : target.sessionId;
}

function persistLoopMessagesForTarget(target: PromptRunTarget, messages: ChatMessage[]): void {
  const sessionId = getLoopTargetSessionId(target);
  persistMessagesForTab(target.cli, sessionId, target.tabId, messages);
}

function removeLoopMainDecisionMessage(
  target: PromptRunTarget,
  taskId: string,
  round: number,
): void {
  const messages = getLoopMessagesForTarget(target);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message.role === "assistant"
      && message.taskRole === "main"
      && message.loopTaskId === taskId
      && message.loopRound === round
    ) {
      messages.splice(index, 1);
      persistLoopMessagesForTarget(target, messages);
      sendPanelMessage({ type: "removeMessage", id: message.id, tabId: target.tabId });
      return;
    }
  }
}

function replaceLoopMainDecisionResponse(
  target: PromptRunTarget,
  taskId: string,
  round: number,
  response: string,
  replacement: string,
): void {
  const messages = getLoopMessagesForTarget(target);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant" && message.taskRole === "main" && message.loopTaskId === taskId
      && message.loopRound === round && message.content === response) {
      const nextMessage = { ...message, content: replacement, merge: false };
      messages[index] = nextMessage;
      persistLoopMessagesForTarget(target, messages);
      sendPanelMessage({ type: "replaceMessage", message: nextMessage, tabId: target.tabId });
      return;
    }
  }
}

function updateLoopPlusDecisionResponse(
  target: PromptRunTarget,
  taskId: string,
  response: string,
  replacement?: string,
): void {
  const messages = getLoopMessagesForTarget(target);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant" && message.taskRole === "main" && message.kind !== "thinking" && !message.subagentId
      && message.loopTaskId === taskId && message.content === response) {
      if (replacement === undefined) messages.splice(index, 1);
      else messages[index] = { ...message, content: replacement, merge: false };
      persistLoopMessagesForTarget(target, messages);
      if (replacement === undefined) sendPanelMessage({ type: "removeMessage", id: message.id, tabId: target.tabId });
      else sendPanelMessage({ type: "replaceMessage", message: messages[index], tabId: target.tabId });
      return;
    }
  }
}

function replaceLoopMainDecisionMessageWithMarkdown(
  target: PromptRunTarget,
  taskId: string,
  round: number,
  content: string,
): boolean {
  const messages = getLoopMessagesForTarget(target);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message.role === "assistant"
      && message.taskRole === "main"
      && message.loopTaskId === taskId
      && message.loopRound === round
    ) {
      const nextMessage: ChatMessage = {
        ...message,
        content,
        merge: false,
      };
      messages[index] = nextMessage;
      persistLoopMessagesForTarget(target, messages);
      sendPanelMessage({ type: "replaceMessage", message: nextMessage, tabId: target.tabId });
      return true;
    }
  }
  return false;
}

function showLoopSubtaskDecisionMarkdown(
  target: PromptRunTarget,
  task: LoopTaskRecord,
  round: number,
  subtasks: LoopSubtaskRecord[],
  decision: LoopMainDecision,
): void {
  const content = buildLoopSubtaskDecisionMarkdown(task, round, subtasks, decision);
  if (replaceLoopMainDecisionMessageWithMarkdown(target, task.id, round, content)) {
    return;
  }

  const messages = getLoopMessagesForTarget(target);
  const message: ChatMessage = {
    id: createMessageId(),
    role: "assistant",
    content,
    createdAt: Date.now(),
    merge: false,
    taskRole: "main",
    loopTaskId: task.id,
    loopRound: round,
  };
  appendMessageToStore(messages, message);
  sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
  persistLoopMessagesForTarget(target, messages);
}

function hasCompleteLoopCompletionMessagesForTask(target: PromptRunTarget, taskId: string): boolean {
  return hasCompleteLoopCompletionMessages(getLoopMessagesForTarget(target), taskId);
}

function appendLoopAnswerConclusionMessage(
  target: PromptRunTarget,
  task: LoopTaskRecord,
  decision?: LoopMainDecision | null,
): void {
  const messages = getLoopMessagesForTarget(target);
  const content = buildLoopAnswerConclusionMarkdown(task, decision);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const existing = messages[index];
    if (!existing || !isLoopAnswerConclusionMessageForTask(existing, task.id)) {
      continue;
    }
    if (existing.content.trim() === content.trim()) {
      return;
    }
    const replacement: ChatMessage = {
      ...existing,
      content,
      merge: false,
      taskRole: "main",
      loopTaskId: task.id,
      loopAnswerConclusion: true,
    };
    messages[index] = replacement;
    sendPanelMessage({ type: "replaceMessage", message: replacement, tabId: target.tabId });
    persistLoopMessagesForTarget(target, messages);
    return;
  }
  const message: ChatMessage = {
    id: createMessageId(),
    role: "assistant",
    content,
    createdAt: Date.now(),
    merge: false,
    taskRole: "main",
    loopTaskId: task.id,
    loopAnswerConclusion: true,
  };
  appendMessageToStore(messages, message);
  sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
  persistLoopMessagesForTarget(target, messages);
}

function appendLoopFinalSummaryMessage(
  target: PromptRunTarget,
  task: LoopTaskRecord,
  decision?: LoopMainDecision | null,
): void {
  const messages = getLoopMessagesForTarget(target);
  const content = buildLoopFinalSummaryMarkdown(task, decision);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const existing = messages[index];
    if (!existing || !isLoopFinalSummaryMessageForTask(existing, task.id)) {
      continue;
    }
    if (isCompleteLoopFinalSummaryContent(existing.content)) {
      return;
    }
    const replacement: ChatMessage = {
      ...existing,
      content,
      merge: false,
      taskRole: "main",
      loopTaskId: task.id,
      loopFinalSummary: true,
    };
    messages[index] = replacement;
    sendPanelMessage({ type: "replaceMessage", message: replacement, tabId: target.tabId });
    persistLoopMessagesForTarget(target, messages);
    return;
  }
  const message: ChatMessage = {
    id: createMessageId(),
    role: "assistant",
    content,
    createdAt: Date.now(),
    merge: false,
    taskRole: "main",
    loopTaskId: task.id,
    loopFinalSummary: true,
  };
  appendMessageToStore(messages, message);
  sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
  persistLoopMessagesForTarget(target, messages);
}

function appendSystemMessageForLoop(
  target: PromptRunTarget,
  content: string,
  options: {
    taskRole?: LoopTaskRole;
    loopTaskId?: string;
    loopRound?: number;
    loopSubtaskId?: string;
    actions?: ChatMessageAction[];
    merge?: boolean;
  } = {},
): void {
  const tab = getConversationTabById(target.tabId);
  const sessionId = tab ? getConversationTabSessionIdForCli(tab, target.cli) : target.sessionId;
  const messages = sessionId
    ? loadSessionMessages(target.cli, sessionId)
    : getPendingSessionDraft(target.tabId, target.cli).messages;
  const message: ChatMessage = {
    id: createMessageId(),
    role: "system",
    content,
    createdAt: Date.now(),
    ...(options.merge === false ? { merge: false } : {}),
    ...(options.taskRole ? { taskRole: options.taskRole } : {}),
    ...(options.loopTaskId ? { loopTaskId: options.loopTaskId } : {}),
    ...(typeof options.loopRound === "number" ? { loopRound: options.loopRound } : {}),
    ...(options.loopSubtaskId ? { loopSubtaskId: options.loopSubtaskId } : {}),
    ...(options.actions?.length ? { actions: options.actions } : {}),
  };
  appendMessageToStore(messages, message);
  sendPanelMessage({ type: "appendMessage", message, tabId: target.tabId });
  if (sessionId) {
    persistMessagesForTab(target.cli, sessionId, target.tabId, messages);
    return;
  }
  // Keep loop pre-run system messages in draft only, so the first real turn can
  // start a fresh remote session instead of being blocked by a local-only session id.
  updatePendingSessionDraft(target.tabId, { messages }, target.cli);
}

function getLoopRoundRunStatus(
  taskId: string,
  round: number,
  role: LoopTaskRole,
  subtaskId?: string,
  attemptId?: string,
): TaskRunStatus | null {
  const record = getLatestLoopRoundRunRecord(taskId, round, role, subtaskId, attemptId);
  return record ? record.status : null;
}

function getLatestLoopRoundRunRecord(
  taskId: string,
  round: number | undefined,
  role: LoopTaskRole,
  subtaskId?: string,
  attemptId?: string,
): TaskRunRecord | null {
  const runs = readTaskStore().runs;
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (
      run.loopTaskId === taskId
      && (round === undefined || run.loopRound === round)
      && run.taskRole === role
      && (attemptId === undefined || run.loopAttemptId === attemptId)
      && (role !== "subtask" || run.loopSubtaskId === subtaskId)
    ) {
      return run;
    }
  }
  return null;
}

return {
  resolvePromptRunTarget: wrap(resolvePromptRunTarget),
  collectRecentLoopTaskIdsForTarget: wrap(collectRecentLoopTaskIdsForTarget),
  isLoopTaskCompatibleWithTarget: wrap(isLoopTaskCompatibleWithTarget),
  findResumableLoopTaskForTarget: wrap(findResumableLoopTaskForTarget),
  getLoopMessagesForTarget: wrap(getLoopMessagesForTarget),
  resolveLoopSubtaskConversationContext: wrap(resolveLoopSubtaskConversationContext),
  isLoopSubtaskConversationTarget: wrap(isLoopSubtaskConversationTarget),
  getLastLoopAssistantContent: wrap(getLastLoopAssistantContent),
  parseLoopMainDecision: wrap(parseLoopMainDecision),
  extractJsonObjectText: wrap(extractJsonObjectText),
  extractJsonObjectTexts: wrap(extractJsonObjectTexts),
  normalizeLoopMainDecision: wrap(normalizeLoopMainDecision),
  normalizeLoopEstimatedRemainingRounds: wrap(normalizeLoopEstimatedRemainingRounds),
  normalizeLoopSubtaskDecisions: wrap(normalizeLoopSubtaskDecisions),
  normalizeSingleLoopSubtaskDecision: wrap(normalizeSingleLoopSubtaskDecision),
  normalizeLoopRoundSummaries: wrap(normalizeLoopRoundSummaries),
  normalizeSingleLoopRoundSummary: wrap(normalizeSingleLoopRoundSummary),
  normalizeLoopAcceptance: wrap(normalizeLoopAcceptance),
  normalizeLoopAcceptanceChecks: wrap(normalizeLoopAcceptanceChecks),
  buildLoopSubtaskId: wrap(buildLoopSubtaskId),
  applyLoopMainDecision: wrap(applyLoopMainDecision),
  getLoopDecisionSubtasks: wrap(getLoopDecisionSubtasks),
  appendLoopMainDecisionSummary: wrap(appendLoopMainDecisionSummary),
  buildLoopSubtaskDecisionMarkdown: wrap(buildLoopSubtaskDecisionMarkdown),
  upsertLoopSubtask: wrap(upsertLoopSubtask),
  upsertLoopSubtasks: wrap(upsertLoopSubtasks),
  getActiveLoopSubtaskIds: wrap(getActiveLoopSubtaskIds),
  markLoopSubtaskRunFinished: wrap(markLoopSubtaskRunFinished),
  finalizeLoopSubtaskRun: wrap(finalizeLoopSubtaskRun),
  buildLoopSubtaskCompletionSummary: wrap(buildLoopSubtaskCompletionSummary),
  appendLoopSubtaskCompletionAutoLog: wrap(appendLoopSubtaskCompletionAutoLog),
  markLoopTaskInterrupted: wrap(markLoopTaskInterrupted),
  isLoopTaskExecutionInterrupted: wrap(isLoopTaskExecutionInterrupted),
  markLoopTaskStopped: wrap(markLoopTaskStopped),
  markLoopTaskStoppedByUser: wrap(markLoopTaskStoppedByUser),
  markLoopTaskStoppedAfterRuntimeEnded: wrap(markLoopTaskStoppedAfterRuntimeEnded),
  resolvePromptRunTargetFromConversationTab: wrap(resolvePromptRunTargetFromConversationTab),
  prepareLoopOriginContinuationTarget: wrap(prepareLoopOriginContinuationTarget),
  resolveLoopMainPromptTarget: wrap(resolveLoopMainPromptTarget),
  maybeWakeLoopMainAfterSubtaskContinuation: wrap(maybeWakeLoopMainAfterSubtaskContinuation),
  getLoopTargetSessionId: wrap(getLoopTargetSessionId),
  persistLoopMessagesForTarget: wrap(persistLoopMessagesForTarget),
  removeLoopMainDecisionMessage: wrap(removeLoopMainDecisionMessage),
  replaceLoopMainDecisionResponse: wrap(replaceLoopMainDecisionResponse),
  updateLoopPlusDecisionResponse: wrap(updateLoopPlusDecisionResponse),
  removeLoopPlusClarificationResponse: wrap(updateLoopPlusDecisionResponse),
  replaceLoopMainDecisionMessageWithMarkdown: wrap(replaceLoopMainDecisionMessageWithMarkdown),
  showLoopSubtaskDecisionMarkdown: wrap(showLoopSubtaskDecisionMarkdown),
  hasCompleteLoopCompletionMessagesForTask: wrap(hasCompleteLoopCompletionMessagesForTask),
  appendLoopAnswerConclusionMessage: wrap(appendLoopAnswerConclusionMessage),
  appendLoopFinalSummaryMessage: wrap(appendLoopFinalSummaryMessage),
  appendSystemMessageForLoop: wrap(appendSystemMessageForLoop),
  getLoopRoundRunStatus: wrap(getLoopRoundRunStatus),
  getLatestLoopRoundRunRecord: wrap(getLatestLoopRoundRunRecord),
};
}
