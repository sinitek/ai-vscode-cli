import { normalizeLoopTaskDispatchLimit, resolveEffectiveLoopTaskDispatchLimit } from "../loopPlusDecision";
import * as fs from "fs";
import type { CodexRuntimeConfigEvidence } from "../config/codexRuntimeConfigIdentity";
import { AsyncLocalStorage } from "node:async_hooks";
import { LoopOwnerRecoveryError, loopOwnerFailureReasons } from "./loopOwnerRecovery";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as path from "path";
import type { ChatImageMessage } from "../webview/chatImageHost";
import type { ChatLinkMessage } from "../webview/chatLinkHost";
import * as vscode from "vscode";
import type { CliName, ThinkingMode } from "../cli/types";
import {
  continueModelPairFromLoopRouting,
  promptModelsFromContinuePair,
  resolveCurrentLoopModelPair,
} from "../continueModelChoice";
import { applyLoopModelRoutingToPrompt, buildLoopModelSwitchState, resolveLoopModelSwitch, type LoopModelSwitchDeps } from "../loopModelSwitch";
import {
  formatOrchestratorClarificationAnswer,
  loopClarificationScope,
  normalizeClarificationSubmission,
  rejectOrchestratorClarification,
  submitOrchestratorClarification,
} from "../orchestratorClarification";
import {
  buildLoopMainSubChatTranscriptFile, isLoopTaskRunOrphaned, resolveLoopTaskRunControlState,
  type LoopGroupChatPeerCommunication,
} from "../loopGroupChat";
import { isLoopMainAiFailureLimitReached, isLoopMainStartupConfigLockTimeout } from "../loopMainFailure";
import { createLoopPlusScheduler } from "../loopPlusScheduler";
import { projectLiveLoopSubtasks, type LiveLoopSubtaskRun } from "../loopSubtaskActivity";
import type { LoopMainActivity } from "../loopConversationPresentation";
import type { PromptRunInput } from "../promptRunTypes";
import {
  beginLoopAskTurn,
  createEmptyLoopAskThread,
  settleLoopAskTurn,
  setLoopAskDialogOpen,
  type LoopAskThread,
} from "../loopAskThread";
import type { LoopMainModelAnswerResult, LoopMainModelQuestionProgress } from "../loopMainQuestion";
import type { LoopPlusAcceptancePlan, LoopPlusAcceptancePlanSnapshot } from "../loopPlusAcceptancePlan";
import type { LoopPlusAcceptancePlanMutationResult } from "./loopPlusAcceptancePlanHost";
import type { ClassicLoopRecoveryBatch, ResumeClassicLoopMain } from "./loopModelSwitchResume";
import { isSameLoopOrphanNoticeTask } from "./loopOrphanNoticeReceiver";
import type { LoopMainTargetOptions } from "./promptRunRuntime";
import type { ChatMessageAction } from "../webview/types";
import {
  classicGroupChatReconnectTabTitle,
  LoopGroupChatPanel,
  RECONNECT_CLASSIC_GROUP_CHAT_COMMAND,
  type LoopGroupChatPanelMessage,
  type LoopGroupChatPanelState,
} from "../webview/loopGroupChatPanel";
import {
  buildLoopGroupChatMessageAction,
} from "../panelStateBuilder";
import { buildLoopGroupChatPanelStateWithDeps, type LoopGroupChatHistoryInput } from "../loopGroupChatPanelState";
import {
  collectLoopCommunicationPreviewRoots,
  readLoopCommunicationFilePreview,
} from "../loopCommunicationFilePreview";
import { isLoopPlusWakeEnabled, isRecentLoopPlusInterruption, readLoopPlusInterruptionSource } from "../loopPlusInterruptionSource";
import { waitForLoopInvocation } from "../loopWaitWatchdog";
import { LOOP_GROUP_CHAT_VIEW_TYPE, readLoopGroupChatBinding, type LoopGroupChatBinding } from "../loopGroupChatBinding";
import { resolveLoopSchedulingMode, type LoopTaskOriginProfile, type LoopTaskRecord, type LoopTaskUserStopSource } from "../loopTaskStore";
import { isCloneReviewInProgress, type CloneReviewPhase } from "../loopplusclonereview";
import type { LoopPlusSupplementSubmission } from "./loopPlusOrchestration";
import { hasRetiredDepartmentIdentity, RETIRED_DEPARTMENT_TASK_MESSAGE } from "../retiredDepartmentIdentity";
import { normalizeLoopSubtaskId } from "../loopConversationPresentation";
import { loopPlusReviewBatchRef, loopPlusReviewTaskRef } from "./loopplusclonereviewdiagnostics";


type LoopGroupChatCommandMessage = Exclude<LoopGroupChatPanelMessage,
  | ChatImageMessage | ChatLinkMessage
  | { type: "loopGroupChatChat:domReady" | "loopGroupChatChat:loadingReady" | "loopGroupChatChat:copyText" | "loopGroupChatChat:copyTooLarge" | "loopGroupChatChat:olderMessages" | "loopGroupChatChat:resumeInterruptedSubtaskSettled" | "loopGroupChatChat:dispatchLimitSettled" | "loopGroupChatChat:parallelReviewEnabledSettled" | "loopGroupChatChat:uploadFiles" | "loopGroupChatChat:uploadResult" | "loopGroupChatChat:exportLogsSettled" }
>;

type LoopGroupChatCommand<Type extends LoopGroupChatCommandMessage["type"] = LoopGroupChatCommandMessage["type"]> = (
  taskId: string,
  message: Extract<LoopGroupChatCommandMessage, { type: Type }>,
  sourcePanel?: LoopGroupChatPanel,
) => void | Promise<void>;

type LoopGroupChatCommands = {
  [Type in LoopGroupChatCommandMessage["type"]]: LoopGroupChatCommand<Type>;
};

type LoopPromptRunInput = Pick<PromptRunInput, "displayPrompt" | "modelPrompt" | "contextTags">
  & Partial<PromptRunInput>
  & { loopContinuePrompt: string };

export type LoopOriginRestoreOptions = {
  configLockRecovery?: true;
  originalTabId?: string;
  reuseSharedMainSession?: boolean;
  newTaskTabId?: string;
};

type LoopPromptRunOptions = {
  targetTabId: string | null;
  resumeTaskId?: string;
  resumeRequested?: boolean;
  resumeFromClassicChildren?: boolean;
  recoveredClassicBatch?: ClassicLoopRecoveryBatch;
  classicResumeSource?: LoopTaskRecord;
  resumeUserMessage?: string;
  wakeMainOnResume?: boolean;
  preserveLoopOrigin?: boolean;
  configLockRecovery?: ConfigLockResumeRequest;
  schedulingMode?: "classic" | "event_driven";
  newTaskExecutionSnapshot?: Pick<LoopTaskRecord, "modelRouting" | "originProfile" | "loopSubtaskMode">;
  onTaskStarted?: () => void;
};

export type ConfigLockResumeRequest = {
  readTask: () => LoopTaskRecord | null;
  isTargetCurrent: () => boolean;
  codexConfigEvidence: CodexRuntimeConfigEvidence;
  unavailableMessage: string;
};

type LoopOriginRestoreResult = {
  ok: boolean;
  target?: LoopPromptTarget;
  isOriginalTargetCurrent?: () => boolean;
  codexConfigEvidence?: CodexRuntimeConfigEvidence;
  message?: string;
};

type LoopPromptTarget = {
  tabId: string | null;
  cli: CliName;
};

type PeerScope = Pick<LoopGroupChatPeerCommunication, "workspaceKey" | "taskId">;

type LoopGroupChatPanelDeps = LoopModelSwitchDeps & {
  prepareModelSwitchOptions?: (task: LoopTaskRecord) => Promise<void>;
  getExtensionUri: () => vscode.Uri;
  getMessageLimit?: () => number;
  getGlobalDispatchLimit?: () => number;
  notifyDispatchLimitChanged?: (taskId: string) => void;
  panelsByTaskId: Map<string, LoopGroupChatPanel>;
  normalizeTaskId: (value: unknown) => string | null;
  normalizeSupplementalRequirement: (value: unknown) => string | null;
  appendSupplementalRequirement: (existing: readonly string[] | undefined, nextItem: string) => string[];
  appendSupplementalRequirementToCommunication: (task: LoopTaskRecord, requirement: string) => void;
  recordPromptHistory: (prompt: string, cli: CliName) => void;
  // A bound read confirms either the exact source or a committed move from it.
  readTaskRecord: (taskId: string, binding?: LoopGroupChatBinding) => LoopTaskRecord | null;
  readDisplaySnapshot?: (taskId: string, binding?: LoopGroupChatBinding) => LoopTaskRecord | null;
  readPeerCommunication?: (scope: PeerScope) => LoopGroupChatPeerCommunication;
  reconcileInterruptedTask?: (task: LoopTaskRecord) => LoopTaskRecord | null;
  recoverLoopOwner?: (task: LoopTaskRecord, isCurrent: () => boolean) => Promise<void>;
  hasForeignLoopPlusClaim?: (taskId: string) => boolean;
  readConfigLockResumeTask?: (taskId: string, taskStoreFile: string) => LoopTaskRecord | null;
  updateTaskRecord: (taskId: string, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  listTaskStoreFiles: () => string[];
  readTaskStoreTasks: (filePath: string) => LoopTaskRecord[];
  collectRunningTaskIds: () => Set<string>;
  readTextFileIfNonEmpty: (filePath: string) => string | null;
  readGroupChatHistory?: (filePath: string) => Promise<string | undefined>;
  fileExists: (filePath: string) => boolean;
  writeTextFileEnsuringDir: (filePath: string, content: string) => boolean;
  getActiveSubtaskIds: (task: LoopTaskRecord) => string[];
  getRunningSubtaskTabs?: import("../loopSubtaskActivity").ReadRunningSubtaskTabs;
  getClassicLaunchDependencies?: (taskId: string) => ReadonlyMap<string, string[]> | undefined;
  getActiveMainActivity?: (task: LoopTaskRecord, tabId: string) => LoopMainActivity | undefined;
  getLiveSubtaskRuns?: (taskId: string) => readonly LiveLoopSubtaskRun[];
  getWaitingSplitEventIds?: (taskId: string) => readonly string[];
  getActiveSplitEventId?: (taskId: string) => string | undefined;
  getActiveReviewEventIds?: (taskId: string) => readonly string[];
  getParallelReviewProgress?: (taskId: string) => import("../loopplusclonereview").CloneReviewProgress | undefined;
  getParallelReviewPhase?: (taskId: string) => CloneReviewPhase | undefined;
  supportsParallelReview?: (cli: CliName) => boolean;
  parallelReviewEnabled?: () => boolean;
  setParallelReviewEnabled?: (enabled: boolean) => boolean;
  buildCompletedConclusionAndSummaryMarkdown: (task: LoopTaskRecord) => string;
  resolveMainPromptTarget: (
    task: LoopTaskRecord,
    options?: LoopMainTargetOptions,
  ) => LoopPromptTarget | null;
  createNewMainPromptTarget?: (cli: CliName) => LoopPromptTarget | null;
  revealPanelView: () => Promise<void>;
  resolveSubtaskConversationTabId?: (task: LoopTaskRecord, subtaskId: string) => string | null;
  switchVisibleConversationTabForLoop: (tabId: string | null) => Promise<void>;
  isTabRunActive: (tabId: string | null) => boolean;
  getMainCompaction?: (tabId: string | null) => { ready: Promise<boolean>; isTargetCurrent: () => boolean } | undefined;
  hasMainCompactionForTask?: (taskId: string) => boolean;
  getActiveConfigIdForCli: (cli: CliName) => string | null;
  getSelectedCliModel: (cli: CliName, configId?: string | null) => string | null;
  getSelectedLoopCliModel?: (cli: CliName, role: "main" | "subtask", configId?: string | null) => string | null;
  getSelectedLoopSubtaskCli?: (configId: string | null) => CliName | null;
  getSelectedLoopFrontendCli?: (configId: string | null) => CliName | null;
  getSelectedLoopFullstackCli?: (configId: string | null) => CliName | null;
  getSelectedLoopSubtaskMode?: (configId: string | null) => "fullstack" | "split" | null;
  getLoopRoleExplicitModel?: (configId: string | null, role: "frontend" | "fullstack") => { configured: boolean; model: string };
  captureCurrentLoopOriginProfile?: (input: {
    cli: CliName;
    configId: string | null;
    mainModel: string | null;
    subtaskModel: string | null;
    subtaskCli?: CliName | null;
    subtaskConfigId?: string | null;
    subtaskThinkingMode?: ThinkingMode;
    frontendModel?: string | null;
    frontendCli?: CliName | null;
    frontendConfigId?: string | null;
    fullstackModel?: string | null;
    fullstackCli?: CliName | null;
    fullstackConfigId?: string | null;
    subtaskFrontendThinkingMode?: ThinkingMode;
    subtaskFullstackThinkingMode?: ThinkingMode;
  }) => LoopTaskOriginProfile | null;
  restoreOriginalLoopRuntime?: (task: LoopTaskRecord, options?: LoopOriginRestoreOptions) => Promise<LoopOriginRestoreResult>;
  isConfigLockResumeSessionAvailable?: (task: LoopTaskRecord, restoredTabId?: string) => boolean;
  runLoopPrompt: (input: LoopPromptRunInput, options: LoopPromptRunOptions) => Promise<void>;
  confirmNewTaskContinue?: (message: string) => Promise<boolean>;
  exportTaskLogs?: (task: LoopTaskRecord, readCurrentTask: () => LoopTaskRecord | null) => Promise<void>;
  stopRunsForTask: (taskId: string, compactionOnly?: boolean) => void;
  markTaskStoppedByUser: (taskId: string, source: LoopTaskUserStopSource) => LoopTaskRecord | null;
  postPanelState: () => Promise<void>;
  getActiveConversationTaskId: () => string | null;
  showInformationMessage: (message: string) => void;
  showWarningMessage: (message: string) => void;
  logEvent?: (event: string, payload: Record<string, unknown>) => void;
  pickTask: (tasks: LoopTaskRecord[]) => Promise<LoopTaskRecord | null>;
  groupChatRecovery?: {
    workspaceKey: () => string;
    confirm: (message: string, action: string) => Promise<boolean>;
    readIssue?: (taskId: string) => string;
    retryLock?: () => void;
  };
  notifyLoopPlusUserMessage?: (taskId: string, text: string) => void;
  submitLoopPlusSupplement?: (taskId: string, text: string) => LoopPlusSupplementSubmission;
  appendSupplementToActiveMain?: (taskId: string, text: string) => Promise<boolean>;
  cancelClassicSubtask?: (taskId: string, subtaskId: string) => Promise<boolean>;
  resolveResumableSubtaskSession?: (task: LoopTaskRecord, subtaskId: string, round: number, attemptId?: string) => string | null;
  resumeInterruptedSubtask?: (task: LoopTaskRecord, input: { subtaskId: string; round: number; attemptId?: string; sessionToken: string }) => boolean | Promise<boolean>;
  wakeClassicLoop?: (taskId: string) => void;
  resumeLoopSubtasks?: (taskId: string, resumeMain: ResumeClassicLoopMain) => boolean | void | ClassicLoopRecoveryBatch | Promise<boolean | ClassicLoopRecoveryBatch>;
  readLoopPlusAcceptancePlans?: () => LoopPlusAcceptancePlan[];
  readLoopPlusAcceptancePlanSelection?: () => string;
  saveLoopPlusAcceptancePlan?: (input: {
    planId?: string | null;
    name: unknown;
    checks: unknown;
    otherText?: unknown;
    select?: boolean;
  }) => LoopPlusAcceptancePlanMutationResult;
  selectLoopPlusAcceptancePlan?: (planId: unknown) => { ok: true; selection: string } | { ok: false; error: string };
  deleteLoopPlusAcceptancePlan?: (planId: unknown) => LoopPlusAcceptancePlanMutationResult;
  applyLoopPlusAcceptancePlan?: (
    taskId: string,
    plan: unknown,
  ) => { ok: true; plan?: LoopPlusAcceptancePlanSnapshot } | { ok: false; error: string };
  askMainModel?: (
    task: LoopTaskRecord,
    question: string,
    hooks?: {
      onProgress?: (progress: LoopMainModelQuestionProgress) => void;
      onStarted?: () => void;
      isAborted?: () => boolean;
      signal?: AbortSignal;
    },
  ) => Promise<LoopMainModelAnswerResult>;
  readAskThread?: (task: LoopTaskRecord) => LoopAskThread;
  writeAskThread?: (task: LoopTaskRecord, thread: LoopAskThread) => void;
  t: typeof import("../i18n").t;
};

function readBoundPeerCommunication(
  read: LoopGroupChatPanelDeps["readPeerCommunication"], scope: PeerScope,
): LoopGroupChatPeerCommunication | undefined {
  try {
    const peers = read?.(scope);
    if (peers?.workspaceKey === scope.workspaceKey && peers.taskId === scope.taskId) return peers;
    return undefined;
  } catch {
    return { ...scope, status: "unavailable", progress: [], messages: [] };
  }
}

export function buildLoopGroupChatPanelState(
  task: LoopTaskRecord,
  deps: LoopGroupChatPanelDeps,
  source: "record" | "snapshot" = "snapshot",
  history?: LoopGroupChatHistoryInput,
): LoopGroupChatPanelState {
  const runningTaskIds = deps.collectRunningTaskIds();
  const observedTask = projectUnownedLoopPlusTask(task, deps, runningTaskIds);
  const liveSubtaskRuns = deps.getLiveSubtaskRuns?.(task.id);
  const displayTask = projectLiveLoopSubtasks(observedTask, liveSubtaskRuns);
  const isLoopPlus = resolveLoopSchedulingMode(task.schedulingMode) === "event_driven";
  const target = deps.resolveMainPromptTarget(task, { createIfMissing: false });
  const mainModelBusy = Boolean(target && deps.isTabRunActive(target.tabId));
  const mainCli = target?.cli ?? task.modelRouting?.main.cli ?? task.cli;
  const retiredIdentity = hasRetiredDepartmentIdentity(task);
  const supportsParallelReview = !retiredIdentity && deps.supportsParallelReview?.(mainCli);
  const parallelReviewEnabled = deps.parallelReviewEnabled?.() !== false;
  const state = buildLoopGroupChatPanelStateWithDeps(isLoopPlus ? displayTask : observedTask, {
    collectRunningLoopTaskIds: () => runningTaskIds,
    readTextFileIfNonEmpty: deps.readTextFileIfNonEmpty,
    fileExists: deps.fileExists,
    writeTextFileEnsuringDir: deps.writeTextFileEnsuringDir,
    getActiveLoopSubtaskIds: deps.getActiveSubtaskIds,
    runningSubtaskTabs: task.status === "running" && (!isLoopPlus || !deps.hasForeignLoopPlusClaim?.(task.id))
      ? deps.getRunningSubtaskTabs?.(task.id) : undefined,
    classicLiveSubtaskRuns: isLoopPlus ? undefined : liveSubtaskRuns,
    classicLaunchDependencies: deps.getClassicLaunchDependencies?.(task.id),
    waitingSplitEventIds: deps.getWaitingSplitEventIds?.(task.id),
    activeSplitEventId: deps.getActiveSplitEventId?.(task.id),
    getActiveReviewEventIds: deps.getActiveReviewEventIds ?? (() => []),
    parallelReviewProgress: deps.getParallelReviewProgress?.(task.id),
    parallelReviewPhase: deps.getParallelReviewPhase?.(task.id),
    parallelReviewEnabled,
    parallelReviewSupported: supportsParallelReview === true,
    mainModelRunning: mainModelBusy,
    mainActivity: target?.tabId && displayTask.status === "running" ? deps.getActiveMainActivity?.(displayTask, target.tabId) : undefined,
    readOnlyTranscript: source === "snapshot" || hasRetiredDepartmentIdentity(task),
    peerCommunication: retiredIdentity ? undefined : readBoundPeerCommunication(deps.readPeerCommunication, {
      workspaceKey: task.workspaceKey, taskId: task.id,
    }),
    taskStatusLabel: taskStatusLabel(displayTask.status),
    buildLoopCompletedConclusionAndSummaryMarkdown: deps.buildCompletedConclusionAndSummaryMarkdown,
    t: deps.t,
  }, history);
  state.rounds = state.rounds.map(round => ({
    ...round,
    participants: round.participants.map(participant => {
      if (participant.role !== "subtask" || participant.status !== "waiting_continuation") return participant;
      const subtaskId = participant.subtaskId ?? participant.id;
      const matchingAttempts = state.loopPlus?.ok
        ? state.loopPlus.running.filter(item => item.subtaskId === subtaskId && item.interrupted === true)
        : [];
      if (state.loopPlus?.ok && matchingAttempts.length !== 1) return participant;
      const attemptId = matchingAttempts[0]?.attemptId;
      const sessionToken = deps.resolveResumableSubtaskSession?.(task, subtaskId, round.loopRound, attemptId);
      return sessionToken
        ? { ...participant, resumeTarget: { round: round.loopRound, ...(attemptId ? { attemptId } : {}), sessionToken } }
        : participant;
    }),
  }));
  const acceptancePlanState = isLoopPlus
    ? {
      acceptancePlans: deps.readLoopPlusAcceptancePlans?.() ?? [],
      acceptancePlanSelection: deps.readLoopPlusAcceptancePlanSelection?.() ?? "system_default",
      acceptancePlan: task.loopPlusAcceptancePlan ?? null,
    }
    : {};
  const canContinue = canContinueLoopTaskWithDeps(displayTask, deps, displayTask !== observedTask, { runningTaskIds, target });
  const canStop = state.task.canStop
    || (task.status === "running" && isLoopPlus
      && (mainModelBusy || hasLoopPlusRunningSubtasks(displayTask, "active")));
  return {
    ...state,
    task: {
      ...state.task,
      canContinue,
      canStop: canStop && !canContinue,
      canStopMainCompaction: deps.hasMainCompactionForTask?.(task.id) === true,
    },
    ...acceptancePlanState,
    messageLimit: deps.getMessageLimit?.(),
    ...(!retiredIdentity ? { dispatchLimit: {
      effective: resolveEffectiveLoopTaskDispatchLimit(task.dispatchLimit, deps.getGlobalDispatchLimit?.()),
      overridden: normalizeLoopTaskDispatchLimit(task.dispatchLimit) !== undefined,
    } } : {}),
    mainModelBusy,
    modelSwitch: history === "deferred" ? undefined : buildLoopModelSwitchState(task, deps),
  };
}

function taskStatusLabel(status: string): string {
  switch (status) {
    case "running": return "运行中";
    case "completed": return "已完成";
    case "needs-review": return "待复核";
    case "error": return "执行失败";
    case "stopped": return "已中止";
    default: return status;
  }
}

function extractLoopGroupChatPanelTaskId(
  arg: unknown,
  deps: LoopGroupChatPanelDeps,
): string | null {
  if (typeof arg === "string") {
    return deps.normalizeTaskId(arg);
  }
  if (arg && typeof arg === "object" && !Array.isArray(arg)) {
    return deps.normalizeTaskId((arg as { taskId?: unknown }).taskId);
  }
  return null;
}

function normalizeLoopContinuePrompt(value: unknown, deps: LoopGroupChatPanelDeps): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || deps.t("run.hiddenContinuePrompt");
}

function listLoopGroupChatTasks(deps: LoopGroupChatPanelDeps, workspaceKey?: string): LoopTaskRecord[] {
  const tasksById = new Map<string, LoopTaskRecord>();
  deps.listTaskStoreFiles().forEach((filePath) => {
    deps.readTaskStoreTasks(filePath).forEach((task) => {
      if (workspaceKey !== undefined && task.workspaceKey !== workspaceKey) return;
      const existing = tasksById.get(task.id);
      if (!existing || task.updatedAt > existing.updatedAt) {
        tasksById.set(task.id, task.taskStoreFile === filePath ? task : { ...task, taskStoreFile: filePath });
      }
    });
  });
  return Array.from(tasksById.values());
}

function listRecentLoopGroupChatTasks(limit: number, deps: LoopGroupChatPanelDeps): LoopTaskRecord[] {
  return listLoopGroupChatTasks(deps)
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, Math.max(1, limit));
}

function canStopLoopTaskWithRunningTaskIds(
  task: LoopTaskRecord,
  runningTaskIds: ReadonlySet<string>,
): boolean {
  return resolveLoopTaskRunControlState(task, runningTaskIds).canStop;
}

function projectUnownedLoopPlusTask(task: LoopTaskRecord, deps: LoopGroupChatPanelDeps, runningTaskIds: ReadonlySet<string>): LoopTaskRecord {
  if (task.schedulingMode !== "event_driven" || !task.loopPlus
    || !isLoopTaskRunOrphaned(task, runningTaskIds) || deps.getLiveSubtaskRuns?.(task.id).length !== 0) return task;
  try {
    const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
    if (snapshot.parentStopped || snapshot.completed || !snapshot.running.length || deps.hasForeignLoopPlusClaim?.(task.id)) return task;
  } catch {
    return task;
  }
  return { ...task, status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: task.loopPlusInterruptedAt ?? task.updatedAt,
    subTasks: task.subTasks.map(member => member.status === "running" ? { ...member, status: "blocked" } : member) };
}

function hasLocalLoopActivity(task: LoopTaskRecord, deps: LoopGroupChatPanelDeps, local: ReadonlySet<string>): boolean {
  if (local.has(task.id) || deps.getLiveSubtaskRuns?.(task.id).some(run => !run.stopped)
    || (task.schedulingMode === "event_driven" && isCloneReviewInProgress(deps.getParallelReviewPhase?.(task.id)))) return true;
  const target = deps.resolveMainPromptTarget(task, { createIfMissing: false });
  return !!target?.tabId && (deps.isTabRunActive(target.tabId) || !!deps.getActiveMainActivity?.(task, target.tabId));
}

function canCheckLoopOwner(task: LoopTaskRecord, deps: LoopGroupChatPanelDeps, local: ReadonlySet<string>, fromPanel = false): boolean {
  if (!deps.recoverLoopOwner || !deps.hasForeignLoopPlusClaim?.(task.id) || task.status === "completed"
    || hasRetiredDepartmentIdentity(task) || hasLocalLoopActivity(task, deps, local)) return false;
  if (task.schedulingMode !== "event_driven") return !isLoopMainAiFailureLimitReached(task);
  // Never offer to end a detached host for a task the scheduler cannot resume.
  if (isLoopMainStartupConfigLockTimeout(task)) return fromPanel && canResumeLoopPlusConfigLockPause(task, deps);
  if (!task.loopPlus || task.loopSubtaskModeInvalid || task.pendingClarification
    || (task.status === "needs-review" && task.loopPlusBlockerKind !== "admin_required" && isLoopMainAiFailureLimitReached(task))) return false;
  try {
    return !createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot().completed;
  } catch {
    return false;
  }
}

function canContinueLoopTaskWithDeps(task: LoopTaskRecord, deps: LoopGroupChatPanelDeps,
  resumingSubtask = projectLiveLoopSubtasks(task, deps.getLiveSubtaskRuns?.(task.id)) !== task,
  observed?: { runningTaskIds: Set<string>; target: LoopPromptTarget | null },
): boolean {
  if (resumingSubtask) return false;
  if (task.schedulingMode === "event_driven" && isLoopMainStartupConfigLockTimeout(task)) {
    return canResumeLoopPlusConfigLockPause(task, deps);
  }
  if (task.schedulingMode === "event_driven" && task.loopPlusBlockerKind !== "admin_required"
    && task.status === "needs-review" && isLoopMainAiFailureLimitReached(task)) {
    return false;
  }
  if (task.schedulingMode !== "event_driven" && isLoopMainAiFailureLimitReached(task)) return false;
  const runningTaskIds = observed?.runningTaskIds ?? deps.collectRunningTaskIds();
  if (!observed) task = projectUnownedLoopPlusTask(task, deps, runningTaskIds);
  // An explicit check never authorizes dispatch. The host must still obtain
  // the claim and reconcile the original task before restoring a controller.
  if (isLoopTaskRunOrphaned(task, runningTaskIds) && canCheckLoopOwner(task, deps, runningTaskIds)) return true;
  if (resolveLoopSchedulingMode(task.schedulingMode) === "event_driven"
    && task.status === "running" && (hasLoopPlusRunningSubtasks(task, "active") || isCloneReviewInProgress(deps.getParallelReviewPhase?.(task.id)))) return false;
  if (resolveLoopTaskRunControlState(task, runningTaskIds).canContinue) {
    return true;
  }
  if (resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven"
    || task.status === "completed") {
    return false;
  }
  const target = observed ? observed.target : deps.resolveMainPromptTarget(task, { createIfMissing: false });
  return !(target && deps.isTabRunActive(target.tabId)) || Boolean(target && deps.getMainCompaction?.(target.tabId));
}

function hasLoopPlusRunningSubtasks(task: LoopTaskRecord, kind: "active" | "interrupted"): boolean {
  if (!task.loopPlus) return false;
  try {
    const running = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot().running;
    return running.some((attempt) => {
      const interrupted = task.subTasks.find((subtask) => subtask.id === attempt.subtaskId)?.status === "blocked";
      return kind === "interrupted" ? interrupted : !interrupted;
    });
  } catch {
    return kind === "active";
  }
}

function canResumeLoopPlusConfigLockPause(task: LoopTaskRecord, deps: LoopGroupChatPanelDeps, restoredTabId?: string): boolean {
  const configId = task.originProfile?.configId;
  const mainRoute = task.modelRouting?.main;
  if (task.cli !== "codex" || task.schedulingMode !== "event_driven" || task.status !== "needs-review"
    || task.department || task.departmentInvalid || task.pendingClarification
    || task.loopSubtaskModeInvalid || !task.sessionId || !configId || !mainRoute
    || (mainRoute.cli && mainRoute.cli !== task.cli) || (mainRoute.configId && mainRoute.configId !== configId)
    || !isLoopMainStartupConfigLockTimeout(task)
    || !deps.restoreOriginalLoopRuntime || deps.collectRunningTaskIds().has(task.id)
    || !deps.isConfigLockResumeSessionAvailable?.(task, restoredTabId) || !task.loopPlus) return false;
  try {
    const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
    return !snapshot.completed && !snapshot.parentStopped && snapshot.running.length === 0;
  } catch {
    return false;
  }
}

function configLockResumeIdentity(task: LoopTaskRecord) {
  return {
    id: task.id, workspaceKey: task.workspaceKey, taskStoreFile: task.taskStoreFile, createdAt: task.createdAt,
    cli: task.cli, sessionId: task.sessionId, originProfile: task.originProfile,
    modelRouting: task.modelRouting, loopSubtaskMode: task.loopSubtaskMode, mainAiFailureCount: task.mainAiFailureCount,
    loopPlus: task.loopPlus,
    mainAiLastFailureAt: task.mainAiLastFailureAt, mainAiLastFailureCode: task.mainAiLastFailureCode,
    mainAiLastFailureMessage: task.mainAiLastFailureMessage,
  };
}

export function createLoopGroupChatPanelCoordinator(originalDeps: LoopGroupChatPanelDeps) {
  type PanelRequest = { taskId: string; panel: LoopGroupChatPanel };
  const requestScope = new AsyncLocalStorage<PanelRequest>();
  const scopeValid = (scope = requestScope.getStore()): boolean => !scope
    || originalDeps.panelsByTaskId.get(scope.taskId) === scope.panel;
  const obsoleteRequest = new Error("群聊请求已失效");
  const guardedPorts = new Set<keyof LoopGroupChatPanelDeps>([
    "updateTaskRecord", "notifyDispatchLimitChanged", "appendSupplementalRequirementToCommunication", "notifyLoopPlusUserMessage", "submitLoopPlusSupplement", "appendSupplementToActiveMain", "runLoopPrompt",
    "stopRunsForTask", "markTaskStoppedByUser", "resumeLoopSubtasks", "resumeInterruptedSubtask", "restoreOriginalLoopRuntime", "recoverLoopOwner",
    "revealPanelView", "switchVisibleConversationTabForLoop", "resolveMainPromptTarget",
  ]);
  const deps = new Proxy(originalDeps, {
    get(target, key: keyof LoopGroupChatPanelDeps) {
      const value = target[key];
      if (typeof value !== "function" || !guardedPorts.has(key)) return value;
      return (...args: unknown[]) => {
        if (!scopeValid()) throw obsoleteRequest;
        return (value as (...input: unknown[]) => unknown)(...args);
      };
    },
  });
  type ContinuePath = "loop" | "loop_plus";
  type ContinueStage = "recover_classic_owner" | "recover_loop_plus_owner" | "wait_main_compaction" | "reveal_panel" | "restore_original_runtime" | "switch_tab" | "run_loop_prompt" | "refresh" | "settled_refresh";
  const continueLogKeys = new Set(["taskId", "requestId", "reason", "path", "cli", "source", "status", "schedulingMode", "runningTask", "taskStatus", "canContinue", "isRunning", "canResumeIdle", "failureLimited", "configLockRecovery", "panelMatchesTask", "errorName", "stage", "boundary", "result", "elapsedMs"]);
  const continueReasons = new Set([...loopOwnerFailureReasons, "none", "task_missing", "task_record_unavailable", "retired_task_mode", "continuation_already_active", "active_subtasks", "failure_limit", "control_state", "original_runtime_unavailable", "restored_tab_active", "resume_routing_unavailable", "main_prompt_target_unavailable", "main_tab_active", "model_unavailable", "obsolete_request", "unexpected_failure", "task_interrupted"]);
  const continueResults = new Set(["ok", "rejected", "failed"]);
  const continueErrorNames = new Set(["Error", "TypeError", "RangeError", "AbortError"]);
  const safeContinueId = (value: unknown): string => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : "invalid-id";
  const logContinue = (event: string, payload: Record<string, unknown>): void => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (!continueLogKeys.has(key) || value === undefined) continue;
      if (key === "taskId" || key === "requestId") { next[key] = safeContinueId(value); continue; }
      if (key === "reason") { next[key] = typeof value === "string" && continueReasons.has(value) ? value : "unexpected_failure"; continue; }
      if (key === "result") { next[key] = typeof value === "string" && continueResults.has(value) ? value : "failed"; continue; }
      if (key === "errorName") { next[key] = typeof value === "string" && continueErrorNames.has(value) ? value : "UnknownError"; continue; }
      if (key === "elapsedMs") { next[key] = typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(2147483647, Math.floor(value))) : 0; continue; }
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") next[key] = value;
    }
    deps.logEvent?.(event, next);
  };
  const continueFailureReason = (error: unknown): string => {
    if (error === obsoleteRequest) return "obsolete_request";
    if (error instanceof LoopOwnerRecoveryError) return error.reason;
    return "unexpected_failure";
  };
  const continueTrace = (taskId: string, requestId: string | undefined, pathName: ContinuePath) => {
    const identity = { taskId, ...(requestId ? { requestId } : {}), path: pathName };
    return async function traceStage<T>(stage: ContinueStage, operation: () => Promise<T>, classify?: (value: T) => { result: "ok" | "rejected" | "failed"; reason: string } | null): Promise<T> {
      const started = Date.now();
      logContinue("loop-group-chat-continue-stage", { ...identity, stage, boundary: "start" });
      try {
        const value = await operation();
        const outcome = classify?.(value);
        logContinue("loop-group-chat-continue-stage", { ...identity, stage, boundary: "end", result: outcome?.result ?? "ok", reason: outcome?.reason ?? "none", elapsedMs: Date.now() - started });
        return value;
      } catch (error) {
        logContinue("loop-group-chat-continue-stage", { ...identity, stage, boundary: "end", result: "failed", reason: continueFailureReason(error), elapsedMs: Date.now() - started });
        throw error;
      }
    };
  };
  /** Production runLoopPrompt records its own error and resolves after marking the task interrupted. */
  const continuationHandoff = (taskId: string): { result: "ok" | "failed"; reason: string } => {
    try {
      const latest = deps.readTaskRecord(taskId);
      if (!latest) return { result: "failed", reason: "task_missing" };
      const interruptionReason = readLoopPlusInterruptionSource(latest.loopPlusInterruption)?.reason;
      const interrupted = latest.status === "error"
        || latest.status === "needs-review"
        || latest.runtimeInterrupted === true
        || interruptionReason === "execution-error"
        || interruptionReason === "persistence-failure"
        || interruptionReason === "background-subtask-failure";
      return interrupted ? { result: "failed", reason: "task_interrupted" } : { result: "ok", reason: "none" };
    } catch {
      return { result: "failed", reason: "unexpected_failure" };
    }
  };
  const openingPanels = new WeakMap<LoopGroupChatPanel, Promise<void>>();
  const restoredPanels = new WeakSet<LoopGroupChatPanel>();
  type ReconnectEntry = { token: string; loopGroupChat: LoopGroupChatBinding };
  let reconnectState: vscode.Memento | undefined;
  const reconnectingTasks = new Set<string>();
  const reconnectKey = (taskId: string) => `classicLoopGroupChat.reconnect.${taskId}`;
  const refreshAfterOpening = new WeakSet<LoopGroupChatPanel>();
  const askThreads = new Map<string, LoopAskThread>();
  const askRuns = new Map<string, {
    owner?: LoopGroupChatPanel;
    controller: AbortController;
    pendingTurnIds: Set<string>;
    startedTurnId?: string;
  }>();
  const lastParallelReviewPanelDiagnostics = new Map<string, string>();
  const continuingTaskIds = new Set<string>();
  const waitingCompactionContinuations = new Map<string, AbortController>();
  let askSerial = 0;

  const syncAskThread = (
    task: LoopTaskRecord,
    thread: LoopAskThread,
    mode: "remember" | "publish" | "render",
  ): void => {
    if (!scopeValid() || hasRetiredDepartmentIdentity(task)) return;
    const run = askRuns.get(task.id);
    thread = {
      ...thread,
      ...(run ? { running: true, queued: !run.startedTurnId } : {}),
      messages: thread.messages.map((message) => {
        const { queued: _queued, ...bubble } = message;
        return message.role === "user" && run?.pendingTurnIds.has(message.id)
          ? { ...bubble, queued: true }
          : bubble;
      }),
    };

    askThreads.set(task.id, thread);
    try {
      deps.writeAskThread?.(task, thread);
    } catch {
      // Persistence is best-effort. The in-memory thread still drives the open panel.
    }
    const panel = deps.panelsByTaskId.get(task.id);
    if (!panel) {
      return;
    }
    panel.setAskThread(thread);
    if (deps.readGroupChatHistory && task.schedulingMode === "event_driven" && panel.getState()) {
      panel.publishAskThread();
      if (mode !== "remember") void refresh(task.id).catch(warnRefreshFailure);
      return;
    }
    const current = deps.readTaskRecord(task.id);
    panel.update(buildLoopGroupChatPanelState(current ?? task, deps, current ? "record" : "snapshot"));
    if (mode !== "remember") panel.publishAskThread();
  };

  const ensureAskThread = (task: LoopTaskRecord, readOnly = false): LoopAskThread => {
    const cached = askThreads.get(task.id);
    if (cached) {
      return cached;
    }
    let loaded = deps.readAskThread?.(task) ?? createEmptyLoopAskThread();
    if (loaded.running) {
      loaded = settleLoopAskTurn(loaded, {
        notice: deps.t("loopGroupChatChat.askStopped"),
        now: Date.now(),
        noticeId: `ask-stopped-${task.id}`,
      });
      if (readOnly || hasRetiredDepartmentIdentity(task)) return loaded;
      askThreads.set(task.id, loaded);
      try {
        deps.writeAskThread?.(task, loaded);
      } catch {
        // A stale running snapshot can stay in memory if the file cannot be rewritten.
      }
      return loaded;
    }
    askThreads.set(task.id, loaded);
    return loaded;
  };

  const warnRefreshFailure = () => deps.showWarningMessage("群聊刷新失败，请重试。");
  const exactBindingMatches = (task: LoopTaskRecord, taskId: string, binding?: LoopGroupChatBinding): boolean => {
    if (task.id !== taskId) return false;
    if (!binding) return true;
    return task.workspaceKey === binding.workspaceKey
      && task.cli === binding.cli
      && (task.sessionId ?? null) === binding.sessionId;
  };
  const taskMatchesBinding = (task: LoopTaskRecord | null | undefined, taskId: string, binding?: LoopGroupChatBinding): task is LoopTaskRecord =>
    Boolean(task && exactBindingMatches(task, taskId, binding));
  const bindingsMatch = (left: LoopGroupChatBinding | undefined, right: LoopGroupChatBinding): boolean => Boolean(left
    && left.taskId === right.taskId && left.workspaceKey === right.workspaceKey && left.cli === right.cli
    && left.sessionId === right.sessionId);
  type AuthoritativeTaskRead = {
    task: LoopTaskRecord | null;
    unavailable: boolean;
    reconciliationPending?: boolean;
    runtimeInterruptedNow?: boolean;
  };
  const matchesBoundTaskIdentity = (task: LoopTaskRecord, taskId: string, binding?: LoopGroupChatBinding): boolean => {
    if (task.id !== taskId) return false;
    if (!binding) return true;
    if (task.workspaceKey !== binding.workspaceKey || task.cli !== binding.cli) return false;
    if ((task.sessionId ?? null) === binding.sessionId) return true;
    // The binding-aware storage port returns a non-empty record for a changed
    // session only after it confirms the committed migration from this source.
    return typeof task.sessionId === "string" && task.sessionId.length > 0;
  };
  const readAuthoritativeTaskResult = (taskId: string, binding?: LoopGroupChatBinding, reconcile = false): AuthoritativeTaskRead => {
    if (binding && (binding.taskId !== taskId || !binding.workspaceKey
      || (deps.groupChatRecovery && deps.groupChatRecovery.workspaceKey() !== binding.workspaceKey))) return { task: null, unavailable: false };
    let task: LoopTaskRecord | null;
    try {
      task = deps.readTaskRecord(taskId, binding);
    } catch {
      return { task: null, unavailable: true };
    }
    if (!task) return { task: null, unavailable: true };
    if (!matchesBoundTaskIdentity(task, taskId, binding)) return { task: null, unavailable: false };
    let runtimeInterruptedNow = false;
    if (reconcile && !hasRetiredDepartmentIdentity(task) && deps.reconcileInterruptedTask
      && isLoopTaskRunOrphaned(task, deps.collectRunningTaskIds())) {
      const wasRunning = task.status === "running";
      const observed = { taskId, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: task.sessionId ?? null };
      try {
        task = deps.reconcileInterruptedTask(task);
      } catch {
        return { task: null, unavailable: true };
      }
      if (!task) return { task: null, unavailable: true };
      if (!exactBindingMatches(task, taskId, observed)) return { task: null, unavailable: false };
      runtimeInterruptedNow = wasRunning && task.status === "stopped" && task.runtimeInterrupted === true && !task.userStopSource;
      // Claim contention can leave a valid record running. Only the runtime
      // owns the decision to mark it interrupted.
      if (task.schedulingMode !== "event_driven" && isLoopTaskRunOrphaned(task, deps.collectRunningTaskIds())) {
        return { task, unavailable: false, reconciliationPending: true };
      }
    }
    return { task, unavailable: false, ...(runtimeInterruptedNow ? { runtimeInterruptedNow: true } : {}) };
  };
  const applyAuthoritativeBinding = (task: LoopTaskRecord, panel: LoopGroupChatPanel | undefined, binding?: LoopGroupChatBinding): boolean => {
    if (!panel || !binding) return true;
    if (panel.binding && exactBindingMatches(task, task.id, panel.binding)) return true;
    return !!task.sessionId && bindingsMatch(panel.binding, binding) && panel.updateSessionBinding(binding, task.sessionId);
  };
  const readAuthoritativeTask = (taskId: string, binding?: LoopGroupChatBinding): LoopTaskRecord | null =>
    readAuthoritativeTaskResult(taskId, binding).task;
  const displayRecord = (taskId: string, binding = deps.panelsByTaskId.get(taskId)?.binding) => {
    const snapshot = deps.readDisplaySnapshot?.(taskId, binding);
    const boundSnapshot = taskMatchesBinding(snapshot, taskId, binding) ? snapshot : null;
    return boundSnapshot ?? readAuthoritativeTask(taskId, binding);
  };
  const classicPanels = new WeakSet<LoopGroupChatPanel>();
  const panelsAwaitingRecovery = new WeakSet<LoopGroupChatPanel>();
  const renderRecord = (
    taskId: string,
    panel: LoopGroupChatPanel,
    workspaceKey?: string,
    history?: LoopGroupChatHistoryInput,
    onRuntimeInterrupted?: (task: LoopTaskRecord) => void,
  ): boolean => {
    const binding = panel.binding;
    const read = readAuthoritativeTaskResult(taskId, binding, true);
    const record = read.task;
    if (read.unavailable || read.reconciliationPending) panelsAwaitingRecovery.add(panel);
    else panelsAwaitingRecovery.delete(panel);
    if (record && !applyAuthoritativeBinding(record, panel, binding)) return false;
    const snapshot = read.unavailable ? deps.readDisplaySnapshot?.(taskId, binding) : null;
    const task = record ?? (taskMatchesBinding(snapshot, taskId, binding) ? snapshot : null);
    if (!task || (binding && task.workspaceKey !== binding.workspaceKey)
      || (workspaceKey && task.workspaceKey !== workspaceKey)) {
      const state = panel.getState?.();
      if (classicPanels.has(panel) && state?.task.canContinue) panel.update({ ...state, task: { ...state.task, canContinue: false } });
      return false;
    }
    panel.setAskThread(ensureAskThread(task, !record));
    const state = buildLoopGroupChatPanelState(task, deps, record ? "record" : "snapshot", history);
    if (!record && task.schedulingMode !== "event_driven") state.task.canContinue = false;
    if (waitingCompactionContinuations.has(task.id)) state.task = { ...state.task, canContinue: false, canStop: true };
    panel.update(state);
    if (read.runtimeInterruptedNow && restoredPanels.has(panel)) onRuntimeInterrupted?.(task);
    return true;
  };
  type PendingRefresh = { repeat: boolean; done: Promise<void> };
  const pendingRefreshes = new WeakMap<LoopGroupChatPanel, PendingRefresh>();
  type ClassicReconciliationRetry = { remaining: number; scheduled: boolean };
  const classicReconciliationRetries = new WeakMap<LoopGroupChatPanel, ClassicReconciliationRetry>();

  const refreshOnce = async (normalizedTaskId: string, panel: LoopGroupChatPanel): Promise<void> => {
    const before = panel.getState();
    if (before?.historyLoading && !panel.isDomReady()) return;
    const current = () => scopeValid() && deps.panelsByTaskId.get(normalizedTaskId) === panel && panel.getState() === before;
    try {
      const file = before?.loopPlus && before.rounds[0]?.chatFile;
      const task = deps.prepareModelSwitchOptions ? displayRecord(normalizedTaskId) : undefined;
      const [content] = await Promise.all([
        file ? deps.readGroupChatHistory?.(file) : undefined,
        task ? deps.prepareModelSwitchOptions?.(task) : undefined,
      ]);
      if (!current()) return;
      const rendered = renderRecord(normalizedTaskId, panel, undefined,
        file && content !== undefined ? { file, content } : undefined,
        (task) => { void automaticallyResumeRestoredTask(task, panel).catch(warnRefreshFailure); });
      if (!rendered && before?.historyLoading) throw new Error("无法读取原任务，请从原任务标签重新打开群聊。");
      if (rendered && before?.historyLoading) panel.publishAskThread();
    } catch (error) {
      if (!current()) return;
      if (before?.historyLoading) {
        panel.update({ ...before, error: "群聊记录加载失败，请重试。" });
      } else {
        panel.showLoadingError(error);
      }
      if (before) deps.showWarningMessage(String(error));
    }
  };

  const refresh = async (taskId: string): Promise<void> => {
    if (!scopeValid()) return;
    const id = deps.normalizeTaskId(taskId);
    const panel = id && deps.panelsByTaskId.get(id);
    if (!panel) return;
    const opening = openingPanels.get(panel);
    if (opening) {
      refreshAfterOpening.add(panel);
      return;
    }
    const pending = pendingRefreshes.get(panel);
    if (pending) {
      pending.repeat = true;
      return pending.done;
    }
    const request: PendingRefresh = { repeat: false, done: Promise.resolve() };
    pendingRefreshes.set(panel, request);
    request.done = (async () => {
      try {
        do {
          request.repeat = false;
          await refreshOnce(id, panel);
        } while (request.repeat && scopeValid() && deps.panelsByTaskId.get(id) === panel);
      } finally {
        pendingRefreshes.delete(panel);
        scheduleClassicReconciliationRetry(id, panel);
      }
    })();
    return request.done;
  };

  const scheduleClassicReconciliationRetry = (taskId: string, panel: LoopGroupChatPanel): void => {
    if (!scopeValid() || deps.panelsByTaskId.get(taskId) !== panel || !classicPanels.has(panel) || !panelsAwaitingRecovery.has(panel)) {
      classicReconciliationRetries.delete(panel);
      return;
    }
    const retry = classicReconciliationRetries.get(panel) ?? { remaining: 4, scheduled: false };
    classicReconciliationRetries.set(panel, retry);
    if (retry.scheduled || retry.remaining <= 0) return;
    retry.remaining -= 1;
    retry.scheduled = true;
    setTimeout(() => {
      retry.scheduled = false;
      if (classicReconciliationRetries.get(panel) === retry && panelsAwaitingRecovery.has(panel)
        && scopeValid() && deps.panelsByTaskId.get(taskId) === panel) void refresh(taskId).catch(warnRefreshFailure);
    }, 250).unref();
  };

  type ContinuationOptions = {
    supplementSaved?: boolean;
    resumeIdle?: boolean;
    resumeFromClassicChildren?: boolean;
    reuseSharedMainSession?: boolean;
    recoveredClassicBatch?: ClassicLoopRecoveryBatch;
    resumeSubtasks?: boolean;
    resumeStoredUserMessages?: boolean;
    wakeMainOnResume?: boolean;
    panel?: LoopGroupChatPanel;
    requestId?: string;
    onTaskStarted?: () => void;
    notePath?: (pathName: ContinuePath) => void;
  };
  const warnContinuationFailure = (options: ContinuationOptions, message: string) =>
    deps.showWarningMessage(options.supplementSaved ? "补充需求已保存，未启动续跑。" + message : message);
  const runContinuation = async (taskId: string, prompt: unknown, options: ContinuationOptions): Promise<void> => {
    const warnUnavailable = (message: string) => warnContinuationFailure(options, message);
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    if (!normalizedTaskId) {
      deps.showInformationMessage(deps.t("loopGroupChatChat.noTask"));
      return;
    }

    const panel = deps.panelsByTaskId.get(normalizedTaskId);
    const previousBinding = panel?.binding;
    let read = readAuthoritativeTaskResult(normalizedTaskId, previousBinding, true);
    let task = read.task;
    if (!task || !applyAuthoritativeBinding(task, panel, previousBinding)) {
      const snapshot = deps.readDisplaySnapshot?.(normalizedTaskId, previousBinding);
      const hasSnapshot = taskMatchesBinding(snapshot, normalizedTaskId, previousBinding);
      logContinue("loop-group-chat-continue-rejected", { taskId: normalizedTaskId, requestId: options.requestId, reason: hasSnapshot ? "task_record_unavailable" : "task_missing" });
      const issue = deps.groupChatRecovery?.readIssue?.(normalizedTaskId);
      warnUnavailable(hasSnapshot
        ? `群聊显示的是已保存的进度。暂时无法确认任务归属，请稍后再点“继续执行”。${issue ?? ""}`
        : issue ? `暂时无法读取原任务。${issue}` : deps.t("loopGroupChatChat.taskMissing", { taskId: normalizedTaskId }));
      return;
    }
    const binding = panel?.binding;
    logContinue("loop-group-chat-continue-evaluated", {
      taskId: task.id,
      requestId: options.requestId,
      status: task.status,
      schedulingMode: task.schedulingMode,
      runningTask: deps.collectRunningTaskIds().has(task.id),
    });
    if (hasRetiredDepartmentIdentity(task)) {
      logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "retired_task_mode" });
      warnUnavailable(RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    const pathName: ContinuePath = resolveLoopSchedulingMode(task.schedulingMode) === "event_driven" ? "loop_plus" : "loop";
    options.notePath?.(pathName);
    const trace = continueTrace(task.id, options.requestId, pathName);
    const assertOwnerReleased = () => {
      if (deps.hasForeignLoopPlusClaim?.(normalizedTaskId)) {
        throw new LoopOwnerRecoveryError("owner_changed", "原宿主或执行权已变化，请刷新群聊后重试。");
      }
    };
    if (!options.resumeFromClassicChildren && !options.recoveredClassicBatch && !options.wakeMainOnResume
      && canCheckLoopOwner(task, deps, deps.collectRunningTaskIds(), Boolean(options.panel))) {
      const before = { ...task };
      const current = () => {
        if (!scopeValid() || deps.panelsByTaskId.get(before.id) !== panel
          || hasLocalLoopActivity(before, deps, deps.collectRunningTaskIds())) return false;
        const latest = readAuthoritativeTask(before.id, binding);
        return !!latest && !hasRetiredDepartmentIdentity(latest) && isSameLoopOrphanNoticeTask(before, latest)
          && latest.status === before.status && latest.updatedAt === before.updatedAt && latest.userStopSource === before.userStopSource;
      };
      await trace(pathName === "loop_plus" ? "recover_loop_plus_owner" : "recover_classic_owner", async () => {
        await deps.recoverLoopOwner!(before, current);
        if (!current()) throw new LoopOwnerRecoveryError("owner_task_changed", "原任务状态已变化，请刷新群聊后重试。");
        assertOwnerReleased();
      });
      read = readAuthoritativeTaskResult(before.id, binding, true);
      task = read.task;
      if (!task || !isSameLoopOrphanNoticeTask(before, task) || hasRetiredDepartmentIdentity(task)
        || (task.status !== before.status && !(before.status === "running" && task.status === "stopped" && task.runtimeInterrupted))
        || (task.userStopSource && task.userStopSource !== before.userStopSource)) {
        throw new LoopOwnerRecoveryError("owner_task_changed", "原任务状态已变化，请刷新群聊后重试。");
      }
    }
    const continuationTask = task;
    const runningTaskIds = deps.collectRunningTaskIds();
    const controlState = resolveLoopTaskRunControlState(task, runningTaskIds);
    const reuseSharedMainSession = Boolean(options.panel || options.reuseSharedMainSession);
    const sharedSessionOptions = reuseSharedMainSession ? { reuseSharedMainSession } : undefined;
    const availabilityTarget = deps.resolveMainPromptTarget(task, { createIfMissing: false });
    const isLoopPlus = resolveLoopSchedulingMode(task.schedulingMode) === "event_driven";
    const mainFailureLimited = isLoopMainAiFailureLimitReached(task);
    const failureLimited = !isLoopPlus && mainFailureLimited;
    const configLockRecovery = isLoopPlus && isLoopMainStartupConfigLockTimeout(task) && Boolean(options.panel)
      && canResumeLoopPlusConfigLockPause(task, deps);
    const requiresConfigLockRecovery = isLoopPlus && (isLoopMainStartupConfigLockTimeout(task)
      || (task.status === "needs-review" && mainFailureLimited && task.loopPlusBlockerKind !== "admin_required"));
    const observedTask = projectUnownedLoopPlusTask(task, deps, runningTaskIds);
    const hasActiveSubtasks = projectLiveLoopSubtasks(task, deps.getLiveSubtaskRuns?.(task.id)) !== task
      || (isLoopPlus && observedTask.status === "running" && hasLoopPlusRunningSubtasks(task, "active"));
    const activeSubtasksBlockContinuation = options.resumeSubtasks !== false && hasActiveSubtasks;
    const canResumeIdle = task.status !== "completed"
      && (isLoopPlus || (options.resumeIdle && (!runningTaskIds.has(task.id)
        || options.resumeFromClassicChildren || options.recoveredClassicBatch)))
      && (options.resumeSubtasks === false || !hasActiveSubtasks)
      && (!availabilityTarget || !deps.isTabRunActive(availabilityTarget.tabId) || Boolean(deps.getMainCompaction?.(availabilityTarget.tabId)));
    const reviewInProgress = isLoopPlus && task.status === "running" && isCloneReviewInProgress(deps.getParallelReviewPhase?.(task.id));
    if (read.reconciliationPending || reviewInProgress || activeSubtasksBlockContinuation || (requiresConfigLockRecovery && !configLockRecovery)
      || (failureLimited ? !configLockRecovery : !controlState.canContinue && !canResumeIdle)) {
      logContinue("loop-group-chat-continue-rejected", {
        taskId: task.id,
        requestId: options.requestId,
        reason: reviewInProgress ? "parallel_review" : activeSubtasksBlockContinuation ? "active_subtasks" : failureLimited ? "failure_limit" : "control_state",
        taskStatus: task.status,
        isRunning: controlState.isRunning,
        canContinue: controlState.canContinue,
        canResumeIdle,
        failureLimited,
        configLockRecovery,
      });
      await trace("refresh", () => refresh(normalizedTaskId));
      if (options.supplementSaved) {
        warnUnavailable(read.reconciliationPending ? "暂时无法确认原任务已停止，请稍后重试。" : deps.t("loopGroupChatChat.continueUnavailable"));
        return;
      }
      deps.showInformationMessage(
        controlState.isRunning
          ? deps.t("loopGroupChatChat.continueAlreadyRunning")
          : deps.t("loopGroupChatChat.continueUnavailable")
      );
      return;
    }

    const continueAfterCompaction = (target: LoopPromptTarget | null): Promise<void> | undefined => {
      if (!target?.tabId || configLockRecovery) return;
      const compaction = deps.getMainCompaction?.(target.tabId);
      if (!compaction) return;
      const previous = { ...continuationTask };
      const controller = new AbortController();
      waitingCompactionContinuations.set(continuationTask.id, controller);
      deps.showInformationMessage("续跑已排队，主会话压缩结束后会自动继续。");
      void refresh(continuationTask.id).catch(warnRefreshFailure);
      return trace("wait_main_compaction", async () => {
        const ready = await waitForLoopInvocation(compaction.ready, controller.signal).catch((error) => {
          if (controller.signal.aborted) return false;
          throw error;
        });
        if (!ready || controller.signal.aborted || !compaction.isTargetCurrent()) return false;
        const current = deps.readTaskRecord(continuationTask.id);
        if (!current || current.id !== previous.id || current.createdAt !== previous.createdAt || current.cli !== previous.cli
          || current.workspaceKey !== previous.workspaceKey || current.taskStoreFile !== previous.taskStoreFile
          || current.sessionId !== previous.sessionId
          || current.status === "completed" || current.status !== previous.status || current.userStopSource !== previous.userStopSource
          || (options.panel && deps.panelsByTaskId.get(continuationTask.id) !== options.panel)) return false;
        const bound = deps.resolveMainPromptTarget(current, { createIfMissing: false });
        return bound?.tabId === target.tabId && bound.cli === target.cli;
      }, (valid) => valid ? null : { result: "rejected", reason: "obsolete_request" }).then((valid) => {
        if (valid && !controller.signal.aborted) {
          waitingCompactionContinuations.delete(continuationTask.id);
          return runContinuation(continuationTask.id, prompt, options);
        }
        return undefined;
      }).finally(() => {
        if (waitingCompactionContinuations.get(continuationTask.id) === controller) waitingCompactionContinuations.delete(continuationTask.id);
      });
    };
    const queued = continueAfterCompaction(availabilityTarget);
    if (queued) return queued;
    if (isLoopPlus) assertOwnerReleased();
    const recoveryIdentity = configLockRecovery ? structuredClone(configLockResumeIdentity(task)) : null;
    const originalTabId = availabilityTarget?.tabId ?? undefined;
    const readRecoveryTask = (restoredTabId?: string): LoopTaskRecord | null => {
      const latest = deps.readConfigLockResumeTask
        ? continuationTask.taskStoreFile ? deps.readConfigLockResumeTask(normalizedTaskId, continuationTask.taskStoreFile) : null
        : deps.readTaskRecord(normalizedTaskId);
      if (!latest || deps.panelsByTaskId.get(normalizedTaskId) !== options.panel
        || options.panel?.getState()?.task.id !== normalizedTaskId
        || (restoredTabId && originalTabId && restoredTabId !== originalTabId)
        || !isDeepStrictEqual(configLockResumeIdentity(latest), recoveryIdentity)
        || !canResumeLoopPlusConfigLockPause(latest, deps, restoredTabId ?? originalTabId)) return null;
      return latest;
    };
    await trace("reveal_panel", () => deps.revealPanelView());
    if (!configLockRecovery && hasRetiredDepartmentIdentity(readAuthoritativeTask(continuationTask.id, binding))) {
      warnUnavailable(RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    const resumePrompt = normalizeLoopContinuePrompt(prompt, deps);
    const resumeIntent = {
      ...(options.resumeFromClassicChildren ? { resumeFromClassicChildren: true } : {}),
      ...(isLoopPlus && !options.resumeStoredUserMessages && resumePrompt !== deps.t("run.hiddenContinuePrompt")
        ? { resumeUserMessage: resumePrompt } : {}),
      ...(isLoopPlus && options.wakeMainOnResume ? { wakeMainOnResume: true } : {}),
    };
    let recoveredBatch = options.recoveredClassicBatch;
    const resumeSubtasks = async (): Promise<boolean> => {
      if (isLoopPlus || options.resumeSubtasks === false) return false;
      const resumeMain: ResumeClassicLoopMain = (onTaskStarted) => continueTask(continuationTask.id, resumePrompt, undefined, {
        resumeIdle: true, resumeSubtasks: false, resumeFromClassicChildren: true, reuseSharedMainSession, onTaskStarted,
      });
      const result = await deps.resumeLoopSubtasks?.(continuationTask.id, resumeMain);
      if (result && typeof result === "object") recoveredBatch = result;
      return result === true;
    };
    const runMain = async (input: LoopPromptRunInput, runOptions: LoopPromptRunOptions) => {
      // Restoring a tab can yield to another window. The scheduler still takes
      // the exclusive claim itself at admission.
      if (isLoopPlus) assertOwnerReleased();
      if (!recoveredBatch) return deps.runLoopPrompt(input, isLoopPlus ? runOptions : {
        ...runOptions, classicResumeSource: continuationTask,
      });
      const batch = recoveredBatch;
      let started!: () => void;
      const handoff = new Promise<void>(resolve => { started = resolve; });
      let handedOff = false;
      const execution = (async () => {
        try {
          await deps.runLoopPrompt(input, {
            ...runOptions, recoveredClassicBatch: batch,
            onTaskStarted: () => { handedOff = true; runOptions.onTaskStarted?.(); started(); },
          });
          if (!handedOff) throw new Error("未能接管原任务，进度已保留。请检查原窗口和会话状态后重试。");
        } finally { batch.release(); }
      })();
      // A new stop/continue request must be able to run once the main owns the batch.
      await Promise.race([execution, handoff]);
    };
    if (task.originProfile?.configId && task.modelRouting && deps.restoreOriginalLoopRuntime) {
      const original = configLockRecovery ? readRecoveryTask() : task;
      if (!original) {
        warnUnavailable(deps.t("loopGroupChatChat.originalRuntimeUnavailable"));
        return;
      }
      const restored = await trace("restore_original_runtime", () => deps.restoreOriginalLoopRuntime!(original, configLockRecovery
        ? { configLockRecovery: true, originalTabId }
        : sharedSessionOptions), (value) => (
        !value.ok || !value.target?.tabId ? { result: "rejected", reason: "original_runtime_unavailable" } : null
      ));
      const restoredTarget = restored.target;
      if (!restored.ok || !restoredTarget?.tabId) {
        logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "original_runtime_unavailable" });
        warnUnavailable(restored.message || deps.t("loopGroupChatChat.originalRuntimeUnavailable"));
        return;
      }
      const recoveryBinding = restored.isOriginalTargetCurrent && restored.codexConfigEvidence
        ? { isTargetCurrent: restored.isOriginalTargetCurrent, codexConfigEvidence: restored.codexConfigEvidence }
        : undefined;
      if (configLockRecovery && !recoveryBinding) {
        warnUnavailable(deps.t("loopGroupChatChat.originalRuntimeUnavailable"));
        return;
      }
      const queuedAfterRestore = continueAfterCompaction(restoredTarget);
      if (queuedAfterRestore) return queuedAfterRestore;
      if (deps.isTabRunActive(restoredTarget.tabId)) {
        logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "restored_tab_active" });
        deps.showInformationMessage(deps.t("loopGroupChatChat.continueAlreadyRunning"));
        return;
      }
      const resumeTask = configLockRecovery ? readRecoveryTask(restoredTarget.tabId) : readAuthoritativeTask(task.id, binding);
      if (!configLockRecovery && hasRetiredDepartmentIdentity(resumeTask)) {
        warnUnavailable(RETIRED_DEPARTMENT_TASK_MESSAGE);
        return;
      }
      if (!resumeTask?.originProfile || !resumeTask.modelRouting || restoredTarget.cli !== resumeTask.cli
        || resumeTask.createdAt !== task.createdAt || resumeTask.taskStoreFile !== task.taskStoreFile
        || resumeTask.workspaceKey !== task.workspaceKey || resumeTask.sessionId !== task.sessionId
        || resumeTask.schedulingMode !== task.schedulingMode || resumeTask.status === "completed"
        || (!isLoopPlus && resumeTask.status !== task.status)
        || resumeTask.userStopSource !== task.userStopSource) {
        logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "resume_routing_unavailable" });
        warnUnavailable(deps.t("loopGroupChatChat.originalRuntimeUnavailable"));
        return;
      }
      if (!configLockRecovery && await resumeSubtasks()) {
        logContinue("loop-group-chat-continue-subtasks-resumed", { taskId: task.id, requestId: options.requestId, path: "original_runtime" });
        return;
      }
      if (!configLockRecovery) logContinue("loop-group-chat-continue-subtasks-fallback", { taskId: task.id, requestId: options.requestId, path: "original_runtime" });
      const profile = resumeTask.originProfile;
      logContinue("loop-group-chat-continue-dispatch", { taskId: task.id, requestId: options.requestId, path: "original_runtime", cli: restoredTarget.cli });
      await trace("run_loop_prompt", () => runMain(applyLoopModelRoutingToPrompt({
        displayPrompt: resumePrompt,
        modelPrompt: resumePrompt,
        contextTags: [],
        ...(resumeTask.loopSubtaskMode ? { loopSubtaskMode: resumeTask.loopSubtaskMode } : {}),
        ...(profile.mainThinkingMode ? { loopMainThinkingMode: profile.mainThinkingMode } : {}),
        ...(profile.subtaskThinkingMode ? { loopSubtaskThinkingMode: profile.subtaskThinkingMode } : {}),
        ...(profile.subtaskFrontendThinkingMode ? { loopSubtaskFrontendThinkingMode: profile.subtaskFrontendThinkingMode } : {}),
        ...(profile.subtaskFullstackThinkingMode ? { loopSubtaskFullstackThinkingMode: profile.subtaskFullstackThinkingMode } : {}),
        loopContinuePrompt: resumePrompt,
      }, resumeTask.modelRouting, profile), {
        targetTabId: restoredTarget.tabId,
        resumeTaskId: continuationTask.id,
        resumeRequested: true,
        onTaskStarted: options.onTaskStarted,
        ...resumeIntent,
        preserveLoopOrigin: true,
        ...(configLockRecovery && recoveryBinding ? { configLockRecovery: {
          readTask: () => readRecoveryTask(restoredTarget.tabId ?? undefined),
          ...recoveryBinding,
          unavailableMessage: deps.t("loopGroupChatChat.originalRuntimeUnavailable"),
        } } : {}),
        ...(continuationTask.schedulingMode === "event_driven" ? { schedulingMode: "event_driven" as const } : {}),
      }), () => continuationHandoff(continuationTask.id));
      await trace("refresh", () => refresh(normalizedTaskId));
      return;
    }

    const target = deps.resolveMainPromptTarget(task, { createIfMissing: true, ...sharedSessionOptions });
    if (!target) {
      logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "main_prompt_target_unavailable" });
      warnUnavailable(deps.t("loopGroupChatChat.continueUnavailable"));
      return;
    }

    await trace("switch_tab", () => deps.switchVisibleConversationTabForLoop(target.tabId));
    const queuedAfterSwitch = continueAfterCompaction(target);
    if (queuedAfterSwitch) return queuedAfterSwitch;
    if (deps.isTabRunActive(target.tabId)) {
      logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "main_tab_active" });
      deps.showInformationMessage(deps.t("loopGroupChatChat.continueAlreadyRunning"));
      return;
    }

    // The panel may have been restored while the task writer or the old host
    // was still settling. Re-read after selecting the target so a stale panel
    // cannot launch a second invocation or cross a changed identity.
    const latestTask = readAuthoritativeTask(normalizedTaskId, binding);
    if (hasRetiredDepartmentIdentity(latestTask)) {
      warnUnavailable(RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    if (!latestTask || latestTask.createdAt !== task.createdAt || latestTask.taskStoreFile !== task.taskStoreFile
      || latestTask.cli !== task.cli || (latestTask.sessionId ?? null) !== (task.sessionId ?? null)
      || latestTask.workspaceKey !== task.workspaceKey || latestTask.status === "completed"
      || latestTask.schedulingMode !== task.schedulingMode || (!isLoopPlus && latestTask.status !== task.status)
      || latestTask.userStopSource !== task.userStopSource) {
      logContinue("loop-group-chat-continue-rejected", { taskId: normalizedTaskId, requestId: options.requestId, reason: "task_record_unavailable" });
      await trace("refresh", () => refresh(normalizedTaskId));
      deps.showInformationMessage("任务状态已变化，请刷新群聊后重试。");
      return;
    }
    task = latestTask;

    const activeConfigId = deps.getActiveConfigIdForCli(target.cli);
    const currentModels = resolveCurrentLoopModelPair({
      cli: target.cli,
      configId: activeConfigId,
      getSelectedCliModel: deps.getSelectedCliModel,
      getSelectedLoopCliModel: deps.getSelectedLoopCliModel,
      getSelectedLoopSubtaskCli: deps.getSelectedLoopSubtaskCli,
      getSelectedLoopFrontendCli: deps.getSelectedLoopFrontendCli,
      getSelectedLoopFullstackCli: deps.getSelectedLoopFullstackCli,
      getSelectedLoopSubtaskMode: deps.getSelectedLoopSubtaskMode,
      getLoopRoleExplicitModel: deps.getLoopRoleExplicitModel,
      getActiveConfigIdForCli: deps.getActiveConfigIdForCli,
    });
    if (currentModels.unavailableReason) {
      logContinue("loop-group-chat-continue-rejected", { taskId: task.id, requestId: options.requestId, reason: "model_unavailable", cli: target.cli });
      warnUnavailable(currentModels.unavailableReason);
      return;
    }
    if (await resumeSubtasks()) {
      logContinue("loop-group-chat-continue-subtasks-resumed", { taskId: task.id, requestId: options.requestId, path: "main_target" });
      return;
    }
    logContinue("loop-group-chat-continue-subtasks-fallback", { taskId: task.id, requestId: options.requestId, path: "main_target" });
    logContinue("loop-group-chat-continue-dispatch", { taskId: task.id, requestId: options.requestId, path: "main_target", cli: target.cli });
    await trace("run_loop_prompt", () => runMain({
      displayPrompt: resumePrompt,
      modelPrompt: resumePrompt,
      contextTags: [],
      ...promptModelsFromContinuePair(currentModels),
      loopContinuePrompt: resumePrompt,
    }, {
      targetTabId: target.tabId,
      resumeTaskId: task.id,
      resumeRequested: true,
      onTaskStarted: options.onTaskStarted,
      ...resumeIntent,
      ...(task.schedulingMode === "event_driven" ? { schedulingMode: "event_driven" as const } : {}),
    }), () => continuationHandoff(task.id));
    await trace("refresh", () => refresh(normalizedTaskId));
  };

  const readContinuationSettlement = (taskId: string) => {
    const binding = deps.panelsByTaskId.get(taskId)?.binding;
    const snapshot = deps.readDisplaySnapshot?.(taskId, binding);
    const task = taskMatchesBinding(snapshot, taskId, binding) && snapshot.schedulingMode === "event_driven"
      ? snapshot : readAuthoritativeTask(taskId, binding);
    return { taskStatus: task?.status ?? "missing", canContinue: task ? canContinueLoopTaskWithDeps(task, deps) : false };
  };

  const continueTask = async (taskId: string, prompt?: unknown, _legacySource?: unknown, options: ContinuationOptions = {}): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id)
      ?? taskId;
    if (continuingTaskIds.has(normalizedTaskId)) {
      logContinue("loop-group-chat-continue-rejected", { taskId: normalizedTaskId, requestId: options.requestId, reason: "continuation_already_active" });
      if (options.requestId) postToPanel(normalizedTaskId, {
        type: "loopGroupChatChat:continueTaskSettled", requestId: options.requestId, canContinue: false,
      });
      return;
    }
    logContinue("loop-group-chat-continue-started", { taskId: normalizedTaskId, requestId: options.requestId, source: "coordinator" });
    continuingTaskIds.add(normalizedTaskId);
    const sink = { path: "loop" as ContinuePath };
    try {
      await runContinuation(normalizedTaskId, prompt, {
        ...options,
        notePath: (pathName) => { sink.path = pathName; },
        ...(options.requestId ? { onTaskStarted: () => {
          logContinue("loop-group-chat-continue-task-started", { taskId: normalizedTaskId, requestId: options.requestId });
          postToPanel(normalizedTaskId, { type: "loopGroupChatChat:continueTaskStarted", requestId: options.requestId });
          void refresh(normalizedTaskId).catch(warnRefreshFailure);
        } } : {}),
      });
    } catch (error) {
      logContinue("loop-group-chat-continue-failed", { taskId: normalizedTaskId, requestId: options.requestId,
        reason: continueFailureReason(error), errorName: error instanceof Error ? error.name : "UnknownError" });
      if (error !== obsoleteRequest) {
        const message = error instanceof Error ? error.message : String(error);
        warnContinuationFailure(options, message);
      }
    } finally {
      continuingTaskIds.delete(normalizedTaskId);
      try {
        await continueTrace(normalizedTaskId, options.requestId, sink.path)("settled_refresh", () => refresh(normalizedTaskId));
      } finally {
        const settlement = readContinuationSettlement(normalizedTaskId);
        logContinue("loop-group-chat-continue-settled", {
          taskId: normalizedTaskId,
          requestId: options.requestId,
          ...settlement,
        });
        postToPanel(normalizedTaskId, {
          type: "loopGroupChatChat:continueTaskSettled",
          ...(options.requestId ? { requestId: options.requestId } : {}),
          canContinue: settlement.canContinue,
        });
      }
    }
  };

  const newTaskContinuationIds = new Set<string>();
  const continueAsNewTask = async (taskId: string, sourcePanel?: LoopGroupChatPanel): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    if (!normalizedTaskId || newTaskContinuationIds.has(normalizedTaskId)) return;
    const panel = deps.panelsByTaskId.get(normalizedTaskId);
    if (sourcePanel && panel !== sourcePanel) return;
    newTaskContinuationIds.add(normalizedTaskId);
    const binding = panel?.binding;
    let original: LoopTaskRecord | null = null;
    let isLoopPlus = false;
    // Compare stable source identity while allowing finalization to advance updatedAt.
    const taskIdentity = (task: LoopTaskRecord) => ({
      id: task.id,
      createdAt: task.createdAt,
      workspaceKey: task.workspaceKey,
      taskStoreFile: task.taskStoreFile,
      cli: task.cli,
      sessionId: task.sessionId,
      schedulingMode: task.schedulingMode,
      modelRouting: task.modelRouting,
      originProfile: task.originProfile,
      loopSubtaskMode: task.loopSubtaskMode,
    });
    let originalIdentity: ReturnType<typeof taskIdentity> | null = null;
    const unchangedStoppedTask = (current: LoopTaskRecord | null): current is LoopTaskRecord => Boolean(
      current && originalIdentity && current.status === "stopped" && isDeepStrictEqual(taskIdentity(current), originalIdentity),
    );
    const isCurrentRequest = (): boolean => scopeValid()
      && (!sourcePanel || deps.panelsByTaskId.get(normalizedTaskId) === sourcePanel);
    const readCurrentTask = (): LoopTaskRecord | null => deps.readTaskRecord(normalizedTaskId, binding);
    const isLocallyActive = (current: LoopTaskRecord): boolean => {
      const target = deps.resolveMainPromptTarget(current, { createIfMissing: false });
      return deps.collectRunningTaskIds().has(normalizedTaskId)
        || Boolean(target?.tabId && (deps.isTabRunActive(target.tabId) || deps.getActiveMainActivity?.(current, target.tabId)));
    };
    const hasForeignClaim = (): boolean => isLoopPlus && deps.hasForeignLoopPlusClaim?.(normalizedTaskId) === true;
    const waitForIdle = async (): Promise<
      | { kind: "ready"; task: LoopTaskRecord }
      | { kind: "busy" | "changed" | "unavailable" | "obsolete" }
    > => {
      const timeoutMs = 5000;
      const pollIntervalMs = 50;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        if (!isCurrentRequest()) return { kind: "obsolete" };
        let current: LoopTaskRecord | null;
        try {
          current = readCurrentTask();
        } catch {
          return { kind: "unavailable" };
        }
        if (!unchangedStoppedTask(current)) return { kind: "changed" };
        if (!isLocallyActive(current) && !hasForeignClaim()) return { kind: "ready", task: current };
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) return { kind: "busy" };
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remainingMs)));
      }
    };

    try {
      try {
        original = deps.readTaskRecord(normalizedTaskId, binding);
        originalIdentity = original ? structuredClone(taskIdentity(original)) : null;
        isLoopPlus = resolveLoopSchedulingMode(original?.schedulingMode) === "event_driven";
      } catch {
        deps.showWarningMessage("原任务暂时无法读取或安全核验，请刷新群聊后重试。");
        return;
      }
      if (!original) {
        deps.showInformationMessage("原任务暂时无法读取或安全核验，请刷新群聊后重试。");
        return;
      }
      if (original.status !== "stopped") {
        deps.showInformationMessage("当前任务状态已变化或仍在收尾，暂时不能新建接续任务。");
        return;
      }
      if (hasRetiredDepartmentIdentity(original)) {
        deps.showWarningMessage(RETIRED_DEPARTMENT_TASK_MESSAGE);
        return;
      }
      if (!deps.confirmNewTaskContinue) {
        deps.showWarningMessage("无法打开新任务确认窗口，请刷新群聊后重试。");
        return;
      }
      const modeLabel = isLoopPlus ? "Loop+" : "Loop";
      const confirmed = await deps.confirmNewTaskContinue(
        `将新建一个 ${modeLabel} 任务，并接续当前任务继续完成。是否继续？`,
      );
      if (!confirmed || !isCurrentRequest()) return;

      let current: LoopTaskRecord | null;
      try {
        current = readCurrentTask();
      } catch {
        deps.showWarningMessage("原任务暂时无法读取或安全核验，请刷新群聊后重试。");
        return;
      }
      if (!unchangedStoppedTask(current)) {
        deps.showInformationMessage("当前任务状态已变化，请刷新群聊后重试。");
        return;
      }
      if (isLocallyActive(current) || hasForeignClaim()) {
        const waitResult = await waitForIdle();
        if (waitResult.kind !== "ready") {
          if (waitResult.kind === "busy") deps.showInformationMessage("当前任务状态已变化或仍在收尾，暂时不能新建接续任务。");
          else if (waitResult.kind === "changed") deps.showInformationMessage("当前任务状态已变化，请刷新群聊后重试。");
          else if (waitResult.kind === "unavailable") deps.showWarningMessage("原任务暂时无法读取或安全核验，请刷新群聊后重试。");
          return;
        }
        current = waitResult.task;
      }
      const newTarget = deps.createNewMainPromptTarget?.(current.cli);
      if (!newTarget?.tabId) {
        deps.showWarningMessage("无法创建新的主任务会话，请刷新后重试。");
        return;
      }
      let target: LoopPromptTarget | null = newTarget;
      if (current.originProfile?.configId) {
        const restored = await deps.restoreOriginalLoopRuntime?.(current, { newTaskTabId: newTarget.tabId });
        if (!restored?.ok || !restored.target?.tabId) {
          deps.showWarningMessage(restored?.message || deps.t("loopGroupChatChat.originalRuntimeUnavailable"));
          return;
        }
        target = restored.target;
      }
      try {
        current = readCurrentTask();
      } catch {
        deps.showWarningMessage("原任务暂时无法读取或安全核验，请刷新群聊后重试。");
        return;
      }
      if (!unchangedStoppedTask(current) || !isCurrentRequest()) {
        deps.showInformationMessage("当前任务已发生变化，未创建新任务。");
        return;
      }
      if (!target?.tabId || target.cli !== current.cli || deps.isTabRunActive(target.tabId)) {
        deps.showWarningMessage("原任务主会话当前不可用或正在执行，未创建新任务。");
        return;
      }

      if (isLocallyActive(current) || hasForeignClaim()) {
        deps.showInformationMessage("原任务仍在收尾，请稍后重试。");
        return;
      }
      const prompt = `${current.id} 请继续这个任务 (${modeLabel}) 执行，完成任务。`;
      const profile = current.originProfile;
      const input = applyLoopModelRoutingToPrompt({
        displayPrompt: prompt,
        modelPrompt: prompt,
        contextTags: [],
        loopContinuePrompt: prompt,
        ...(current.loopSubtaskMode ? { loopSubtaskMode: current.loopSubtaskMode } : {}),
        ...(profile?.mainThinkingMode ? { loopMainThinkingMode: profile.mainThinkingMode } : {}),
        ...(profile?.subtaskThinkingMode ? { loopSubtaskThinkingMode: profile.subtaskThinkingMode } : {}),
        ...(profile?.subtaskFrontendThinkingMode ? { loopSubtaskFrontendThinkingMode: profile.subtaskFrontendThinkingMode } : {}),
        ...(profile?.subtaskFullstackThinkingMode ? { loopSubtaskFullstackThinkingMode: profile.subtaskFullstackThinkingMode } : {}),
      }, current.modelRouting, profile);
      await deps.runLoopPrompt(input, {
        targetTabId: target.tabId,
        schedulingMode: isLoopPlus ? "event_driven" : "classic",
        newTaskExecutionSnapshot: structuredClone({
          modelRouting: current.modelRouting,
          originProfile: current.originProfile,
          loopSubtaskMode: current.loopSubtaskMode,
        }),
      });
    } finally {
      newTaskContinuationIds.delete(normalizedTaskId);
      if (scopeValid()) await refresh(normalizedTaskId);
    }
  };

  const switchingTaskIds = new Set<string>();
  const switchModels = async (taskId: string, models: unknown, thinkingModes?: unknown): Promise<void> => {
    if (switchingTaskIds.has(taskId)) {
      return;
    }
    switchingTaskIds.add(taskId);
    try {
      let task = deps.readTaskRecord(taskId);
      if (!task) {
        throw new Error(deps.t("loopGroupChatChat.taskMissing", { taskId }));
      }
      await deps.prepareModelSwitchOptions?.(task);
      if (!scopeValid()) return;
      task = deps.readTaskRecord(taskId);
      if (!task) {
        throw new Error(deps.t("loopGroupChatChat.taskMissing", { taskId }));
      }
      const result = resolveLoopModelSwitch(task, buildLoopModelSwitchState(task, deps), models, thinkingModes);
      if (!result.ok) {
        throw new Error(result.error);
      }
      const updated = deps.updateTaskRecord(task.id, {
        modelRouting: result.modelRouting,
        originProfile: result.originProfile,
        updatedAt: Date.now(),
      });
      if (!updated) {
        throw new Error("模型保存失败，请刷新后重试。");
      }
      await refresh(taskId);
      const owner = requestScope.getStore();
      const ordinaryLoopPlus = updated.schedulingMode === "event_driven";
      const resumeOptions = { resumeIdle: true, resumeSubtasks: false, wakeMainOnResume: ordinaryLoopPlus };
      const resumeMain = (onTaskStarted?: () => void, recoveredClassicBatch?: ClassicLoopRecoveryBatch) => {
        const run = () => continueTask(taskId, undefined, undefined, {
          ...resumeOptions, recoveredClassicBatch, ...(onTaskStarted ? { resumeFromClassicChildren: true, onTaskStarted } : {}),
        });
        if (!owner) return run();
        return scopeValid(owner) ? requestScope.run(owner, run) : undefined;
      };
      const handled = ordinaryLoopPlus ? false : await deps.resumeLoopSubtasks?.(taskId, resumeMain);
      postToPanel(taskId, { type: "loopGroupChatChat:switchModelsSettled", ok: true });
      if (handled && typeof handled === "object") {
        try { await resumeMain(undefined, handled); } finally { handled.release(); }
      } else if (handled === false || (handled !== true && resolveLoopTaskRunControlState(updated, deps.collectRunningTaskIds()).canContinue)) {
        void resumeMain();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      postToPanel(taskId, { type: "loopGroupChatChat:switchModelsSettled", ok: false, error: message });
      if (error !== obsoleteRequest) deps.showWarningMessage(message);
    } finally {
      switchingTaskIds.delete(taskId);
    }
  };

  const supplementTask = async (taskId: string, prompt?: unknown): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    if (!normalizedTaskId) {
      deps.showInformationMessage(deps.t("loopGroupChatChat.noTask"));
      return;
    }

    const task = deps.readTaskRecord(normalizedTaskId);
    if (!task) {
      deps.showWarningMessage(deps.t("loopGroupChatChat.taskMissing", { taskId: normalizedTaskId }));
      return;
    }

    if (hasRetiredDepartmentIdentity(task)) {
      deps.showWarningMessage(RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    const supplementalRequirement = deps.normalizeSupplementalRequirement(prompt);
    if (!supplementalRequirement) {
      deps.showInformationMessage(deps.t("loopGroupChatChat.continueUnavailable"));
      return;
    }

    let submission: LoopPlusSupplementSubmission | undefined;
    if (resolveLoopSchedulingMode(task.schedulingMode) === "event_driven") {
      submission = deps.submitLoopPlusSupplement?.(task.id, supplementalRequirement) ?? "rejected";
      if (submission === "rejected") {
        deps.showInformationMessage(deps.t("loopGroupChatChat.continueUnavailable"));
        return;
      }
    } else {
      const nextRequirements = deps.appendSupplementalRequirement(task.supplementalRequirements, supplementalRequirement);
      const updated = deps.updateTaskRecord(task.id, {
        supplementalRequirements: nextRequirements,
        updatedAt: Date.now(),
      });
      if (!updated) {
        deps.showInformationMessage(deps.t("loopGroupChatChat.continueUnavailable"));
        return;
      }
    }
    deps.appendSupplementalRequirementToCommunication(task, supplementalRequirement);
    deps.recordPromptHistory(supplementalRequirement, task.cli);
    if (submission !== "stored" && deps.appendSupplementToActiveMain) {
      // Persistence is the recovery path. Never hold the dialog or the next
      // submission behind a native receipt, and never write records on receipt.
      try {
        void deps.appendSupplementToActiveMain(task.id, supplementalRequirement).catch(error => {
          deps.logEvent?.("loop-supplement-append-fallback", { taskId: task.id, error: String(error) });
        });
      } catch (error) {
        deps.logEvent?.("loop-supplement-append-fallback", { taskId: task.id, error: String(error) });
      }
    }
    if (submission === undefined && deps.collectRunningTaskIds().has(task.id)) {
      deps.wakeClassicLoop?.(task.id);
    } else if (submission !== "live" && scopeValid()) {
      // The current panel scope follows this asynchronous continuation. Loop+
      // already queued the message and must not enqueue a second copy.
      void continueTask(task.id, undefined, undefined, {
        resumeIdle: true,
        supplementSaved: true,
        ...(submission === "stored" ? { resumeSubtasks: false, resumeStoredUserMessages: true } : {}),
      });
    }
    await deps.postPanelState();
    await refresh(normalizedTaskId);
  };

  const askMainModel = async (taskId: string, prompt?: unknown, requestId?: string): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    const rejectSubmission = (error: string): void => {
      if (requestId) postToPanel(normalizedTaskId ?? taskId, {
        type: "loopGroupChatChat:askSubmissionRejected", requestId, error,
      });
    };
    if (!normalizedTaskId) {
      const error = deps.t("loopGroupChatChat.noTask");
      rejectSubmission(error);
      deps.showInformationMessage(error);
      return;
    }
    const task = deps.readTaskRecord(normalizedTaskId);
    if (!task) {
      const error = deps.t("loopGroupChatChat.taskMissing", { taskId: normalizedTaskId });
      rejectSubmission(error);
      deps.showWarningMessage(error);
      return;
    }
    if (hasRetiredDepartmentIdentity(task)) {
      rejectSubmission(RETIRED_DEPARTMENT_TASK_MESSAGE);
      deps.showWarningMessage(RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    const question = deps.normalizeSupplementalRequirement(prompt);
    const current = ensureAskThread(task);
    if (!question || !deps.askMainModel) {
      const error = deps.t("loopGroupChatChat.askUnavailable");
      if (requestId) {
        rejectSubmission(error);
        return;
      }
      if (!deps.panelsByTaskId.get(task.id)) {
        deps.showInformationMessage(error);
        return;
      }
      syncAskThread(task, settleLoopAskTurn(setLoopAskDialogOpen(current, true, Date.now()), {
        notice: error,
        now: Date.now(),
        noticeId: `ask-unavailable-${askSerial += 1}`,
      }), "render");
      return;
    }
    const turnId = requestId ?? `ask-${Date.now().toString(36)}-${askSerial += 1}`;
    const existingRun = askRuns.get(task.id);
    if (current.messages.some((message) => message.id === turnId)) {
      syncAskThread(task, current, "publish");
      return;
    }
    const run = existingRun ?? { owner: requestScope.getStore()?.panel, controller: new AbortController(), pendingTurnIds: new Set<string>() };
    run.pendingTurnIds.add(turnId);
    askRuns.set(task.id, run);
    syncAskThread(task, beginLoopAskTurn(current, question, Date.now(), turnId), "publish");

    const isAborted = () => askRuns.get(task.id) !== run || (run.owner !== undefined && deps.panelsByTaskId.get(task.id) !== run.owner);
    let result: LoopMainModelAnswerResult;
    try {
      result = await deps.askMainModel(task, question, {
        isAborted,
        signal: run.controller.signal,
        onStarted: () => {
          if (isAborted() || !run.pendingTurnIds.delete(turnId)) return;
          run.startedTurnId = turnId;
          syncAskThread(task, ensureAskThread(task), "publish");
        },
      });
    } catch (error) {
      const detail = error instanceof Error && error.message.trim() ? error.message.trim() : String(error);
      result = { status: "error", error: deps.t("loopGroupChatChat.askFailed", { detail }) };
    }
    if (isAborted()) return;
    run.pendingTurnIds.delete(turnId);
    if (run.startedTurnId === turnId) run.startedTurnId = undefined;
    if (!run.startedTurnId && run.pendingTurnIds.size === 0) {
      askRuns.delete(task.id);
    }
    syncAskThread(task, settleLoopAskTurn(ensureAskThread(task), {
      ...(result.status === "ready" ? { answer: result.answer } : {}),
      notice: result.status === "stopped"
        ? deps.t("loopGroupChatChat.askStopped")
        : result.status === "error" ? result.error : deps.t("loopGroupChatChat.askEmpty"),
      now: Date.now(),
      noticeId: `${turnId}:result`,
    }), "render");
  };

  const stopTask = async (taskId: string): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    if (!normalizedTaskId) {
      deps.showInformationMessage(deps.t("loopGroupChatChat.noTask"));
      return;
    }

    const waiting = waitingCompactionContinuations.get(normalizedTaskId);
    waiting?.abort();
    waitingCompactionContinuations.delete(normalizedTaskId);
    const task = deps.readTaskRecord(normalizedTaskId);
    if (!task) {
      deps.showWarningMessage(deps.t("loopGroupChatChat.taskMissing", { taskId: normalizedTaskId }));
      return;
    }

    if (waiting || task.status === "completed" || canContinueLoopTaskWithDeps(task, deps) || !canStopLoopTaskWithRunningTaskIds(task, deps.collectRunningTaskIds())) {
      const compacting = deps.hasMainCompactionForTask?.(task.id) === true;
      if (compacting) deps.stopRunsForTask(task.id, true);
      await refresh(normalizedTaskId);
      deps.showInformationMessage(waiting ? "已取消排队中的主任务续跑。"
        : compacting ? "已停止主会话上下文压缩。" : deps.t("loopGroupChatChat.stopUnavailable"));
      return;
    }

    try {
      deps.stopRunsForTask(task.id);
    } finally {
      deps.markTaskStoppedByUser(task.id, "group-chat");
    }
    await deps.postPanelState();
    await refresh(normalizedTaskId);
  };


  const clarificationIssueMessage = (issue: { code: "required" | "invalid-option"; label: string }): string => (
    deps.t(issue.code === "required" ? "loopGroupChatChat.clarificationRequired" : "loopGroupChatChat.clarificationInvalid", {
      label: issue.label,
    })
  );

  const submitClarification = async (taskId: string, interactionId: unknown, values: unknown): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    const safeInteractionId = typeof interactionId === "string" ? interactionId.trim() : "";
    const task = normalizedTaskId ? deps.readTaskRecord(normalizedTaskId) : null;
    const request = task?.pendingClarification;
    if (!task || !request || !safeInteractionId || request.interactionId !== safeInteractionId) {
      deps.showWarningMessage(deps.t("loopGroupChatChat.clarificationUnavailable"));
      return;
    }
    if (hasRetiredDepartmentIdentity(task)) {
      deps.showWarningMessage(RETIRED_DEPARTMENT_TASK_MESSAGE);
      return;
    }
    const normalized = normalizeClarificationSubmission(request, values);
    if (!normalized.ok) {
      deps.showWarningMessage(clarificationIssueMessage(normalized.issue));
      await refresh(task.id);
      return;
    }
    const delivered = submitOrchestratorClarification(loopClarificationScope(task.id), safeInteractionId, normalized.values);
    if (delivered.ok) {
      await refresh(task.id);
      return;
    }
    if (delivered.reason === "invalid" && delivered.issue) {
      deps.showWarningMessage(clarificationIssueMessage(delivered.issue));
      await refresh(task.id);
      return;
    }
    const answer = formatOrchestratorClarificationAnswer({
      interactionId: safeInteractionId,
      status: "completed",
      values: normalized.values,
    }, request.formFields);
    const nextRequirements = deps.appendSupplementalRequirement(task.supplementalRequirements, answer);
    deps.updateTaskRecord(task.id, {
      supplementalRequirements: nextRequirements,
      pendingClarification: undefined,
      updatedAt: Date.now(),
    });
    deps.appendSupplementalRequirementToCommunication(task, answer);
    try {
      const chatFile = buildLoopMainSubChatTranscriptFile(task.communicationDir);
      fs.mkdirSync(path.dirname(chatFile), { recursive: true });
      fs.appendFileSync(chatFile, `\n## 用户补充澄清\n${answer}\n`, "utf8");
    } catch {
      // The supplemental requirement is already persisted for the next main turn.
    }
    const target = deps.resolveMainPromptTarget(task, { createIfMissing: true });
    if (!target || deps.isTabRunActive(target.tabId)) {
      await refresh(task.id);
      deps.showInformationMessage(deps.t("loopGroupChatChat.clarificationSubmitted"));
      return;
    }
    await deps.revealPanelView();
    await deps.switchVisibleConversationTabForLoop(target.tabId);
    await deps.runLoopPrompt({
      displayPrompt: deps.t("run.hiddenContinuePrompt"),
      modelPrompt: task.rootPrompt,
      contextTags: [],
      loopContinuePrompt: deps.t("run.hiddenContinuePrompt"),
    }, {
      targetTabId: target.tabId,
      resumeTaskId: task.id,
      resumeRequested: true,
      preserveLoopOrigin: true,
      ...(task.schedulingMode === "event_driven" ? { schedulingMode: "event_driven" as const } : {}),
    });
    await refresh(task.id);
  };

  const rejectClarification = async (taskId: string, interactionId: unknown): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    const safeInteractionId = typeof interactionId === "string" ? interactionId.trim() : "";
    const task = normalizedTaskId ? deps.readTaskRecord(normalizedTaskId) : null;
    const request = task?.pendingClarification;
    if (!task || !request || request.interactionId !== safeInteractionId) {
      deps.showWarningMessage(deps.t("loopGroupChatChat.clarificationUnavailable"));
      return;
    }
    if (rejectOrchestratorClarification(loopClarificationScope(task.id), safeInteractionId)) {
      await refresh(task.id);
      return;
    }
    deps.updateTaskRecord(task.id, {
      status: "needs-review",
      pendingClarification: undefined,
      activeSubtaskId: null,
      activeSubtaskIds: [],
      finalSummary: "用户拒绝了主任务澄清，任务已暂停。",
      updatedAt: Date.now(),
    });
    await refresh(task.id);
    deps.showInformationMessage(deps.t("loopGroupChatChat.clarificationRejected"));
  };

  const openSubtaskConversation = async (taskId: string, requestedSubtaskId: unknown): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId);
    const subtaskId = normalizeLoopSubtaskId(requestedSubtaskId);
    const task = normalizedTaskId ? deps.readTaskRecord(normalizedTaskId) : null;
    if (!task || !subtaskId || !task.subTasks.some((subtask) => subtask.id === subtaskId)) return;
    try {
      const tabId = deps.resolveSubtaskConversationTabId?.(task, subtaskId);
      if (!tabId || !deps.isTabRunActive(tabId)) {
        deps.showInformationMessage("该子任务当前没有运行中的对话标签页，请刷新群聊后重试。");
        return;
      }
      await deps.revealPanelView();
      if (!deps.isTabRunActive(tabId)) {
        deps.showInformationMessage("该子任务已结束，请刷新群聊查看最新状态。");
        return;
      }
      await deps.switchVisibleConversationTabForLoop(tabId);
    } catch (error) {
      deps.showWarningMessage(`打开子任务对话失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleMessage = async (taskId: string, message: LoopGroupChatPanelMessage, sourcePanel?: LoopGroupChatPanel): Promise<void> => {
    if (!message || typeof message.type !== "string") {
      return;
    }
    if (sourcePanel && (deps.panelsByTaskId.get(taskId) !== sourcePanel
      || sourcePanel.binding?.taskId !== taskId)) return;
    if (sourcePanel && message.type !== "loopGroupChatChat:refresh" && message.type !== "loopGroupChatChat:openCommunicationFile"
      && message.type !== "loopGroupChatChat:setDispatchLimit"
      // Continue owns its read failure feedback and request settlement. Dropping it
      // here leaves the restored page permanently waiting for an acknowledgement.
      && message.type !== "loopGroupChatChat:continueTask"
      && message.type !== "loopGroupChatChat:exportLogs"
      && !deps.readTaskRecord(taskId, sourcePanel?.binding)) return;
    const type = message.type;
    if (!Object.prototype.hasOwnProperty.call(commands, type)) return;
    const command = commands[type as LoopGroupChatCommandMessage["type"]] as LoopGroupChatCommand;
    if (sourcePanel) await requestScope.run({ taskId, panel: sourcePanel }, () => command(taskId, message as LoopGroupChatCommandMessage, sourcePanel));
    else await command(taskId, message as LoopGroupChatCommandMessage);
  };

  const updateAskDialog = (taskId: string, open: boolean): void | Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    const task = normalizedTaskId ? deps.readTaskRecord(normalizedTaskId) : null;
    if (!task) return;
    syncAskThread(task, setLoopAskDialogOpen(ensureAskThread(task), open, Date.now()), "remember");
    return open ? refresh(task.id) : undefined;
  };

  const resumingSubtaskKeys = new Set<string>();
  const exportingPanels = new Map<string, LoopGroupChatPanel>();
  const commands: LoopGroupChatCommands = {
    "loopGroupChatChat:setParallelReviewEnabled": async (taskId, message) => {
      if (typeof message.value !== "boolean") return;
      if (!deps.setParallelReviewEnabled?.(message.value)) {
        deps.showWarningMessage("保存并行验收设置失败，请重试。");
      }
      postToPanel(taskId, { type: "loopGroupChatChat:parallelReviewEnabledSettled", taskId, value: deps.parallelReviewEnabled?.() !== false });
      await refresh(taskId);
      await deps.postPanelState();
    },
    "loopGroupChatChat:setDispatchLimit": async (taskId, message, sourcePanel) => {
      const requestId = typeof message.requestId === "string" && /^[a-zA-Z0-9:_-]{1,160}$/u.test(message.requestId)
        ? message.requestId : undefined;
      try {
        const value = normalizeLoopTaskDispatchLimit(message.value);
        if (value === undefined) throw new Error("派发上限必须是 1–30 的整数。");
        const task = deps.readTaskRecord(taskId, sourcePanel?.binding);
        if (!task || task.id !== taskId || (sourcePanel?.binding && task.workspaceKey !== sourcePanel.binding.workspaceKey)
          || hasRetiredDepartmentIdentity(task)) throw new Error("当前任务不可修改，请刷新后重试。");
        // Patch only this field against the latest record, preserving scheduler writes.
        if (!deps.updateTaskRecord(taskId, { dispatchLimit: value })) throw new Error("派发上限保存失败，请稍后重试。");
        deps.notifyDispatchLimitChanged?.(taskId);
      } catch (error) {
        deps.showWarningMessage(error instanceof Error ? error.message : String(error));
        const panel = sourcePanel ?? deps.panelsByTaskId.get(taskId);
        const lastAuthoritativeState = panel?.getState();
        if (lastAuthoritativeState) panel?.update(lastAuthoritativeState);
      } finally {
        try {
          await refresh(taskId);
        } finally {
          const panel = sourcePanel ?? deps.panelsByTaskId.get(taskId);
          const authoritative = panel?.getState()?.dispatchLimit;
          if (requestId && panel?.binding?.taskId === taskId && authoritative && Number.isInteger(authoritative.effective)) {
            panel.post({ type: "loopGroupChatChat:dispatchLimitSettled", taskId, requestId,
              effective: authoritative.effective, overridden: authoritative.overridden });
          }
        }
      }
    },
    "loopGroupChatChat:refresh": async (taskId, message) => {
      await refresh(taskId);
      const requestId = message.continueRequestId;
      if (typeof requestId === "string" && requestId.length > 0 && requestId.length <= 160) {
        const normalizedTaskId = deps.normalizeTaskId(taskId);
        if (normalizedTaskId && !continuingTaskIds.has(normalizedTaskId)) {
          postToPanel(normalizedTaskId, {
            type: "loopGroupChatChat:continueTaskSettled", requestId, canContinue: readContinuationSettlement(normalizedTaskId).canContinue,
          });
        }
      }
    },
    "loopGroupChatChat:openMainConversation": async (taskId, _message, sourcePanel) => {
      try {
        const task = deps.readTaskRecord(taskId, sourcePanel?.binding);
        if (!task) return;
        const target = deps.resolveMainPromptTarget(task, { createIfMissing: true });
        if (!target?.tabId) {
          deps.showInformationMessage("无法找到此主任务的对话标签页，请刷新群聊后重试。");
          return;
        }
        await deps.revealPanelView();
        await deps.switchVisibleConversationTabForLoop(target.tabId);
      } catch (error) {
        if (error !== obsoleteRequest) {
          deps.showWarningMessage(`打开主任务对话失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    },
    "loopGroupChatChat:openSubtaskConversation": (taskId, message) => openSubtaskConversation(taskId, message.subtaskId),
    "loopGroupChatChat:resumeInterruptedSubtask": async (taskId, message, sourcePanel) => {
      const subtaskId = typeof message.subtaskId === "string" ? message.subtaskId : "";
      const round = typeof message.round === "number" && Number.isSafeInteger(message.round) ? message.round : 0;
      const attemptId = typeof message.attemptId === "string" ? message.attemptId : undefined;
      const sessionToken = typeof message.sessionToken === "string" ? message.sessionToken : "";
      let task: LoopTaskRecord | null = null;
      let valid = false;
      try {
        task = sourcePanel?.binding ? deps.readTaskRecord(taskId, sourcePanel.binding) : null;
        const participant = sourcePanel?.getState()?.rounds.flatMap(item => item.participants)
          .find(item => item.role === "subtask" && (item.subtaskId ?? item.id) === subtaskId);
        const target = participant?.resumeTarget;
        valid = Boolean(task && message.taskId === taskId && task.id === taskId && target
          && target.round === round && target.attemptId === attemptId && target.sessionToken === sessionToken
          && deps.resolveResumableSubtaskSession?.(task, subtaskId, round, attemptId) === sessionToken);
      } catch (error) {
        deps.showWarningMessage(`子任务续跑条件校验失败：${error instanceof Error ? error.message : String(error)}`);
      }
      if (!valid || !task) {
        deps.showInformationMessage("该子任务的续跑条件已变化，请刷新群聊后重试。");
        try { await refresh(taskId); } finally {
          sourcePanel?.post({ type: "loopGroupChatChat:resumeInterruptedSubtaskSettled", taskId, subtaskId, round, ...(attemptId ? { attemptId } : {}), result: "failed" });
        }
        return;
      }
      const requestKey = JSON.stringify([task.id, subtaskId, round, attemptId ?? ""]);
      if (resumingSubtaskKeys.has(requestKey)) {
        deps.showInformationMessage("该子任务正在准备续跑，请稍候。");
        return;
      }
      resumingSubtaskKeys.add(requestKey);
      let result: "failed" | "accepted" = "failed";
      try {
        const accepted = await deps.resumeInterruptedSubtask?.(task, { subtaskId, round, ...(attemptId ? { attemptId } : {}), sessionToken });
        if (accepted) result = "accepted";
        else deps.showInformationMessage("该子任务当前无法续跑；请刷新状态后重试。");
      } catch (error) {
        deps.showWarningMessage(`子任务续跑失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        resumingSubtaskKeys.delete(requestKey);
        try { await refresh(taskId); } catch { warnRefreshFailure(); }
        sourcePanel?.post({ type: "loopGroupChatChat:resumeInterruptedSubtaskSettled", taskId, subtaskId, round, ...(attemptId ? { attemptId } : {}), result });
      }
    },
    "loopGroupChatChat:cancelSubtask": async (taskId, message) => {
      const task = deps.readTaskRecord(taskId);
      const subtaskId = typeof message.subtaskId === "string" ? message.subtaskId : "";
      if (!task || task.schedulingMode === "event_driven"
        || !(deps.getActiveSubtaskIds?.(task) ?? []).includes(subtaskId)
        || !task.subTasks.some((item) => item.id === subtaskId && ["running", "blocked"].includes(item.status))) return;
      if (!await deps.cancelClassicSubtask?.(taskId, subtaskId)) {
        deps.showInformationMessage("该子任务当前无法取消，请刷新群聊后重试。");
      }
      await refresh(taskId);
    },
    "loopGroupChatChat:continueTask": (taskId, message, sourcePanel) => {
      logContinue("loop-group-chat-continue-received", { taskId, requestId: message.requestId, panelMatchesTask: deps.panelsByTaskId.get(taskId) === sourcePanel });
      const panel = deps.panelsByTaskId.get(taskId) === sourcePanel ? sourcePanel : undefined;
      return continueTask(taskId, message.prompt, undefined, {
        panel: panel?.getState()?.task.id === taskId ? panel : undefined,
        requestId: message.requestId,
      });
    },
    "loopGroupChatChat:newTaskContinue": (taskId, _message, sourcePanel) => continueAsNewTask(taskId, sourcePanel),
    "loopGroupChatChat:exportLogs": async (taskId, _message, panel) => {
      const binding = panel?.binding;
      if (!panel || !binding) return;
      const settled = { type: "loopGroupChatChat:exportLogsSettled", taskId } as const;
      const exporting = exportingPanels.get(taskId);
      if (exporting) {
        if (exporting !== panel) {
          deps.showInformationMessage("该任务的日志正在导出，请稍后重试。");
          panel.post(settled);
        }
        return;
      }
      exportingPanels.set(taskId, panel);
      const readStoppedTask = (): LoopTaskRecord | null => {
        if (!scopeValid()) return null;
        const task = deps.readTaskRecord(taskId, binding);
        return task?.status === "stopped" && task.id === taskId && task.workspaceKey === binding.workspaceKey
          && !hasRetiredDepartmentIdentity(task) ? task : null;
      };
      try {
        const original = readStoppedTask();
        if (!original || !deps.exportTaskLogs) {
          deps.showWarningMessage("当前中止任务无法读取，请刷新群聊后重试。");
          return;
        }
        await deps.exportTaskLogs(original, () => {
          const current = readStoppedTask();
          return current?.createdAt === original.createdAt ? current : null;
        });
      } catch {
        deps.showWarningMessage("导出日志失败，请检查保存位置后重试。");
      } finally {
        exportingPanels.delete(taskId);
        panel.post(settled);
      }
    },
    "loopGroupChatChat:switchModels": (taskId, message) => switchModels(taskId, message.models, message.thinkingModes),
    "loopGroupChatChat:supplementTask": (taskId, message) => supplementTask(taskId, message.prompt),
    "loopGroupChatChat:askMainModel": (taskId, message) => {
      const requestId = typeof message.requestId === "string" && /^ask-client-[a-z0-9-]{1,80}$/u.test(message.requestId)
        ? message.requestId : undefined;
      return askMainModel(taskId, message.prompt, requestId);
    },
    "loopGroupChatChat:abortMainModelQuestion": (taskId) => {
      const normalizedTaskId = deps.normalizeTaskId(taskId)
        ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
      const run = normalizedTaskId ? askRuns.get(normalizedTaskId) : undefined;
      if (!normalizedTaskId || !run) return;
      askRuns.delete(normalizedTaskId);
      run.controller.abort();
      const task = deps.readTaskRecord(normalizedTaskId);
      if (task) {
        syncAskThread(task, settleLoopAskTurn(ensureAskThread(task), {
          notice: deps.t("loopGroupChatChat.askStopped"),
          now: Date.now(),
          noticeId: `ask-stopped-${askSerial += 1}`,
        }), "render");
      }
    },
    "loopGroupChatChat:openAskDialog": (taskId) => updateAskDialog(taskId, true),
    "loopGroupChatChat:closeAskDialog": (taskId) => updateAskDialog(taskId, false),
    "loopGroupChatChat:dismissMainModelAnswer": (taskId) => updateAskDialog(taskId, false),
    "loopGroupChatChat:stopTask": (taskId) => stopTask(taskId),
    "loopGroupChatChat:submitClarification": (taskId, message) => submitClarification(taskId, message.interactionId, message.values),
    "loopGroupChatChat:rejectClarification": (taskId, message) => rejectClarification(taskId, message.interactionId),
    "loopGroupChatChat:openCommunicationFile": (taskId, message) => openCommunicationFile(taskId, message.requestId, message.path),
    saveLoopPlusAcceptancePlan: (taskId, message) => saveAcceptancePlanMessage(taskId, message),
    selectLoopPlusAcceptancePlan: (taskId, message) => saveAcceptancePlanMessage(taskId, message),
    deleteLoopPlusAcceptancePlan: (taskId, message) => saveAcceptancePlanMessage(taskId, message),
    "loopGroupChatChat:updateAcceptancePlan": (taskId, message) => updateAcceptancePlan(taskId, message.plan),
  };

  const postToPanel = (taskId: string, message: unknown): void => {
    if (!scopeValid()) return;
    deps.panelsByTaskId.get(taskId)?.post(message);
  };

  const saveAcceptancePlanMessage = async (
    taskId: string,
    message: Extract<LoopGroupChatPanelMessage, { type: "saveLoopPlusAcceptancePlan" | "selectLoopPlusAcceptancePlan" | "deleteLoopPlusAcceptancePlan" }>,
  ): Promise<void> => {
    if (message.type === "deleteLoopPlusAcceptancePlan") {
      const result = deps.deleteLoopPlusAcceptancePlan?.(message.planId) ?? {
        ok: false as const,
        error: "验收方案保存失败，请稍后重试。",
      };
      postToPanel(taskId, result.ok
        ? { type: "loopPlusAcceptancePlanSaved", plan: result.plan, plans: result.plans, selection: result.selection }
        : { type: "loopPlusAcceptancePlanSaved", error: result.error });
      if (result.ok) {
        await deps.postPanelState();
      }
      return;
    }
    if (message.type === "selectLoopPlusAcceptancePlan") {
      const result = deps.selectLoopPlusAcceptancePlan?.(message.planId) ?? {
        ok: false as const,
        error: "验收方案保存失败，请稍后重试。",
      };
      postToPanel(taskId, result.ok
        ? { type: "loopPlusAcceptancePlanSelected", selection: result.selection }
        : { type: "loopPlusAcceptancePlanSelected", error: result.error });
      if (result.ok) {
        await deps.postPanelState();
      }
      return;
    }
    const result = deps.saveLoopPlusAcceptancePlan?.({
      planId: message.planId,
      name: message.name,
      checks: message.checks,
      otherText: message.otherText,
      select: message.select,
    }) ?? { ok: false as const, error: "验收方案保存失败，请稍后重试。" };
    if (!result.ok) {
      postToPanel(taskId, { type: "loopPlusAcceptancePlanSaved", error: result.error });
      return;
    }
    const applied = applyTaskAcceptancePlan(taskId, result.plan);
    postToPanel(taskId, {
      type: "loopPlusAcceptancePlanSaved", plan: result.plan, plans: result.plans, selection: result.selection,
      ...(applied.ok ? { taskAcceptancePlan: applied.plan ?? null } : { applyError: `模板已保存。${applied.error}` }),
    });
    if (applied.ok) await refresh(taskId);
    await deps.postPanelState();
  };

  const applyTaskAcceptancePlan = (taskId: string, plan: unknown) => deps.applyLoopPlusAcceptancePlan?.(taskId, plan)
    ?? { ok: false as const, error: "验收方案更新失败，请稍后重试。" };

  const updateAcceptancePlan = async (taskId: string, plan: unknown): Promise<void> => {
    const normalizedTaskId = deps.normalizeTaskId(taskId)
      ?? deps.normalizeTaskId(deps.panelsByTaskId.get(taskId)?.getState()?.task.id);
    if (!normalizedTaskId) {
      return;
    }
    const result = applyTaskAcceptancePlan(normalizedTaskId, plan);
    postToPanel(normalizedTaskId, {
      type: "loopGroupChatChat:acceptancePlanUpdated",
      ...(result.ok ? { plan: result.plan ?? null } : { error: result.error }),
    });
    if (result.ok) {
      await refresh(normalizedTaskId);
    }
  };

  const openCommunicationFile = (taskId: string, requestId: unknown, requestedPath: unknown): void => {
    const normalizedTaskId = deps.normalizeTaskId(taskId);
    const panel = normalizedTaskId ? deps.panelsByTaskId.get(normalizedTaskId) : undefined;
    const safeRequestId = typeof requestId === "string" ? requestId.trim() : "";
    if (!panel || !scopeValid() || !normalizedTaskId || !safeRequestId || safeRequestId.length > 80) {
      return;
    }
    const task = displayRecord(normalizedTaskId);
    const preview = task
      ? readLoopCommunicationFilePreview(requestedPath, collectLoopCommunicationPreviewRoots(task))
      : { ok: false as const, path: typeof requestedPath === "string" ? requestedPath : "", error: "missing" as const };
    postToPanel(normalizedTaskId, {
      type: "loopGroupChatChat:communicationFile",
      requestId: safeRequestId,
      path: preview.path,
      ok: preview.ok,
      ...(preview.ok ? { html: preview.html } : { error: preview.error }),
    });
  };

  const resolveTask = async (arg?: unknown): Promise<LoopTaskRecord | null> => {
    const explicitTaskId = extractLoopGroupChatPanelTaskId(arg, deps);
    if (explicitTaskId) {
      const binding = deps.panelsByTaskId.get(explicitTaskId)?.binding;
      let task = displayRecord(explicitTaskId, binding);
      for (let attempt = 0; !task && attempt < 3; attempt += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        task = readAuthoritativeTask(explicitTaskId, deps.panelsByTaskId.get(explicitTaskId)?.binding ?? binding);
      }
      if (task) {
        return task;
      }
      deps.showWarningMessage(deps.t("loopGroupChatChat.taskMissing", { taskId: explicitTaskId }));
      return null;
    }

    const activeTaskId = deps.getActiveConversationTaskId();
    if (activeTaskId) {
      const activeTask = displayRecord(activeTaskId);
      if (activeTask) {
        return activeTask;
      }
    }

    const recentTasks = listRecentLoopGroupChatTasks(24, deps);
    if (recentTasks.length === 0) {
      return null;
    }
    if (recentTasks.length === 1) {
      return recentTasks[0] ?? null;
    }
    return deps.pickTask(recentTasks);
  };

  const present = async (
    task: LoopTaskRecord, focus: boolean, restoredPanel?: vscode.WebviewPanel, column?: vscode.ViewColumn,
  ): Promise<void> => {
    let panel = deps.panelsByTaskId.get(task.id);
    if (panel && restoredPanel) {
      if (restoredPanels.has(panel)) {
        const wasActive = restoredPanel.active;
        restoredPanel.dispose();
        if (!wasActive) return;
        restoredPanel = undefined;
        focus = true;
      } else {
        // A main-tab open may beat VS Code's lazy serializer. The persisted
        // editor wins; disposing the temporary panel releases its loading wait
        // and invalidates its in-flight callbacks through panelsByTaskId.
        deps.panelsByTaskId.delete(task.id);
        panel.dispose();
        panel = undefined;
      }
    }
    let reconnectSaved: PromiseLike<void> | undefined;
    if (!panel) {
      const taskId = task.id;
      const binding = { workspaceKey: task.workspaceKey, taskId, cli: task.cli, sessionId: task.sessionId ?? null };
      const storage = reconnectState;
      const reconnectToken = storage && task.schedulingMode !== "event_driven"
        && deps.groupChatRecovery?.workspaceKey() === task.workspaceKey ? randomUUID() : undefined;
      const key = reconnectKey(taskId);
      if (storage && reconnectToken) {
        reconnectSaved = storage.update(key, { token: reconnectToken, loopGroupChat: binding } satisfies ReconnectEntry);
      }
      panel = new LoopGroupChatPanel(deps.getExtensionUri(), {
        onMessage: (message) => {
          if (deps.panelsByTaskId.get(taskId) !== panel) return;
          void handleMessage(taskId, message, panel).catch((error) => { if (error !== obsoleteRequest) deps.showWarningMessage(error instanceof Error ? error.message : String(error)); });
        },
        onHistoryReady: () => { void refresh(taskId).catch(warnRefreshFailure); },
        onLoopPlusReviewPanelUpdate: (state, delivery) => {
          const projection = state.loopPlus?.ok ? state.loopPlus : undefined;
          const reviewIds = projection?.activeReviewEventIds?.length ? projection.activeReviewEventIds : projection
            ? [projection.currentReview?.eventId, ...projection.reviewQueue.map((item) => item.eventId)]
              .filter((eventId): eventId is string => Boolean(eventId))
            : [];
          const taskRef = loopPlusReviewTaskRef(taskId);
          const reviewRef = loopPlusReviewBatchRef(reviewIds);
          const activity = projection?.activity ?? "invalid";
          const parallelReviewPhase = projection?.parallelReviewPhase;
          const parallelReviewActive = parallelReviewPhase === "running";
          const signature = JSON.stringify([reviewRef, activity, parallelReviewPhase, projection?.parallelReviewProgress?.started, delivery]);
          if (lastParallelReviewPanelDiagnostics.get(taskId) === signature) return;
          if (lastParallelReviewPanelDiagnostics.size >= 128) {
            const oldestTaskId = lastParallelReviewPanelDiagnostics.keys().next().value;
            if (oldestTaskId) lastParallelReviewPanelDiagnostics.delete(oldestTaskId);
          }
          lastParallelReviewPanelDiagnostics.set(taskId, signature);
          deps.logEvent?.("loop-plus-clone-review-panel-state", {
            taskRef,
            ...(reviewRef ? { reviewRef } : {}),
            activity,
            parallelReviewActive,
            startedSlots: projection?.parallelReviewProgress?.started,
            plannedSlots: projection?.parallelReviewProgress?.slots,
            parallelReviewPhase,
            activeReviewEventCount: projection?.activeReviewEventIds?.length ?? 0,
            delivery,
          });
        },
        onDispose: () => {
          if (reconnectToken && storage?.get<ReconnectEntry>(key)?.token === reconnectToken) {
            void storage.update(key, undefined).then(undefined, () => undefined);
          }
          lastParallelReviewPanelDiagnostics.delete(taskId);
          const run = askRuns.get(taskId);
          if (run?.owner && run.owner === panel) {
            askRuns.delete(taskId);
            run.controller.abort();
            const thread = askThreads.get(taskId);
            if (thread?.running) askThreads.set(taskId, settleLoopAskTurn(thread, { now: Date.now(), noticeId: `panel-closed-${askSerial += 1}` }));
          }
          const currentPanel = deps.panelsByTaskId.get(taskId);
          if (currentPanel === panel) {
            deps.panelsByTaskId.delete(taskId);
          }
        },
      }, binding, reconnectToken);
      if (restoredPanel) restoredPanels.add(panel);
      deps.panelsByTaskId.set(task.id, panel);
    }
    const targetPanel = panel;
    if (task.schedulingMode !== "event_driven") classicPanels.add(targetPanel);
    const ready = targetPanel.showLoading(
      task.id,
      resolveLoopSchedulingMode(task.schedulingMode) === "event_driven",
      !focus,
      restoredPanel,
      column,
    );
    const pending = openingPanels.get(targetPanel);
    if (pending) return pending;
    const loadHistoryAfterFirstPaint = deps.readGroupChatHistory && task.schedulingMode === "event_driven";
    if (loadHistoryAfterFirstPaint && targetPanel.getState()) return refresh(task.id);
    const loading = (async () => {
      if (reconnectSaved) {
        try { await reconnectSaved; } catch { /* Opening the panel can continue without saving reconnect state. */ }
      }
      if (!await ready || deps.panelsByTaskId.get(task.id) !== targetPanel) return;
      try {
        if (loadHistoryAfterFirstPaint) {
          targetPanel.update(buildLoopGroupChatPanelState(task, deps, "snapshot", "deferred"));
          return;
        }
        await deps.prepareModelSwitchOptions?.(task);
        if (deps.panelsByTaskId.get(task.id) !== targetPanel) return;
        if (!renderRecord(task.id, targetPanel, task.workspaceKey, undefined,
          (runtimeInterruptedTask) => {
            void automaticallyResumeRestoredTask(runtimeInterruptedTask, targetPanel).catch(warnRefreshFailure);
          })) {
          targetPanel.showLoadingError("暂时无法读取原任务，请稍后刷新群聊。");
        }
      } catch (error) {
        if (deps.panelsByTaskId.get(task.id) === targetPanel) {
          targetPanel.showLoadingError(error);
          if (targetPanel.getState()) deps.showWarningMessage(String(error));
        }
      }
    })();
    openingPanels.set(targetPanel, loading);
    try {
      await loading;
    } finally {
      if (openingPanels.get(targetPanel) === loading) {
        openingPanels.delete(targetPanel);
        if (refreshAfterOpening.delete(targetPanel) && deps.panelsByTaskId.get(task.id) === targetPanel) {
          void refresh(task.id).catch(warnRefreshFailure);
        }
      }
    }
    if (resolveLoopSchedulingMode(task.schedulingMode) === "classic" && deps.panelsByTaskId.get(task.id) === targetPanel) {
      scheduleClassicReconciliationRetry(task.id, targetPanel);
    }
  };

  const open = async (arg?: unknown, options: { focus?: boolean } = {}): Promise<void> => {
    const task = await resolveTask(arg);
    if (task) await present(task, options.focus === true);
    else deps.showInformationMessage(deps.t("loopGroupChatChat.noTask"));
  };

  const registerReconnectCommand = (storage: vscode.Memento): vscode.Disposable => {
    reconnectState = storage;
    return vscode.commands.registerCommand(RECONNECT_CLASSIC_GROUP_CHAT_COMMAND, async (taskId: unknown, token: unknown) => {
      if (typeof taskId !== "string" || deps.normalizeTaskId(taskId) !== taskId
        || typeof token !== "string" || reconnectingTasks.has(taskId)) return;
      const entry = storage.get<ReconnectEntry>(reconnectKey(taskId));
      if (!entry || entry.token !== token) return;
      const workspaceKey = deps.groupChatRecovery?.workspaceKey();
      const binding = workspaceKey && readLoopGroupChatBinding(entry, workspaceKey);
      if (!binding || binding.taskId !== taskId) return;
      const tabs = vscode.window.tabGroups;
      const stale = tabs.activeTabGroup.activeTab;
      const title = classicGroupChatReconnectTabTitle(taskId, token);
      // The public tab input exposes its kind but has no panel handle. Match the
      // active editor against the title issued with this workspace credential.
      if (!stale || !(stale.input instanceof vscode.TabInputWebview)
        || (stale.input.viewType !== LOOP_GROUP_CHAT_VIEW_TYPE
          && stale.input.viewType !== `mainThreadWebview-${LOOP_GROUP_CHAT_VIEW_TYPE}`)
        || stale.label !== title
        || tabs.all.some(group => group.tabs.some(tab => tab !== stale && tab.label === title))) return;
      await reconnectStaleTab(taskId, token, stale, workspaceKey, true, true);
    });
  };

  const reconnectStaleTab = async (
    taskId: string,
    token: string,
    stale: vscode.Tab,
    workspaceKey: string,
    focus: boolean,
    reportFailure: boolean,
  ): Promise<void> => {
    const entry = reconnectState?.get<ReconnectEntry>(reconnectKey(taskId));
    const binding = workspaceKey && entry?.token === token
      ? readLoopGroupChatBinding(entry, workspaceKey) : null;
    if (!binding || binding.taskId !== taskId || reconnectingTasks.has(taskId)) return;
    const current = readAuthoritativeTask(taskId, binding);
    if (!current || current.schedulingMode === "event_driven" || hasRetiredDepartmentIdentity(current)) {
      if (reportFailure) deps.showWarningMessage("暂时无法确认原任务，群聊未重新连接。请稍后重试。");
      return;
    }
    if (deps.panelsByTaskId.has(taskId)) {
      await refresh(taskId);
      return;
    }
    reconnectingTasks.add(taskId);
    try {
      const tabs = vscode.window.tabGroups;
      if (tabs.all.flatMap(group => group.tabs.filter(tab => tab.label === stale.label)).length !== 1) return;
      if (!await tabs.close(stale, true) || deps.groupChatRecovery?.workspaceKey() !== workspaceKey) return;
      await present(current, focus, undefined, stale.group.viewColumn);
    } catch {
      if (reportFailure) deps.showWarningMessage("重新连接群聊失败，请稍后重试。");
    } finally {
      reconnectingTasks.delete(taskId);
    }
  };

  const reconnectOrphanedClassicGroupChats = async (): Promise<void> => {
    const storage = reconnectState;
    const workspaceKey = deps.groupChatRecovery?.workspaceKey();
    if (!storage || !workspaceKey) return;
    const tabs = vscode.window.tabGroups;
    const candidates: Array<{ taskId: string; token: string; tab: vscode.Tab }> = [];
    for (const key of storage.keys()) {
      if (!key.startsWith("classicLoopGroupChat.reconnect.")) continue;
      const taskId = key.slice("classicLoopGroupChat.reconnect.".length);
      const entry = storage.get<ReconnectEntry>(key);
      const binding = entry && readLoopGroupChatBinding(entry, workspaceKey);
      if (!binding || binding.taskId !== taskId || deps.normalizeTaskId(taskId) !== taskId) continue;
      const title = classicGroupChatReconnectTabTitle(taskId, entry.token);
      const matches = tabs.all.flatMap(group => group.tabs.filter(tab => tab.label === title
        && tab.input instanceof vscode.TabInputWebview
        && (tab.input.viewType === LOOP_GROUP_CHAT_VIEW_TYPE
          || tab.input.viewType === `mainThreadWebview-${LOOP_GROUP_CHAT_VIEW_TYPE}`)));
      if (matches.length === 1) candidates.push({ taskId, token: entry.token, tab: matches[0] });
    }
    for (const candidate of candidates) {
      if (deps.groupChatRecovery?.workspaceKey() !== workspaceKey || deps.panelsByTaskId.has(candidate.taskId)) continue;
      await reconnectStaleTab(candidate.taskId, candidate.token, candidate.tab, workspaceKey,
        candidate.tab.isActive === true, false);
    }
  };

  const readRestoredTaskResult = (binding: LoopGroupChatBinding): AuthoritativeTaskRead => {
    const snapshot = deps.readDisplaySnapshot?.(binding.taskId, binding);
    const boundSnapshot = taskMatchesBinding(snapshot, binding.taskId, binding) ? snapshot : null;
    // Loop+ terminal and paused editors historically paint their saved panel
    // snapshot immediately, then refresh persisted history after the first paint.
    if (boundSnapshot?.schedulingMode === "event_driven" && boundSnapshot.status !== "running") {
      return { task: boundSnapshot, unavailable: false };
    }
    // Prefer the persisted source for every mode. A display snapshot remains a
    // loading fallback while an identity transaction is settling, but it can
    // never authorize a continue operation by itself.
    const read = readAuthoritativeTaskResult(binding.taskId, binding);
    return read.unavailable ? { ...read, task: boundSnapshot } : read;
  };
  const automaticRestoreResumptions = new Set<string>();
  const canAutomaticallyResumeRestoredTask = (task: LoopTaskRecord): boolean => {
    if (task.status !== "stopped" || task.runtimeInterrupted !== true || task.userStopSource) return false;
    if (resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven") return true;
    if (!isLoopPlusWakeEnabled(task)) return false;
    const interruption = readLoopPlusInterruptionSource(task.loopPlusInterruption);
    if (interruption?.reason !== "runtime-interrupted"
      || task.loopPlusInterruptedAt === undefined
      || !isRecentLoopPlusInterruption(task.loopPlusInterruptedAt, Date.now())) return false;
    const originalTarget = deps.resolveMainPromptTarget(task, { createIfMissing: false });
    return Boolean(originalTarget?.tabId && originalTarget.cli === task.cli);
  };
  const automaticallyResumeRestoredTask = async (task: LoopTaskRecord, restoredPanel: LoopGroupChatPanel): Promise<void> => {
    if (!restoredPanels.has(restoredPanel) || !canAutomaticallyResumeRestoredTask(task)
      || automaticRestoreResumptions.has(task.id)) return;
    if (deps.groupChatRecovery && deps.groupChatRecovery.workspaceKey() !== task.workspaceKey) return;
    if (!restoredPanel.binding || !exactBindingMatches(task, task.id, restoredPanel.binding)
      || restoredPanel.getState()?.task.id !== task.id) return;
    automaticRestoreResumptions.add(task.id);
    logContinue("loop-group-chat-auto-resume-after-restore", {
      taskId: task.id,
      schedulingMode: resolveLoopSchedulingMode(task.schedulingMode),
    });
    await continueTask(task.id, undefined, undefined, { panel: restoredPanel });
  };
  const restore = (panel: vscode.WebviewPanel, state: unknown, workspaceKey: string): void => {
    const binding = readLoopGroupChatBinding(state, workspaceKey);
    const initialRead = binding && readRestoredTaskResult(binding);
    const observedTask = initialRead?.task;
    const observedWasRunning = observedTask?.status === "running";
    const checkedRead = binding && observedWasRunning
      ? readAuthoritativeTaskResult(binding.taskId, binding, true)
      : initialRead;
    const task = checkedRead?.task ?? (checkedRead?.unavailable ? observedTask : null);
    const reconciledRuntimeInterruption = checkedRead?.runtimeInterruptedNow === true;
    if (task) {
      void present(task, false, panel).then(async () => {
        if (!reconciledRuntimeInterruption) return;
        const restoredPanel = deps.panelsByTaskId.get(task.id);
        if (restoredPanel) await automaticallyResumeRestoredTask(task, restoredPanel);
      }).catch(warnRefreshFailure);
      return;
    }
    if (binding && checkedRead && !checkedRead.unavailable) {
      panel.dispose();
      deps.showWarningMessage("群聊无法恢复原任务，请确认任务 ID 和身份记录匹配。");
      return;
    }
    const recovery = deps.groupChatRecovery;
    const storedBinding = state && typeof state === "object" && "loopGroupChat" in state ? state.loopGroupChat : null;
    if (!workspaceKey || (!binding && (storedBinding != null || !recovery))) {
      panel.dispose();
      deps.showWarningMessage("群聊无法恢复原任务，请从原工作区的主任务标签重新打开群聊。");
      return;
    }
    let disposed = false;
    let presented = false;
    const listener = panel.onDidDispose(() => { disposed = true; });
    const current = () => !disposed && scopeValid() && (!recovery || recovery.workspaceKey() === workspaceKey);
    const recover = async (): Promise<void> => {
      let target = binding;
      if (target) {
        for (let attempt = 0; attempt < 3 && current(); attempt += 1) {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          if (!current()) return;
          const read = readRestoredTaskResult(target);
          const restored = read.task;
          if (restored && current()) {
            listener?.dispose();
            await present(restored, false, panel);
            presented = true;
            return;
          }
          if (!read.unavailable) break;
        }
      }
      while (current()) {
        if (!recovery) {
          deps.showWarningMessage("群聊暂时无法读取原任务，请确认任务记录可用后重试。");
          return;
        }
        const accepted = target
          ? await recovery.confirm(`暂时无法读取原任务 ${target.taskId}。${recovery.readIssue?.(target.taskId) ?? "请确认原任务记录可用后重试。"}`, "重试原任务")
          : await recovery.confirm("群聊缺少原任务绑定。可以从当前工作区选择要打开的任务。", "选择任务");
        if (!accepted || !current()) return;
        if (target) recovery.retryLock?.();
        if (!target) {
          const candidates = listLoopGroupChatTasks(deps, workspaceKey).sort((left, right) => right.updatedAt - left.updatedAt);
          if (!candidates.length) {
            deps.showInformationMessage("当前工作区没有可读取的任务，请确认已打开原工作区。");
            return;
          }
          const selected = await deps.pickTask(candidates);
          if (!selected || !current() || !candidates.includes(selected)) return;
          target = { workspaceKey, taskId: selected.id, cli: selected.cli, sessionId: selected.sessionId ?? null };
        }
        const restored = readRestoredTaskResult(target).task;
        if (restored && current()) {
          listener?.dispose();
          await present(restored, false, panel);
          presented = true;
          return;
        }
      }
    };
    void recover().catch(warnRefreshFailure).finally(() => {
      listener?.dispose();
      if (!disposed && !presented) panel.dispose();
    });
  };

  const refreshOpenPanelForTask = (taskId: string): void => {
    if (!deps.panelsByTaskId.has(taskId)) return;
    void refresh(taskId).catch(warnRefreshFailure);
  };

  const waitingPeerRefresh = new WeakSet<LoopGroupChatPanel>();
  // The normal refresh may reconcile and resume a task. Business progress
  // only patches the already bound panel's peer data.
  const refreshPeerCommunication = (scope: PeerScope): void => {
    const panel = deps.panelsByTaskId.get(scope.taskId);
    if (!panel || !scopeValid() || panel.binding?.workspaceKey !== scope.workspaceKey
      || panel.binding.taskId !== scope.taskId) return;
    const outstanding = openingPanels.get(panel) ?? pendingRefreshes.get(panel)?.done;
    if (outstanding) {
      if (waitingPeerRefresh.has(panel)) return;
      waitingPeerRefresh.add(panel);
      const settled = () => {
        waitingPeerRefresh.delete(panel);
        if (deps.panelsByTaskId.get(scope.taskId) === panel) refreshPeerCommunication(scope);
      };
      void outstanding.then(settled, settled).catch(() => undefined);
      return;
    }
    const state = panel.getState();
    if (!state || state.task.id !== scope.taskId) return;
    const peerCommunication = readBoundPeerCommunication(deps.readPeerCommunication, scope);
    if (!isDeepStrictEqual(state.peerCommunication, peerCommunication)) panel.update({ ...state, peerCommunication });
  };

  const refreshOpenPanels = (): void => {
    for (const taskId of deps.panelsByTaskId.keys()) void refresh(taskId).catch(warnRefreshFailure);
  };

  const buildMessageAction = (taskId: string, round?: number): ChatMessageAction => {
    return buildLoopGroupChatMessageAction(taskId);
  };

  return {
    open,
    restore,
    registerReconnectCommand,
    reconnectOrphanedClassicGroupChats,
    handleMessage,

    continueTask,
    switchModels,
    refresh,
    refreshOpenPanelForTask,
    refreshPeerCommunication,
    refreshOpenPanels,
    buildMessageAction,
    listGroupChatTasks: () => listLoopGroupChatTasks(deps),
  };
}
