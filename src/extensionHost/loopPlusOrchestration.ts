import { createLoopPlusReviewSlots } from "./loopPlusReviewSlots";
import { getLoopBlockerPauseIssue, isLoopBlockerSummary } from "../loopBlocker";
import type { LoopMainActivity } from "../loopConversationPresentation";
import { findConflict } from "../loopPlusSchedulerRules";
import { runningSubtaskTabsPrompt, type ReadRunningSubtaskTabs } from "../loopSubtaskActivity";
import { createLoopOrphanNoticeDrainer, loopOrphanNotice, orphanNoticePatch, type LoopOrphanNotice } from "../loopOrphanNotice";
import { LOOP_SUBTASK_STARTUP_GRACE_MS } from "../loopWaitWatchdog";
import type { BindingReporter } from "../interactive/codexReviewBindingTrace";
import { createHash, randomUUID } from "crypto";
import { t } from "../i18n";
import { rmSync } from "node:fs";
import { createLoopPlusDecisionDirectory, inspectLoopPlusDecisionSubmission } from "../loopPlusDecisionReceipt";
import { buildLoopBatchProgressPatch, buildLoopPlusBatchProgressPatch, countLoopProgressRequirements } from "../loopProgressEstimate";
import { isLoopPlusWakeEnabled, isRecentLoopPlusInterruption, LOOP_PLUS_AUTO_RECOVERY_HINT } from "../loopPlusInterruptionSource";
import { inspectLoopTaskIdentityOwnership } from "../loopTaskIdentityCatalog";
import { claimOrdinaryLaunch, projectLaunchReservations } from "../loopPlusLaunchReservation";
import { isDeepStrictEqual } from "util";
import type { FirstLoopMainExecution } from "./promptRunHandoff";
import {
  LoopPlusUpdateUnconfirmedError,
  classifyLoopPlusInterruption,
  readLoopPlusInterruptionSource,
  summarizeLoopPlusDispatchRejections,
  type LoopPlusInterruptionSource,
} from "./loopPlusDiagnostics";
import { isLoopMainStartupConfigLockTimeout, RUNTIME_CONFIG_LOCK_TIMEOUT } from "../loopMainFailure";
import { applyLoopModelRoutingToPrompt } from "../loopModelSwitch";
import { appendLoopSubtaskFailureEvidence, getLoopSubtaskFailureLines, normalizeLoopSubtaskFailure } from "../loopSubtaskFailure";
import { getLoopSubtaskDisplayTitle, normalizeLoopTaskId } from "../loopConversationPresentation";
import { setTimeout as waitForProbeRetry } from "node:timers/promises";
import { isRetryableCloneReviewProbe, type CloneReviewBindingDiagnosticReason, type CloneReviewMaterialVersion, type CloneReviewPhase, type CloneReviewProgress, type CloneReviewRoute } from "../loopplusclonereview";
import { loopSubtaskAutoCompactions } from "../loopSubtaskAutoCompact";
import type { LoopPlusReviewScope } from "../loopPlusReviewScope";
import { reviewPermitReady, reviewTaskReadFailure, type NativeReviewPermit } from "./loopPlusReviewPermit";
import {
  buildNextLoopMainAiFailureState,
  buildLoopMainAiFailureSummary,
  buildResetLoopMainAiFailureState,
  isLoopPlusMainFailureCode,
  loopPlusMainFailure,
} from "../loopMainFailure";
import { getErrorInfo, type ErrorInfo } from "../promptRetry";
import { isNonRetryableCodexThreadError } from "../interactive/codexThreadErrors";
import type { LoopAcceptanceCheck } from "../loopCompletionFields";
import { appendLoopGroupChatAcceptanceTime } from "../loopGroupChatAcceptance";
import {
  buildLoopPlusFinishEventId,
  compareLoopPlusRepairOrder,
  classifyLoopPlusFailedExecutionAcceptance,
  createLoopPlusScheduler,
  markLoopPlusExecutionCheckFailed,
  previewCloneReviewItems,
  selectParallelReviewItems,
  type LoopPlusDependencyBlock,
  type LoopPlusControlCommand,
  type LoopPlusControlResult,
  type LoopPlusExecutionOutcome,
  type LoopPlusExecutionRecord,
  type LoopPlusFinishResult,
  type LoopPlusScheduler,
  type LoopPlusSchedulerOptions,
  type LoopPlusSchedulerSnapshot,
  type LoopPlusSeenAttempt,
  type LoopPlusReviewItem,
  type LoopPlusReviewVerdict,
} from "../loopPlusScheduler";
import {
  buildLoopPlusAcceptanceFeedbackSection,
  buildLoopPlusLegacyRepairReport,
  listLoopPlusAcceptancePlanFeedbackItems,
} from "../loopPlusAcceptancePlan";
import { buildColdSplitPrompt, collectColdSplitRounds, readColdSplitDecision } from "./loopPlusColdSplit";
import { resolveLoopPlusControlledFields } from "./loopPlusControlMapping";
import { collectUnplannedRepairSplits, collectLoopPlusReviewHistory, collectLoopPlusSplitReviewIds, requiresLoopPlusRepairAnalysis, requiresLoopPlusRepairSplit } from "../loopPlusRepairAnalysis";
import { LOOP_PLUS_ACCEPTANCE_BATCH_MAX, parseLoopPlusDecisionForFrozenInput, resolveLoopRuntimeDecisionSubtaskMax, type LoopPlusControlDecision, type LoopPlusDecision, type LoopPlusDecisionFormatDiagnostic, type LoopPlusDecisionParseResult, type LoopPlusDecisionRejectionKind } from "../loopPlusDecision";
import type { LoopPlusNextStepPlan } from "../loopPlusNextStepPlan";
import {
  buildLoopPlusProtocolContinuationPrompt,
  readLoopPlusProtocolRecoveryFromSummary,
  LOOP_PLUS_PARENT_AUTHORITY_WITHHOLD_LIMIT,
  LOOP_PLUS_PROTOCOL_PAUSE_HEADING,
  readLoopPlusProtocolFailureFromSummary,
} from "../loopPlusProtocolRepair";
import {
  classifyLoopPlusResponse,
  loopPlusFrozenBatchKey,
  loopPlusInvocationKey,
  loopPlusProtocolBranchDiagnostic,
  loopPlusProtocolDiagnosticHint,
  loopPlusProtocolParseDiagnostic,
  readLoopPlusTerminalReasonCode,
  type LoopPlusProtocolBranchCode,
  type LoopPlusProtocolDiagnostic,
  type LoopPlusResponseShape,
} from "../loopPlusProtocolDiagnostics";
import {
  ORCHESTRATOR_CLARIFICATION_LIMIT,
  abortOrchestratorClarification,
  formatOrchestratorClarificationAnswer,
  loopClarificationScope,
  waitForOrchestratorClarification,
} from "../orchestratorClarification";
import type { HumanInteractionHistoryRecorder } from "../humanInteraction";
import type { CliName, ThinkingMode } from "../cli/types";
import { formatSubtaskRouteSummary, resolveLoopPlusRoleExecution } from "../subtaskCliRoute";
import { resolveStoredLoopSubtaskMode, type LoopSubtaskMode } from "../loopPlusSubtaskMode";
import type { LoopPlusTaskType } from "../loopTaskStore";
import { hasRetiredDepartmentIdentity } from "../retiredDepartmentIdentity";
import { readHumanInteractionTimeoutMs } from "../toolSettings";
import {
  hasPersistedRunningAttempts,
  mergeLoopTaskRecordPatch,
  withLoopPlusColdAttemptRecovery,
  normalizeLoopTaskRecord,
  normalizeLoopPlusProgressPercent,
  OrdinaryUpdateIdentityLockBusy,
  OrdinaryUpdateVersionChanged,
  type OrdinaryLoopTaskVersion,
  resolveLoopSchedulingMode,
  type LoopPlusAttemptCompletionReceipt,
  type LoopSchedulingMode,
  type LoopSubtaskDecision,
  type LoopSubtaskRecord,
  type LoopTaskRecord,
  type LoopTaskStoreReadOptions,
  type LoopTaskStatus,
} from "../loopTaskStore";
import { resolveLoopPlusAttemptOutcome } from "./loopPlusAttemptOutcome";
import { hasRetiredLoopPlusIdentity, sameLoopPlusMainParent } from "./loopPlusMainAdmission";
import {
  buildLoopPlusDecisionHelperPromptContext,
  buildLoopPlusMainModelPrompt,
  buildLoopPlusSubtaskModelPrompt,
  loopPlusAttemptReportInstructions,
  loopPlusDecisionHelperArgv,
  resolveLoopPlusDecisionHelperScriptPath,
  type LoopPlusMainPromptContext,
  type LoopPlusVerifiedCloneReviewEvidence,
} from "./loopPlusPromptBuilders";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION, usesLoopPlusAcceptanceCriteria } from "../loopPlusAcceptancePolicy";
import { reviewFromCloneReceipt, sameCloneReviewEvent, supportsLoopPlusCloneReview, CLONE_REVIEW_EVENT_MAX, CLONE_REVIEW_READY_TIMEOUT_MS,
  CLONE_REVIEW_SESSION_MAX, CLONE_REVIEW_TIME_MAX_MS, freezeCloneReviewRequest, type FrozenCloneReviewRequest } from "../loopplusclonereview";
import {
  LoopPlusCloneReviewIntegration,
  type LoopPlusCloneReviewGate,
  type LoopPlusFrozenCloneReviewBatch,
} from "./loopplusclonereviewintegration";
import type { CloneReviewTab, CloneReviewTabRun, VerifiedCloneReviewTransport, VerifyForkBinding } from "./loopplusclonereviewrunner";
import { CloneReviewDiagnostics, loopPlusReviewTaskRef, type ReviewDiagnosticReason, type ReviewDiagnosticSink } from "./loopplusclonereviewdiagnostics";
import type { LoopPlusSubtaskChatNotice } from "./loopPlusSubtaskChat";
import { createLoopPlusUserMessages } from "./loopPlusUserMessages";
import {
  normalizeLoopPlusAcceptancePlanSnapshotForStorage,
  type LoopPlusAcceptancePlanSnapshot,
} from "../loopPlusAcceptancePlan";
import {
  confirmedLoopPlusReviewIds,
  createLoopPlusDecisionStrategyRegistry,
  loopPlusAcceptanceSteps,
  loopPlusAcceptVerdicts,
  loopPlusDecisionStrategyFor,
  sameLoopPlusReportIds,
  sameLoopPlusReviewIds,
  type LoopPlusDecisionControlPlan,
  type LoopPlusDecisionWorkResult,
  type LoopPlusDecisionOutcome,
  type LoopPlusDecisionStrategyPort,
} from "./loopPlusDecisionStrategies";

export type { LoopPlusSupplementSubmission } from "./loopPlusUserMessages";

const LOOP_PLUS_ATTEMPT_ROUND = 1;
const LAUNCH_PERSIST_ATTEMPTS = 3;
const REVIEW_PROBE_MAX_RETRIES = 1;
const REVIEW_PROBE_RETRY_INTERVAL_MS = 1_000;
const LAUNCH_PERSIST_RETRY_DELAYS_MS = [100, 200];
const decisionCommitRetryDelaysMs = [100, 400, 1000];
const pauseCommitRetryDelaysMs = [100, 400, 1000, 2000, 5000, 10000, 30000];
const UNCONFIRMED_ATTEMPT_RESULT = "无法确认上次子任务执行结果，待主任务验收。请按任务、子任务和 attempt 身份检查已有报告和产物；若当前报告仅为空模板，请在本任务沟通目录按子任务 ID 查找原轮次报告，核对本次交付后决定通过或返工。";

export type LoopPlusPromptTarget = {
  tabId: string;
  cli: LoopTaskRecord["cli"];
  sessionId: string | null;
  loopTaskId?: string;
  loopSubtaskId?: string;
};

export type LoopPlusRunInput = {
  displayPrompt: string;
  modelPrompt?: string;
  loopPlusReviewScope?: LoopPlusReviewScope;
  /** 启动时确认的验收方案快照，写入任务记录后不再随模板编辑变化。 */
  loopPlusAcceptancePlan?: LoopPlusAcceptancePlanSnapshot;
  model?: string;
  loopMainModel?: string;
  loopSubtaskModel?: string;
  loopSubtaskCli?: CliName;
  loopSubtaskConfigId?: string;
  loopMainThinkingMode?: ThinkingMode;
  loopSubtaskThinkingMode?: ThinkingMode;
  loopSubtaskFrontendCli?: CliName;
  loopSubtaskFrontendConfigId?: string;
  loopSubtaskFrontendModel?: string;
  loopSubtaskFrontendThinkingMode?: ThinkingMode;
  loopSubtaskFullstackCli?: CliName;
  loopSubtaskFullstackConfigId?: string;
  loopSubtaskFullstackModel?: string;
  loopSubtaskFullstackThinkingMode?: ThinkingMode;
  loopSubtaskMode?: import("../loopPlusSubtaskMode").LoopSubtaskMode;
};

export type LoopPlusRunOptions = {
  resumeTaskId?: string | null;
  resumeCandidate?: LoopTaskRecord | null;
  resumeRequested?: boolean;
  resumeUserMessage?: string;
  wakeMainOnResume?: boolean;
  resumeMetadata?: (task: LoopTaskRecord) => Pick<Partial<LoopTaskRecord>, "modelRouting" | "originProfile" | "supplementalRequirements">;
  preserveLoopOrigin?: boolean;
  schedulingMode?: LoopSchedulingMode;
  sessionId?: string | null;
  newTaskExecutionSnapshot?: Pick<LoopTaskRecord, "modelRouting" | "originProfile" | "loopSubtaskMode">;
  firstMainExecution?: FirstLoopMainExecution;
};

export type LoopPlusRunResult = {
  handled: boolean;
  taskId: string | null;
  done: Promise<void | "ordinary-paused">;
  resumeSupplementCommitted?: true;
};

export type LoopPlusMainKind = "initial" | "review" | "closeout" | "continue" | "user";

export type LoopPlusMainRequest = {
  taskId: string;
  kind: LoopPlusMainKind;
  prompt: string;
  modelPrompt: string;
  /** Render the frozen prompt with this invocation's helper destination. Native recovery omits clone evidence. */
  renderDecisionPrompt?: (directory: string, includeCloneEvidence: boolean) => string;
  decisionReceiptDirectory?: string;
  reviewEventId: string | null;
  /** Eligible deliveries waiting on this native recovery turn. The turn consumes none of them. */
  reviewPermitEventIds?: readonly string[];
  reviewCreation?: Promise<void>;
  reviewEventIds?: string[];
  reportEventIds?: string[];
  reportOnly?: boolean;
  userMessageCount?: number;
  target: LoopPlusPromptTarget;
  firstMainExecution?: FirstLoopMainExecution;
  canSendAutoResumedMain?: () => boolean;
  interruptedNativeSessionId?: string;
};

export type LoopPlusMainHandle = {
  promise: Promise<string | null>;
  getReviewPermit?: () => NativeReviewPermit | undefined;
  abort: () => void;
  reconcileInactiveRunner?: () => void;
  hasStarted?: () => boolean;
  wasCancelled?: () => boolean;
  wasUnexpectedlyInterrupted?: () => boolean;
  getInterruptedNativeSessionId?: () => string | undefined;
};

export type LoopPlusAttemptRequest = {
  claimExecution?: (signal: AbortSignal) => Promise<boolean>;
  /** Continue the same open attempt after a host restart. */
  resumeAttempt?: boolean;
  dependsOn?: string[];
  continueFromSubtaskId?: string;
  taskId: string;
  subtaskId: string;
  attemptId: string;
  title: string;
  prompt: string;
  modelPrompt: string;
  freshSessionModelPrompt?: string;
  writeFiles: string[];
  conflictGroup?: string;
  communicationFile?: string;
  round: number;
  targetCli: LoopPlusPromptTarget["cli"];
  /** 本次实际执行使用的角色配置。general 使用主模型配置，仍是独立子任务。 */
  execution?: {
    role: "backend" | "frontend" | "general";
    configId: string | null;
    model?: string;
    thinkingMode?: ThinkingMode;
  };
};

export type LoopPlusAttemptResult = {
  reservationUnconfirmed?: true;
  outcome: Exclude<LoopPlusExecutionOutcome, "unconfirmed">;
  detail: string | null;
};

export type LoopPlusAttemptAbortOptions = {
  closeTab?: boolean;
  preparationFailed?: boolean;
};

export type LoopPlusAttemptHandle = {
  /** Resolves on this attempt's first nonempty assistant bubble, cancellation or termination. */
  startupFinished?: Promise<void>;
  promise: Promise<LoopPlusAttemptResult>;
  abort: (options?: LoopPlusAttemptAbortOptions) => void;
  readLostDiagnostics?: () => {
    tabId?: string; stage: string; stageElapsedMs: number; attemptElapsedMs: number;
    hostCpuMs: number;
  };
  /** Closes the completed Tab once its finish is committed and any Pi compaction has settled. */
  onCompleted?: () => Promise<void>;
  /** 准备和收尾仍算活动；已启动调用则以宿主执行所有权为准。 */
  isActive?: () => boolean;
  readLostOutcome?: () => LoopPlusAttemptResult | undefined;
};

export type CloneReviewOwner = Readonly<{
  taskId: string;
  target: Readonly<LoopPlusPromptTarget>;
  /** Captured when the host triggers this batch. Later preference changes apply to the next batch. */
  reviewEnabledAtTrigger?: true;
}>;

export type LoopPlusOrchestrationCloneReview = Readonly<{
  openReviewerTab?: (parentTabId: string, review: CloneReviewTabRun) => CloneReviewTab;
  diagnosticSink?: ReviewDiagnosticSink;
  needsRecoveryBinding?: (owner: CloneReviewOwner) => boolean;
  awaitRouteVerification?: (owner: CloneReviewOwner, reportDiagnostic?: BindingReporter, signal?: AbortSignal) => Promise<boolean | void>;
  observeVersion?: (request: Omit<FrozenCloneReviewRequest, "snapshot">, owner: CloneReviewOwner,
    reportDiagnostic?: (reason: ReviewDiagnosticReason) => void, eventIds?: readonly string[]) => Promise<CloneReviewMaterialVersion>;
  refreshRoute?: (owner: CloneReviewOwner, reportDiagnostic?: BindingReporter, signal?: AbortSignal,
    onVerified?: (binding: object) => void) => Promise<boolean>;
  readGate: (owner: CloneReviewOwner, report?: (reason: ReviewDiagnosticReason) => void) => LoopPlusCloneReviewGate;
  transport: { openVerifiedSession: (route: CloneReviewRoute, signal: AbortSignal, owner: CloneReviewOwner,
    reportDiagnostic?: BindingReporter<ReviewDiagnosticReason>, verifyForkBinding?: VerifyForkBinding) =>
    ReturnType<VerifiedCloneReviewTransport["openVerifiedSession"]> };
  readFrozenSnapshot: (request: Omit<FrozenCloneReviewRequest, "snapshot">, owner: CloneReviewOwner, report?: (reason: ReviewDiagnosticReason) => void) =>
    FrozenCloneReviewRequest["snapshot"] | undefined;
  isCurrent: (request: FrozenCloneReviewRequest, owner: CloneReviewOwner, reportDiagnostic?: (reason: ReviewDiagnosticReason) => void) => boolean;
  timeoutMs?: number;
}>;

export type LoopPlusOrchestrationDeps = {
  getRunningSubtaskTabs?: ReadRunningSubtaskTabs;
  cloneReview?: LoopPlusOrchestrationCloneReview;
  onParallelReviewActivityChange?: (taskId: string) => void;
  onProgressChange?: (taskId: string) => void;
  maxConcurrency?: number;
  launchDelayMs?: (lastLaunchAt: number | null, now: number) => number;
  decisionSubtaskMax?: (taskId?: string) => number;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
  getOpenTabCount?: () => number;
  hasActiveSubtasks?: (taskId: string) => boolean;
  hasRunningSubtaskTab?: (taskId: string, subtaskId: string, attemptId: string) => boolean;
  deliverOrphanNotice?: (task: LoopTaskRecord, notice: LoopOrphanNotice) => boolean | Promise<boolean>;
  hasActiveSubtask?: (taskId: string, subtaskId: string, attemptId: string) => boolean;
  readTask: (taskId: string, options?: LoopTaskStoreReadOptions) => LoopTaskRecord | null;
  activeWorkspaceKey?: () => string;
  /** Install directory of the extension that loaded this host. Not a workspace, task path, or scanned install. */
  loadedExtensionInstallPath?: () => string | null | undefined;
  createTask: (input: {
    cli: LoopPlusPromptTarget["cli"];
    rootPrompt: string;
    sessionId: string | null;
    snapshot: LoopPlusSchedulerSnapshot;
    prompt: LoopPlusRunInput;
    newTaskExecutionSnapshot?: Pick<LoopTaskRecord, "modelRouting" | "originProfile" | "loopSubtaskMode">;
  }) => LoopTaskRecord;
  updateTask: (taskId: string, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  commitOrdinaryRun?: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>, retainedStatus?: OrdinaryLoopTaskVersion["retainedStatus"]) => LoopTaskRecord | null;
  commitExplicitResume?: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  commitConfigLockResume?: LoopPlusOrchestrationDeps["updateTask"];
  appendMessage: (target: LoopPlusPromptTarget, message: string, taskId: string) => void;
  removeClarificationResponse?: (target: LoopPlusPromptTarget, taskId: string, response: string) => void;
  replaceDecisionReceipt?: (target: LoopPlusPromptTarget, taskId: string, reply: string, decisionJson: string) => void;
  appendCompletionMessages?: (target: LoopPlusPromptTarget, task: LoopTaskRecord) => void;
  onTaskCompleted?: (taskId: string) => void;
  runMain: (request: LoopPlusMainRequest) => LoopPlusMainHandle;
  readMainRecoveryTask?: (taskId: string) => LoopTaskRecord | null;
  durableWake?: {
    openMainTabs: () => ReadonlyMap<string, LoopPlusPromptTarget>;
    isTabBusy: (tabId: string) => boolean;
    tabActivity?: (tabId: string) => string | null;
    owns?: (taskId: string) => boolean;
    acquire: (taskId: string) => boolean;
    release: (taskId: string) => void;
    describeOwner?: (taskId: string) => { lockAgeMs?: number; holderPid?: number };
    commit: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  };
  logRecoveryDiagnostic?: (event: string, payload: Record<string, unknown>) => void;
  canAutoResumeMain?: (task: LoopTaskRecord, target: LoopPlusPromptTarget, nativeSessionId: string | undefined) => boolean;
  readPersistedAttemptOutcome?: (task: LoopTaskRecord, subtaskId: string, attemptId: string) => {
    outcome: "completed" | "failed" | "stopped"; detail: string | null;
  } | null;
  startAttempt: (request: LoopPlusAttemptRequest, parent?: LoopTaskRecord) => LoopPlusAttemptHandle;
  closeSubtaskTabs?: (taskId: string, subtaskId: string, attemptId?: string) => Promise<void>;
  archiveReviewerReport?: (taskId: string, eventId: string, body: string) => void;
  writeReviewReport?: (taskId: string, eventId: string, body: string) => string;
  prepareCommunication?: (task: LoopTaskRecord, subtask: LoopSubtaskRecord, round: number) => string | null;
  recordAttempt?: (input: {
    task: LoopTaskRecord;
    subtaskId: string;
    attemptId: string;
    outcome: LoopPlusExecutionOutcome;
    detail: string | null;
    communicationFile?: string;
  }) => void;
  appendSubtaskChat?: (target: LoopPlusPromptTarget, notice: LoopPlusSubtaskChatNotice) => void;
  appendAcceptancePlanChat?: (taskId: string, section: { heading: string; body: string }) => void;
  appendMainRetryChat?: (taskId: string, attempt: number, reason: string) => void;
  appendSupplementalRequirementToCommunication?: (task: LoopTaskRecord, requirement: string) => void;
  recordPause?: (task: LoopTaskRecord, message: string) => void;
  log?: (event: string, payload?: unknown) => void;
  revealClarification?: (taskId: string) => void;
  waitForClarification?: typeof waitForOrchestratorClarification;
  clarificationTimeoutMs?: () => number;
  recordInteractionHistory?: HumanInteractionHistoryRecorder;
};

type ControlPlan = {
  commands: LoopPlusControlCommand[];
  nextSeq: number;
  interruptedAttempts?: ReadonlyMap<string, string>;
};

type SubtaskMeta = {
  decision: LoopSubtaskDecision;
  communicationFile?: string;
  summary?: string;
  executionFailure?: string;
  executionStatus?: LoopSubtaskRecord["status"];
  lastStartedAt?: number;
};

export type LoopPlusLaunchGateResult = "ready" | "stop" | "pause" | "stale";

/** Evaluate one synchronous launch decision from a single scheduler snapshot. */
export function evaluateLoopPlusLaunchGate(input: {
  stopRequested: boolean;
  autoPaused: boolean;
  released: boolean;
  currentEpoch: number | undefined;
  epoch: number;
  mainGeneration: number;
  currentMainGeneration: number;
  hasAttempt: boolean;
  snapshot: () => LoopPlusSchedulerSnapshot;
  attemptId: string;
}): LoopPlusLaunchGateResult {
  if (input.stopRequested) return "stop";
  const snapshot = input.snapshot();
  if (snapshot.parentStopped) return "stop";
  if (input.autoPaused) return "pause";
  if (input.currentEpoch !== input.epoch || input.currentMainGeneration !== input.mainGeneration) return "stale";
  if (input.released || snapshot.completed) return "stale";
  if (!snapshot.running.some((item) => item.attemptId === input.attemptId) || input.hasAttempt) return "stale";
  return "ready";
}

type SubtaskProjectionState = {
  running: boolean;
  pending: boolean;
  attempt?: LoopPlusSeenAttempt;
};

function buildProjectedSubtask(
  subtaskId: string,
  meta: SubtaskMeta,
  previous: LoopSubtaskRecord | undefined,
  state: SubtaskProjectionState,
  updatedAt: number,
): LoopSubtaskRecord {
  const { attempt, running, pending } = state;
  const active = running
    ? meta.executionStatus === "blocked" ? "blocked" : "running"
    : pending
      ? "pending"
      : attempt?.disposition === "reviewed" && attempt.outcome === "completed" && attempt.acceptance === "passed"
        ? "completed"
        : meta.executionStatus ?? previous?.status ?? "pending";
  const lastStartedAt = typeof meta.lastStartedAt === "number" && Number.isFinite(meta.lastStartedAt)
    ? meta.lastStartedAt
    : previous?.lastStartedAt;
  return {
    id: subtaskId,
    title: meta.decision.title,
    prompt: meta.decision.prompt,
    continueFromSubtaskId: meta.decision.continueFromSubtaskId,
    dependsOn: [...(meta.decision.dependsOn ?? [])],
    ...((meta.decision.progressWeightPercent ?? previous?.progressWeightPercent) !== undefined
      ? { progressWeightPercent: meta.decision.progressWeightPercent ?? previous?.progressWeightPercent }
      : {}),
    ...(previous?.executionSession ? { executionSession: previous.executionSession } : {}),
    ...(previous?.repairSource ? { repairSource: previous.repairSource } : {}),
    conflictGroup: meta.decision.conflictGroup,
    writeFiles: meta.decision.writeFiles,
    ...(meta.decision.taskType ? { taskType: meta.decision.taskType } : {}),
    ...(meta.decision.codingDelivery ? { codingDelivery: true } : {}),
    ...(meta.decision.requiresAcceptance !== undefined
      ? { requiresAcceptance: meta.decision.requiresAcceptance }
      : {}),
    status: active,
    summary: attempt?.repairDiscardReason ? `主任务已废弃返修。原因：${attempt.repairDiscardReason}` : meta.summary ?? previous?.summary,
    ...(active === "blocked" && meta.executionFailure ? { executionFailure: meta.executionFailure } : {}),
    communicationFile: meta.communicationFile ?? previous?.communicationFile,
    ...(typeof lastStartedAt === "number" && Number.isFinite(lastStartedAt) ? { lastStartedAt } : {}),
    updatedAt,
  };
}

/** Project one persisted task record without enumerating or materializing other metadata entries. */
export function projectLoopPlusSubtaskRecord(
  metaById: ReadonlyMap<string, SubtaskMeta>,
  subtaskId: string,
  existing: readonly LoopSubtaskRecord[],
  snapshot: LoopPlusSchedulerSnapshot,
  updatedAt: number,
): LoopSubtaskRecord {
  const previous = existing.find((item) => item.id === subtaskId);
  const meta = metaById.get(subtaskId);
  if (!meta) return previous ?? { id: subtaskId, title: subtaskId, status: "running", updatedAt };
  let attempt: LoopPlusSeenAttempt | undefined;
  for (let index = snapshot.seenAttempts.length - 1; index >= 0; index -= 1) {
    const candidate = snapshot.seenAttempts[index];
    if (candidate?.subtaskId === subtaskId) { attempt = candidate; break; }
  }
  return buildProjectedSubtask(subtaskId, meta, previous, {
    running: snapshot.running.some((item) => item.subtaskId === subtaskId),
    pending: snapshot.pending.some((item) => item.subtaskId === subtaskId),
    attempt,
  }, updatedAt);
}

/** Batch persistence projection; shares the exact field mapper with single-item launch projection. */
export function projectLoopPlusSubtaskRecords(
  metaById: ReadonlyMap<string, SubtaskMeta>,
  existing: readonly LoopSubtaskRecord[],
  snapshot: LoopPlusSchedulerSnapshot,
  updatedAt: () => number,
): LoopSubtaskRecord[] {
  const byId = new Map(existing.map((subtask) => [subtask.id, subtask]));
  const running = new Set(snapshot.running.map((item) => item.subtaskId));
  const pending = new Set(snapshot.pending.map((item) => item.subtaskId));
  const latest = new Map(snapshot.seenAttempts.map((attempt) => [attempt.subtaskId, attempt]));
  metaById.forEach((meta, subtaskId) => {
    byId.set(subtaskId, buildProjectedSubtask(subtaskId, meta, byId.get(subtaskId), {
      running: running.has(subtaskId),
      pending: pending.has(subtaskId),
      attempt: latest.get(subtaskId),
    }, updatedAt()));
  });
  return Array.from(byId.values());
}

type InFlightAttempt = {
  subtaskId: string;
  attemptId: string;
  abort: (options?: LoopPlusAttemptAbortOptions) => void;
  settled: boolean;
  readLostDiagnostics?: LoopPlusAttemptHandle["readLostDiagnostics"];
  isActive?: () => boolean;
  readLostOutcome?: () => LoopPlusAttemptResult | undefined;
};

type AttemptFinish = LoopPlusAttemptCompletionReceipt & {
  outcome: LoopPlusExecutionOutcome;
  onCompleted?: () => Promise<void>;
};

type FinishDelivery = {
  input: AttemptFinish;
  parent: LoopTaskRecord | null;
  retries: number;
  reported: boolean;
  stage: "parent-read" | "receipt-write" | "event-write";
  startedAt: number;
  wake?: () => void;
};

type MainStep = {
  coldSplit?: { event: LoopPlusReviewItem; repairRound: number };
  parallelReviewPhase?: CloneReviewPhase;
  parallelReviewResults?: LoopPlusMainPromptContext["parallelReviewResults"];
  kind: LoopPlusMainKind;
  progressRequirementCount?: number;
  parallelReviewProgressPercent?: number;
  interruptedAttempts?: ReadonlyMap<string, string>;
  reportOnly?: true;
  allowParallelReview?: boolean;
  parallelReviewFailure?: string;
  eventId: string | null;
  eventIds: string[];
  acceptancePolicyVersion?: import("../loopPlusAcceptancePolicy").LoopPlusAcceptancePolicyVersion;
  frozenReviewOutcomes?: import("../loopPlusDecision").LoopPlusFrozenReviewOutcome[];
  reviewSubtasks?: readonly { eventId: string; subtaskId: string }[];
  reviewHistory?: ReturnType<typeof collectLoopPlusReviewHistory>;
  /** 兄弟事件结算后，供主模型仅对剩余冻结事件复用的已核验 reviewer 报告。 */
  verifiedCloneReviewEvidence?: readonly LoopPlusVerifiedCloneReviewEvidence[];
  splitReviewEventIds?: string[];
  reportEventIds: string[];
  userMessageCount: number;
  reviewDependencyBlocks?: LoopPlusDependencyBlock[];
  reviewSelection?: { scheduler: LoopPlusScheduler; seq: number };
  visibleReviewCount?: number;
  offeredStatuses?: readonly LoopPlusDecision["status"][];
  cloneReview?: CloneReviewBatch;
  reviewRunning?: boolean;
  deferredDecision?: LoopPlusDecisionParseResult;
  reviewProgress?: () => CloneReviewProgress | undefined;
  refreshReview?: boolean;
  restoreReviewBinding?: boolean;
  retriedMissingBinding?: boolean;
};

type CloneReviewBatch = {
  finalReports: boolean;
  batch: Readonly<LoopPlusFrozenCloneReviewBatch>;
  abort: AbortController;
  start: () => Promise<void>;
  confirmReports?: () => Promise<void>;
  phase: () => CloneReviewPhase;
  readEvidence: () => readonly LoopPlusVerifiedCloneReviewEvidence[] | undefined;
};

type InterruptedMain = {
  interruptedAt: number;
  step: MainStep;
  target: LoopPlusPromptTarget;
  request: LoopPlusMainRequest;
  acceptancePlanEpoch: number;
  nativeSessionId?: string;
  generation: number;
  sendAdmitted: boolean;
};

type Lifecycle = {
  promise: LoopPlusRunResult["done"];
  resolve: (result?: "ordinary-paused") => void;
  settled: boolean;
};

type ParentRuntime = {
  releaseMainReviewCreation?: () => void;
  notifiedParallelAttempts?: Set<string>;
  taskId: string;
  ordinary: boolean;
  cli: LoopPlusPromptTarget["cli"];
  target: LoopPlusPromptTarget;
  prompt: LoopPlusRunInput;
  resumedBlockerSummary?: string;
  scheduler: LoopPlusScheduler;
  createScheduler: (options: LoopPlusSchedulerOptions) => LoopPlusScheduler;
  meta: Map<string, SubtaskMeta>;
  attempts: Map<string, InFlightAttempt>;
  finishes: Map<string, FinishDelivery>;
  attemptSeq: number;
  lastLaunchAt: number | null;
  consumer: Promise<void> | null;
  autoPaused: boolean;
  pendingPause?: PendingPause;
  pauseRetryScheduled?: boolean;
  consumerDecisionKind?: MainStep["kind"];
  consumerFailureStage?: string;
  supplementCommitBlocked: boolean;
  pauseStatus: Extract<LoopTaskStatus, "needs-review" | "error">;
  stopRequested: boolean;
  stopping: boolean;
  initialPromptDone: boolean;
  forcePrompt: boolean;
  closeoutBudget: number;
  protocolFailureCount: number;
  mainRetryNoticeCount: number;
  protocolFailureReason: string | null;
  protocolRecovery: ReturnType<typeof readLoopPlusProtocolRecoveryFromSummary>;
  currentMain: LoopPlusMainHandle | null;
  currentMainRequest: LoopPlusMainRequest | null;
  currentMainStep: MainStep | null;
  interruptedMain: InterruptedMain | null;
  claimedMainRecovery: InterruptedMain | null;
  preparingMain?: FirstLoopMainExecution;
  /** 未确认批次的请求快照；重试和暂停恢复不得混入后到事件或消息。 */
  reviewStep: MainStep | null;
  queuedReviewStep: MainStep | null;
  acquireReviewSlot: ReturnType<typeof createLoopPlusReviewSlots>;
  reviewAdmission?: AbortController;
  reportStep: MainStep | null;
  /** 宿主重建前已经存在的事件按冻结批次恢复，不重新开放派发优先机会。 */
  coldSplitRounds: Map<string, number>;
  checkRecoveryBinding: boolean;
  nativeReviewPermit?: NativeReviewPermit & { generation: number; planEpoch: number };
  permitIssueEventId?: string;
  launching: Set<string>;
  /** Unstarted reservations, including cold attempts, retried after a confirmed commit. */
  unstartedLaunchRecovery: Set<string>;
  coldAttemptRecovery: Set<string>;
  launchEpoch: Map<string, number>;
  startupReleases: Map<string, () => void>;
  mainGeneration: number;
  /** 群聊修改验收方案时递增；进行中的验收据此丢弃旧提示并重问。 */
  acceptancePlanEpoch: number;
  /** 最近一次身份匹配的父任务记录。续跑暂时读不到时，提示继续用它，不能当成可提交的权威状态。 */
  verifiedParentContext: LoopTaskRecord | null;
  pendingMainFailure?: { parent: LoopTaskRecord; code: string; message: string; at: number };
  wakeMainOnWatchdog?: () => void;
  retryCompletion?: { paused: LoopTaskRecord; decision: LoopPlusDecision; step: MainStep };
  authorityWithholdCount: number;
  pumpRequested: boolean;
  reviewWait: { scheduler: LoopPlusScheduler; seq: number; reason: "dependency" | "live-work" } | null;
  recoveringWait: boolean;
  released: boolean;
  decomposing: boolean;
  completionPatch: Partial<LoopTaskRecord> | null;
  lifecycle: Lifecycle;
};

export const LOOP_PLUS_CONSUMER_FAILURE_SUMMARY = "主任务执行意外中断，已完成的子任务结果仍保留。请在群聊查看最近进展后点击“继续执行”；若再次中断，请先确认工作区可写且网络正常后再继续。";

function findRepairReviewSource(history: readonly LoopPlusSeenAttempt[], currentIndex: number, continuesSelf: boolean) {
  let index = currentIndex;
  while (index > 0 && history[index].replacesAttemptId === history[index - 1].attemptId) index--;
  if (index < 1) return undefined;
  const origin = history[index];
  const previous = history[index - 1];
  const isRepair = origin.repairOfAttemptId ? origin.repairOfAttemptId === previous.attemptId : continuesSelf;
  return isRepair && previous.acceptance === "failed" && !previous.noRepairReason && !previous.repairDiscardReason ? previous : undefined;
}

export function resolveLoopPlusPauseFinalSummary(
  status: "needs-review" | "error",
  message: string,
  finalSummary?: string,
): string | undefined {
  const consumerFailure = status === "error" && message === "loop-plus-consumer-failed";
  return finalSummary ?? (consumerFailure ? LOOP_PLUS_CONSUMER_FAILURE_SUMMARY : undefined);
}

export function resolveLoopPlusEntry(
  existing: { schedulingMode?: unknown } | null | undefined,
  requested: unknown,
): "event_driven" | "classic" {
  if (existing) {
    return resolveLoopSchedulingMode(existing.schedulingMode) === "event_driven"
      ? "event_driven"
      : "classic";
  }
  return requested === "event_driven" ? "event_driven" : "classic";
}

type DecisionTaskStore = Pick<LoopPlusOrchestrationDeps, "readTask" | "updateTask">;

function ordinaryDecisionStore(receipt: { current: LoopTaskRecord }, commit: NonNullable<LoopPlusOrchestrationDeps["commitOrdinaryRun"]>): DecisionTaskStore {
  return {
    readTask: id => id === receipt.current.id ? receipt.current : null,
    updateTask: (id, patch) => {
      if (id !== receipt.current.id) return null;
      const saved = commit(receipt.current, patch);
      if (saved) receipt.current = saved;
      return saved;
    },
  };
}

function mainFailureBlocker(code: string | undefined): Pick<LoopTaskRecord, "loopPlusBlockerKind"> {
  return code === "LOOP_PLUS_RUN_UNCONFIRMED" ? { loopPlusBlockerKind: "admin_required" } : {};
}

function pausedBusinessBlockerSummary(task: LoopTaskRecord): string | undefined {
  return task.status === "needs-review" && isLoopBlockerSummary(task.finalSummary) ? task.finalSummary : undefined;
}

type PendingPause = {
  status: Extract<LoopTaskStatus, "needs-review" | "error">;
  message: string;
  patch: Partial<LoopTaskRecord>;
  store: DecisionTaskStore;
  parent: LoopTaskRecord | null;
  attempt?: number;
};

export function createLoopPlusOrchestrationHost(deps: LoopPlusOrchestrationDeps) {
  function updateTask(taskId: string, patch: Partial<LoopTaskRecord>, write = deps.updateTask, stage = "task-update"): LoopTaskRecord {
    const updated = write(taskId, patch);
    if (!updated) {
      if (write === deps.updateTask) {
        let busy = false;
        try {
          deps.readTask(taskId, { onUnavailable: (reason) => { busy = reason === "identity-lock-present"; } });
        } catch {
          busy = false;
        }
        if (busy) throw new OrdinaryUpdateIdentityLockBusy(stage);
      }
      throw new LoopPlusUpdateUnconfirmedError(taskId, stage);
    }
    return updated;
  }

  function logPersistenceFailure(taskId: string, stage: string, error: unknown, runtime?: ParentRuntime, attemptId?: string): void {
    const snapshot = runtime?.scheduler.snapshot();
    deps.log?.("loop-plus-persist-failed", {
      taskId, attemptId, stage,
      reason: error instanceof OrdinaryUpdateIdentityLockBusy ? "identity-lock-present"
        : error instanceof LoopPlusUpdateUnconfirmedError ? "update-unconfirmed" : "exception",
      errorType: error instanceof Error ? error.name : "non-error",
      phase: snapshot?.phase,
      schedulerSeq: snapshot?.seq,
      runningCount: snapshot?.running.length,
      pendingCount: snapshot?.pending.length,
      reviewCount: snapshot ? snapshot.reviewQueue.length + Number(snapshot.currentReview !== null) : undefined,
    });
  }

  const runtimes = new Map<string, ParentRuntime>();
  // All Loop+ parents in this window create worker tabs through the same queue.
  const startupQueue: Array<(() => Promise<void>) | undefined> = [];
  let startupHead = 0;
  let startupBatchActive = false;
  const manualStops = new Map<string, NonNullable<LoopTaskRecord["userStopSource"]>>();
  const publishingResumes = new Set<ParentRuntime>();
  const interruptedSubtaskResumeRequests = new Set<string>();
  const decisionStrategies = createLoopPlusDecisionStrategyRegistry();
  const now = deps.now ?? (() => Date.now());
  const recoveryDiagnosticTimes = new Map<string, number>();
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  }));
  const launchDelayMs = deps.launchDelayMs ?? (() => 0);
  const decisionSubtaskMax = (taskId?: string) => resolveLoopRuntimeDecisionSubtaskMax(deps.decisionSubtaskMax?.(taskId));
  const maxConcurrency = (taskId?: string) => deps.maxConcurrency ?? decisionSubtaskMax(taskId);
  const commitOrdinaryRun = deps.commitOrdinaryRun;
  const { submitUserMessage, submitSupplementalRequirement, submitIdleSupplement, blockSupplementCommit } =
    createLoopPlusUserMessages<ParentRuntime>({
      getRuntime: taskId => runtimes.get(taskId),
      readTask: taskId => deps.readTask(taskId),
      updateTask,
      commitOrdinaryRun: commitOrdinaryRun?.bind(deps),
      writeIdleTask: (taskId, patch) => deps.updateTask(taskId, patch),
      maxConcurrency,
      now,
      requestPump,
      armLifecycle,
      supersedeMainRecovery,
      appendSupplementalRequirementToCommunication: deps.appendSupplementalRequirementToCommunication?.bind(deps),
      log: deps.log?.bind(deps),
    });
  function logRecoveryDiagnostic(event: string, payload: Record<string, unknown>, key: string): void {
    const at = now();
    const previous = recoveryDiagnosticTimes.get(key);
    if (previous !== undefined && at - previous < 15 * 60 * 1000) return;
    recoveryDiagnosticTimes.set(key, at);
    if (recoveryDiagnosticTimes.size > 2048) {
      const oldest = recoveryDiagnosticTimes.keys().next().value;
      if (oldest) recoveryDiagnosticTimes.delete(oldest);
    }
    (deps.logRecoveryDiagnostic ?? deps.log)?.(event, payload);
  }

  function tryRun(input: LoopPlusRunInput, target: LoopPlusPromptTarget, options: LoopPlusRunOptions = {}): LoopPlusRunResult {
    const resumeTaskId = normalizeLoopTaskId(options.resumeTaskId);
    const identityOwnership = resumeTaskId ? inspectLoopTaskIdentityOwnership(resumeTaskId) : null;
    if ("beforeInitialPump" in options || identityOwnership === "department-owned") {
      return { handled: true, taskId: resumeTaskId, done: Promise.resolve() };
    }
    const candidate = options.resumeCandidate;
    const candidateMatchesTarget = Boolean(candidate && resumeTaskId && candidate.id === resumeTaskId
      && typeof deps.activeWorkspaceKey === "function" && candidate.workspaceKey === deps.activeWorkspaceKey() && candidate.cli === target.cli
      && candidate.sessionId === target.sessionId && target.sessionId !== null
      && identityOwnership === "ordinary"
      && resolveLoopPlusEntry(candidate, options.schedulingMode) === "event_driven"
      && !invalidSnapshotReason(candidate) && !hasRetiredLoopPlusIdentity(candidate));
    let unavailableReason: string | undefined;
    const existing = resumeTaskId ? deps.readTask(resumeTaskId, {
      skipLegacyMigration: true,
      onUnavailable: reason => { unavailableReason = reason; },
    }) : null;
    if (existing && hasRetiredDepartmentIdentity(existing)) {
      deps.log?.("loop-plus-retired-task-refused", { taskId: existing.id });
      return { handled: true, taskId: null, done: Promise.resolve() };
    }
    const allowStaleOrdinaryFallback = Boolean(!existing && resumeTaskId && candidateMatchesTarget
      && unavailableReason === "task-not-found" && options.resumeRequested === true
      && options.preserveLoopOrigin !== true && !options.firstMainExecution
      && !isLoopMainStartupConfigLockTimeout(candidate!));
    if (resumeTaskId && (!existing || existing.id !== resumeTaskId || hasRetiredLoopPlusIdentity(existing))
      && !allowStaleOrdinaryFallback) {
      return { handled: true, taskId: resumeTaskId, done: Promise.resolve() };
    }
    if (resolveLoopPlusEntry(existing ?? (allowStaleOrdinaryFallback ? candidate : null), options.schedulingMode) !== "event_driven") {
      return { handled: false, taskId: null, done: Promise.resolve() };
    }
    if (existing) {
      if (existing.loopPlusBlockerKind === "admin_required" && !options.resumeRequested) {
        return { handled: true, taskId: existing.id, done: Promise.resolve() };
      }
      const invalid = invalidSnapshotReason(existing);
      if (invalid) {
        if (!options.firstMainExecution) rejectSnapshot(existing, invalid);
        return { handled: true, taskId: existing.id, done: Promise.resolve() };
      }
      const runtime = ensureRuntime(existing, target, input, Boolean(options.firstMainExecution), options.resumeRequested);
      if (options.resumeRequested) manualStops.delete(existing.id);
      if (options.firstMainExecution) {
        supersedeMainRecovery(runtime);
        const execution = options.firstMainExecution;
        pump(runtime, execution, options.resumeUserMessage);
        const preparingConsumer = runtime.consumer;
        return { handled: true, taskId: runtime.taskId, done: execution.admission.then(({ kind }) =>
          kind === "admitted" ? runtime.lifecycle.promise : preparingConsumer ?? undefined) };
      }
      if (runtime.scheduler.snapshot().completed) {
        if (runtime.completionPatch) {
          try {
            persist(runtime, runtime.completionPatch);
            runtime.completionPatch = null;
          } catch (error) {
            logPersistenceFailure(runtime.taskId, "completion-retry", error, runtime);
            settle(runtime);
            return { handled: true, taskId: runtime.taskId, done: runtime.lifecycle.promise };
          }
          try {
            deps.appendMessage(runtime.target, "loop-plus-completed", runtime.taskId);
          } catch (error) {
            deps.log?.("loop-plus-completion-message-failed", {
              taskId: runtime.taskId,
              error: errorText(error),
            });
          }
          appendCompletionMessages(runtime);
          notifyTaskCompleted(runtime);
        }
        const done = runtime.lifecycle.promise;
        releaseRuntime(runtime);
        return { handled: true, taskId: runtime.taskId, done };
      }
      let resumeSupplementCommitted: true | undefined;
      if (options.resumeRequested === true) {
        const resumeMessage = options.resumeUserMessage?.trim();
        const retained = runtime.retryCompletion?.paused;
        if (retained && (resumeMessage || existing.status !== "error" || retained.updatedAt !== existing.updatedAt
          || !sameLoopPlusMainParent(retained, existing))) runtime.retryCompletion = undefined;
        if (resumeMessage) {
          try {
            commitResumeWithSupplement(runtime, resumeMessage, options.resumeMetadata);
            resumeSupplementCommitted = true;
          } catch (error) {
            blockSupplementCommit(runtime);
            logPersistenceFailure(runtime.taskId, "resume-supplement", error, runtime);
            return { handled: true, taskId: runtime.taskId, done: runtime.lifecycle.promise };
          }
        } else {
          continueParent(runtime, options);
        }
        if (interruptedSubtaskResumeRequests.has(runtime.taskId)) {
          resumeInterruptedSubtasks(runtime.taskId);
        } else if (runtime.ordinary) {
          relaunchUnstartedLaunchRecovery(runtime);
        }
      } else if (!runtime.lifecycle.settled) {
        if (
          runtime.autoPaused
          && !runtime.stopRequested
          && !runtime.scheduler.snapshot().parentStopped
          && runtime.scheduler.snapshot().running.length === 0
        ) {
          settle(runtime);
        } else {
          pump(runtime);
        }
      }
      return { handled: true, taskId: runtime.taskId, done: runtime.lifecycle.promise, resumeSupplementCommitted };
    }
    if (options.resumeRequested === true && options.preserveLoopOrigin === true) {
      return { handled: false, taskId: null, done: Promise.resolve() };
    }
    const created = createParent(input, target, options.sessionId ?? target.sessionId, options.newTaskExecutionSnapshot);
    pump(created);
    return { handled: true, taskId: created.taskId, done: created.lifecycle.promise };
  }

  function stopParent(taskId: string, source?: LoopTaskRecord["userStopSource"]): void {
    const normalized = normalizeLoopTaskId(taskId);
    if (!normalized) {
      return;
    }
    if (source) manualStops.set(normalized, source);
    const runtime = runtimes.get(normalized);
    if (!runtime) {
      const task = deps.readTask(normalized);
      if (!task || hasRetiredLoopPlusIdentity(task) || resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven") {
        return;
      }
      if (task.status === "completed") { manualStops.delete(normalized); return; }
      if (deps.durableWake && !deps.durableWake.acquire(normalized)) {
        if (source) recordStopIntent(task, source);
        return;
      }
      try { stopStoredParent(task, source); }
      finally { if (!manualStops.has(normalized)) deps.durableWake?.release(normalized); }
      return;
    }
    runtime.pendingPause = undefined;
    stopRuntime(runtime, source);
  }

  function recordStopIntent(task: LoopTaskRecord, source: NonNullable<LoopTaskRecord["userStopSource"]>): void {
    const retained = task.status === "running" || task.status === "completed" ? undefined : task.status;
    const patch: Partial<LoopTaskRecord> = { userStopSource: source, finalSummary: stopSummary(source) };
    if (task.status === "running") patch.status = "stopped";
    const saved = deps.commitOrdinaryRun ? deps.commitOrdinaryRun(task, patch, retained) : updateTask(task.id, patch);
    if (saved?.userStopSource) manualStops.delete(task.id);
  }

  function stopSummary(source?: LoopTaskRecord["userStopSource"]): string {
    return source ? `用户已从${source === "group-chat" ? "群聊" : "AI 面板"}中止主任务。` : `主任务执行已中断。${LOOP_PLUS_AUTO_RECOVERY_HINT}`;
  }

  function stopStoredParent(task: LoopTaskRecord, source?: LoopTaskRecord["userStopSource"]): void {
    const invalid = invalidSnapshotReason(task);
    if (invalid) {
      if (source) recordStopIntent(task, source);
      else rejectSnapshot(task, invalid);
      return;
    }
    const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    const stopped = scheduler.stopParent();
    if (!stopped.stopped) {
      if (source) recordStopIntent(task, source);
      return;
    }
    const recovered = new Map<string, LoopPlusAttemptCompletionReceipt>();
    replayCompletionReceipts(scheduler, task, (receipt) => recovered.set(receipt.subtaskId, receipt));
    const snapshot = scheduler.snapshot();
    const interrupted = new Set(snapshot.running.map(attempt => attempt.subtaskId));
    const subTasks = task.subTasks.map((subtask) => {
      const receipt = recovered.get(subtask.id);
      if (receipt) return { ...subtask, status: "completed" as const,
        summary: receipt.detail ?? subtask.summary, executionFailure: undefined, updatedAt: now() };
      return interrupted.has(subtask.id) ? { ...subtask, status: "blocked" as const, updatedAt: now() } : subtask;
    });
    const receipts = task.loopPlusAttemptCompletionReceipts?.filter(receipt =>
      recovered.get(receipt.subtaskId)?.attemptId !== receipt.attemptId);
    const updatedTask = updateTask(task.id, {
      status: "stopped",
      runtimeInterrupted: undefined,
      ...(source ? { userStopSource: source } : {}),
      loopPlusNextStepPlan: undefined,
      finalSummary: stopSummary(source),
      schedulingMode: "event_driven",
      loopPlus: snapshot,
      activeSubtaskId: snapshot.running[0]?.subtaskId ?? null,
      activeSubtaskIds: snapshot.running.map((attempt) => attempt.subtaskId),
      subTasks,
      ...(task.loopPlusAttemptCompletionReceipts ? {
        loopPlusAttemptCompletionReceipts: receipts?.length ? receipts : undefined,
      } : {}),
      updatedAt: now(),
    });
    if (updatedTask.userStopSource) manualStops.delete(task.id);
  }

  function notifySubtaskContinuation(
    taskId: string,
    subtaskId: string,
    outcome: LoopPlusExecutionOutcome,
    detail?: string | null,
    recovery?: { target: LoopPlusPromptTarget; input: LoopPlusRunInput },
    onCompleted?: () => Promise<void>,
    attemptId?: string,
  ): boolean {
    function skip(reason: string): false {
      deps.log?.("loop-plus-subtask-close-decision", { taskId, subtaskId, attemptId, outcome, source: "continuation", reason });
      return false;
    }
    let runtime = runtimes.get(taskId);
    if (!runtime && recovery) {
      const task = deps.readTask(taskId);
      if (!task || task.schedulingMode !== "event_driven"
        || (task.status !== "running" && !(task.status === "stopped" && task.runtimeInterrupted === true))) {
        return skip("continuation-parent-unavailable");
      }
      const invalid = invalidSnapshotReason(task);
      if (invalid) {
        rejectSnapshot(task, invalid);
        return skip("continuation-invalid-snapshot");
      }
      const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
      const openAttempt = snapshot.running.find((item) => item.subtaskId === subtaskId);
      if (snapshot.completed || snapshot.parentStopped || !openAttempt
        || (attemptId !== undefined && openAttempt.attemptId !== attemptId)) {
        return skip("continuation-reservation-mismatch");
      }
      // The old host's runners no longer belong to this controller. Keep every
      // other reservation open for manual continuation instead of emitting a
      // synthetic stopped result and allowing the parent to finish without it.
      const runningIds = new Set(snapshot.running.map((item) => item.subtaskId));
      const recovered: LoopTaskRecord = {
        ...task,
        status: "running",
        runtimeInterrupted: undefined,
        subTasks: task.subTasks.map((item) => runningIds.has(item.id)
          ? { ...item, status: "blocked", updatedAt: now() }
          : item),
        updatedAt: now(),
      };
      runtime = ensureRuntime(recovered, recovery.target, recovery.input);
      persist(runtime, { status: runtime.autoPaused ? runtime.pauseStatus : "running", runtimeInterrupted: undefined });
    }
    if (!runtime || runtime.released || runtime.stopRequested || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) {
      return skip("continuation-runtime-unavailable");
    }
    const running = runtime.scheduler.snapshot().running.find((item) => item.subtaskId === subtaskId);
    if (!running || (attemptId !== undefined && running.attemptId !== attemptId)) {
      return skip("continuation-attempt-mismatch");
    }
    const inFlight = runtime.attempts.get(running.attemptId);
    if (inFlight && !inFlight.settled) {
      return skip("continuation-attempt-active");
    }
    applyFinish(runtime, {
      subtaskId: running.subtaskId,
      attemptId: running.attemptId,
      outcome,
      detail: detail ?? null,
      onCompleted,
    });
    const snapshot = runtime.scheduler.snapshot();
    return !runtime.autoPaused && !snapshot.running.some((item) => item.attemptId === running.attemptId);
  }

  function hasController(taskId: string): boolean {
    return runtimes.has(taskId);
  }

  function isParentRunning(runtime: ParentRuntime): boolean {
    if (runtime.released || runtime.autoPaused || runtime.stopRequested) return false;
    const snapshot = runtime.scheduler.snapshot();
    return !snapshot.completed && !snapshot.parentStopped;
  }

  function collectRunningTaskIds(): string[] {
    return [...runtimes.values()].filter(runtime => isParentRunning(runtime) || publishingResumes.has(runtime)).map(runtime => runtime.taskId);
  }

  function publishResume(runtime: ParentRuntime, commit: () => LoopTaskRecord): LoopTaskRecord {
    if (publishingResumes.has(runtime)) return commit();
    publishingResumes.add(runtime);
    try {
      const saved = commit();
      runtime.pendingPause = undefined;
      return saved;
    } finally {
      publishingResumes.delete(runtime);
    }
  }

  function findRunningOrdinaryMainTaskId(workspaceKey: string, target: LoopPlusPromptTarget): string | null {
    if (target.loopSubtaskId) return null;
    let taskId: string | null = null;
    for (const runtime of runtimes.values()) {
      const parent = runtime.verifiedParentContext;
      if (!runtime.ordinary || runtime.target.tabId !== target.tabId || runtime.target.cli !== target.cli
        || parent?.workspaceKey !== workspaceKey || (parent.sessionId ?? runtime.target.sessionId) !== target.sessionId
        || !isParentRunning(runtime)) continue;
      if (taskId) return null;
      taskId = runtime.taskId;
    }
    return taskId;
  }

  function sameMainBinding(left: LoopPlusPromptTarget, right: LoopPlusPromptTarget): boolean {
    return left.tabId === right.tabId && left.cli === right.cli && left.sessionId === right.sessionId
      && left.loopTaskId === right.loopTaskId && left.loopSubtaskId === right.loopSubtaskId;
  }

  function isLiveMainRecovery(runtime: ParentRuntime, interrupted: InterruptedMain): boolean {
    const snapshot = runtime.scheduler.snapshot();
    return runtimes.get(runtime.taskId) === runtime && !runtime.released && !runtime.autoPaused
      && !runtime.stopRequested && !runtime.stopping && !runtime.lifecycle.settled
      && !snapshot.parentStopped && !snapshot.completed && !runtime.recoveringWait
      && interrupted.generation === runtime.mainGeneration
      && sameMainBinding(runtime.target, interrupted.target);
  }

  function isRecoverableMainTask(task: LoopTaskRecord | null, target: LoopPlusPromptTarget, taskId: string): task is LoopTaskRecord {
    const snapshot = task?.loopPlus as Partial<LoopPlusSchedulerSnapshot> | undefined;
    return !!task && task.id === taskId && task.status === "running" && isLoopPlusWakeEnabled(task)
      && !hasRetiredLoopPlusIdentity(task) && !task.runtimeInterrupted
      && !task.pendingClarification && !task.loopPlusBlockReview
      && !!snapshot && !snapshot.parentStopped && !snapshot.completed
      && !!target.tabId && !!target.sessionId && target.cli === "codex" && task.cli === target.cli && task.sessionId === target.sessionId
      && !target.loopSubtaskId && (!target.loopTaskId || target.loopTaskId === task.id);
  }

  function canSendMainRecovery(runtime: ParentRuntime, interrupted: InterruptedMain): boolean {
    const stillClaimed = () => runtime.claimedMainRecovery === interrupted && isLiveMainRecovery(runtime, interrupted);
    if (!stillClaimed() || !isRecentLoopPlusInterruption(interrupted.interruptedAt, now())) return false;
    try {
      const task = (deps.readMainRecoveryTask ?? deps.readTask)(runtime.taskId);
      return isRecoverableMainTask(task, interrupted.target, runtime.taskId)
        && deps.canAutoResumeMain?.(task, { ...interrupted.target }, interrupted.nativeSessionId) === true && stillClaimed();
    } catch (error) {
      deps.log?.("loop-plus-main-recovery-check-failed", { taskId: runtime.taskId, error: errorText(error) });
      return false;
    }
  }

  function abandonMainRecovery(runtime: ParentRuntime, interrupted: InterruptedMain): void {
    if (runtime.claimedMainRecovery !== interrupted) return;
    runtime.claimedMainRecovery = null;
    if (interrupted.generation !== runtime.mainGeneration || runtime.stopRequested || runtime.released) return;
    if (!isRecentLoopPlusInterruption(interrupted.interruptedAt, now())) {
      pauseExpiredRecovery(runtime, interrupted.interruptedAt);
      return;
    }
    runtime.autoPaused = true;
    settle(runtime);
    deps.log?.("loop-plus-main-recovery-denied", { taskId: runtime.taskId });
  }

  function watchdogRuntimes(): Iterable<ParentRuntime> {
    if (!runtimes.size || !deps.durableWake) return runtimes.values();
    const openTabs = deps.durableWake.openMainTabs();
    return [...runtimes.values()].filter(runtime => {
      const tab = openTabs.get(runtime.taskId);
      const parent = runtime.verifiedParentContext;
      const sessionId = parent?.sessionId ?? runtime.target.sessionId;
      return tab?.tabId === runtime.target.tabId && tab.cli === runtime.target.cli
        && (!sessionId || tab.sessionId === sessionId) && (!parent || parent.workspaceKey === deps.activeWorkspaceKey?.());
    });
  }

  function checkInterruptedMainTasks(): void {
    for (const runtime of watchdogRuntimes()) {
      const interrupted = runtime.interruptedMain;
      if (!interrupted || runtime.claimedMainRecovery || runtime.consumer || runtime.currentMain || runtime.preparingMain || runtime.recoveringWait) continue;
      runtime.interruptedMain = null;
      runtime.claimedMainRecovery = interrupted;
      if (!canSendMainRecovery(runtime, interrupted)) {
        abandonMainRecovery(runtime, interrupted);
        continue;
      }
      pump(runtime, undefined, undefined, interrupted);
    }
  }

  function supersedeMainRecovery(runtime: ParentRuntime): void {
    runtime.interruptedMain = null;
    const claimed = runtime.claimedMainRecovery;
    if (!claimed || claimed.sendAdmitted) return;
    runtime.claimedMainRecovery = null;
    runtime.mainGeneration += 1;
    runtime.currentMain?.abort();
  }

  function checkWaitingMainTasks(): void {
    for (const runtime of watchdogRuntimes()) {
      for (const delivery of [...runtime.finishes.values()]) delivery.wake?.();
      if (runtime.pendingPause) {
        commitPendingPause(runtime);
        continue;
      }
      if (runtime.wakeMainOnWatchdog) {
        const task = deps.readTask(runtime.taskId);
        if (task && isLoopPlusWakeEnabled(task)) runtime.wakeMainOnWatchdog();
        continue;
      }
      if (runtime.released || runtime.autoPaused || runtime.supplementCommitBlocked || runtime.lifecycle.settled
        || runtime.stopRequested || runtime.stopping || runtime.recoveringWait || runtime.consumer
        || runtime.currentMain || runtime.preparingMain || runtime.interruptedMain || runtime.claimedMainRecovery) continue;
      try {
        const snapshot = runtime.scheduler.snapshot();
        if (snapshot.completed || snapshot.parentStopped) continue;
        const reviewDue = Boolean(snapshot.currentReview || snapshot.reviewQueue.length)
          && !(runtime.reviewWait?.reason === "dependency" && reviewWaitUnchanged(runtime, snapshot));
        const idle = runtime.ordinary && runtime.initialPromptDone && !runtime.pendingMainFailure
          && hasNoExecutingSubtasks(runtime, snapshot.running);
        if (!idle && !reviewDue) continue;
        const task = deps.readTask(runtime.taskId);
        if (!task || task.status !== "running" || !isLoopPlusWakeEnabled(task)
          || task.pendingClarification || task.loopPlusBlockReview) continue;
        if (runtime.ordinary) {
          if (!runtime.verifiedParentContext || !sameLoopPlusMainParent(runtime.verifiedParentContext, task) || !task.loopPlus) continue;
          const stored = runtime.createScheduler({ snapshot: task.loopPlus, maxConcurrency: snapshot.maxConcurrency });
          if (!isDeepStrictEqual(stored.snapshot(), snapshot)) continue;
        }
        if (reviewDue && !task.runtimeInterrupted) requestPump(runtime);
        else if (idle) submitIdleSupplement(runtime, task, snapshot);
      } catch (error) {
        deps.log?.("loop-plus-main-watchdog-check-failed", { taskId: runtime.taskId, error: errorText(error) });
      }
    }
  }

  function resolveWatchedAttemptOutcome(
    task: LoopTaskRecord,
    subtaskId: string,
    attemptId: string,
    readLostOutcome: InFlightAttempt["readLostOutcome"],
  ) {
    const matches = task.loopPlusAttemptCompletionReceipts?.filter((receipt) => receipt.attemptId === attemptId) ?? [];
    const receipt = matches.length === 1 && matches[0].subtaskId === subtaskId ? matches[0] : null;
    if (readLostOutcome) {
      const observed = readLostOutcome();
      return resolveLoopPlusAttemptOutcome({
        terminationKnown: false,
        receipt,
        lostReadback: observed ? { outcome: observed.outcome, detail: observed.detail } : null,
      });
    }
    return resolveLoopPlusAttemptOutcome({
      terminationKnown: false, receipt,
      lostReadback: deps.readPersistedAttemptOutcome?.(task, subtaskId, attemptId) ?? null,
    });
  }

  const drainOrphanNotices = createLoopOrphanNoticeDrainer({
    read: id => deps.readTask(id),
    commit: (expected, patch) => deps.commitOrdinaryRun ? deps.commitOrdinaryRun(expected, patch) : deps.updateTask(expected.id, patch),
    eligible: task => {
      const runtime = runtimes.get(task.id);
      const target = deps.durableWake?.openMainTabs().get(task.id);
      return Boolean(runtime && task.status === "running" && !task.userStopSource && !task.pendingClarification
        && !task.runtimeInterrupted && !task.loopPlusBlockReview && !runtime.released && !runtime.stopRequested
        && !runtime.autoPaused && !runtime.stopping
        && (!deps.durableWake || (target?.tabId === runtime.target.tabId && target.cli === task.cli
          && target.sessionId === task.sessionId && task.workspaceKey === deps.activeWorkspaceKey?.()))
        && (!deps.durableWake || deps.durableWake.owns?.(task.id) !== false)
        && (!runtime.verifiedParentContext || sameLoopPlusMainParent(runtime.verifiedParentContext, task)));
    },
    deliver: (task, notice) => deps.deliverOrphanNotice?.(task, notice) ?? false,
    onError: error => { deps.log?.("loop-orphan-notice-delivery-failed", { error: errorText(error) }); },
  });

  function checkWaitingTasks(recoverIdle = true): void {
    for (const runtime of watchdogRuntimes()) {
      try {
        if (runtime.pendingMainFailure) {
          commitPendingMainFailure(runtime);
          continue;
        }
        const snapshot = runtime.scheduler.snapshot();
        const task = deps.readTask(runtime.taskId);
        if (!task || task.status !== "running" || task.pendingClarification || !isLoopPlusWakeEnabled(task) || task.runtimeInterrupted
          || task.loopPlusBlockReview
          || runtime.released || runtime.autoPaused || runtime.stopRequested || runtime.stopping
          || snapshot.completed || snapshot.parentStopped
          || runtime.interruptedMain || runtime.claimedMainRecovery
          || (!deps.hasActiveSubtask && deps.hasActiveSubtasks?.(runtime.taskId))) continue;
        if (runtime.ordinary && runtime.verifiedParentContext && (!sameLoopPlusMainParent(runtime.verifiedParentContext, task)
          || !launchSnapshotAligned(runtime, { ...task, loopPlus: createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot() }))) {
          deps.log?.("loop-plus-wait-watchdog-deferred", { taskId: task.id, reason: "parent-or-snapshot-changed" });
          continue;
        }
        if (deps.durableWake?.owns?.(task.id) === false) continue;
        drainOrphanNotices(task);
        const busy = Boolean(runtime.currentMain || runtime.consumer || runtime.launching.size);
        runtime.currentMain?.reconcileInactiveRunner?.();
        if (!busy && relaunchUnstartedLaunchRecovery(runtime)) continue;
        const lost = snapshot.running.filter((record) => {
          if ((!runtime.ordinary && runtime.meta.has(record.subtaskId)) || runtime.launching.has(record.attemptId)
            || runtime.unstartedLaunchRecovery.has(record.attemptId) || runtime.finishes.has(record.attemptId)
            || deps.hasActiveSubtask?.(runtime.taskId, record.subtaskId, record.attemptId)
            || deps.hasRunningSubtaskTab?.(runtime.taskId, record.subtaskId, record.attemptId)) return false;
          const attempt = runtime.attempts.get(record.attemptId);
          const child = task.subTasks.find(item => item.id === record.subtaskId);
          if (child?.lastStartedAt !== undefined && now() - child.lastStartedAt < LOOP_SUBTASK_STARTUP_GRACE_MS
            && resolveWatchedAttemptOutcome(task, record.subtaskId, record.attemptId, attempt?.readLostOutcome).outcome === "unconfirmed") return false;
          if (attempt && !attempt.settled) return attempt.isActive?.() === false;
          return !attempt || Boolean(deps.durableWake);
        });
        if (lost.length && deps.durableWake && deps.commitOrdinaryRun && runtime.ordinary) {
          if (deps.durableWake.acquire(task.id)) {
            const saved = reconcilePersistedOrphans(task, runtime);
            drainOrphanNotices(saved);
            if (hasReview(runtime) || hasUserMessages(runtime) || hasReports(runtime)) requestPump(runtime);
          }
          continue;
        }
        if (!lost.length && (busy || !recoverIdle || snapshot.running.length)) continue;
        runtime.recoveringWait = true;
        try {
          for (const record of lost) {
            if (runtime.autoPaused || runtime.stopRequested || runtime.released) break;
            const attempt = runtime.attempts.get(record.attemptId);
            const resolved = resolveWatchedAttemptOutcome(task, record.subtaskId, record.attemptId, attempt?.readLostOutcome);
            discardLostAttempt(task.id, runtime, record, resolved.outcome, "waiting-watchdog");
            safeApplyFinish(runtime, {
              subtaskId: record.subtaskId,
              attemptId: record.attemptId,
              outcome: resolved.outcome,
              detail: resolved.outcome === "unconfirmed"
                ? loopOrphanNotice(task, record.subtaskId, record.attemptId).text
                : resolved.detail,
            });
          }
        } finally {
          runtime.recoveringWait = false;
        }
        if (runtime.autoPaused || runtime.stopRequested || runtime.released) continue;
        if (!lost.length) promotePendingAndLaunch(runtime);
        const current = runtime.scheduler.snapshot();
        if (current.running.length === 0 && current.pending.length === 0) {
          runtime.closeoutBudget = Math.max(runtime.closeoutBudget, 1);
        }
        if (!lost.length) persist(runtime);
        deps.log?.("loop-plus-wait-watchdog-recovered", { taskId: runtime.taskId, lostAttempts: lost.length });
        if (hasReview(runtime) || hasReports(runtime) || hasUserMessages(runtime) || runtime.closeoutBudget > 0 || isDependencyBlocked(runtime)) requestPump(runtime);
      } catch (error) {
        deps.log?.("loop-plus-wait-watchdog-check-failed", { taskId: runtime.taskId, error: errorText(error) });
      }
    }
  }

  function reconcilePersistedOrphans(task: LoopTaskRecord, runtime?: ParentRuntime): LoopTaskRecord {
    if (!deps.commitOrdinaryRun || !hasPersistedRunningAttempts(task)) return task;
    const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    const before = scheduler.snapshot();
    const resolved = new Map<string, AttemptFinish>();
    for (const record of before.running) {
      const { subtaskId, attemptId } = record;
      const subtask = task.subTasks.find(item => item.id === subtaskId);
      const reservation = subtask?.launchReservation;
      const handle = runtime?.attempts.get(attemptId);
      if (runtime?.finishes.has(attemptId) || runtime?.launching.has(attemptId)) continue;
      if (deps.hasActiveSubtask ? deps.hasActiveSubtask(task.id, subtaskId, attemptId) : deps.hasActiveSubtasks?.(task.id)) continue;
      if (handle && !handle.settled && handle.isActive?.() !== false) continue;
      const evidence = resolveWatchedAttemptOutcome(task, subtaskId, attemptId, handle?.readLostOutcome);
      if (task.userStopSource || before.parentStopped || runtime?.stopRequested) {
        if (evidence.outcome !== "completed") continue;
      } else if (evidence.outcome === "stopped") {
        if (runtime && handle && !handle.settled) {
          discardLostAttempt(task.id, runtime, record, "stopped", "waiting-watchdog");
          safeApplyFinish(runtime, { subtaskId, attemptId, ...evidence });
        }
        continue;
      }
      if (evidence.outcome === "unconfirmed" && (deps.hasRunningSubtaskTab?.(task.id, subtaskId, attemptId)
        || (subtask?.lastStartedAt !== undefined && now() - subtask.lastStartedAt < LOOP_SUBTASK_STARTUP_GRACE_MS))) continue;
      if (reservation?.attemptId === attemptId && reservation.state === "waiting" && evidence.outcome === "unconfirmed") {
        continue;
      }
      const finish: AttemptFinish = { subtaskId, attemptId, outcome: evidence.outcome,
        detail: evidence.detail ?? (evidence.outcome === "unconfirmed"
          ? loopOrphanNotice(task, subtaskId, attemptId).text : subtask?.summary ?? null) };
      if (!handle && evidence.outcome === "unconfirmed" && !task.userStopSource && !before.parentStopped) {
        // A hot owner can lose the handle after launch. Cold recovery still owns
        // reattachment, and a queued/starting attempt must retain its reservation.
        if (!runtime?.ordinary || !runtime.verifiedParentContext || task.status !== "running"
          || !sameLoopPlusMainParent(runtime.verifiedParentContext, task)
          || !deps.getRunningSubtaskTabs || !deps.hasActiveSubtask || !deps.durableWake?.owns?.(task.id)
          || subtask?.lastStartedAt === undefined || now() - subtask.lastStartedAt < LOOP_SUBTASK_STARTUP_GRACE_MS
          || runtime.coldAttemptRecovery.has(attemptId) || runtime.stopRequested || runtime.autoPaused
          || runtime.released || task.runtimeInterrupted || task.pendingClarification || task.loopPlusBlockReview) continue;
      }
      if (runtime?.unstartedLaunchRecovery.has(attemptId) && evidence.outcome === "unconfirmed") continue;
      if (scheduler.finish({ ...finish, orphaned: evidence.outcome === "unconfirmed" }).applied) resolved.set(subtaskId, finish);
    }
    if (!resolved.size) return task;
    const notices = task.status === "running" && !task.userStopSource
      ? [...resolved.values()].filter(finish => finish.outcome === "unconfirmed")
        .map(finish => loopOrphanNotice(task, finish.subtaskId, finish.attemptId)) : [];
    for (const notice of notices) {
      if (!task.loopOrphanNotices?.some(item => item.key === notice.key)) scheduler.enqueueUserMessage(notice.text);
    }
    const snapshot = scheduler.snapshot();
    const receiptQueue = task.loopPlusAttemptCompletionReceipts?.filter(receipt => resolved.get(receipt.subtaskId)?.attemptId !== receipt.attemptId);
    const saved = deps.commitOrdinaryRun(task, {
      ...orphanNoticePatch(task, notices),
      loopPlus: snapshot, activeSubtaskIds: snapshot.running.map(item => item.subtaskId), activeSubtaskId: snapshot.running[0]?.subtaskId ?? null,
      ...(task.loopPlusAttemptCompletionReceipts ? { loopPlusAttemptCompletionReceipts: receiptQueue?.length ? receiptQueue : undefined } : {}),
      subTasks: task.subTasks.map(subtask => {
        const finish = resolved.get(subtask.id);
        if (!finish) return subtask;
        return { ...subtask, launchReservation: undefined, status: finish.outcome === "completed" ? "completed" : "blocked",
          summary: finish.outcome === "completed" ? finish.detail ?? subtask.summary : subtask.summary,
          executionFailure: finish.outcome === "completed" ? undefined : finish.detail ?? undefined, updatedAt: now() };
      }),
    }, task.status === "running" || task.status === "completed" ? undefined : task.status);
    if (!saved) throw new OrdinaryUpdateVersionChanged("orphan-review");
    const aligned = runtime && (!runtime.verifiedParentContext || sameLoopPlusMainParent(runtime.verifiedParentContext, task))
      && launchSnapshotAligned(runtime, { ...task, loopPlus: before });
    if (aligned) {
      runtime.scheduler = scheduler;
      runtime.reviewWait = null;
      runtime.verifiedParentContext = saved;
    }
    for (const record of before.running) {
      const finish = resolved.get(record.subtaskId);
      if (!finish) continue;
      discardLostAttempt(task.id, runtime, record, finish.outcome, "persisted-reconciliation");
      if (aligned) setFinishMetadata(runtime, finish);
      deps.log?.("loop-plus-orphan-queued-for-review", { taskId: task.id, subtaskId: record.subtaskId, attemptId: record.attemptId, outcome: finish.outcome });
    }
    return saved;
  }

  function checkDurableMainTasks(source?: "activation"): void {
    const wake = deps.durableWake;
    const workspace = deps.activeWorkspaceKey?.();
    if (!wake || !workspace) return;
    let candidates: [string, LoopPlusPromptTarget][];
    try {
      candidates = [...wake.openMainTabs()];
    } catch (error) {
      logRecoveryDiagnostic("loop-plus-main-recovery-patrol", {
        pid: process.pid, reason: "target-scan-failed", errorType: error instanceof Error ? error.name : "non-error",
      }, "target-scan-failed");
      return;
    }
    for (const [id, target] of candidates) {
      let task: LoopTaskRecord | null = null;
      let runtime = runtimes.get(id);
      let wakeStage = "task-read";
      const diagnoseWake = (reason: string, details: Record<string, unknown> = {}): void => {
        let owner: { lockAgeMs?: number; holderPid?: number } = {};
        let activity: string | null = null;
        try { owner = wake.describeOwner?.(id) ?? {}; } catch { /* Preserve the original recovery failure. */ }
        try { activity = wake.tabActivity?.(target.tabId) ?? (wake.isTabBusy(target.tabId) ? "busy" : "idle"); }
        catch { activity = "unavailable"; }
        let ownerClaimed: boolean | undefined;
        try { ownerClaimed = runtime ? undefined : wake.owns?.(id); } catch { ownerClaimed = undefined; }
        logRecoveryDiagnostic("loop-plus-main-recovery-deferred", {
          taskId: id, pid: process.pid, reason, stage: wakeStage,
          taskStatus: task?.status ?? "unavailable", runtimeInterrupted: Boolean(task?.runtimeInterrupted),
          hasRuntime: Boolean(runtime), ownerClaimed,
          ownerPid: owner.holderPid, lockAgeMs: owner.lockAgeMs, tabActivity: activity, ...details,
        }, `${id}:${wakeStage}:${reason}`);
      };
      try {
        task = deps.readTask(id);
        if (!task) {
          diagnoseWake("task-read-unavailable");
          continue;
        }
        if (task.id !== id || task.workspaceKey !== workspace || task.schedulingMode !== "event_driven" || hasRetiredLoopPlusIdentity(task)
          || target.cli !== task.cli || (task.sessionId && target.sessionId !== task.sessionId) || target.loopSubtaskId) {
          diagnoseWake("candidate-mismatch", {
            idMatches: task.id === id, workspaceMatches: task.workspaceKey === workspace,
            eventDriven: task.schedulingMode === "event_driven", identityRetired: hasRetiredLoopPlusIdentity(task),
            cliMatches: target.cli === task.cli, sessionMatches: !task.sessionId || target.sessionId === task.sessionId,
            targetIsMain: !target.loopSubtaskId,
          });
          continue;
        }
        const live = runtime && isParentRunning(runtime) && !runtime.lifecycle.settled && !runtime.supplementCommitBlocked
          && task.status === "running" && !task.runtimeInterrupted && runtime.target.tabId === target.tabId
          && runtime.verifiedParentContext && sameLoopPlusMainParent(runtime.verifiedParentContext, task);
        const interruptedAt = task.loopPlusInterruptedAt
          ?? (task.status === "running" && !task.runtimeInterrupted ? task.updatedAt : undefined);
        const currentTime = now();
        const recoveryWindow = interruptedAt === undefined ? "missing"
          : !Number.isFinite(interruptedAt) || interruptedAt <= 0 || interruptedAt > currentTime ? "invalid"
            : isRecentLoopPlusInterruption(interruptedAt, currentTime) ? "eligible" : "expired";
        const withRecoveryWindow = (details: Record<string, unknown> = {}) => ({ recoveryWindow, ...details });
        wakeStage = "eligibility";
        if (!live && !manualStops.has(id) && !task.userStopSource && task.status !== "completed"
          && recoveryWindow !== "eligible") {
          diagnoseWake(recoveryWindow === "expired" ? "interruption-expired"
            : recoveryWindow === "missing" ? "interruption-time-missing" : "interruption-time-invalid", withRecoveryWindow());
          continue;
        }
        if (source === "activation") {
          if (runtime || task.userStopSource || !isLoopPlusWakeEnabled(task) || invalidSnapshotReason(task)) continue;
          const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
          if (!snapshot.running.length && !snapshot.pending.length
            && !collectColdSplitRounds(snapshot).size && !collectUnplannedRepairSplits(snapshot.seenAttempts).length) continue;
        }
        if (task.status !== "completed" && hasPersistedRunningAttempts(task) && !invalidSnapshotReason(task)) {
          wakeStage = "orphan-reconcile";
          if (!wake.acquire(id)) {
            diagnoseWake("owner-busy", withRecoveryWindow());
            continue;
          }
          const sameParent = !runtime?.verifiedParentContext || sameLoopPlusMainParent(runtime.verifiedParentContext, task);
          task = reconcilePersistedOrphans(task, sameParent ? runtime : undefined);
        }
        if (task.userStopSource || task.status === "completed") {
          manualStops.delete(id);
          if (runtime && runtime.stopRequested && (runtime.finishes.size || [...runtime.attempts.values()].some(attempt => !attempt.settled))) continue;
          if (runtime) releaseRuntime(runtime);
          else wake.release(id);
          continue;
        }
        const requestedStop = manualStops.get(id);
        if (requestedStop) {
          recordStopIntent(task, requestedStop);
          if (!runtime && !manualStops.has(id)) wake.release(id);
          continue;
        }
        if (!isLoopPlusWakeEnabled(task)) {
          diagnoseWake(task.status === "needs-review" && task.loopExternalPrerequisite
            ? "external-prerequisite-pending" : "interruption-not-wake-enabled", {
            ...withRecoveryWindow(), manualStop: Boolean(task.userStopSource),
          });
          if (!runtime) wake.release(id);
          continue;
        }
        runtime?.currentMain?.reconcileInactiveRunner?.();
        if (runtime && (runtime.consumer || runtime.currentMain || runtime.preparingMain || runtime.stopping || runtime.recoveringWait
          || runtime.interruptedMain || runtime.claimedMainRecovery || runtime.pendingPause)) {
          const activity = runtime.consumer ? "consumer" : runtime.currentMain ? "main"
            : runtime.preparingMain ? "preparing-main" : runtime.stopping ? "stopping"
              : runtime.recoveringWait ? "recovering-wait" : runtime.interruptedMain ? "interrupted-main"
                : runtime.claimedMainRecovery ? "claimed-recovery" : "pending-pause";
          diagnoseWake("runtime-busy", { runtimeActivity: activity });
          continue;
        }
        if (!wake.acquire(id)) {
          diagnoseWake("owner-busy", withRecoveryWindow());
          continue;
        }
        wakeStage = "snapshot-validation";
        const invalid = invalidSnapshotReason(task);
        if (invalid) {
          const summary = invalidSnapshotSummary(invalid);
          if (task.finalSummary !== summary && deps.commitOrdinaryRun) {
            deps.commitOrdinaryRun(task, { finalSummary: summary }, task.status === "running" ? undefined : task.status);
          }
          diagnoseWake("snapshot-invalid", { ...withRecoveryWindow(), errorType: invalid });
          if (!runtime) wake.release(id);
          continue;
        }
        if (wake.isTabBusy(target.tabId)) {
          wakeStage = "target-busy";
          diagnoseWake("target-busy", withRecoveryWindow());
          if (!runtime) wake.release(id);
          continue;
        }
        wakeStage = "wake";
        if (runtime?.verifiedParentContext && !sameLoopPlusMainParent(runtime.verifiedParentContext, task)) {
          diagnoseWake("runtime-parent-mismatch");
          releaseRuntime(runtime);
          runtime = undefined;
          if (!wake.acquire(id)) continue;
        }
        wakeFromTask(task, target, runtime, wake, interruptedAt, source);
      } catch (error) {
        const reason = error instanceof OrdinaryUpdateIdentityLockBusy ? "identity-lock-present" : "read-or-commit-unavailable";
        deps.log?.("loop-plus-main-wake-deferred", { taskId: id, reason });
        diagnoseWake(reason, { errorType: error instanceof Error ? error.name : "non-error" });
        if (!runtimes.has(id) && !manualStops.has(id)) wake.release(id);
      }
    }
  }

  function wakeFromTask(task: LoopTaskRecord, target: LoopPlusPromptTarget, existing: ParentRuntime | undefined,
    wake: NonNullable<LoopPlusOrchestrationDeps["durableWake"]>, interruptedAt: number | undefined, source?: "activation"): void {
    const fresh = buildRuntime(task, target, existing?.prompt ?? { displayPrompt: task.rootPrompt }, { snapshot: task.loopPlus, maxConcurrency: maxConcurrency(task.id) });
    const snapshot = fresh.scheduler.snapshot();
    if (snapshot.completed) fresh.scheduler = fresh.createScheduler({ snapshot: { ...snapshot, completed: false } });
    const runtime = existing ?? fresh;
    const healthy = existing && !runtime.autoPaused && !runtime.lifecycle.settled && !runtime.stopRequested && !runtime.supplementCommitBlocked
      && !task.runtimeInterrupted && task.status === "running" && !snapshot.parentStopped && !snapshot.completed
      && isDeepStrictEqual(snapshot, runtime.scheduler.snapshot());
    if (healthy && !task.pendingClarification) {
      runtime.target = target;
      runtime.reviewWait = null;
      runtime.forcePrompt = snapshot.running.length === 0 && snapshot.pending.length === 0;
      relaunchUnstartedLaunchRecovery(runtime);
      requestPump(runtime);
      return;
    }
    const draft = createResumeDraft(runtime, fresh.scheduler);
    draft.meta = fresh.meta;
    restoreInterruptedAttempts(draft, task);
    const resumed = snapshot.parentStopped ? draft.scheduler.resumeParent(draft.coldAttemptRecovery) : draft.scheduler.promotePending();
    if (draft.scheduler.snapshot().parentStopped) {
      deps.log?.("loop-plus-main-wake-deferred", { taskId: task.id, reason: "stopping-subtasks" });
      if (!existing) wake.release(task.id);
      return;
    }
    const saved = publishResume(runtime, () => updateTask(task.id, buildPersistencePatch(draft, task, {
      status: "running", runtimeInterrupted: undefined, finalSummary: undefined,
      loopPlusInterruptedAt: interruptedAt,
    }), (_id, patch) => wake.commit(task, patch), "watchdog-wake"));
    logRecoveryDiagnostic("loop-plus-main-recovery-started", {
      taskId: task.id, pid: process.pid, taskStatus: saved.status, phase: draft.scheduler.wait().view.phase,
      recoveryWindow: interruptedAt === undefined ? "missing"
        : now() - interruptedAt > 60 * 60 * 1000 ? "expired" : "eligible",
    }, `${task.id}:wake:${saved.updatedAt}`);
    if (manualStops.has(task.id) || saved.userStopSource || saved.status !== "running") return;
    cancelCloneReview(runtime);
    adoptResumeDraft(runtime, draft);
    runtime.resumedBlockerSummary = pausedBusinessBlockerSummary(task);
    runtime.target = target;
    runtime.verifiedParentContext = saved;
    runtime.attemptSeq = Math.max(runtime.attemptSeq, fresh.attemptSeq);
    runtime.reviewStep = runtime.reviewStep && heldBatchIntact(runtime.scheduler.snapshot(), runtime.reviewStep) ? runtime.reviewStep : null;
    runtime.checkRecoveryBinding = true;
    runtime.reportStep = null;
    runtime.completionPatch = null;
    runtime.reviewWait = null;
    runtime.stopRequested = false;
    runtime.autoPaused = false;
    runtime.supplementCommitBlocked = false;
    runtime.initialPromptDone = true;
    runtime.forcePrompt = runtime.scheduler.snapshot().running.length === 0 && runtime.scheduler.snapshot().pending.length === 0;
    runtime.mainGeneration++;
    armLifecycle(runtime);
    runtimes.set(task.id, runtime);
    deps.log?.("loop-plus-main-woken", { taskId: task.id, from: task.status, phase: snapshot.phase });
    appendMainRetryNotice(runtime, source === "activation" ? "插件已从保存的进度恢复主任务，并续接未完成的子任务。" : "十分钟巡检已从已保存的任务进度恢复主任务。");
    launchAll(runtime, resumed.started);
    relaunchUnstartedLaunchRecovery(runtime);
    if (task.pendingClarification) {
      const waiter = continuePendingClarification(runtime, task.pendingClarification).then(result => {
        if (runtime.consumer === waiter) runtime.consumer = null;
        if (result === "continue") requestPump(runtime);
      }).finally(() => { if (runtime.consumer === waiter) runtime.consumer = null; });
      runtime.consumer = waiter;
      void waiter.catch(() => deps.log?.("loop-plus-main-wake-deferred", { taskId: task.id, reason: "clarification-unavailable" }));
    } else requestPump(runtime);
  }

  function reportAttempt(
    taskId: string,
    input: { subtaskId: string; attemptId: string; outcome: LoopPlusExecutionOutcome; detail?: string | null },
  ): void {
    const runtime = runtimes.get(taskId);
    if (!runtime || runtime.released || runtime.scheduler.snapshot().completed) {
      return;
    }
    applyFinish(runtime, {
      subtaskId: input.subtaskId,
      attemptId: input.attemptId,
      outcome: input.outcome,
      detail: input.detail ?? null,
    });
  }

  function createParent(
    input: LoopPlusRunInput,
    target: LoopPlusPromptTarget,
    sessionId: string | null,
    newTaskExecutionSnapshot?: Pick<LoopTaskRecord, "modelRouting" | "originProfile" | "loopSubtaskMode">,
  ): ParentRuntime {
    const snapshot = createLoopPlusScheduler({ maxConcurrency: maxConcurrency() }).snapshot();
    const task = deps.createTask({
      cli: target.cli,
      rootPrompt: input.displayPrompt,
      sessionId,
      snapshot,
      prompt: input,
      newTaskExecutionSnapshot,
    });
    let claimed = false;
    let runtime: ParentRuntime | undefined;
    try {
      if (deps.durableWake) {
        if (!deps.durableWake.acquire(task.id)) throw new Error("另一个扩展窗口已领取此 Loop+ 主任务。");
        claimed = true;
      }
      runtime = buildRuntime(task, target, input, { snapshot });
      runtime.decomposing = true;
      runtimes.set(task.id, runtime);
      persist(runtime, { loopPlusProgressPercent: 0 });
      deps.appendMessage(target, "loop-plus-started", task.id);
      deps.log?.("loop-plus-started", { taskId: task.id });
      return runtime;
    } catch (error) {
      if (runtime) {
        try { releaseRuntime(runtime); }
        catch (releaseError) {
          deps.log?.("loop-plus-startup-release-failed", {
            taskId: task.id, errorType: releaseError instanceof Error ? releaseError.name : "non-error",
          });
        }
      }
      else if (claimed) deps.durableWake?.release(task.id);
      try {
        updateTask(task.id, { status: "error", runtimeInterrupted: true, finalSummary: "Loop+ 在执行主任务前启动失败。", updatedAt: now() });
      } catch (settleError) {
        deps.log?.("loop-plus-startup-settlement-failed", {
          taskId: task.id, errorType: settleError instanceof Error ? settleError.name : "non-error",
        });
      }
      throw error;
    }
  }

  function ensureRuntime(task: LoopTaskRecord, target: LoopPlusPromptTarget, input: LoopPlusRunInput, preparingResume = false, explicitResume = false): ParentRuntime {
    if (deps.durableWake && !deps.durableWake.acquire(task.id)) throw new Error("另一个扩展窗口正在调度此 Loop+ 主任务。");
    const existing = runtimes.get(task.id);
    if (existing) {
      if (!isDeepStrictEqual(existing.target, target) || (existing.verifiedParentContext
        && !sameLoopPlusMainParent(existing.verifiedParentContext, task))) cancelCloneReview(existing);
      existing.target = target;
      existing.prompt = input;
      existing.scheduler = existing.createScheduler({
        snapshot: existing.scheduler.snapshot(),
        maxConcurrency: maxConcurrency(task.id),
      });
      return existing;
    }
    const runtime = buildRuntime(task, target, input, {
      snapshot: task.loopPlus,
      maxConcurrency: maxConcurrency(task.id),
    });
    const { scheduler } = runtime;
    const previousSnapshotSeq = (task.loopPlus as LoopPlusSchedulerSnapshot | undefined)?.seq;
    const migratedSnapshot = previousSnapshotSeq !== undefined && scheduler.snapshot().seq !== previousSnapshotSeq;
    if (!scheduler.snapshot().parentStopped && !explicitResume) stageColdAttemptRecovery(runtime);
    const hadRunning = scheduler.snapshot().running.length > 0;
    const deferPublish = preparingResume || (explicitResume && runtime.ordinary);
    const recoveredFinish = !deferPublish && restoreCompletionReceipts(runtime, task);
    if (recoveredFinish && !runtime.stopRequested && !runtime.autoPaused) {
      runtime.autoPaused = true;
      runtime.pauseStatus = "error";
    }
    runtime.initialPromptDone = runtime.protocolFailureReason !== null
      || scheduler.snapshot().seenAttempts.length > 0
      || scheduler.snapshot().running.length > 0
      || scheduler.snapshot().pending.length > 0
      || scheduler.snapshot().reviewQueue.length > 0
      || scheduler.snapshot().currentReview !== null;
    runtime.decomposing = !runtime.initialPromptDone
      && task.status === "running"
      && !runtime.autoPaused
      && !runtime.stopRequested
      && !scheduler.snapshot().completed
      && !scheduler.snapshot().parentStopped;
    runtimes.set(task.id, runtime);
    try {
      if (!deferPublish && (migratedSnapshot || (task.loopPlusMainPhase === "decomposing") !== runtime.decomposing || hadRunning)) {
        persist(runtime, recoveredFinish && !runtime.stopRequested && !task.finalSummary ? {
          finalSummary: "已恢复子任务执行回执，继续主任务以进行验收或确认报告。",
        } : {});
      }
    } catch (error) {
      if (runtimes.get(task.id) === runtime) runtimes.delete(task.id);
      deps.durableWake?.release(task.id);
      throw error;
    }
    if (recoveredFinish && runtime.autoPaused) settle(runtime);
    return runtime;
  }

  function stageColdAttemptRecovery(runtime: ParentRuntime): void {
    const snapshot = runtime.scheduler.snapshot();
    for (const attempt of snapshot.running) {
      const meta = runtime.meta.get(attempt.subtaskId);
      if (!meta) continue;
      const handle = runtime.attempts.get(attempt.attemptId);
      if (hasSubtaskOwner(runtime, attempt) || (handle && !handle.settled) || runtime.launching.has(attempt.attemptId) || runtime.finishes.has(attempt.attemptId)) {
        runtime.unstartedLaunchRecovery.delete(attempt.attemptId);
        runtime.coldAttemptRecovery.delete(attempt.attemptId);
        meta.executionStatus = "running";
        meta.executionFailure = undefined;
        continue;
      }
      meta.executionStatus = "blocked";
      if (runtime.ordinary) {
        // Stage only. The resume snapshot must commit before this reservation
        // can be claimed through the ordinary launch/admission path again.
        meta.executionFailure = undefined;
        runtime.unstartedLaunchRecovery.add(attempt.attemptId);
        runtime.coldAttemptRecovery.add(attempt.attemptId);
      }
    }
  }

  function restoreCompletionReceipts(runtime: ParentRuntime, task: LoopTaskRecord): boolean {
    return replayCompletionReceipts(runtime.scheduler, task, (receipt, result, outcome) => {
      setFinishMetadata(runtime, { ...receipt, outcome });
      releaseUnstartedReservations(runtime, result.started);
    });
  }

  function restoreInterruptedAttempts(runtime: ParentRuntime, task: LoopTaskRecord): boolean {
    let restored = restoreCompletionReceipts(runtime, task);
    if (!runtime.ordinary) return restored;
    for (const record of runtime.scheduler.snapshot().running) {
      if (hasSubtaskOwner(runtime, record) || runtime.launching.has(record.attemptId) || runtime.finishes.has(record.attemptId)) continue;
      const handle = runtime.attempts.get(record.attemptId);
      if (handle && !handle.settled) continue;
      const evidence = resolveWatchedAttemptOutcome(task, record.subtaskId, record.attemptId, handle?.readLostOutcome);
      if (evidence.outcome === "unconfirmed" || evidence.outcome === "stopped"
        || ((task.userStopSource || runtime.stopRequested || runtime.scheduler.snapshot().parentStopped)
          && evidence.outcome !== "completed")) continue;
      const result = runtime.scheduler.finish({ ...record, ...evidence });
      if (!result.applied) continue;
      setFinishMetadata(runtime, { ...record, ...evidence });
      releaseUnstartedReservations(runtime, result.started);
      restored = true;
    }
    const stagedBefore = runtime.coldAttemptRecovery.size;
    stageColdAttemptRecovery(runtime);
    return restored || runtime.coldAttemptRecovery.size > stagedBefore;
  }

  function restoreLegacyInterruptedReviews(runtime: ParentRuntime, task: LoopTaskRecord): void {
    const snapshot = runtime.scheduler.snapshot();
    if (!snapshot.parentStopped && !task.userStopSource && !task.runtimeInterrupted) return;
    for (const event of [...(snapshot.currentReview ? [snapshot.currentReview] : []), ...snapshot.reviewQueue]) {
      const { subtaskId, attemptId, outcome, detail } = event;
      const subtask = task.subTasks.find(item => item.id === subtaskId);
      if (!subtask?.prompt || subtask.status !== "blocked" || hasSubtaskOwner(runtime, event)
        || runtime.launching.has(attemptId) || runtime.finishes.has(attemptId) || runtime.attempts.get(attemptId)?.settled === false) continue;
      if (task.loopPlusAttemptCompletionReceipts?.some(receipt => receipt.attemptId === attemptId)) continue;
      const evidence = resolveWatchedAttemptOutcome(task, subtaskId, attemptId, undefined);
      if (evidence.outcome === "completed" || evidence.outcome === "failed") continue;
      const fromStop = Boolean(task.userStopSource || snapshot.parentStopped);
      const knownInterruption = outcome === "stopped"
        ? detail === "lost-process" || (detail === "stopped" && (fromStop || evidence.outcome === "stopped"))
        : outcome === "unconfirmed" && fromStop && detail === loopOrphanNotice(task, subtaskId, attemptId).text
          && !task.loopOrphanNotices?.some(notice => notice.attemptId === attemptId);
      if (!knownInterruption) continue;
      const attempt = snapshot.seenAttempts.find(item => item.attemptId === attemptId);
      runtime.scheduler.restoreInterruptedReview({ subtaskId, attemptId, title: subtask.title,
        conflictGroup: subtask.conflictGroup ?? null, writeFiles: subtask.writeFiles ?? [],
        dependsOn: attempt?.dependsOn, requiresAcceptance: subtask.requiresAcceptance });
    }
  }

  function createResumeDraft(runtime: ParentRuntime, scheduler: LoopPlusScheduler): ParentRuntime {
    return {
      ...runtime, scheduler,
      meta: new Map([...runtime.meta].map(([id, meta]) => [id, { ...meta }])),
      launchEpoch: new Map(runtime.launchEpoch),
      launching: new Set(runtime.launching),
      unstartedLaunchRecovery: new Set(runtime.unstartedLaunchRecovery),
      coldAttemptRecovery: new Set(runtime.coldAttemptRecovery),
    };
  }

  function adoptResumeDraft(runtime: ParentRuntime, draft: ParentRuntime): void {
    runtime.scheduler = draft.scheduler;
    runtime.meta = draft.meta;
    runtime.launchEpoch = draft.launchEpoch;
    runtime.launching = draft.launching;
    runtime.unstartedLaunchRecovery = draft.unstartedLaunchRecovery;
    runtime.coldAttemptRecovery = draft.coldAttemptRecovery;
  }

  function replayCompletionReceipts(
    scheduler: LoopPlusScheduler,
    task: LoopTaskRecord,
    onRestored: (
      receipt: LoopPlusAttemptCompletionReceipt,
      result: LoopPlusFinishResult,
      outcome: "completed",
    ) => void = () => undefined,
  ): boolean {
    const receipts = task.loopPlusAttemptCompletionReceipts;
    if (!receipts?.length || task.status === "completed") return false;
    const uniqueReceipts = new Map<string, LoopPlusAttemptCompletionReceipt | null>();
    for (const receipt of receipts) {
      uniqueReceipts.set(receipt.attemptId, uniqueReceipts.has(receipt.attemptId) ? null : receipt);
    }
    const running = new Map(scheduler.snapshot().running.map((attempt) => [attempt.attemptId, attempt.subtaskId]));
    let restored = false;
    for (const receipt of uniqueReceipts.values()) {
      if (!receipt || running.get(receipt.attemptId) !== receipt.subtaskId) continue;
      const resolved = resolveLoopPlusAttemptOutcome({ terminationKnown: false, receipt });
      if (resolved.outcome !== "completed") continue;
      const result = scheduler.finish({
        subtaskId: receipt.subtaskId,
        attemptId: receipt.attemptId,
        outcome: resolved.outcome,
        detail: resolved.detail,
      });
      if (!result.applied) continue;
      onRestored(receipt, result, resolved.outcome);
      restored = true;
    }
    return restored;
  }

  function buildRuntime(
    task: LoopTaskRecord,
    target: LoopPlusPromptTarget,
    input: LoopPlusRunInput,
    schedulerOptions: LoopPlusSchedulerOptions,
  ): ParentRuntime {
    const createScheduler = createLoopPlusScheduler;
    const scheduler = createScheduler(schedulerOptions);
    const snapshot = scheduler.snapshot();
    const meta = new Map<string, SubtaskMeta>();
    const latestDependencies = new Map(snapshot.seenAttempts.map((item) => [item.subtaskId, item.dependsOn ?? []]));
    task.subTasks.forEach((subtask) => {
      meta.set(subtask.id, {
        decision: {
          id: subtask.id,
          title: subtask.title,
          prompt: subtask.prompt ?? subtask.title,
          continueFromSubtaskId: subtask.continueFromSubtaskId,
          conflictGroup: subtask.conflictGroup,
          writeFiles: subtask.writeFiles,
          progressWeightPercent: subtask.progressWeightPercent,
          taskType: subtask.taskType,
          codingDelivery: subtask.codingDelivery,
          requiresAcceptance: subtask.requiresAcceptance,
          dependsOn: [...(latestDependencies.get(subtask.id) ?? subtask.dependsOn ?? [])],
        },
        communicationFile: subtask.communicationFile,
        summary: subtask.summary,
        executionFailure: subtask.executionFailure,
        executionStatus: subtask.status,
        ...(typeof subtask.lastStartedAt === "number" && Number.isFinite(subtask.lastStartedAt)
          ? { lastStartedAt: subtask.lastStartedAt }
          : {}),
      });
    });
    return {
      taskId: task.id,
      ordinary: true,
      cli: task.cli,
      target,
      prompt: input,
      scheduler,
      createScheduler,
      meta,
      attempts: new Map(),
      finishes: new Map(),
      attemptSeq: nextAttemptSequence(scheduler.snapshot()),
      lastLaunchAt: null,
      consumer: null,
      autoPaused: task.status === "needs-review" || task.status === "error",
      supplementCommitBlocked: false,
      pauseStatus: task.status === "error" ? "error" : "needs-review",
      stopRequested: scheduler.snapshot().parentStopped,
      stopping: false,
      initialPromptDone: false,
      forcePrompt: false,
      closeoutBudget: 0,
      protocolFailureCount: 0,
      mainRetryNoticeCount: 0,
      protocolFailureReason: readLoopPlusProtocolFailureFromSummary(task.finalSummary),
      protocolRecovery: readLoopPlusProtocolRecoveryFromSummary(task.finalSummary),
      currentMain: null,
      currentMainRequest: null,
      currentMainStep: null,
      interruptedMain: null,
      claimedMainRecovery: null,
      reviewStep: null,
      queuedReviewStep: null,
      acquireReviewSlot: createLoopPlusReviewSlots(() => deps.onParallelReviewActivityChange?.(task.id)),
      reportStep: null,
      checkRecoveryBinding: snapshot.seenAttempts.length > 0,
      coldSplitRounds: collectColdSplitRounds(snapshot),
      launching: new Set<string>(),
      unstartedLaunchRecovery: new Set<string>(),
      coldAttemptRecovery: new Set<string>(),
      launchEpoch: new Map(),
      startupReleases: new Map(),
      mainGeneration: 0,
      acceptancePlanEpoch: 0,
      verifiedParentContext: { ...task, id: task.id },
      authorityWithholdCount: 0,
      pumpRequested: false,
      reviewWait: null,
      recoveringWait: false,
      released: false,
      decomposing: false,
      completionPatch: null,
      lifecycle: createLifecycle(),
    };
  }

  function canAdmitConfigLockResume(task: LoopTaskRecord, execution?: FirstLoopMainExecution): boolean {
    if (hasRetiredLoopPlusIdentity(task)) return false;
    const runtime = runtimes.get(task.id);
    if (!runtime) return !execution;
    return !runtime.released && runtime.autoPaused && !runtime.stopRequested && !runtime.recoveringWait
      && (execution ? runtime.preparingMain === execution : !runtime.consumer && !runtime.currentMain)
      && isDeepStrictEqual(runtime.scheduler.snapshot(), createLoopPlusScheduler({
        snapshot: task.loopPlus, maxConcurrency: runtime.scheduler.snapshot().maxConcurrency,
      }).snapshot());
  }

  function continueParent(runtime: ParentRuntime, options: LoopPlusRunOptions): void {
    supersedeMainRecovery(runtime);
    if (runtime.released || runtime.scheduler.snapshot().completed) {
      releaseRuntime(runtime);
      return;
    }
    const task = deps.readTask(runtime.taskId);
    if (!task) throw new LoopPlusUpdateUnconfirmedError(runtime.taskId);
    const before = runtime.scheduler.snapshot();
    const draft = createResumeDraft(runtime, runtime.createScheduler({ snapshot: before }));
    restoreLegacyInterruptedReviews(draft, task);
    restoreInterruptedAttempts(draft, task);
    const resumed = before.parentStopped ? draft.scheduler.resumeParent(draft.coldAttemptRecovery) : null;
    if (resumed && !resumed.ok) {
      deps.appendMessage(runtime.target, "loop-plus-resume-blocked", runtime.taskId);
      settle(runtime);
      return;
    }
    if (runtime.autoPaused || runtime.stopRequested || runtime.lifecycle.settled) {
      cancelCloneReview(runtime);
      runtime.checkRecoveryBinding = true;
    }
    if (runtime.protocolFailureCount > 0) {
      deps.log?.("loop-plus-protocol-recovery", {
        taskId: runtime.taskId,
        attemptState: "explicit_resume",
        protocolFailureCount: runtime.protocolFailureCount,
        result: "manual_resume",
      });
    }
    runtime.protocolFailureCount = 0;
    runtime.forcePrompt = false;
    armLifecycle(runtime);
    const patch: Partial<LoopTaskRecord> = options.resumeMetadata?.(task) ?? {};
    if (task.finalSummary?.startsWith(LOOP_PLUS_PROTOCOL_PAUSE_HEADING)) {
      runtime.protocolFailureReason ??= readLoopPlusProtocolFailureFromSummary(task.finalSummary);
      runtime.protocolRecovery ??= readLoopPlusProtocolRecoveryFromSummary(task.finalSummary);
    }
    if (task.loopPlusBlockReview) patch.loopPlusBlockReview = undefined;
    if (task.mainAiFailureCount || task.mainAiFailureLimitReached) {
      Object.assign(patch, buildResetLoopMainAiFailureState(), { mainAiLastFailureCode: undefined });
    }
    const started = resumed?.started ?? draft.scheduler.promotePending().started;
    persistResumeTransition(runtime, before, "running", {
      draft, resumeExpected: task,
      patch: { ...patch, finalSummary: undefined, loopPlusBlockerKind: undefined, loopExternalPrerequisite: undefined },
    });
    runtime.resumedBlockerSummary = pausedBusinessBlockerSummary(task);
    runtime.autoPaused = false;
    runtime.stopRequested = false;
    runtime.forcePrompt = options.wakeMainOnResume === true || isIdle(runtime);
    launchAll(runtime, started);
    relaunchUnstartedLaunchRecovery(runtime);
    deps.appendMessage(runtime.target, "loop-plus-resumed", runtime.taskId);
    if (!resumed || resumed.wake || hasReview(runtime) || hasReports(runtime) || runtime.forcePrompt
      || before.seenAttempts.some(item => item.repairRequired) || isDependencyBlocked(runtime)) requestPump(runtime);
  }

  function commitResumeWithSupplement(runtime: ParentRuntime, text: string, resumeMetadata?: LoopPlusRunOptions["resumeMetadata"]): void {
    const before = runtime.scheduler.snapshot();
    const staged = runtime.createScheduler({ snapshot: before, maxConcurrency: maxConcurrency(runtime.taskId) });
    const task = deps.readTask(runtime.taskId);
    if (!task) throw new LoopPlusUpdateUnconfirmedError(runtime.taskId);
    const draft = createResumeDraft(runtime, staged);
    restoreLegacyInterruptedReviews(draft, task);
    restoreInterruptedAttempts(draft, task);
    let started: readonly LoopPlusExecutionRecord[] = [];
    if (staged.snapshot().parentStopped) {
      const resumed = staged.resumeParent(draft.coldAttemptRecovery);
      if (!resumed.ok) {
        throw new Error(`Loop+ resume blocked: ${resumed.reason}`);
      }
      started = resumed.started;
    }
    const queued = staged.enqueueUserMessage(text);
    if (!queued.queued) {
      throw new Error("Loop+ supplemental requirement could not be queued");
    }
    draft.autoPaused = false;
    draft.stopRequested = false;
    const patch: Partial<LoopTaskRecord> = {
      ...resumeMetadata?.(task),
      status: "running",
      runtimeInterrupted: undefined,
      loopPlusInterruptedAt: undefined,
      userStopSource: undefined,
      loopPlusBlockReview: undefined,
      loopPlusBlockerKind: undefined,
      loopExternalPrerequisite: undefined,
      finalSummary: undefined,
      ...buildResetLoopMainAiFailureState(),
      mainAiLastFailureCode: undefined,
      updatedAt: now(),
    };
    const resumeCommit = deps.commitExplicitResume;
    publishResume(runtime, () => updateTask(runtime.taskId, buildPersistencePatch(draft, task, patch),
      resumeCommit ? (_id, fields) => resumeCommit(task, fields) : undefined));

    if (runtime.autoPaused || runtime.stopRequested || runtime.lifecycle.settled) {
      cancelCloneReview(runtime);
      runtime.checkRecoveryBinding = true;
    }
    adoptResumeDraft(runtime, draft);
    runtime.resumedBlockerSummary = pausedBusinessBlockerSummary(task);
    runtime.supplementCommitBlocked = false;
    runtime.autoPaused = false;
    runtime.stopRequested = false;
    if (runtime.protocolFailureCount > 0) {
      deps.log?.("loop-plus-protocol-recovery", {
        taskId: runtime.taskId,
        attemptState: "explicit_resume",
        protocolFailureCount: runtime.protocolFailureCount,
        result: "manual_resume",
      });
    }
    runtime.protocolFailureCount = 0;
    runtime.forcePrompt = false;
    armLifecycle(runtime);
    supersedeMainRecovery(runtime);
    launchAll(runtime, started);
    relaunchUnstartedLaunchRecovery(runtime);
    try {
      deps.appendMessage(runtime.target, "loop-plus-resumed", runtime.taskId);
    } catch (error) {
      deps.log?.("loop-plus-resumed-message-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
    if (runtime.currentMain) return;
    requestPump(runtime);
  }

  function persistResumeTransition(
    runtime: ParentRuntime,
    before: LoopPlusSchedulerSnapshot,
    status: "running" | "stopped",
    { store = deps, draft = runtime, patch, resumeExpected, retryIdentityLock = false, preserveRuntimeOnCommitFailure = false }:
      { store?: DecisionTaskStore; draft?: ParentRuntime; patch?: Partial<LoopTaskRecord>; retryIdentityLock?: boolean;
        resumeExpected?: LoopTaskRecord; preserveRuntimeOnCommitFailure?: boolean } = {},
  ): void {
    try {
      const resumeCommit = deps.commitExplicitResume;
      const writer = resumeExpected && resumeCommit ? {
        readTask: () => resumeExpected,
        updateTask: (_id: string, fields: Partial<LoopTaskRecord>) => resumeCommit(resumeExpected, fields),
      } : store;
      const commit = () => persist(draft, {
        ...patch, status, runtimeInterrupted: undefined,
        ...(status === "running" ? { userStopSource: undefined, loopPlusInterruptedAt: undefined } : {}),
      }, writer);
      if (status === "running") publishResume(runtime, commit);
      else commit();
      if (draft !== runtime) adoptResumeDraft(runtime, draft);
    } catch (error) {
      // Publish neither the resumed gate nor the staged launch reservations on failure.
      runtime.scheduler = runtime.createScheduler({ snapshot: before });
      if (preserveRuntimeOnCommitFailure) throw error;
      if (store !== deps || (retryIdentityLock && error instanceof OrdinaryUpdateIdentityLockBusy)) throw error;
      runtime.autoPaused = true;
      runtime.pauseStatus = "error";
      runtime.forcePrompt = false;
      settle(runtime);
      throw error;
    }
  }

  function isIdle(runtime: ParentRuntime): boolean {
    const snapshot = runtime.scheduler.snapshot();
    return !snapshot.completed
      && !snapshot.parentStopped
      && !runtime.stopRequested
      && !hasReview(runtime)
      && snapshot.running.length === 0
      && snapshot.pending.length === 0;
  }

  function resumeInterruptedSubtasks(taskId: string): boolean {
    const runtime = runtimes.get(taskId);
    if (!runtime || runtime.autoPaused || runtime.stopRequested || runtime.released
      || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) {
      if (deps.readTask(taskId)?.schedulingMode === "event_driven") interruptedSubtaskResumeRequests.add(taskId);
      return false;
    }
    interruptedSubtaskResumeRequests.delete(taskId);
    let recovered = false;
    if (runtime.ordinary) {
      const task = deps.readTask(taskId);
      const before = runtime.scheduler.snapshot();
      const draft = createResumeDraft(runtime, runtime.createScheduler({ snapshot: before }));
      recovered = Boolean(task && restoreInterruptedAttempts(draft, task));
      if (recovered) persistResumeTransition(runtime, before, "running", { draft });
    } else {
      recovered = relaunchInterruptedSubtasks(runtime);
    }
    const restarted = relaunchUnstartedLaunchRecovery(runtime);
    if (recovered || restarted) requestPump(runtime);
    return recovered || restarted;
  }

  function canResumeInterruptedSubtask(taskId: string, subtaskId: string, attemptId: string): boolean {
    const runtime = runtimes.get(taskId);
    const task = deps.readTask(taskId);
    if (!runtime || !task || runtime.autoPaused || runtime.stopRequested || runtime.released
      || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed
      || task.status === "completed" || task.userStopSource || task.pendingClarification
      || task.loopPlusBlockReview || task.loopPlusBlockerKind === "admin_required") return false;
    const before = runtime.scheduler.snapshot();
    const record = before.running.find(item => item.subtaskId === subtaskId && item.attemptId === attemptId);
    const seen = before.seenAttempts.find(item => item.subtaskId === subtaskId && item.attemptId === attemptId);
    const hasCompletionReceipt = task.loopPlusAttemptCompletionReceipts?.some(receipt =>
      receipt.subtaskId === subtaskId && receipt.attemptId === attemptId,
    );
    const reviewItems = [...(before.currentReview ? [before.currentReview] : []), ...before.reviewQueue];
    const awaitingAcceptance = reviewItems.some(item => item.subtaskId === subtaskId && item.attemptId === attemptId);
    return Boolean(record && seen?.disposition === "open" && !hasCompletionReceipt && !awaitingAcceptance
      && isInterruptedReservation(runtime, record));
  }

  function resumeInterruptedSubtask(taskId: string, subtaskId: string, attemptId: string): boolean {
    if (!canResumeInterruptedSubtask(taskId, subtaskId, attemptId)) return false;
    const runtime = runtimes.get(taskId);
    const record = runtime?.scheduler.snapshot().running.find(item => item.subtaskId === subtaskId && item.attemptId === attemptId);
    if (!runtime || !record) return false;
    const before = runtime.scheduler.snapshot();
    // Reuse the original reservation, report file and repair evidence. Publish
    // the resumed reservation before the launch pipeline can claim or start it.
    runtime.coldAttemptRecovery.add(attemptId);
    runtime.unstartedLaunchRecovery.add(attemptId);
    runtime.attempts.delete(attemptId);
    try {
      persistResumeTransition(runtime, before, "running", { preserveRuntimeOnCommitFailure: true });
    } catch (error) {
      runtime.coldAttemptRecovery.delete(attemptId);
      runtime.unstartedLaunchRecovery.delete(attemptId);
      deps.log?.("loop-plus-member-resume-commit-failed", {
        taskId, subtaskId, attemptId, error: errorText(error),
      });
      return false;
    }
    launchAll(runtime, [record]);
    return true;
  }

  function relaunchInterruptedSubtasks(runtime: ParentRuntime): boolean {
    const interrupted = runtime.scheduler.snapshot().running.filter(record => isInterruptedReservation(runtime, record));
    interrupted.forEach((record) => runtime.attempts.delete(record.attemptId));
    launchAll(runtime, interrupted);
    return interrupted.length > 0;
  }

  function isInterruptedReservation(runtime: ParentRuntime, record: LoopPlusExecutionRecord): boolean {
    const meta = runtime.meta.get(record.subtaskId);
    if ((meta ? meta.executionStatus !== "blocked" : !runtime.ordinary) || runtime.launching.has(record.attemptId)
      || runtime.unstartedLaunchRecovery.has(record.attemptId) || runtime.finishes.has(record.attemptId)) return false;
    const attempt = runtime.attempts.get(record.attemptId);
    if (attempt && !attempt.settled) return false;
    return !hasSubtaskOwner(runtime, record);
  }

  function hasSubtaskOwner(runtime: ParentRuntime, record: Pick<LoopPlusExecutionRecord, "subtaskId" | "attemptId">): boolean {
    return Boolean(deps.hasActiveSubtask
      ? deps.hasActiveSubtask(runtime.taskId, record.subtaskId, record.attemptId)
      : deps.hasActiveSubtasks?.(runtime.taskId));
  }

  function hasNoExecutingSubtasks(runtime: ParentRuntime, running: readonly LoopPlusExecutionRecord[]): boolean {
    return !runtime.launching.size && !runtime.unstartedLaunchRecovery.size && !runtime.finishes.size
      && running.every(record => isInterruptedReservation(runtime, record)) && !deps.hasActiveSubtasks?.(runtime.taskId);
  }

  function hasInterruptedWork(runtime: ParentRuntime, snapshot: LoopPlusSchedulerSnapshot): boolean {
    return runtime.ordinary && snapshot.running.some(record => isInterruptedReservation(runtime, record));
  }

  function reviewWaitUnchanged(runtime: ParentRuntime, snapshot: LoopPlusSchedulerSnapshot): boolean {
    const deferred = runtime.reviewWait;
    return deferred?.scheduler === runtime.scheduler && deferred.seq === snapshot.seq && !hasInterruptedWork(runtime, snapshot);
  }

  function relaunchUnstartedLaunchRecovery(runtime: ParentRuntime): boolean {
    if (runtime.released || runtime.autoPaused || runtime.stopRequested
      || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) {
      return false;
    }
    const parent = deps.readTask(runtime.taskId);
    if (!parent || parent.status !== "running" || parent.runtimeInterrupted || parent.userStopSource
      || parent.pendingClarification || parent.loopPlusBlockReview || parent.loopPlusBlockerKind === "admin_required") return false;
    const ready = runtime.scheduler.snapshot().running.filter((record) => {
      if (!runtime.unstartedLaunchRecovery.has(record.attemptId) || runtime.launching.has(record.attemptId)) return false;
      if (runtime.finishes.has(record.attemptId) || hasSubtaskOwner(runtime, record)) return false;
      const attempt = runtime.attempts.get(record.attemptId);
      return !attempt || attempt.settled;
    });
    if (ready.length === 0) return false;
    for (const record of ready) {
      runtime.unstartedLaunchRecovery.delete(record.attemptId);
      runtime.attempts.delete(record.attemptId);
      const meta = runtime.meta.get(record.subtaskId);
      if (meta?.executionStatus === "blocked" && !meta.executionFailure) meta.executionStatus = "pending";
    }
    launchAll(runtime, ready);
    return true;
  }

  function discardLostAttempt(taskId: string, runtime: ParentRuntime | undefined, record: LoopPlusExecutionRecord,
    outcome: LoopPlusExecutionOutcome, source: "waiting-watchdog" | "persisted-reconciliation"): void {
    const attempt = runtime?.attempts.get(record.attemptId);
    deps.log?.("loop-plus-attempt-lost", {
      taskId, subtaskId: record.subtaskId, attemptId: record.attemptId, outcome, source,
      handleState: !attempt ? "missing" : attempt.settled ? "settled" : "inactive",
      closeRequested: false, openTabCount: deps.getOpenTabCount?.(), pid: process.pid, hostRssMiB: Math.round(process.memoryUsage.rss() / 1048576),
      ...attempt?.readLostDiagnostics?.(),
    });
    if (!attempt || attempt.settled) return;
    attempt.settled = true;
    try {
      attempt.abort({ preparationFailed: outcome === "failed" });
    } catch (error) {
      deps.log?.("loop-plus-wait-watchdog-abort-failed", { taskId, attemptId: record.attemptId, error: errorText(error) });
    }
  }

  function stopRuntime(runtime: ParentRuntime, source?: LoopTaskRecord["userStopSource"]): void {
    if (runtime.stopping || runtime.scheduler.snapshot().completed) {
      return;
    }
    runtime.stopping = true;
    runtime.pendingMainFailure = undefined;
    runtime.retryCompletion = undefined;
    runtime.stopRequested = true;
    runtime.startupReleases.forEach(release => release());
    cancelCloneReview(runtime);
    runtime.autoPaused = false;
    runtime.decomposing = false;
    runtime.mainGeneration += 1;
    runtime.interruptedMain = null;
    runtime.claimedMainRecovery = null;
    runtime.scheduler.stopParent();
    for (const attemptId of runtime.launching) nextLaunchEpoch(runtime, attemptId);
    runtime.launching.clear();
    abortOrchestratorClarification(loopClarificationScope(runtime.taskId));
    const main = runtime.currentMain;
    runtime.currentMain = null;
    runtime.currentMainRequest = null;
    runtime.currentMainStep = null;
    try {
      const saved = persist(runtime, {
        status: "stopped",
        runtimeInterrupted: undefined,
        ...(source ? { userStopSource: source } : {}),
        loopPlusNextStepPlan: undefined,
        finalSummary: stopSummary(source),
        pendingClarification: undefined,
      });
      if (saved.userStopSource) manualStops.delete(runtime.taskId);
    } catch (error) {
      logPersistenceFailure(runtime.taskId, "parent-stop", error, runtime);
    } finally {
      try {
        main?.abort();
        for (const attempt of runtime.attempts.values()) {
          if (!attempt.settled) attempt.abort();
        }
      } finally {
        runtime.stopping = false;
        settle(runtime);
      }
    }
    deps.appendMessage(runtime.target, "loop-plus-stopped", runtime.taskId);
    deps.log?.("loop-plus-stopped", { taskId: runtime.taskId });
  }

  function invalidSnapshotSummary(reason: string): string {
    return `主任务调度快照${reason === "missing" ? "缺失" : `校验失败（${reason}）`}。已保留原任务记录，十分钟巡检将再次核对。`;
  }

  function rejectSnapshot(task: LoopTaskRecord, reason: string): void {
    updateTask(task.id, {
      status: "error",
      schedulingMode: "event_driven",
      finalSummary: invalidSnapshotSummary(reason),
      updatedAt: now(),
    });
    deps.log?.("loop-plus-snapshot-rejected", { taskId: task.id, reason });
  }

  function requestPump(runtime: ParentRuntime): void {
    if (runtime.supplementCommitBlocked) return;
    runtime.reviewWait = null;
    if (runtime.consumer) {
      runtime.pumpRequested = true;
      return;
    }
    pump(runtime);
  }

  function pump(runtime: ParentRuntime, firstMainExecution?: FirstLoopMainExecution, resumeUserMessage?: string, recovery?: InterruptedMain): void {
    if (runtime.released || runtime.consumer || runtime.interruptedMain || runtime.claimedMainRecovery !== (recovery ?? null)
      || runtime.recoveringWait || (runtime.autoPaused && !firstMainExecution) || runtime.stopRequested || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) {
      return;
    }
    runtime.pumpRequested = false;
    runtime.preparingMain = firstMainExecution;
    let ownedLifecycle = runtime.lifecycle;
    const consumer: Promise<void> = runConsumer(runtime, () => {
      ownedLifecycle = runtime.lifecycle;
    }, firstMainExecution, resumeUserMessage, recovery).catch(async (error: unknown) => {
      if (error instanceof OrdinaryUpdateIdentityLockBusy
        && (!firstMainExecution || firstMainExecution.admitted) && runtime.lifecycle === ownedLifecycle
        && !ownedLifecycle.settled && !runtime.scheduler.snapshot().completed) {
        try {
          if (await recoverConsumerIdentityLock(runtime, error, ownedLifecycle) === "retry") {
            runtime.forcePrompt = true;
          }
          return;
        } catch (recoveryError) {
          error = recoveryError;
        }
      }
      deps.log?.("loop-plus-consumer-failed", {
        taskId: runtime.taskId,
        errorType: error instanceof Error ? error.name : "non-error",
        reason: error instanceof OrdinaryUpdateIdentityLockBusy ? "identity-lock-present"
          : error instanceof LoopPlusUpdateUnconfirmedError ? "update-unconfirmed" : "unknown",
        decisionKind: runtime.consumerDecisionKind,
        stage: error instanceof OrdinaryUpdateIdentityLockBusy || error instanceof LoopPlusUpdateUnconfirmedError
          ? error.stage : runtime.consumerFailureStage ?? "decision-processing",
        phase: runtime.scheduler.snapshot().phase,
        schedulerSeq: runtime.scheduler.snapshot().seq,
        runningCount: runtime.scheduler.snapshot().running.length,
        pendingCount: runtime.scheduler.snapshot().pending.length,
        reviewCount: runtime.scheduler.snapshot().reviewQueue.length + Number(runtime.scheduler.snapshot().currentReview !== null),
      });
      if ((!firstMainExecution || firstMainExecution.admitted) && runtime.lifecycle === ownedLifecycle
        && !ownedLifecycle.settled && !runtime.scheduler.snapshot().completed) {
        pause(runtime, "error", "loop-plus-consumer-failed");
      }
    }).finally(() => {
      if (runtime.consumer !== consumer) {
        return;
      }
      releaseMainReviewCreation(runtime);
      runtime.consumer = null;
      runtime.preparingMain = undefined;
      if (recovery && runtime.claimedMainRecovery === recovery) runtime.claimedMainRecovery = null;
      const followUp = runtime.pumpRequested || runtime.forcePrompt;
      runtime.pumpRequested = false;
      if (!followUp || runtime.autoPaused || runtime.stopRequested || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) {
        return;
      }
      pump(runtime);
    });
    runtime.consumer = consumer;
  }

  async function recoverConsumerIdentityLock(
    runtime: ParentRuntime,
    error: OrdinaryUpdateIdentityLockBusy,
    lifecycle: Lifecycle,
  ): Promise<"retry" | "superseded" | "stopped"> {
    for (let attempt = 0; ; attempt += 1) {
      if (runtime.lifecycle !== lifecycle || lifecycle.settled || runtime.stopRequested || runtime.released) return "stopped";
      let busy = false;
      let task: LoopTaskRecord | null = null;
      try {
        task = deps.readTask(runtime.taskId, { onUnavailable: (reason) => { busy = reason === "identity-lock-present"; } });
      } catch {
        task = null;
      }
      if (task && !busy && runtime.verifiedParentContext
        && !sameLoopPlusMainParent(runtime.verifiedParentContext, task)) {
        deps.log?.("loop-plus-consumer-commit-retry", {
          taskId: runtime.taskId, stage: error.stage, result: "superseded", reason: "parent-identity-changed", attempt,
        });
        runtime.autoPaused = true;
        settle(runtime);
        return "superseded";
      }
      if (task && !busy && (task.status !== "running" || task.userStopSource || task.runtimeInterrupted
        || task.pendingClarification || task.loopPlusBlockReview)) {
        deps.log?.("loop-plus-consumer-commit-retry", {
          taskId: runtime.taskId, stage: error.stage, result: "superseded", reason: "parent-not-running", attempt,
        });
        runtime.autoPaused = true;
        if (task.status === "error" || task.status === "needs-review") runtime.pauseStatus = task.status;
        settle(runtime);
        return "superseded";
      }
      if (task && !busy && task.status === "running" && task.loopPlus) {
        const current = runtime.scheduler.snapshot();
        const durable = runtime.createScheduler({ snapshot: task.loopPlus });
        durable.updateMaxConcurrency(current.maxConcurrency);
        if (isDeepStrictEqual(durable.snapshot(), current)) {
          try {
            promotePendingAndLaunch(runtime, deps, true);
            deps.log?.("loop-plus-consumer-commit-retry", {
              taskId: runtime.taskId, stage: error.stage, result: "retry", reason: "identity-lock-released", attempt,
              phase: current.phase, schedulerSeq: current.seq,
            });
            return "retry";
          } catch (promotionError) {
            if (!(promotionError instanceof OrdinaryUpdateIdentityLockBusy)) throw promotionError;
            busy = true;
          }
        }
      }
      deps.log?.("loop-plus-consumer-commit-retry", {
        taskId: runtime.taskId, stage: error.stage,
        result: attempt < decisionCommitRetryDelaysMs.length ? "retry" : "waiting-for-watchdog",
        reason: busy ? "identity-lock-present" : task ? "snapshot-diverged" : "read-unavailable",
        attempt,
        phase: runtime.scheduler.snapshot().phase,
        schedulerSeq: runtime.scheduler.snapshot().seq,
      });
      await waitForDecisionCommit(runtime, attempt);
    }
  }

  function appendMainRetryNotice(runtime: ParentRuntime, reason: string): void {
    const attempt = ++runtime.mainRetryNoticeCount;
    try {
      deps.appendMainRetryChat?.(runtime.taskId, attempt, reason);
    } catch {
      deps.log?.("loop-plus-main-retry-chat-failed", { taskId: runtime.taskId, attempt });
    }
  }

  function retainMainInterruption(task: LoopTaskRecord, interruptedAt: number): boolean {
    if (task.loopPlusInterruptedAt !== undefined) return true;
    const patch = { loopPlusInterruptedAt: interruptedAt };
    return deps.commitOrdinaryRun ? Boolean(deps.commitOrdinaryRun(task, patch)) : Boolean(updateTask(task.id, patch));
  }

  function releaseMainReviewCreation(runtime: ParentRuntime): void {
    const release = runtime.releaseMainReviewCreation;
    runtime.releaseMainReviewCreation = undefined;
    release?.();
  }

  async function runConsumer(runtime: ParentRuntime, adoptCommittedLifecycle: () => void, firstMainExecution?: FirstLoopMainExecution, resumeUserMessage?: string, recovery?: InterruptedMain): Promise<void> {
    if (recovery) await Promise.resolve();
    let executionRetryReason: string | null = null;
    let retryStartedAt: number | undefined;
    while ((firstMainExecution || !runtime.autoPaused) && !runtime.stopRequested && !runtime.scheduler.snapshot().parentStopped) {
      releaseMainReviewCreation(runtime);
      const retryReason = !firstMainExecution && !recovery
        ? executionRetryReason ?? (runtime.protocolFailureCount > 0 ? runtime.protocolFailureReason : null) : null;
      if (retryReason) {
        if (retryStartedAt === undefined) {
          const task = deps.readTask(runtime.taskId);
          retryStartedAt = task?.loopPlusInterruptedAt ?? now();
          if (task?.id === runtime.taskId && task.status === "running" && !retainMainInterruption(task, retryStartedAt)) {
            runtime.autoPaused = true;
            settle(runtime);
            return;
          }
        } else {
          const retryGeneration = runtime.mainGeneration;
          await waitForMainWatchdog(runtime);
          if (runtime.lifecycle.settled || runtime.mainGeneration !== retryGeneration) return;
        }
        if (!isRecentLoopPlusInterruption(retryStartedAt, now())) {
          pauseExpiredRecovery(runtime, retryStartedAt);
          return;
        }
      } else {
        retryStartedAt = undefined;
      }
      const execution = firstMainExecution;
      firstMainExecution = undefined;
      const recovering = recovery;
      recovery = undefined;
      if (recovering && runtime.claimedMainRecovery !== recovering) return;
      if (!execution && !recovering && runtime.scheduler.snapshot().seenAttempts.some(item => item.repairRequired)) {
        promotePendingAndLaunch(runtime);
      }
      let step = recovering?.step ?? (execution ? null : planStep(runtime));
      if (recovering?.step.kind === "review" && canRestoreReviewBinding(runtime)) {
        cancelCloneReview(runtime);
        step = reviewBindingStep();
      }
      if (!step && !execution) return;
      if (step?.deferredDecision && !execution && !recovering) {
        const decision = step.deferredDecision;
        step.deferredDecision = undefined;
        const outcome = await applyDecision(runtime, step, decision, deps.readTask(runtime.taskId));
        if (outcome !== "continue") return;
        continue;
      }
      const retained = runtime.retryCompletion;
      runtime.retryCompletion = undefined;
      if (retained && step && !execution && !recovering && deps.commitOrdinaryRun
        && sameLoopPlusReportIds(retained.step.reportEventIds, step.reportEventIds)
        && retained.step.userMessageCount === step.userMessageCount) {
        const staged = readyCompletion(runtime, step, retained.decision, retained.paused);
        if (staged) {
          const outcome = await commitReadyCompletion(runtime, step, retained.decision, staged, retained.paused, deps.commitOrdinaryRun);
          if (outcome === "stop") return;
          continue;
        }
      }
      runtime.consumerDecisionKind = step?.kind;
      runtime.consumerFailureStage = undefined;
      const generation = runtime.mainGeneration;
      const acceptancePlanEpoch = runtime.acceptancePlanEpoch;
      const request: LoopPlusMainRequest = recovering ? {
        ...(step?.restoreReviewBinding ? buildMainRequest(runtime, step) : recovering.acceptancePlanEpoch === acceptancePlanEpoch ? recovering.request : buildMainRequest(runtime, recovering.step, undefined, false)),
        target: { ...recovering.target },
      } : step ? buildMainRequest(runtime, step) : {
        taskId: runtime.taskId, kind: "continue" as const, target: runtime.target,
        prompt: runtime.prompt.displayPrompt, modelPrompt: runtime.prompt.modelPrompt ?? runtime.prompt.displayPrompt,
        reviewEventId: null, firstMainExecution: execution,
      };
      let originalParent = runtime.verifiedParentContext;
      let receiptDirectory: string | undefined;
      let invocationFinished = false;
      let decisionSubmission: ReturnType<typeof inspectLoopPlusDecisionSubmission> | undefined;
      const prepareDecisionSubmission = (outgoing: LoopPlusMainRequest) => {
        if (!outgoing.renderDecisionPrompt || invocationFinished) return;
        try {
          receiptDirectory ??= createLoopPlusDecisionDirectory();
        } catch {
          deps.log?.("loop-plus-decision-receipt-unavailable", { stage: "create" });
          return;
        }
        outgoing.decisionReceiptDirectory = receiptDirectory;
        outgoing.modelPrompt = outgoing.renderDecisionPrompt(receiptDirectory, !recovering);
      };
      if (execution) {
        execution.prepareMain = async (task) => {
          const draft = createResumeDraft(runtime, runtime.createScheduler({ snapshot: task.loopPlus, maxConcurrency: maxConcurrency(runtime.taskId) }));
          draft.autoPaused = false;
          draft.protocolFailureCount = 0;
          draft.forcePrompt = true;
          restoreInterruptedAttempts(draft, task);
          const message = resumeUserMessage?.trim();
          if (message) draft.scheduler.enqueueUserMessage(message);
          const before = draft.scheduler.snapshot();
          const repairIds = automaticRepairIds(draft, before);
          if (repairIds.length) {
            const repairs = originalRepairSubtasks(repairIds, task);
            if (typeof repairs === "string") throw new Error(repairs);
            const staged = stageDispatch(draft, repairs, before);
            if (staged.dispatched.rejected.length) throw new Error("恢复返修派发失败：" + staged.dispatched.rejected.map(item => item.subtaskId + " " + item.reason).join("、"));
          }
          const promoted = draft.scheduler.promotePending();
          const preparedStep = planStep(draft, task);
          if (!preparedStep) throw new Error(execution.unavailableMessage);
          const patch: Partial<LoopTaskRecord> = {
            ...buildResetLoopMainAiFailureState(),
            mainAiLastFailureCode: undefined,
            finalSummary: undefined,
            loopPlusBlockReview: undefined,
            loopPlusBlockerKind: undefined,
            loopExternalPrerequisite: undefined,
            loopPlusInterruptedAt: undefined,
            runtimeInterrupted: undefined,
            userStopSource: undefined,
            status: "running",
            supplementalRequirements: execution.resumeRequirements?.(task) ?? task.supplementalRequirements,
          };
          const projectedTask = { ...task, ...patch };
          const preparedRequest = buildMainRequest(draft, preparedStep, projectedTask);
          prepareDecisionSubmission(preparedRequest);
          const persistedPatch = buildPersistencePatch(draft, task, patch);
          return {
            displayPrompt: preparedRequest.prompt,
            modelPrompt: preparedRequest.modelPrompt,
            commit: () => {
              originalParent = publishResume(runtime, () => updateTask(runtime.taskId, persistedPatch, deps.commitConfigLockResume));
              armLifecycle(draft);
              Object.assign(request, preparedRequest);
              Object.assign(runtime, draft, { currentMainRequest: request, currentMainStep: preparedStep });
              adoptCommittedLifecycle();
              step = preparedStep;
            },
            afterSend: () => {
              launchAll(runtime, promoted.started);
              relaunchUnstartedLaunchRecovery(runtime);
              deps.appendMessage(runtime.target, "loop-plus-resumed", runtime.taskId);
              if (preparedStep.kind === "user") deps.appendMessage(runtime.target, "loop-plus-user-messages", runtime.taskId);
            },
          };
        };
      }
      let handle: LoopPlusMainHandle | null = null;
      let content: string | null = null;
      let receiptContent: string | undefined;
      let receiptIssue: string | undefined;
      let failed = false;
      let failureMessage = "";
      let failureInfo: ErrorInfo | undefined;
      let recoverySendDenied = false;
      const originalTarget = { ...request.target };
      const startedAt = Date.now();
      try {
        if (recovering) {
          if (!canSendMainRecovery(runtime, recovering)) {
            abandonMainRecovery(runtime, recovering);
            return;
          }
          request.interruptedNativeSessionId = recovering.nativeSessionId;
          request.canSendAutoResumedMain = () => {
            if (recovering.sendAdmitted || recoverySendDenied) return false;
            const allowed = canSendMainRecovery(runtime, recovering);
            recovering.sendAdmitted = allowed;
            recoverySendDenied = !allowed;
            if (allowed) appendMainRetryNotice(runtime, "上一次主任务调用在发送后意外退出，正在原会话续跑。");
            return allowed;
          };
        }
        if (step?.kind === "user" && !recovering) {
          deps.appendMessage(runtime.target, "loop-plus-user-messages", runtime.taskId);
        }
        if (!execution && !recovering) {
          if (retryReason) appendMainRetryNotice(runtime, retryReason);
          executionRetryReason = null;
        }
        prepareDecisionSubmission(request);
        if (step?.allowParallelReview && supportsLoopPlusCloneReview(request.target.cli)) {
          request.reviewCreation = new Promise<void>((resolve) => { runtime.releaseMainReviewCreation = resolve; });
        }
        handle = deps.runMain(request);
        runtime.currentMainRequest = request;
        runtime.currentMainStep = step;
        runtime.currentMain = handle;
        content = await handle.promise;
        decisionSubmission = inspectLoopPlusDecisionSubmission(receiptDirectory, content);
        if (decisionSubmission.kind === "receipt" || decisionSubmission.kind === "mixed") receiptContent = decisionSubmission.receiptText;
        if (decisionSubmission.kind === "invalid") {
          receiptIssue = decisionSubmission.reason === "multiple_candidates" ? "DecisionReceiptMultipleCandidates"
            : decisionSubmission.reason === "invalid_reference" ? "DecisionReceiptReferenceInvalid"
              : decisionSubmission.reason === "missing" ? "DecisionReceiptMissing" : "DecisionReceiptUnreadable";
        }
        if (content === null && acceptancePlanEpoch === runtime.acceptancePlanEpoch && !runtime.stopRequested && !runtime.released && !runtime.autoPaused
          && (!execution || execution.admitted) && !recovering && !handle.wasCancelled?.() && !wasMainInterrupted(handle)) {
          throw loopPlusMainFailure("LOOP_PLUS_RUN_UNCONFIRMED");
        }
      } catch (error) {
        failed = true;
        failureInfo = getErrorInfo(error);
        failureMessage = failureInfo.message;
      } finally {
        invocationFinished = true;
        if (receiptDirectory) {
          try { rmSync(receiptDirectory, { recursive: true, force: true }); }
          catch { deps.log?.("loop-plus-decision-receipt-unavailable", { stage: "cleanup" }); }
        }
        if (handle && runtime.currentMain === handle) {
          runtime.currentMain = null;
          runtime.currentMainRequest = null;
          runtime.currentMainStep = null;
        }
      }
      // A cancelled invocation has no response to classify. Preserve thrown failures,
      // including failures racing a stop, as terminal errors rather than hiding them.
      const cancelledWithoutResponse = !failed && content === null && (
        runtime.stopRequested || runtime.released || runtime.autoPaused
        || acceptancePlanEpoch !== runtime.acceptancePlanEpoch || Boolean(handle?.wasCancelled?.())
      );
      if (step) {
        if (cancelledWithoutResponse) deps.log?.("loop-plus-main-cancelled", { requestPhase: step.kind });
        else recordMainTerminal(runtime, step, content, Date.now() - startedAt, failed, failureInfo?.code);
      }
      const executionCode = failureInfo?.code;
      const admissionFailed = isLoopPlusMainFailureCode(executionCode);
      const supersededByPlan = acceptancePlanEpoch !== runtime.acceptancePlanEpoch && !admissionFailed;
      if (recovering && !recovering.sendAdmitted && (!supersededByPlan || recoverySendDenied)) {
        abandonMainRecovery(runtime, recovering);
        return;
      }
      if (recovering && !supersededByPlan && runtime.claimedMainRecovery === recovering) runtime.claimedMainRecovery = null;
      if (!step || (execution && !execution.admitted) || runtime.released || runtime.autoPaused || generation !== runtime.mainGeneration || runtime.stopRequested || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) {
        return;
      }
      if (supersededByPlan) {
        if (recovering) {
          recovering.sendAdmitted = false;
          recovery = recovering;
        }
        continue;
      }
      if (admissionFailed && originalParent) {
        runtime.autoPaused = true;
        runtime.pauseStatus = "needs-review";
        runtime.decomposing = false;
        runtime.pendingMainFailure = { parent: originalParent, code: executionCode, message: failureMessage, at: now() };
        commitPendingMainFailure(runtime);
        settle(runtime);
        return;
      }
      if (!admissionFailed && handle?.wasCancelled?.()) {
        stopRuntime(runtime);
        return;
      }
      const task = deps.readTask(runtime.taskId);
      if (!execution && !admissionFailed && wasMainInterrupted(handle)) {
        const boundTarget = { ...originalTarget, sessionId: originalTarget.sessionId ?? request.target.sessionId };
        const interrupted: InterruptedMain = {
          interruptedAt: recovering?.interruptedAt ?? task?.loopPlusInterruptedAt ?? now(),
          step, target: boundTarget, request: {
            ...request, target: boundTarget, modelPrompt: request.prompt, decisionReceiptDirectory: undefined,
          }, generation, acceptancePlanEpoch, sendAdmitted: false,
          nativeSessionId: handle?.getInterruptedNativeSessionId?.(),
        };
        if (!isLiveMainRecovery(runtime, interrupted) || !isRecoverableMainTask(task, boundTarget, runtime.taskId)) {
          runtime.autoPaused = true;
          settle(runtime);
          return;
        }
        if (!retainMainInterruption(task, interrupted.interruptedAt)) {
          runtime.autoPaused = true;
          settle(runtime);
          return;
        }
        runtime.interruptedMain = interrupted;
        deps.log?.("loop-plus-main-interrupted", { taskId: runtime.taskId, kind: step.kind, recovering: Boolean(recovering) });
        return;
      }
      const unknownRecoveryExit = !!recovering && (failed || content === null);
      const failure = failed || unknownRecoveryExit ? buildNextLoopMainAiFailureState(task ?? {}, {
        failureMessage: failureMessage || (unknownRecoveryExit ? "无法确认主任务自动续跑的退出原因。" : ""), now: now(),
      }) : null;
      const nonRetryable = unknownRecoveryExit || execution?.startRejected || admissionFailed
        || failureInfo?.code === RUNTIME_CONFIG_LOCK_TIMEOUT || failureInfo?.code === "SESSION_RUN_ACTIVE"
        || isNonRetryableCodexThreadError(failureInfo?.code, failureMessage);
      if (failure) {
        const code = failureInfo?.code;
        updateTask(runtime.taskId, {
          ...failure,
          mainAiFailureLimitReached: false,
          mainAiLastFailureCode: code === RUNTIME_CONFIG_LOCK_TIMEOUT && handle?.hasStarted?.() !== false ? null : code ?? null,
          schedulingMode: "event_driven",
          updatedAt: now(),
        });
        if (nonRetryable) {
          pause(runtime, "needs-review", "loop-plus-main-non-retryable",
            buildLoopMainAiFailureSummary(failure, { nonRetryable: true, code }), false, mainFailureBlocker(code));
          return;
        }
        executionRetryReason = code === "ETIMEDOUT" ? "上一次主任务调用超时。"
          : code === "ECONNRESET" ? "上一次主任务调用的连接被重置。"
          : "上一次主任务执行调用失败，宿主正在重新发起调用。";
        if (step.kind !== "review") {
          runtime.forcePrompt = true;
        }
        continue;
      }
      const permit = handle?.getReviewPermit?.();
      runtime.nativeReviewPermit = permit && { ...permit, generation, planEpoch: acceptancePlanEpoch };
      if (step.restoreReviewBinding) {
        // The native turn has finished. Admission checks the actual permit and can finish issuing
        // it on the verified route without consuming the frozen events or running the main again.
        runtime.checkRecoveryBinding = false;
        continue;
      }
      if (step.coldSplit) {
        if (commitColdSplit(runtime, step.coldSplit.event.eventId, content, originalParent) === "stop") return;
        continue;
      }
      if (content && step.parallelReviewResults?.length) {
        runtime.notifiedParallelAttempts ??= new Set();
        for (const row of step.parallelReviewResults) runtime.notifiedParallelAttempts.add(row.attemptId);
      }
      const parent = resolveParentContext(runtime, "decision-validation", step);
      const guardedParent = deps.commitOrdinaryRun && originalParent ? originalParent : null;
      const acceptancePlanKeys = listLoopPlusAcceptancePlanFeedbackItems(parent.record?.loopPlusAcceptancePlan)
        .map((item) => item.key);
      // 用户可在主模型执行期间改设置，提交决策前同步准入容量。
      runtime.scheduler.updateMaxConcurrency(maxConcurrency(runtime.taskId));
      const frozenParseInput = {
        subtaskMax: decisionSubtaskMax(runtime.taskId),
        acceptancePlanKeys,
        requireAcceptanceFeedback: true,
        acceptancePolicyVersion: step.acceptancePolicyVersion,
        frozenReviewOutcomes: step.frozenReviewOutcomes,
        requireProgressPercent: true,
        requireProgressEstimate: true,
        requireProgressWeightPercent: true,
        allowDirectCompletion: canCompleteDirectly(runtime, parent.authoritative ? parent.record : guardedParent),
        frozenReviewEventIds: step.eventIds.slice(),
        frozenReviewSubtasks: step.reviewSubtasks,
        frozenReviewHistory: step.reviewHistory,
        allowParallelReview: step.allowParallelReview,
      };
      let parsed: LoopPlusDecisionParseResult;
      if (receiptIssue) {
        parsed = { decision: null, rejectionKind: "format", formatDiagnostic: { code: receiptIssue },
          rejectionReason: "本轮决策回执无法使用。请按当前提示重新生成并提交新的短回执。" };
      } else if (decisionSubmission?.kind === "mixed") {
        const inlineParsed = parseLoopPlusDecisionForFrozenInput(decisionSubmission.decisionText, frozenParseInput);
        const receiptParsed = parseLoopPlusDecisionForFrozenInput(decisionSubmission.receiptText, frozenParseInput);
        if (!inlineParsed.decision) {
          parsed = { decision: null, rejectionKind: "format", formatDiagnostic: { code: "MixedDecisionInvalid" },
            rejectionReason: "混合提交中的完整决策未通过当前协议校验。" };
        } else if (!receiptParsed.decision) {
          parsed = { decision: null, rejectionKind: "format", formatDiagnostic: { code: "DecisionReceiptSnapshotMismatch" },
            rejectionReason: "回执正文无法按当前冻结上下文校验。" };
        } else if (!isDeepStrictEqual(inlineParsed.decision, receiptParsed.decision)) {
          parsed = { decision: null, rejectionKind: "format", formatDiagnostic: { code: "DecisionReceiptDecisionMismatch" },
            rejectionReason: "混合提交中的完整决策与回执正文不一致。" };
        } else {
          parsed = receiptParsed;
        }
      } else {
        parsed = parseLoopPlusDecisionForFrozenInput(receiptContent ?? content, frozenParseInput);
      }
      const decision = parsed.decision;
      if (decision?.status !== "parallel_review") releaseMainReviewCreation(runtime);
      if (decision?.status === "clarify") {
        const outcome = await waitForLoopPlusClarification(runtime, step, decision, content ?? "");
        if (outcome === "stop") {
          return;
        }
        continue;
      }
      if (parsed.decision && receiptContent && content) {
        try { deps.replaceDecisionReceipt?.(runtime.target, runtime.taskId, content, receiptContent); }
        catch { deps.log?.("loop-plus-decision-receipt-unavailable", { stage: "message-projection" }); }
      }
      runtime.consumerDecisionKind = step.kind;
      runtime.consumerFailureStage = "decision-application";
      const application = applyDecision(runtime, step, parsed, guardedParent);
      let applied: LoopPlusDecisionOutcome;
      try {
        applied = typeof application === "string" ? application : await application;
      } catch (error) {
        runtime.consumerFailureStage ??= "decision-commit";
        throw error;
      }
      runtime.consumerFailureStage = undefined;
      if (applied === "stop") {
        return;
      }
      if (applied === "wait") {
        const interrupted = step.interruptedAttempts;
        if (interrupted?.size && runtime.scheduler.snapshot().running.some(record =>
          interrupted.get(record.subtaskId) === record.attemptId && isInterruptedReservation(runtime, record))) {
          runtime.forcePrompt = true;
          runtime.reviewWait = null;
          continue;
        }
        if (hasUserMessages(runtime) || hasReview(runtime) || hasReports(runtime)) {
          continue;
        }
        return;
      }
    }
  }

  function commitColdSplit(runtime: ParentRuntime, eventId: string, content: string | null, original?: LoopTaskRecord | null): "stop" | "continue" {
    const decision = readColdSplitDecision(content, eventId);
    if (!decision) return protocolMiss(runtime, false);
    const parent = deps.readTask(runtime.taskId, { waitForIdentityLock: true });
    const before = runtime.scheduler.snapshot();
    if (!original || !parent?.loopPlus || !sameLoopPlusMainParent(original, parent) || parent.status !== "running"
      || parent.runtimeInterrupted || parent.userStopSource || parent.pendingClarification
      || !isDeepStrictEqual(runtime.createScheduler({ snapshot: parent.loopPlus, maxConcurrency: before.maxConcurrency }).snapshot(), before)) {
      deps.log?.("loop-plus-cold-split-withheld", { taskId: runtime.taskId });
      runtime.autoPaused = true;
      settle(runtime);
      return "stop";
    }
    if (!isDeepStrictEqual(original.supplementalRequirements, parent.supplementalRequirements)) return "continue";
    const staged = runtime.createScheduler({ snapshot: before });
    if (!staged.resolveColdSplit(eventId, decision)) return "continue";
    const store = deps.commitOrdinaryRun ? ordinaryDecisionStore({ current: parent }, deps.commitOrdinaryRun) : deps;
    const saved = persist({ ...runtime, scheduler: staged }, {
      ...buildResetLoopMainAiFailureState(), mainAiLastFailureCode: undefined, loopPlusInterruptedAt: undefined,
    }, store, "cold-split");
    if (!isDeepStrictEqual(saved.loopPlus, staged.snapshot())) throw new LoopPlusUpdateUnconfirmedError(runtime.taskId, "cold-split");
    runtime.scheduler = staged;
    runtime.coldSplitRounds.delete(eventId);
    runtime.reviewStep = null;
    clearProtocolFailure(runtime);
    runtime.forcePrompt = true;
    return "continue";
  }

  function wasMainInterrupted(handle: LoopPlusMainHandle | null): boolean {
    try {
      return handle?.wasUnexpectedlyInterrupted?.() === true && handle.hasStarted?.() === true;
    } catch {
      return false;
    }
  }

  function heldBatchIntact(snapshot: LoopPlusSchedulerSnapshot, step: MainStep): boolean {
    if (sameLoopPlusReportIds(step.eventIds, snapshot.queuedCloneReviewEventIds ?? [])) {
      const offset = snapshot.frozenCloneReviewEventIds?.length ?? 0;
      const events = [snapshot.currentReview, ...snapshot.reviewQueue].filter(Boolean).slice(offset, offset + step.eventIds.length);
      return step.eventIds.length > 0 && events.every((item, index) => item?.eventId === step.eventIds[index]);
    }
    const current = snapshot.currentReview;
    if (step.eventIds.length === 0 || (snapshot.frozenCloneReviewEventIds
      && !sameLoopPlusReportIds(step.eventIds, snapshot.frozenCloneReviewEventIds))) {
      return false;
    }
    const live = current
      ? [current.eventId, ...snapshot.reviewQueue.map((item) => item.eventId)]
      : snapshot.reviewQueue.map((item) => item.eventId);
    return step.eventIds.every((eventId, index) => live[index] === eventId);
  }

  function cancelCloneReview(runtime: ParentRuntime): void {
    runtime.reviewAdmission?.abort();
    runtime.queuedReviewStep?.cloneReview?.abort.abort();
    runtime.queuedReviewStep = null;
    if (!runtime.reviewStep) return;
    runtime.reviewStep.cloneReview?.abort.abort();
    runtime.reviewStep = { ...runtime.reviewStep, cloneReview: undefined, reviewRunning: false,
      parallelReviewPhase: undefined, reviewProgress: undefined, refreshReview: true };
  }

  function canRestoreReviewBinding(runtime: ParentRuntime): boolean {
    const capability = deps.cloneReview;
    if (!runtime.ordinary || !capability || !supportsLoopPlusCloneReview(runtime.target.cli)) return false;
    const snapshot = runtime.scheduler.snapshot();
    return selectParallelReviewItems(previewCloneReviewItems(snapshot), snapshot.seenAttempts).length > 0
      && capability.readGate({ taskId: runtime.taskId, target: runtime.target }).enabled;
  }

  function parallelReviewGateOpen(runtime: ParentRuntime, snapshot: LoopPlusSchedulerSnapshot, reviewEnabledAtTrigger = false): boolean {
    const capability = deps.cloneReview;
    if (!runtime.ordinary || !capability || !supportsLoopPlusCloneReview(runtime.target.cli)
      || snapshot.parentStopped || snapshot.completed) return false;
    const task = deps.readTask(runtime.taskId, { waitForIdentityLock: true });
    if (!task || task.loopPlusBlockReview || task.pendingClarification || task.status !== "running") return false;
    try {
      const gate = capability.readGate({ taskId: runtime.taskId, target: runtime.target,
        ...(reviewEnabledAtTrigger ? { reviewEnabledAtTrigger: true as const } : {}) });
      return gate.enabled === true && gate.unavailable !== "unverified-cli";
    } catch {
      return false;
    }
  }

  function reviewBindingStep(): MainStep {
    return { ...plainStep("continue"), restoreReviewBinding: true };
  }

  async function prepareParallelReview(runtime: ParentRuntime, capability: LoopPlusOrchestrationCloneReview,
    abort: AbortController, before: LoopPlusSchedulerSnapshot, candidates: readonly LoopPlusReviewItem[],
    onStartupComplete?: () => void): Promise<{
      clone?: CloneReviewBatch; progress: (items: readonly string[]) => CloneReviewProgress; reason: ReviewDiagnosticReason;
    }> {
    const nativePermit = runtime.nativeReviewPermit;
    const queuedBatch = sameLoopPlusReportIds(candidates.map(item => item.eventId), before.queuedCloneReviewEventIds ?? []);
    const reviewerItems = selectParallelReviewItems(candidates, before.seenAttempts);
    const reviewerIds = reviewerItems.map(item => item.eventId);
    const diagnostics = new CloneReviewDiagnostics(capability.diagnosticSink, runtime.taskId);
    let reason: ReviewDiagnosticReason = "stale";
    const setReason = (next: ReviewDiagnosticReason) => { reason = next; };
    // A blank main tab acquires its native session during the first turn.
    // Adopt the persisted identity only once. Later changes invalidate the batch.
    if (!runtime.target.sessionId && runtime.verifiedParentContext) {
      const live = deps.readTask(runtime.taskId, { waitForIdentityLock: true });
      if (live?.sessionId && sameLoopPlusMainParent(runtime.verifiedParentContext, live)) {
        runtime.target = { ...runtime.target, sessionId: live.sessionId };
      }
    }
    const owner = Object.freeze({ taskId: runtime.taskId, target: Object.freeze({ ...runtime.target }), reviewEnabledAtTrigger: true as const });
    const timeoutMs = typeof capability.timeoutMs === "number" && Number.isFinite(capability.timeoutMs)
      ? Math.max(1, Math.min(capability.timeoutMs, CLONE_REVIEW_TIME_MAX_MS)) : CLONE_REVIEW_TIME_MAX_MS;
    const generation = runtime.mainGeneration;
    const planEpoch = runtime.acceptancePlanEpoch;
    const parent = runtime.verifiedParentContext;
    let clone: CloneReviewBatch | undefined;
    let phase: CloneReviewPhase = "preparing";
    let startedSlots = 0;
    const startedEventIds: string[] = [];
    const slotFailures: CloneReviewProgress["fallback"][number][] = [];
    const progress = (items: readonly string[]): CloneReviewProgress => {
      const allFellBack = !clone || phase === "fallback" || abort.signal.aborted;
      const fallback = [...slotFailures];
      if (allFellBack) {
        const covered = new Set(slotFailures.flatMap(slot => slot.eventIds));
        const deferred = items.filter(id => !reviewerIds.includes(id) && !covered.has(id));
        if (deferred.length) fallback.push({ eventIds: deferred, reason: "requires-main-review" });
        const remaining = items.filter(id => reviewerIds.includes(id) && !covered.has(id));
        if (remaining.length) fallback.push({ eventIds: remaining, reason });
      }
      return { deliveries: clone?.batch.events.length ?? items.length, slots: clone ? Math.min(CLONE_REVIEW_SESSION_MAX, reviewerItems.length) : 0,
        started: startedSlots, startedEventIds: [...startedEventIds], fallback };
    };
    let probeRetries = 0;
    const verifyBinding = async (phase: "admission" | "start" | "fork" | "confirm", signal: AbortSignal,
      check: (report: BindingReporter) => Promise<boolean | void>, reportSlot?: BindingReporter) => {
      for (;;) {
        if (signal.aborted) return false;
        let cause: CloneReviewBindingDiagnosticReason | undefined;
        const report: BindingReporter = (code, timing, providerDiagnostic) => {
          if (phase === "fork" && !isRetryableCloneReviewProbe(code)) reportSlot?.(code, timing, providerDiagnostic);
          else diagnostics.record("binding", code, reviewerIds.length, 0, undefined, timing && { ...timing, phase }, providerDiagnostic);
          if (code === "compaction-finished" || code === "binding-refreshed") return;
          // A generic failure may follow the specific cause from the runner.
          if (!cause || (code !== "binding-refresh-failed" && code !== "identity-changed")) cause = code;
        };
        try {
          const result = await check(report);
          if (result === true || (result === undefined && (phase === "start" || phase === "confirm"))) return true;
        } catch {}
        if (!isRetryableCloneReviewProbe(cause) || probeRetries >= REVIEW_PROBE_MAX_RETRIES) {
          if (phase !== "fork") setReason(cause ?? "route-refresh-failed");
          else if (cause && isRetryableCloneReviewProbe(cause)) reportSlot?.(cause);
          return false;
        }
        if (!selectionCurrent()) return false;

        probeRetries++;
        diagnostics.record("binding", "binding-retry-requested", reviewerIds.length, 0, undefined, undefined, { probeRetry: probeRetries, phase });
        try {
          await waitForProbeRetry(REVIEW_PROBE_RETRY_INTERVAL_MS, undefined, { signal });
        } catch { if (phase !== "fork") setReason("cancelled"); return false; }
        if (!selectionCurrent()) return false;
      }
    };
    const setReviewPhase = (next: CloneReviewPhase) => {
      if (phase === next) return;
      if (phase === "running" || next === "running") {
        diagnostics.record("panel", next === "running" ? "activity-active" : "activity-inactive", Math.max(1, clone?.batch.events.length ?? 1));
      }
      phase = next;
      try { deps.onParallelReviewActivityChange?.(owner.taskId); } catch {}
    };
    const matchesSelection = (items: readonly LoopPlusReviewItem[], snapshot: LoopPlusSchedulerSnapshot) => {
      if (items.length !== candidates.length || !items.every((item, i) => sameCloneReviewEvent(item, candidates[i])
        && item.outcome === candidates[i].outcome)) return false;
      const selected = selectParallelReviewItems(items, snapshot.seenAttempts);
      return selected.length === reviewerItems.length && selected.every((item, i) => sameCloneReviewEvent(item, reviewerItems[i]));
    };
    const hasFrozenPrefix = (snapshot: LoopPlusSchedulerSnapshot) => {
      const queued = sameLoopPlusReportIds(candidates.map(item => item.eventId), snapshot.queuedCloneReviewEventIds ?? []);
      const ids = queued ? snapshot.queuedCloneReviewEventIds : snapshot.frozenCloneReviewEventIds;
      const offset = queued ? snapshot.frozenCloneReviewEventIds?.length ?? 0 : 0;
      const pending = [snapshot.currentReview, ...snapshot.reviewQueue].filter((item): item is LoopPlusReviewItem => !!item).slice(offset, offset + candidates.length);
      return !snapshot.parentStopped && !snapshot.completed && !!snapshot.currentReview && ids?.length === candidates.length
        && snapshot.authorizedCloneReviewBatches?.some(batch => sameLoopPlusReportIds(batch, ids)) === true
        && candidates.every((item, i) => item.eventId === ids[i])
        && matchesSelection(pending, snapshot);
    };
    const isOwnerCurrent = (): boolean => {
      if (!parent || abort.signal.aborted || runtime.stopRequested || runtime.released || runtime.autoPaused
        || runtime.mainGeneration !== generation || runtime.acceptancePlanEpoch !== planEpoch
        || runtimes.get(owner.taskId) !== runtime || ![runtime.reviewStep?.cloneReview, runtime.queuedReviewStep?.cloneReview].includes(clone)
        || !isDeepStrictEqual(owner.target, runtime.target) || !hasFrozenPrefix(runtime.scheduler.snapshot())) return false;
      let readFailure: ReviewDiagnosticReason = "task-read-unavailable";
      const task = deps.readTask(owner.taskId, { waitForIdentityLock: true,
        onUnavailable: code => { readFailure = reviewTaskReadFailure(code); } });
      if (!task) { setReason(readFailure); return false; }
      if (!sameLoopPlusMainParent(parent, task)) { setReason("permit-parent-changed"); return false; }
      if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) { setReason("task-inactive"); return false; }
      if (!task.loopPlus || !hasFrozenPrefix(task.loopPlus as LoopPlusSchedulerSnapshot)) { setReason("batch-changed"); return false; }
      return true;
    };
    const isCurrent = (request: FrozenCloneReviewRequest) => isOwnerCurrent() && capability.isCurrent(request, owner, setReason) === true;
    type MaterialRequest = Omit<FrozenCloneReviewRequest, "snapshot">;
    const observe = async (input: MaterialRequest, report?: (reason: ReviewDiagnosticReason) => void,
      eventIds?: readonly string[]): Promise<CloneReviewMaterialVersion> => {
      if (!capability.observeVersion) return true;
      const { parentTaskId, reviewRunId, events, route, expiresAt, signal, acceptancePolicyVersion } = input;
      let cause: ReviewDiagnosticReason = "material-missing";
      try {
        const version = await capability.observeVersion({ parentTaskId, reviewRunId, events, route, expiresAt, signal, acceptancePolicyVersion }, owner, code => {
          if (code === "material-git-retry" || code === "material-git-unavailable") diagnostics.record("freeze", code, events.length);
          else cause = code;
        }, eventIds);
        if (version) return version;
      } catch { cause = "material-read-failed"; }
      diagnostics.record("freeze", cause, events.length);
      report?.(cause);
      setReason(cause);
      return false;
    };
    const integration = new LoopPlusCloneReviewIntegration({
      diagnostics, acquireSlot: runtime.acquireReviewSlot, onStartupComplete, onFallback: code => {
        if (reason === "stale") setReason(slotFailures[0]?.reason ?? code);
      },
      onSlotFallback: (eventIds, reason) => { slotFailures.push({ eventIds, reason }); },
      onReviewerStarted: review => {
        startedSlots++;
        startedEventIds.push(...review.events.map(event => event.eventId));
        if (phase === "running") deps.onParallelReviewActivityChange?.(owner.taskId);
        else setReviewPhase("running");
        requestPump(runtime);
        return capability.openReviewerTab?.(owner.target.tabId, review);
      },
      readGate: report => capability.readGate(owner, report), isCurrent, mainBatchMaxItems: LOOP_PLUS_ACCEPTANCE_BATCH_MAX,
      beforeSend: capability.observeVersion && observe,
      transport: { openVerifiedSession: (route, signal, report) => capability.transport.openVerifiedSession(route, signal, owner, report,
        (forkSignal, check, slotReport) => verifyBinding("fork", forkSignal, check, slotReport)) }, timeoutMs,
    });
    const selectionCurrent = () => {
      const latest = runtime.scheduler.snapshot();
      if (abort.signal.aborted) { setReason("cancelled"); return false; }
      let readFailure: ReviewDiagnosticReason = "task-read-unavailable";
      const task = deps.readTask(owner.taskId, { waitForIdentityLock: true,
        onUnavailable: code => { readFailure = reviewTaskReadFailure(code); } });
      if (!task) { setReason(readFailure); return false; }
      const stored = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
      const valid = parent && !runtime.released && !runtime.autoPaused && !runtime.stopRequested
        && runtime.mainGeneration === generation && runtime.acceptancePlanEpoch === planEpoch
        && runtimes.get(owner.taskId) === runtime && isDeepStrictEqual(owner.target, runtime.target)
        && hasFrozenPrefix(latest) && stored && hasFrozenPrefix(stored)
        && sameLoopPlusMainParent(parent, task) && task.status === "running"
        && !task.runtimeInterrupted && !task.userStopSource;
      if (!valid) setReason("batch-changed");
      return valid;
    };
    let admissionBinding: object | undefined;
    const initialGate = capability.readGate(owner);
    const canRefreshRoute = initialGate.enabled === true && initialGate.unavailable !== "unverified-cli";
    const requiresMain = canRefreshRoute && !reviewerItems.length;
    if (requiresMain) setReason("requires-main-review");
    const refresh = capability.refreshRoute;
    const refreshAdmission = refresh && (() => verifyBinding("admission", abort.signal, report =>
      refresh(owner, report, abort.signal, binding => { admissionBinding = binding; })));
    const awaitVerification = capability.awaitRouteVerification;
    const verifyRoute = (phase: "start" | "confirm", signal: AbortSignal) => !awaitVerification
      || verifyBinding(phase, signal, report => awaitVerification(owner, report, signal));
    let plan = requiresMain
      ? { kind: "main" as const, maxItems: LOOP_PLUS_ACCEPTANCE_BATCH_MAX }
      : integration.planNewBatch(setReason);
    // The main turn may finish before its asynchronous provider probe. Verify a missing
    // route on the original owner before committing the batch to ordinary review.
    if (plan.kind === "main" && canRefreshRoute && !initialGate.currentRoute && refreshAdmission
      && ["unverified-route", "binding-context-missing", "runner-unavailable"].includes(reason)
      && await refreshAdmission() && !abort.signal.aborted) {
      reason = "stale";
      plan = integration.planNewBatch(setReason);
    }
    const recordSelection = () => {
      const items = candidates;
      const deferred = canRefreshRoute && !requiresMain ? items.filter(item => !reviewerIds.includes(item.eventId)).length : 0;
      if (deferred) diagnostics.record("admission", "requires-main-review", deferred);
      const count = clone?.batch.events.length ?? (items.length - deferred);
      diagnostics.record("admission", clone ? "eligible" : reason, count);
      diagnostics.record(clone ? "freeze" : "main", clone ? "frozen" : reason, count);
    };
    const prepare = async (): Promise<MaterialRequest | undefined> => {
      if (plan.kind !== "clone") return;
      const input = Object.freeze({ parentTaskId: owner.taskId, reviewRunId: randomUUID(),
        acceptancePolicyVersion: reviewerItems[0]?.acceptancePolicyVersion ?? 1,
        events: Object.freeze(reviewerItems.map(({ eventId, subtaskId, attemptId }) => Object.freeze({ eventId, subtaskId, attemptId }))),
        // The immutable material grant covers admission followed by reviewer execution.
        signal: abort.signal, expiresAt: Date.now() + (queuedBatch ? 3 * timeoutMs + 4 * CLONE_REVIEW_READY_TIMEOUT_MS
          : 2 * timeoutMs + 2 * CLONE_REVIEW_READY_TIMEOUT_MS), route: plan.route,
      });
      let needsPermit = false;
      if (!await observe(input, code => { needsPermit = code === "permit-missing" || code === "permit-binding-changed"; })) {
        const permit = nativePermit;
        if (!needsPermit || !permit || permit.generation !== generation || permit.planEpoch !== planEpoch || !selectionCurrent()) return;
        if (!permit.issue) {
          const permitReason = permit.reason === "deferred" ? "permit-missing" : permit.reason;
          diagnostics.recordPermit(permitReason, permit.ref, 0, reviewerIds);
          setReason(permitReason);
          return;
        }
        if (!admissionBinding) {
          if (!refreshAdmission || !canRefreshRoute) {
            setReason("route-refresh-failed");
            return;
          }
          if (!await refreshAdmission() || !selectionCurrent()) return;
          if (!admissionBinding) {
            setReason("binding-context-missing");
            return;
          }
          if (!isDeepStrictEqual(plan.route, capability.readGate(owner).currentRoute)) {
            setReason("route-changed");
            return;
          }
        }
        const head = candidates[0].eventId;
        if (runtime.permitIssueEventId === head) return;
        runtime.permitIssueEventId = head;
        const attempt = permit.reason === "deferred" ? 0 : 1;
        diagnostics.recordPermit(attempt ? "permit-retry-requested" : "permit-issue-requested", permit.ref, attempt, reviewerIds);
        let result: ReviewDiagnosticReason;
        let issueError: unknown;
        try {
          result = await permit.issue(abort.signal, (code, timing) => diagnostics.recordPermit(code, permit.ref, attempt, reviewerIds, "binding", timing),
            { owner, route: plan.route, binding: admissionBinding });
        } catch (error) { result = "permit-issue-failed"; issueError = error; }
        if (abort.signal.aborted) result = "cancelled";
        diagnostics.recordPermit(result, permit.ref, attempt, reviewerIds, "issue", undefined, issueError);
        if (!reviewPermitReady(result)) { setReason(result); return; }
        if (!selectionCurrent() || !await observe(input)) return;
        reason = "stale";
      }
      return selectionCurrent() ? input : undefined;
    };
    const input = await prepare();
    const createBatch = (): CloneReviewBatch | undefined => {
      if (plan.kind !== "clone") return;
      try {
        if (!input || !isDeepStrictEqual(owner.target, runtime.target) || generation !== runtime.mainGeneration
          || planEpoch !== runtime.acceptancePlanEpoch || !hasFrozenPrefix(runtime.scheduler.snapshot())) {
          if (input) reason = "batch-changed";
          return;
        }
        const { signal, expiresAt } = input;
        const startBy = expiresAt === null ? Infinity : expiresAt - timeoutMs - 2 * CLONE_REVIEW_READY_TIMEOUT_MS;
        const batch = { parentTaskId: input.parentTaskId, reviewRunId: input.reviewRunId, events: input.events,
          acceptancePolicyVersion: input.acceptancePolicyVersion };
        let snapshotReason: ReviewDiagnosticReason = "material-missing";
        const snapshot = capability.readFrozenSnapshot(input, owner, code => { snapshotReason = code; });
        if (!snapshot) {
          diagnostics.record("freeze", snapshotReason, input.events.length);
          setReason(snapshotReason);
          return;
        }
        const request = freezeCloneReviewRequest({ ...input, snapshot });
        const currentPlan = integration.planNewBatch(setReason);
        if (!request || Date.now() >= startBy || currentPlan.kind !== "clone" || !isDeepStrictEqual(currentPlan.route, plan.route)
          || capability.isCurrent(request, owner, setReason) !== true) {
          if (Date.now() >= startBy) reason = "timeout";
          else if (currentPlan.kind === "clone" && !request) reason = "invalid-request";
          else if (currentPlan.kind === "clone" && !isDeepStrictEqual(currentPlan.route, plan.route)) reason = "route-changed";
          abort.abort();
          return;
        }
        let received: { request: FrozenCloneReviewRequest; evidence: readonly LoopPlusVerifiedCloneReviewEvidence[] } | undefined;
        let started = false;
        let deadline = startBy;
        let timer: NodeJS.Timeout | undefined;
        const count = batch.events.length;
        const fallbackAbort = Symbol("clone-review-fallback");
        const endReason = () => {
          if (signal.reason === fallbackAbort) return reason;
          if (signal.reason === "clone-review-deadline" || Date.now() >= deadline) return "timeout";
          return signal.aborted ? "cancelled" : reason;
        };
        return {
          batch, abort, finalReports: request.snapshot.materials.every(item => !!item.reportPolicyVersion),
          phase: () => signal.aborted ? "fallback" : phase,
          async start() {
            started = true;
            if (signal.aborted) return;
            if (!await verifyRoute("start", signal)) return;
            if (!isDeepStrictEqual(plan.route, capability.readGate(owner).currentRoute)) {
              setReason("route-changed");
              return;
            }
            if (signal.aborted) return;
            const startedAt = Date.now();
            if (startedAt >= startBy) {
              setReason("timeout");
              diagnostics.record("admission", "expired-before-start", count);
              return;
            }
            // Cover a full preceding batch plus this batch. Each granted slot owns its startup and review timers.
            const runBudgetMs = (queuedBatch ? 2 : 1) * (timeoutMs + 2 * CLONE_REVIEW_READY_TIMEOUT_MS);
            deadline = startedAt + runBudgetMs;
            timer = setTimeout(() => abort.abort("clone-review-deadline"), runBudgetMs);
            let onAbort: (() => void) | undefined;
            const cancelled = new Promise<void>((resolve) => {
              onAbort = resolve;
              signal.addEventListener("abort", onAbort, { once: true });
            });
            try {
              await Promise.race([cancelled, Promise.resolve().then(async () => {
                if (signal.aborted || Date.now() >= deadline) return;
                const version = await observe(input);
                if (!version) return;
                if (version !== true && version.staleEventIds.length === count) {
                  setReason("material-drift");
                  return;
                }
                if (!isCurrent(request)) return;
                const result = await integration.reviewFrozenBatch({ batch, plan, snapshot: request.snapshot, expiresAt, signal });
                if (result.kind !== "evidence" || !isCurrent(request)) return;
                received = { request, evidence: result.evidence.map(receipt => {
                  const cited = new Set(receipt.checks.flatMap((check) => check.evidenceIds));
                  const sources = request.snapshot.materials.find(material => material.event.eventId === receipt.eventId)!.evidence
                    .filter(({ id }) => cited.has(id))
                    .map(({ id, kind, file }) => ({ id, kind, ...(file ? { file } : {}) }));
                  return { eventId: receipt.eventId, attemptId: receipt.attemptId,
                    recommendation: receipt.verdict, checks: receipt.checks, sources, report: receipt.report };
                }) };
              })]);
            } catch {
              setReason("failed");
              abort.abort(fallbackAbort);
            } finally {
              setReviewPhase(received ? "verifying" : "fallback");
              clearTimeout(timer);
              if (onAbort) signal.removeEventListener("abort", onAbort);
            }
          },
          confirmReports: capability.observeVersion && (async () => {
            if (!received) return;
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
              received = undefined;
              abort.abort("clone-review-deadline");
              return;
            }
            const timer = Number.isFinite(remaining) ? setTimeout(() => abort.abort("clone-review-deadline"), remaining) : undefined;
            try {
              const bindingRefreshed = isCurrent(received.request)
                && await verifyRoute("confirm", signal);
              const version = bindingRefreshed && isCurrent(received.request)
                && await observe(input, undefined, received.evidence.map(item => item.eventId));
              if (version && version !== true) {
                const stale = new Set(version.staleEventIds);
                slotFailures.push({ eventIds: version.staleEventIds, reason: "material-drift" });
                diagnostics.record("freeze", "material-drift", stale.size);
                received.evidence = received.evidence.filter(item => !stale.has(item.eventId));
                if (!received.evidence.length) setReason("material-drift");
              }
              if (!version || !received.evidence.length) {
                received = undefined;
                abort.abort(fallbackAbort);
              }
            } catch {
              received = undefined;
              reason = "failed";
              abort.abort(fallbackAbort);
            } finally {
              clearTimeout(timer);
            }
          }),
          readEvidence() {
            if (!received) {
              if (started || signal.aborted) {
                diagnostics.record("main", endReason(), count);
                setReviewPhase("fallback");
              }
              return undefined;
            }
            try {
              const current = integration.planNewBatch(setReason);
              if (current.kind === "clone" && isDeepStrictEqual(plan.route, current.route)
                && Date.now() < deadline && isCurrent(received.request)) {
                diagnostics.record("main", "reports-read", received.evidence.length);
                setReviewPhase("main-verdict");
                return received.evidence;
              }
              if (current.kind === "clone" && !isDeepStrictEqual(plan.route, current.route)) setReason("route-changed");
            } catch {
            }
            diagnostics.record("main", endReason(), count);
            setReviewPhase("fallback");
            received = undefined;
            abort.abort(fallbackAbort);
            return undefined;
          },
        };
      } catch {
        setReason("failed");
        abort.abort();
        return;
      }
    };
    clone = createBatch();
    recordSelection();
    return { clone, progress, reason };
  }

  function startParallelReview(runtime: ParentRuntime, step: MainStep, decision: LoopPlusDecision): LoopPlusDecisionOutcome {
    const queued = sameLoopPlusReportIds(step.eventIds, runtime.scheduler.snapshot().queuedCloneReviewEventIds ?? []);
    const before = runtime.scheduler.snapshot();
    if (!step.allowParallelReview || !heldBatchIntact(before, step)
      || !runtime.scheduler.authorizeCloneReviewBatch(step.eventIds)) return protocolMiss(runtime, true);
    try { persist(runtime); } catch (error) {
      runtime.scheduler = runtime.createScheduler({ snapshot: before });
      throw error;
    }
    const reviewStep = { ...step, allowParallelReview: false, reviewRunning: true,
      parallelReviewProgressPercent: decision.progressPercent };
    if (queued) runtime.queuedReviewStep = reviewStep;
    else runtime.reviewStep = reviewStep;
    const release = runtime.releaseMainReviewCreation;
    runtime.releaseMainReviewCreation = undefined;
    void executeParallelReview(runtime, reviewStep, decision, release).catch(error => {
      reviewStep.parallelReviewFailure = `并行验收执行失败（${errorText(error)}），改由主任务验收。`;
      reviewStep.cloneReview?.abort.abort();
    }).finally(() => {
      release?.();
      reviewStep.reviewRunning = false;
      try { deps.onParallelReviewActivityChange?.(runtime.taskId); } catch {}
      if (runtime.currentMainStep?.kind === "review" && runtime.currentMainStep !== reviewStep) {
        // 后批主模型在途时，前批仍可提交自己的有效回执。
        try {
          const evidence = reviewStep.cloneReview?.readEvidence();
          if (runtime.reviewStep === reviewStep && evidence?.length
            && (reviewStep.cloneReview?.finalReports || usesLoopPlusAcceptanceCriteria(reviewStep.acceptancePolicyVersion))) {
            settleCloneReceipts(runtime, reviewStep, evidence);
          }
        } catch (error) {
          deps.log?.("loop-plus-review-pipeline-commit-deferred", { taskId: runtime.taskId, reason: errorText(error) });
        }
      }
      if (!runtime.released && !runtime.autoPaused && !runtime.stopRequested) requestPump(runtime);
    });
    return "continue";
  }

  async function executeParallelReview(runtime: ParentRuntime, step: MainStep, decision: LoopPlusDecision,
    onStartupComplete?: () => void): Promise<LoopPlusDecisionOutcome> {
    const exactIds = decision.reviewEventIds ?? (decision.reviewEventId ? [decision.reviewEventId] : []);
    const before = runtime.scheduler.snapshot();
    if (step.kind !== "review" || !sameLoopPlusReportIds(exactIds, step.eventIds)
      || !heldBatchIntact(before, step)) {
      return protocolMiss(runtime, true, undefined, "state", undefined, undefined, loopPlusProtocolBranchDiagnostic("state.review_batch.mismatch"));
    }

    // Consume the decision once. Only this invocation may open sessions for its frozen prefix.
    const reviewStep = step;
    const isCurrentStep = () => runtime.reviewStep === reviewStep || runtime.queuedReviewStep === reviewStep;
    persistEstimatedRounds(runtime, decision, deps, "parallel-review-estimate", step.progressRequirementCount);
    clearProtocolFailure(runtime);
    const capability = deps.cloneReview;
    if (!capability || !parallelReviewGateOpen(runtime, before, true)) {
      reviewStep.parallelReviewFailure = "并行验收能力已不可用，改由主任务验收。";
      return "continue";
    }
    const pending = [before.currentReview, ...before.reviewQueue].filter((item): item is LoopPlusReviewItem => !!item);
    const items = step.eventIds.flatMap(id => pending.filter(item => item.eventId === id));
    const eligible = selectParallelReviewItems(items, before.seenAttempts);
    const initialProgress: CloneReviewProgress = {
      deliveries: items.length,
      slots: Math.min(CLONE_REVIEW_SESSION_MAX, eligible.length),
      started: 0,
      startedEventIds: [],
      fallback: [],
    };
    reviewStep.parallelReviewPhase = "preparing";
    reviewStep.reviewProgress = () => initialProgress;
    try { deps.onParallelReviewActivityChange?.(runtime.taskId); } catch {}
    const admission = new AbortController();
    runtime.reviewAdmission = admission;
    let batch: CloneReviewBatch | undefined;
    try {
      const selection = await prepareParallelReview(runtime, capability, admission, before, items, onStartupComplete);
      if (!isCurrentStep()) return "continue";
      if (!selection.clone && !step.retriedMissingBinding && !admission.signal.aborted
        && runtime.reviewStep === reviewStep
        && (selection.reason === "binding-context-missing" || selection.reason === "runner-unavailable")
        && heldBatchIntact(runtime.scheduler.snapshot(), step)) {
        // No reviewer started. Reconnect through the main tab, then obtain a new
        // authorization for exactly this prefix. A second failure uses the normal fallback.
        runtime.reviewStep = { ...step, retriedMissingBinding: true, reviewRunning: false, allowParallelReview: true };
        runtime.checkRecoveryBinding = true;
        new CloneReviewDiagnostics(capability.diagnosticSink, runtime.taskId)
          .record("binding", "binding-recovery-requested", exactIds.length);
        return "continue";
      }
      reviewStep.reviewProgress = () => selection.progress(reviewStep.eventIds);
      reviewStep.parallelReviewPhase = selection.clone ? undefined : "fallback";
      batch = selection.clone;
      try { deps.onParallelReviewActivityChange?.(runtime.taskId); } catch {}
      if (!batch) {
        reviewStep.parallelReviewFailure = `并行验收未能启动（${selection.reason}），改由主任务验收。`;
        return "continue";
      }
      reviewStep.cloneReview = batch;
      await batch.start();
      await batch.confirmReports?.();
      if (!isCurrentStep() || admission.signal.aborted) return "continue";
      const evidence = batch.readEvidence();
      const reviews = evidence?.flatMap(item => {
        const report = item.report ?? reviewFromCloneReceipt(item,
          listLoopPlusAcceptancePlanFeedbackItems(runtime.verifiedParentContext?.loopPlusAcceptancePlan).map(row => row.key),
          item.sources, step.acceptancePolicyVersion);
        return report ? [report] : [];
      });
      if (reviews?.length) {
        const ids = reviews.map(row => row.reviewEventId);
        const decision: LoopPlusDecision = { status: "accept", reviews, reviewEventIds: ids };
        const parent = deps.readTask(runtime.taskId, { waitForIdentityLock: true });
        for (const eventId of ids) {
          const report = personalReviewSection(runtime, decision, parent, eventId);
          if (!report) continue;
          try {
            deps.archiveReviewerReport?.(runtime.taskId, eventId, report.body);
          } catch (error) {
            deps.log?.("loop-plus-reviewer-report-archive-failed", { taskId: runtime.taskId, eventId, error: errorText(error) });
          }
        }
      }
    } catch (error) {
      if (!isCurrentStep()) return "continue";
      reviewStep.parallelReviewFailure = `并行验收创建失败（${errorText(error)}），改由主任务验收。`;
      reviewStep.parallelReviewPhase = "fallback";
      reviewStep.reviewProgress = () => ({ ...initialProgress, slots: 0,
        fallback: [{ eventIds: reviewStep.eventIds, reason: "failed" }] });
      try { deps.onParallelReviewActivityChange?.(runtime.taskId); } catch {}
      deps.log?.("loop-plus-parallel-review-create-failed", { taskRef: loopPlusReviewTaskRef(runtime.taskId), reason: errorText(error) });
      admission.abort();
      return "continue";
    } finally {
      if (runtime.reviewAdmission === admission) runtime.reviewAdmission = undefined;
      if (![runtime.reviewStep?.cloneReview?.abort, runtime.queuedReviewStep?.cloneReview?.abort].includes(admission)) admission.abort();
    }

    if (!isCurrentStep() || !heldBatchIntact(runtime.scheduler.snapshot(), reviewStep)) return "continue";
    return "continue";
  }

  function getActiveReviewEventIds(taskId: string): readonly string[] {
    const runtime = runtimes.get(taskId);
    if (!runtime || runtime.released || runtime.autoPaused || runtime.stopRequested
      || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) return [];
    return [runtime.reviewStep, runtime.queuedReviewStep].flatMap(step => {
      if (!step || !heldBatchIntact(runtime.scheduler.snapshot(), step)) return [];
      if (!step.cloneReview && (step.parallelReviewPhase === "preparing" || step.allowParallelReview)) return [];
      if (step.cloneReview) {
        const phase = step.cloneReview.phase();
        if (phase === "running" || phase === "verifying") {
          const progress = step.reviewProgress?.();
          const fallback = new Set(progress?.fallback.flatMap(slot => slot.eventIds));
          return progress?.startedEventIds.filter(id => !fallback.has(id)) ?? [];
        }
      }
      return activeMainReviewEventIds(runtime, step);
    });
  }

  function activeMainReviewEventIds(runtime: ParentRuntime, step: MainStep): readonly string[] {
    if (runtime.currentMain?.hasStarted?.() !== true || runtime.currentMainRequest?.kind !== "review") {
      return [];
    }
    const activeIds = runtime.currentMainRequest.reviewEventIds ?? [];
    const frozenIds = new Set(step.eventIds);
    return activeIds.filter(eventId => frozenIds.has(eventId));
  }

  function getParallelReviewPhase(taskId: string): CloneReviewPhase | undefined {
    const runtime = runtimes.get(taskId);
    if (!runtime || runtime.released || runtime.autoPaused || runtime.stopRequested
      || runtime.scheduler.snapshot().parentStopped || runtime.scheduler.snapshot().completed) return undefined;
    const phases = [runtime.reviewStep, runtime.queuedReviewStep].flatMap(step =>
      step && heldBatchIntact(runtime.scheduler.snapshot(), step)
        ? [step.cloneReview?.phase() ?? step.parallelReviewPhase ?? (step.reviewProgress?.()?.fallback.length ? "fallback" : undefined)] : []);
    return phases.find(phase => phase === "running") ?? phases.find(phase => phase === "preparing") ?? phases[0];
  }

  function getParallelReviewProgress(taskId: string) {
    const runtime = runtimes.get(taskId);
    if (!runtime) return undefined;
    const progress = [runtime.reviewStep, runtime.queuedReviewStep].flatMap(step =>
      step && heldBatchIntact(runtime.scheduler.snapshot(), step) && step.reviewProgress?.() ? [step.reviewProgress()!] : []);
    if (progress.length < 2) return progress[0];
    const seats = runtime.acquireReviewSlot.progress();
    return { deliveries: progress.reduce((count, item) => count + item.deliveries, 0),
      batches: progress.length, activeSlots: seats.active, waitingSlots: seats.waiting,
      waitingForCommit: runtime.queuedReviewStep?.cloneReview?.phase() === "main-verdict" && !runtime.queuedReviewStep.reviewRunning,
      slots: Math.min(CLONE_REVIEW_SESSION_MAX, progress.reduce((count, item) => count + item.slots, 0)),
      started: Math.min(CLONE_REVIEW_SESSION_MAX, progress.reduce((count, item) => count + item.started, 0)),
      startedEventIds: progress.flatMap(item => item.startedEventIds), fallback: progress.flatMap(item => item.fallback) };
  }

  function planQueuedReview(runtime: ParentRuntime): MainStep | null {
    runtime.forcePrompt = false;
    if (runtime.reviewStep?.cloneReview?.phase() !== "running") return null;
    if (runtime.queuedReviewStep && !heldBatchIntact(runtime.scheduler.snapshot(), runtime.queuedReviewStep)) {
      runtime.queuedReviewStep.cloneReview?.abort.abort();
      runtime.queuedReviewStep = null;
    }
    if (runtime.queuedReviewStep) {
      return runtime.queuedReviewStep.allowParallelReview && !runtime.queuedReviewStep.deferredDecision ? runtime.queuedReviewStep : null;
    }
    const snapshot = runtime.scheduler.snapshot();
    if (!parallelReviewGateOpen(runtime, snapshot) || hasUserMessages(runtime) || hasReports(runtime)) return null;
    const heldIds = new Set(runtime.reviewStep?.eventIds);
    const held = [snapshot.currentReview, ...snapshot.reviewQueue].filter((item): item is LoopPlusReviewItem => !!item && heldIds.has(item.eventId));
    const execution = (item: LoopPlusReviewItem): LoopPlusExecutionRecord | undefined => {
      const decision = runtime.meta.get(item.subtaskId)?.decision;
      return decision ? { subtaskId: item.subtaskId, attemptId: item.attemptId, title: decision.title ?? null,
        conflictGroup: decision.conflictGroup ?? null, writeFiles: decision.writeFiles ?? [], state: "running" } : undefined;
    };
    const heldWrites = held.map(execution);
    const excluded = snapshot.reviewQueue.filter(item => {
      if (heldIds.has(item.eventId)) return false;
      const candidate = execution(item);
      return !candidate || heldWrites.some(item => !item) || !!findConflict(candidate, heldWrites as LoopPlusExecutionRecord[]);
    }).map(item => item.eventId);
    const before = snapshot;
    const prepared = runtime.scheduler.prepareQueuedReviewBatch(CLONE_REVIEW_EVENT_MAX, excluded);
    if (!prepared.items.length) return null;
    try { persist(runtime); } catch (error) {
      runtime.scheduler = runtime.createScheduler({ snapshot: before });
      throw error;
    }
    const items = prepared.items;
    runtime.queuedReviewStep = {
      kind: "review", eventId: items[0].eventId, eventIds: items.map(item => item.eventId),
      acceptancePolicyVersion: items[0].acceptancePolicyVersion,
      frozenReviewOutcomes: items.map(({ eventId, outcome }) => ({ eventId, outcome })),
      reviewSubtasks: items.map(({ eventId, subtaskId }) => ({ eventId, subtaskId })),
      reviewHistory: collectLoopPlusReviewHistory(items, snapshot.seenAttempts),
      reportEventIds: [], userMessageCount: 0, allowParallelReview: true,
    };
    deps.log?.("loop-plus-review-pipeline-selected", { taskId: runtime.taskId, count: items.length });
    return runtime.queuedReviewStep;
  }

  function planStep(runtime: ParentRuntime, preparingTask?: LoopTaskRecord): MainStep | null {
    const snapshot = runtime.scheduler.snapshot();
    if (runtime.released || snapshot.completed || snapshot.parentStopped || runtime.stopRequested || runtime.autoPaused) {
      return null;
    }
    if (runtime.reviewStep?.cloneReview && !runtime.reviewStep.reviewRunning) {
      const step = runtime.reviewStep;
      const evidence = step.cloneReview!.readEvidence();
      if (evidence?.length && (step.cloneReview!.finalReports || usesLoopPlusAcceptanceCriteria(step.acceptancePolicyVersion))) {
        if (settleCloneReceipts(runtime, step, evidence)) return planStep(runtime, preparingTask);
      }
    }
    if (runtime.reviewStep?.reviewRunning) {
      return planQueuedReview(runtime);
    }
    if (runtime.queuedReviewStep && !heldBatchIntact(runtime.scheduler.snapshot(), runtime.queuedReviewStep)) {
      runtime.queuedReviewStep.cloneReview?.abort.abort();
      runtime.queuedReviewStep = null;
    }
    const unplanned = collectUnplannedRepairSplits(snapshot.seenAttempts)[0];
    if (unplanned) {
      const event = { subtaskId: unplanned.subtaskId, attemptId: unplanned.attemptId,
        eventId: buildLoopPlusFinishEventId(unplanned.subtaskId, unplanned.attemptId),
        outcome: unplanned.outcome!, detail: unplanned.reviewReport ?? unplanned.repairGuidance ?? null };
      const [history] = collectLoopPlusReviewHistory([event], snapshot.seenAttempts);
      return { ...plainStep("continue"), coldSplit: { event, repairRound: (history.priorAcceptanceFailures ?? 0) + 1 } };
    }
    if (runtime.coldSplitRounds.size) {
      for (const event of [snapshot.currentReview, ...snapshot.reviewQueue]) {
        const repairRound = event && runtime.coldSplitRounds.get(event.eventId);
        if (event && repairRound) return { ...plainStep("continue"), coldSplit: { event, repairRound } };
      }
    }
    if (runtime.reportStep) return runtime.reportStep;
    if (!preparingTask && reviewWaitUnchanged(runtime, snapshot)) return null;
    let reviewDependencyBlocks: LoopPlusDependencyBlock[] = [];
    if (snapshot.currentReview || snapshot.reviewQueue.length > 0) {
      const review = planReview(runtime, !preparingTask);
      if (review.step) return review.step;
      reviewDependencyBlocks = review.dependencyBlocks;
    }
    const current = runtime.scheduler.snapshot();
    const reportEventIds = (current.reportQueue ?? []).map((item) => item.eventId);
    const plain = (kind: Exclude<LoopPlusMainKind, "review">, messages = 0): MainStep => ({
      ...plainStep(kind, messages, reportEventIds), reviewDependencyBlocks,
      reviewSelection: { scheduler: runtime.scheduler, seq: current.seq },
    });
    if (reportEventIds.length > 0) {
      runtime.forcePrompt = false;
      return plain("continue", current.userMessageQueue.length);
    }
    if (!runtime.initialPromptDone) {
      runtime.initialPromptDone = true;
      return plain("initial");
    }
    if (current.userMessageQueue.length > 0) {
      runtime.forcePrompt = false;
      return plain("user", current.userMessageQueue.length);
    }
    if (runtime.forcePrompt || runtime.protocolFailureReason) {
      runtime.forcePrompt = false;
      return plain("continue");
    }
    if (reviewDependencyBlocks.length > 0) {
      if (!current.running.length || hasInterruptedWork(runtime, current)) return plain("continue");
      runtime.reviewWait = { scheduler: runtime.scheduler, seq: current.seq, reason: "dependency" };
      return null;
    }
    if (isDependencyBlocked(runtime)) return plain("continue");
    if (current.running.length === 0 && current.pending.length === 0
      && deps.readTask(runtime.taskId)?.loopPlusNextStepPlan) {
      if (runtime.closeoutBudget > 0) runtime.closeoutBudget -= 1;
      return plain("continue");
    }
    if (runtime.closeoutBudget > 0 && current.running.length === 0 && current.pending.length === 0) {
      runtime.closeoutBudget -= 1;
      return plain("closeout");
    }
    return null;
  }

  function planReview(runtime: ParentRuntime, persistClaim: boolean): { step: MainStep | null; dependencyBlocks: LoopPlusDependencyBlock[] } {
    const before = runtime.scheduler.snapshot();
    const previousStep = runtime.reviewStep;
    if ((runtime.checkRecoveryBinding || !persistClaim) && canRestoreReviewBinding(runtime)
      && (!persistClaim || deps.cloneReview?.needsRecoveryBinding?.({ taskId: runtime.taskId, target: runtime.target }))) {
      runtime.checkRecoveryBinding = false;
      return { step: reviewBindingStep(), dependencyBlocks: [] };
    }
    runtime.checkRecoveryBinding = false;
    try {
      const clone = previousStep?.cloneReview;
      if (previousStep && clone && !previousStep.refreshReview && !previousStep.parallelReviewFailure
        && (clone.phase() === "fallback" || !clone.readEvidence()?.length)) {
        const reasons = new Set(previousStep.reviewProgress?.()?.fallback.map(slot => slot.reason));
        const detail = reasons.size ? `（${[...reasons].join("、")}）` : "";
        previousStep.parallelReviewFailure = `并行验收未能启动或取得有效回执${detail}，改由主任务验收。`;
      }
      if (previousStep && (previousStep.parallelReviewFailure || previousStep.parallelReviewPhase === "fallback")
        && !(before.currentReview ?? before.reviewQueue[0])?.mainReviewOnly) {
        const ids = runtime.scheduler.fallbackToMainReview(previousStep.eventIds, previousStep.splitReviewEventIds);
        if (ids) {
          runtime.reviewStep = mainReviewStep(previousStep, ids, previousStep.verifiedCloneReviewEvidence);
          if (persistClaim) persist(runtime);
          previousStep.cloneReview?.abort.abort();
          return { step: runtime.reviewStep, dependencyBlocks: [] };
        }
      }
      // Frozen event/message/report prefixes always take precedence over selection.
      if (previousStep && !previousStep.refreshReview && heldBatchIntact(before, previousStep)) {
        if (!before.currentReview) {
          runtime.scheduler.claimNextReview();
          if (persistClaim) persist(runtime);
        }
        return { step: previousStep, dependencyBlocks: [] };
      }
      const parallelReviewCandidates = previewCloneReviewItems(before);
      const hasParallelReviewCandidate = selectParallelReviewItems(parallelReviewCandidates, before.seenAttempts).length > 0;
      const allowParallelReview = persistClaim && hasParallelReviewCandidate
        && !collectLoopPlusSplitReviewIds(parallelReviewCandidates, before.seenAttempts).size && parallelReviewGateOpen(runtime, before);
      const frozen = before.frozenCloneReviewEventIds;
      if (!allowParallelReview && frozen && frozen.length > LOOP_PLUS_ACCEPTANCE_BATCH_MAX) {
        runtime.scheduler.fallbackToMainReview(frozen);
      }
      const prepared = runtime.scheduler.prepareReviewBatch(
        allowParallelReview ? CLONE_REVIEW_EVENT_MAX : LOOP_PLUS_ACCEPTANCE_BATCH_MAX, true,
      );
      runtime.reviewStep = prepared.items.length > 0 ? {
        kind: "review",
        eventId: prepared.items[0].eventId,
        eventIds: prepared.items.map((item) => item.eventId),
        parallelReviewPhase: prepared.items[0].mainReviewOnly ? "fallback" : undefined,
        acceptancePolicyVersion: prepared.items[0].acceptancePolicyVersion,
        frozenReviewOutcomes: prepared.items.map(({ eventId, outcome }) => ({ eventId, outcome })),
        reviewSubtasks: prepared.items.map(({ eventId, subtaskId }) => ({ eventId, subtaskId })),
        reviewHistory: collectLoopPlusReviewHistory(prepared.items, before.seenAttempts),
        reportEventIds: (prepared.view.reportQueue ?? []).map((item) => item.eventId),
        userMessageCount: prepared.view.userMessageQueue.length,
        reviewDependencyBlocks: prepared.dependencyBlocks,
        reviewSelection: { scheduler: runtime.scheduler, seq: prepared.view.seq },
        allowParallelReview,
      } : null;
      if (runtime.reviewStep && previousStep && sameLoopPlusReportIds(previousStep.eventIds, runtime.reviewStep.eventIds)) {
        runtime.reviewStep.userMessageCount = previousStep.userMessageCount;
        runtime.reviewStep.reportEventIds = previousStep.reportEventIds;
        if (previousStep.parallelReviewFailure) runtime.reviewStep.allowParallelReview = false;
        runtime.reviewStep.parallelReviewFailure = previousStep.parallelReviewFailure;
      }
      if (persistClaim) persist(runtime);
      previousStep?.cloneReview?.abort.abort();
      return { step: runtime.reviewStep, dependencyBlocks: prepared.dependencyBlocks };
    } catch (error) {
      runtime.scheduler = runtime.createScheduler({ snapshot: before });
      runtime.reviewStep = previousStep;
      throw error;
    }
  }

  function plainStep(
    kind: Exclude<LoopPlusMainKind, "review">,
    userMessageCount = 0,
    reportEventIds: string[] = [],
  ): MainStep {
    return { kind, eventId: null, eventIds: [], reportEventIds, userMessageCount,
      acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION };
  }

  function mainReviewStep(step: MainStep, ids: string[], evidence?: readonly LoopPlusVerifiedCloneReviewEvidence[]): MainStep {
    function inBatchOrder<T extends { eventId: string }>(rows?: readonly T[]): T[] | undefined {
      return rows && ids.flatMap(id => rows.filter(row => row.eventId === id));
    }
    const progress = step.reviewProgress?.();
    const fallback = progress?.fallback.flatMap(slot => {
      const eventIds = slot.eventIds.filter(id => ids.includes(id));
      return eventIds.length ? [{ ...slot, eventIds }] : [];
    });
    return {
      ...step,
      eventId: ids[0], eventIds: ids,
      allowParallelReview: false,
      cloneReview: undefined, parallelReviewResults: undefined, reviewSelection: undefined,
      parallelReviewPhase: "fallback",
      reviewProgress: progress && fallback?.length ? () => ({ ...progress, fallback }) : undefined,
      verifiedCloneReviewEvidence: inBatchOrder(evidence),
      reviewSubtasks: inBatchOrder(step.reviewSubtasks),
      reviewHistory: inBatchOrder(step.reviewHistory),
      frozenReviewOutcomes: inBatchOrder(step.frozenReviewOutcomes),
    };
  }

  function settleCloneReceipts(runtime: ParentRuntime, step: MainStep, evidence?: readonly LoopPlusVerifiedCloneReviewEvidence[]): boolean {
    if (!evidence?.length) return false;
    const before = runtime.scheduler.snapshot();
    const parent = deps.readTask(runtime.taskId, { waitForIdentityLock: true });
    if (!parent?.loopPlus || !runtime.verifiedParentContext || !sameLoopPlusMainParent(runtime.verifiedParentContext, parent)
      || parent.status !== "running" || parent.runtimeInterrupted || parent.userStopSource || parent.pendingClarification
      || parent.loopPlusBlockReview) return false;
    // A fork reviews frozen materials. Give pending instructions and its verified evidence to
    // the main reviewer together, before recording a verdict or launching any resulting repair.
    if (before.userMessageQueue.some(message => message !== t("run.hiddenContinuePrompt"))) {
      step.userMessageCount = before.userMessageQueue.length;
      deps.log?.("loop-plus-clone-review-main-verdict", { taskRef: loopPlusReviewTaskRef(runtime.taskId),
        reason: "pending-user-message", verified: evidence.length });
      return false;
    }
    const durable = runtime.createScheduler({ snapshot: parent.loopPlus, maxConcurrency: before.maxConcurrency });
    if (!isDeepStrictEqual(durable.snapshot(), before)) return false;
    const keys = listLoopPlusAcceptancePlanFeedbackItems(parent.loopPlusAcceptancePlan).map(({ key }) => key);
    const unresolved = new Set(step.reviewSubtasks?.map(item => item.subtaskId));
    const attempts = new Map(before.seenAttempts.map(attempt => [attempt.attemptId, attempt]));
    const reviews: NonNullable<LoopPlusDecision["reviews"]> = [];
    const splitEventIds: string[] = [];
    for (const receipt of evidence) {
      const attempt = attempts.get(receipt.attemptId);
      if (!attempt || attempt.dependsOn?.some(id => unresolved.has(id))) continue;
      const review = receipt.report ?? reviewFromCloneReceipt(receipt, keys, receipt.sources, step.acceptancePolicyVersion);
      const priorFailures = step.reviewHistory?.find(row => row.eventId === receipt.eventId)?.priorAcceptanceFailures;
      if (!review) continue;
      if (review.acceptance === "failed" && requiresLoopPlusRepairSplit(priorFailures)) {
        splitEventIds.push(receipt.eventId);
        continue;
      }
      if (review.acceptance === "failed" && !review.repairAnalysis && requiresLoopPlusRepairAnalysis(priorFailures)) continue;
      reviews.push(review);
      unresolved.delete(attempt.subtaskId);
    }
    step.splitReviewEventIds = splitEventIds;
    if (!reviews.length) {
      if (splitEventIds.length || step.cloneReview?.finalReports || evidence.every(row => row.recommendation === "inconclusive") || step.reviewProgress?.()?.fallback.length) {
        step.parallelReviewFailure = "本批并行验收未能提交结论，改由主任务复核。";
        step.verifiedCloneReviewEvidence = evidence;
      }
      return false;
    }
    const ids = reviews.map(row => row.reviewEventId);
    const decision: LoopPlusDecision = {
      status: "accept", reviewEventIds: ids, reviews,
      progressPercent: step.parallelReviewProgressPercent,
    };
    const verdicts = loopPlusAcceptVerdicts(decision, ids);
    if (!verdicts) return false;
    const store = deps.commitOrdinaryRun ? ordinaryDecisionStore({ current: parent }, deps.commitOrdinaryRun) : deps;
    const port = createDecisionPort(runtime, step, decision, store, step.eventIds);
    if (!port.submitReviewBatch(ids, verdicts).ok) return false;
    recordAcceptancePlanFeedback(runtime, decision, store);
    const committed = runtime.scheduler.snapshot();
    const remaining = committed.frozenCloneReviewEventIds?.filter(id => step.eventIds.includes(id));
    if (remaining?.length) {
      runtime.reviewStep = mainReviewStep(step, remaining, evidence);
    }
    promotePendingAndLaunch(runtime, store, true);
    // Offer the main model newly available dispatch capacity or closeout after consuming the reviews.
    if (!remaining?.length && runtime.scheduler.snapshot().running.length < maxConcurrency(runtime.taskId)) runtime.forcePrompt = true;
    const repairs = committed.seenAttempts.filter(item => item.repairRequired && ids.includes(buildLoopPlusFinishEventId(item.subtaskId, item.attemptId)));
    deps.log?.("loop-plus-clone-review-settled", { taskRef: loopPlusReviewTaskRef(runtime.taskId), reviewed: reviews.length,
      automaticRepairs: repairs.length,
      waitingRepairs: 0, remaining: step.eventIds.length - ids.length });
    return true;
  }

  function createDecisionPort(runtime: ParentRuntime, step: MainStep, decision: LoopPlusDecision, store: DecisionTaskStore = deps, verifiedFrozenBatch?: readonly string[]): LoopPlusDecisionStrategyPort {
    const controlPlans = new WeakMap<LoopPlusDecisionControlPlan, ControlPlan>();
    return {
      queueView() {
        const snapshot = runtime.scheduler.snapshot();
        return {
          hasCurrentReview: Boolean(snapshot.currentReview),
          hasReview: Boolean(snapshot.currentReview) || snapshot.reviewQueue.length > 0,
          hasReports: (snapshot.reportQueue?.length ?? 0) > 0,
          hasUserMessages: snapshot.userMessageQueue.length > 0,
          runningCount: snapshot.running.length,
          hasInterruptedWork: hasInterruptedWork(runtime, snapshot),
          pendingCount: snapshot.pending.length,
          parentStopped: snapshot.parentStopped,
          reviewDependencyBlocks: currentReviewDependencyBlocks(runtime, step, snapshot.seq),
          requiredRepairIds: snapshot.seenAttempts.filter((item) => item.repairRequired).map((item) => item.subtaskId),
        };
      },
      waitForInFlightWork() {
        const waited = runtime.scheduler.wait().view;
        return {
          runningCount: waited.running.length,
          pendingCount: waited.pending.length,
          ...(waited.dependencyBlocks?.length ? { dependencyBlocks: waited.dependencyBlocks } : {}),
        };
      },
      protocolMiss(held: boolean, reason?: string, diagnostic?: LoopPlusProtocolDiagnostic): LoopPlusDecisionOutcome {
        const decisionStatus = diagnostic?.reasonCode === "state.dispatch.rejected"
          && (decision.status === "dispatch" || decision.status === "accept")
          ? decision.status : undefined;
        return protocolMiss(runtime, held, reason, diagnostic?.rejectionKind ?? "validation", undefined, undefined, diagnostic, decisionStatus);
      },
      markDecisionAccepted() {
        return withDecisionCommitStage(runtime, "decision-accepted-state", () => {
          clearProtocolFailure(runtime);
          runtime.decomposing = false;
          resetMainFailure(runtime, store, "decision-accepted-state");
        });
      },
      clearProtocolFailure() {
        clearProtocolFailure(runtime);
      },
      acknowledgeUserMessages(count: number) {
        if (count <= 0) {
          return;
        }
        runtime.scheduler.ackUserMessages(count);
        if (runtime.reviewStep) {
          // blocked 可消费消息但不确认事件；后续复核不能消费后到的新消息。
          runtime.reviewStep = {
            ...runtime.reviewStep,
            userMessageCount: Math.max(0, runtime.reviewStep.userMessageCount - count),
          };
        }
      },
      acknowledgeReports(eventIds: readonly string[], preserveRecoveryFailures = false) {
        if (eventIds.length === 0) return true;
        return withDecisionCommitStage(runtime, "report-queue-commit", () => {
          const before = runtime.scheduler.snapshot();
          if (!runtime.scheduler.acknowledgeReports(eventIds)) return false;
          try {
            persist(runtime, preserveRecoveryFailures ? {} : { loopPlusMainRecoveryFailureCount: 0 }, store, "report-queue");
            if (runtime.reviewStep) {
              runtime.reviewStep = {
                ...runtime.reviewStep,
                reportEventIds: runtime.reviewStep.reportEventIds.filter((id) => !eventIds.includes(id)),
              };
            }
            return true;
          } catch (error) {
            runtime.scheduler = runtime.createScheduler({ snapshot: before });
            throw error;
          }
        });
      },
      captureRemainingUserMessagesForHeldReview() {
        if (!runtime.reviewStep) {
          return;
        }
        const pendingCount = runtime.scheduler.snapshot().userMessageQueue.length;
        runtime.reviewStep = {
          ...runtime.reviewStep,
          userMessageCount: pendingCount,
        };
      },
      applyControls(controls: readonly LoopPlusControlDecision[]) {
        return withDecisionCommitStage(runtime, "controls-commit", () => applyLoopPlusControls(runtime, controls));
      },
      planControls(controls: readonly LoopPlusControlDecision[]) {
        const planned = planControlCommands(runtime, controls);
        if (!planned) {
          return null;
        }
        const token = {} as LoopPlusDecisionControlPlan;
        planned.interruptedAttempts = step.interruptedAttempts;
        controlPlans.set(token, planned);
        return token;
      },
      previewControls(plan: LoopPlusDecisionControlPlan) {
        const planned = controlPlans.get(plan);
        if (!planned) {
          return "controls 预检缺少控制计划，请按当前运行中或排队的任务重新生成。";
        }
        return previewControlPlan(runtime, planned);
      },
      commitControls(controls: readonly LoopPlusControlDecision[], plan: LoopPlusDecisionControlPlan) {
        const planned = controlPlans.get(plan);
        if (!planned) {
          return "controls 提交缺少控制计划，请按当前运行中或排队的任务重新生成。";
        }
        return withDecisionCommitStage(runtime, "controls-commit", () =>
          commitControlPlan(runtime, controls, planned, [], store).controlFailure ?? null);
      },
      dispatchSubtasks(subtasks, controlPlan) {
        return withDecisionCommitStage(runtime, "dispatch-commit", () => {
          if (!controlPlan) return dispatchDecisions(runtime, subtasks, { store });
          const planned = controlPlans.get(controlPlan);
          if (!planned) return { decisions: [], rejected: [], controlFailure: "控制计划已失效，请核对当前 attempt。" };
          return commitControlPlan(runtime, decision.controls ?? [], planned, subtasks, store);
        });
      },
      promoteDecisionWork() {
        return withDecisionCommitStage(runtime, "queue-projection-commit", () => promotePendingAndLaunch(runtime, store));
      },
      submitReviewBatch(
        eventIds: readonly string[],
        acceptance: Parameters<LoopPlusScheduler["submitReviewBatch"]>[1],
      ) {
        return withDecisionCommitStage(runtime, "acceptance-queue-commit", () => {
          const before = runtime.scheduler.snapshot();
          const task = store.readTask(runtime.taskId);
          const expectedAcceptancePlanKeys = listLoopPlusAcceptancePlanFeedbackItems(task?.loopPlusAcceptancePlan).map(item => item.key);
          const frozenItems = [before.currentReview, ...before.reviewQueue];
          const versionedAcceptance = !Array.isArray(acceptance) && acceptance === "passed"
            ? eventIds.map((eventId) => {
              const reviewItem = frozenItems.find((item) => item?.eventId === eventId);
              return {
                eventId,
                acceptance,
                ...(reviewItem?.acceptancePolicyVersion !== undefined
                  ? { acceptancePolicyVersion: reviewItem.acceptancePolicyVersion }
                  : {}),
                ...(decision.acceptance?.checks ? { checks: decision.acceptance.checks } : {}),
                ...(reviewItem?.acceptanceEvidenceVersion === 1 ? {
                  acceptancePlanResults: decision.acceptancePlanResults ?? [],
                  expectedAcceptancePlanKeys,
                } : decision.acceptancePlanResults ? { acceptancePlanResults: decision.acceptancePlanResults } : {}),
              };
            })
            : acceptance;
          const verdicts = Array.isArray(versionedAcceptance) ? versionedAcceptance.map(verdict => {
            const source = before.seenAttempts.find(item =>
              buildLoopPlusFinishEventId(item.subtaskId, item.attemptId) === verdict.eventId);
            const reviewItem = frozenItems
              .find(item => item?.eventId === verdict.eventId);
            const eventDetail = reviewItem?.detail?.trim() || source?.outcome || "执行未完成";
            const review = decision.reviews?.find(item => item.reviewEventId === verdict.eventId);
            const coerced = classifyLoopPlusFailedExecutionAcceptance({
              stage: "submit_review",
              policyVersion: reviewItem?.acceptancePolicyVersion,
              outcome: source?.outcome,
              declaredAcceptance: verdict.acceptance,
              repairGuidance: verdict.repairGuidance,
              reportRepairGuidance: review?.repairGuidance,
              reason: verdict.reason,
              reviewReason: review?.reason,
              eventDetail,
            });
            const report = personalReviewSection(runtime, coerced.effect === "coerce_verdict"
              ? { ...decision, reviews: decision.reviews?.map(item => item.reviewEventId === verdict.eventId
                ? { ...item, acceptance: "failed" as const, reason: coerced.reportReason,
                  checks: item.checks?.map(check => markLoopPlusExecutionCheckFailed(check, coerced.failureDetail, coerced.failureCheck)),
                  repairGuidance: coerced.reportRepairGuidance } : item) }
              : decision, task, verdict.eventId, decision.status === "completed");
            return {
              ...verdict,
              ...(reviewItem?.acceptancePolicyVersion !== undefined
                ? { acceptancePolicyVersion: reviewItem.acceptancePolicyVersion }
                : {}),
              ...(reviewItem?.acceptanceEvidenceVersion === 1 ? {
                acceptanceEvidenceVersion: 1,
                ...(verdict.acceptance !== "cancelled" ? {
                  acceptancePlanResults: verdict.acceptancePlanResults ?? [],
                  expectedAcceptancePlanKeys,
                } : {}),
              } : {}),
              ...(coerced.effect === "coerce_verdict" ? {
                acceptance: "failed" as const,
                repairRequired: true as const,
                reason: coerced.reason,
                ...(verdict.checks ? { checks: verdict.checks.map((check: LoopAcceptanceCheck) =>
                  markLoopPlusExecutionCheckFailed(check, coerced.failureDetail, coerced.failureCheck)) } : {}),
                repairGuidance: coerced.verdictRepairGuidance,
              } : {}),
              ...(report ? { reviewReport: report.body } : {}),
            };
          }) : versionedAcceptance;
          const result = runtime.scheduler.submitReviewBatch(eventIds, verdicts,
            verifiedFrozenBatch ? { eventIds: verifiedFrozenBatch, splitEventIds: step.splitReviewEventIds } : undefined);
          if (result.ok) {
            let committed: LoopTaskRecord;
            try {
              const submittedIds = new Set(frozenItems.flatMap(item => item && eventIds.includes(item.eventId) ? [item.attemptId] : []));
              const reviewed = runtime.scheduler.snapshot();
              const passed = reviewed.seenAttempts.filter(item =>
                submittedIds.has(item.attemptId) && item.disposition === "reviewed" && item.acceptance === "passed");
              committed = persist(runtime, parent => {
                return {
                  loopPlusBlockReview: undefined,
                  ...(typeof decision.estimatedRemainingRounds === "number"
                    ? { estimatedRemainingRounds: decision.estimatedRemainingRounds } : {}),
                  ...(passed.length ? { loopPlusMainRecoveryFailureCount: 0 } : {}),
                  ...(decision.status === "accept" && submittedIds.size ? buildLoopPlusBatchProgressPatch(parent,
                    decision.progressPercent, step.progressRequirementCount) : {}),
                };
              }, store, "acceptance-queue");
              if (verifiedFrozenBatch) {
                if (!committed.loopPlus || !isDeepStrictEqual(runtime.createScheduler({ snapshot: committed.loopPlus }).snapshot(), reviewed)) {
                  throw new Error("Parallel review and repair dispatch persistence not confirmed");
                }
              } else if (Array.isArray(acceptance) && acceptance.some((item) => item.repairRequired)) {
                const written = committed.loopPlus as LoopPlusSchedulerSnapshot | undefined;
                const savedRepairs = new Map(written?.seenAttempts.filter(item => item.repairRequired && item.acceptance === "failed")
                  .map(item => [buildLoopPlusFinishEventId(item.subtaskId, item.attemptId), item]));
                if (acceptance.some(item => item.repairRequired && (!savedRepairs.has(item.eventId)
                  || !isDeepStrictEqual(savedRepairs.get(item.eventId)?.repairParts, item.repairParts)))) {
                  throw new Error("Failed review and repair obligation persistence not confirmed");
                }
              }
            } catch (error) {
              runtime.scheduler = runtime.createScheduler({ snapshot: before });
              throw error;
            }
            materializeCommittedReviewReports(committed, eventIds);
            runtime.reviewStep?.cloneReview?.abort.abort();
            const queued = runtime.queuedReviewStep;
            if (queued && !heldBatchIntact(runtime.scheduler.snapshot(), queued)) queued.cloneReview?.abort.abort();
            runtime.reviewStep = queued && heldBatchIntact(runtime.scheduler.snapshot(), queued) ? queued : null;
            runtime.queuedReviewStep = null;
          }
          return { ok: result.ok };
        });
      },
      requeueCurrentReview() {
        runtime.scheduler.requeueCurrentReview();
      },
      persistRunning() {
        return withDecisionCommitStage(runtime, "scheduler-projection-commit", () =>
          persist(runtime, { status: "running" }, store, "scheduler-projection"));
      },
      persistSnapshot() {
        return withDecisionCommitStage(runtime, "queue-projection-commit", () => persist(runtime, {}, store, "queue-projection"));
      },
      applyNextStepPlan(plan: LoopPlusNextStepPlan | undefined) {
        return withDecisionCommitStage(runtime, "next-step-plan-commit", () =>
          persist(runtime, { loopPlusNextStepPlan: plan }, store, "next-step-plan"));
      },
      persistEstimatedRounds(decision: LoopPlusDecision) {
        return withDecisionCommitStage(runtime, "estimated-rounds-commit", () =>
          persistEstimatedRounds(runtime, decision, store, "estimated-rounds-commit", step.progressRequirementCount));
      },
      noteWaiting(runningCount: number) {
        deps.appendMessage(runtime.target, "loop-plus-waiting", runtime.taskId);
        deps.log?.("loop-plus-waiting", {
          taskId: runtime.taskId,
          running: runningCount,
        });
      },
      pauseForReview(message: string, finalSummary?: string) {
        const blocker = decision.status === "blocked" ? decision.blocker : undefined;
        pause(runtime, "needs-review", message, message === "loop-plus-blocked"
          ? appendLoopSubtaskFailureEvidence(finalSummary, getLoopPlusFailureLines(runtime, step)) : finalSummary,
          false, blocker ? {
            loopExternalPrerequisite: blocker.externalPrerequisite,
            ...(blocker.kind === "admin_required" ? { loopPlusBlockerKind: "admin_required" as const } : {}),
          } : {}, store);
      },
      armCloseout() {
        runtime.closeoutBudget = 1;
      },
      recordAcceptancePlanFeedback(decision: LoopPlusDecision) {
        recordAcceptancePlanFeedback(runtime, decision, store);
      },
      tryFinishParent() {
        // Check the gate without marking memory completed before the remaining decision writes.
        return createLoopPlusScheduler({ snapshot: runtime.scheduler.snapshot() }).complete().ok;
      },
      finishParent(decision: LoopPlusDecision): LoopPlusDecisionOutcome {
        const patch = completionFields(decision);
        try {
          if (!runtime.scheduler.complete().ok) {
            return hasReview(runtime) || hasReports(runtime) || hasUserMessages(runtime) ? "continue" : "wait";
          }
          persist(runtime, patch);
        } catch (error) {
          runtime.completionPatch = patch;
          logPersistenceFailure(runtime.taskId, "parent-completion", error, runtime);
          settle(runtime);
          return "stop";
        }
        publishCompletion(runtime);
        return "stop";
      },
    };
  }

  function materializeReviewReport(taskId: string, eventId: string, body: string): string | undefined {
    try {
      return deps.writeReviewReport?.(taskId, eventId, body);
    } catch (error) {
      deps.log?.("loop-plus-personal-review-report-inline", { taskId, eventId, error: errorText(error) });
      return undefined;
    }
  }

  function materializeCommittedReviewReports(task: LoopTaskRecord, eventIds: readonly string[]): void {
    if (!deps.writeReviewReport || !eventIds.length) return;
    const submitted = new Set(eventIds);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    for (const attempt of snapshot?.seenAttempts ?? []) {
      if (attempt.disposition !== "reviewed" || !attempt.reviewReport) continue;
      const eventId = buildLoopPlusFinishEventId(attempt.subtaskId, attempt.attemptId);
      if (submitted.has(eventId)) materializeReviewReport(task.id, eventId, attempt.reviewReport);
    }
  }

  function personalReviewSection(runtime: ParentRuntime, decision: LoopPlusDecision, task: LoopTaskRecord | null, eventId: string, includeBatchEvidence = false) {
    const attempt = runtime.scheduler.snapshot().seenAttempts.find(item => buildLoopPlusFinishEventId(item.subtaskId, item.attemptId) === eventId);
    if (!attempt) return null;
    const index = task?.subTasks.findIndex(subtask => subtask.id === attempt.subtaskId) ?? -1;
    const title = task && index >= 0 ? getLoopSubtaskDisplayTitle(index, task.subTasks[index]) : attempt.subtaskId;
    const review = decision.reviews?.find(item => item.reviewEventId === eventId);
    const useBatchEvidence = includeBatchEvidence || decision.reviews?.length === 1;
    return buildLoopPlusAcceptanceFeedbackSection({
      snapshot: task?.loopPlusAcceptancePlan,
      subtaskTitles: [title],
      reviews: [{ eventId, acceptance: review?.acceptance ?? "passed", reason: review?.reason ?? decision.answerConclusion,
        repairGuidance: review?.repairGuidance,
        checks: review?.checks ?? (useBatchEvidence ? decision.acceptance?.checks : undefined),
        planResults: review?.acceptancePlanResults ?? (useBatchEvidence ? decision.acceptancePlanResults : undefined) }],
    });
  }

  function recordAcceptancePlanFeedback(runtime: ParentRuntime, decision: LoopPlusDecision, store: Pick<DecisionTaskStore, "readTask">): void {
    if (!deps.appendAcceptancePlanChat) return;
    const task = store.readTask(runtime.taskId);
    for (const eventId of confirmedLoopPlusReviewIds(decision)) {
      const section = personalReviewSection(runtime, decision, task, eventId);
      if (!section) continue;
      try {
        deps.appendAcceptancePlanChat(runtime.taskId, {
          ...section,
          body: appendLoopGroupChatAcceptanceTime(section.body, now()),
        });
      } catch (error) {
        deps.log?.("loop-plus-acceptance-feedback-failed", { taskId: runtime.taskId, eventId, error: errorText(error) });
      }
    }
  }

  function notifyTaskCompleted(runtime: ParentRuntime): void {
    try {
      deps.onTaskCompleted?.(runtime.taskId);
    } catch (error) {
      deps.log?.("loop-plus-completion-notification-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
  }

  function appendCompletionMessages(runtime: ParentRuntime, committed?: LoopTaskRecord): void {
    if (!deps.appendCompletionMessages) {
      return;
    }
    const task = committed ?? deps.readTask(runtime.taskId);
    if (!task || task.status !== "completed") {
      return;
    }
    try {
      deps.appendCompletionMessages(runtime.target, task);
    } catch (error) {
      deps.log?.("loop-plus-completion-summary-message-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
  }

  function completionFields(decision: LoopPlusDecision): Partial<LoopTaskRecord> {
    return { status: "completed", loopPlusProgressPercent: 100, answerConclusion: decision.answerConclusion,
      finalSummary: decision.finalSummary, completionRequirementCoverage: decision.requirementCoverage,
      estimatedRemainingRounds: 0, loopPlusNextStepPlan: undefined };
  }

  function publishCompletion(runtime: ParentRuntime, committed?: LoopTaskRecord): void {
    try {
      deps.appendMessage(runtime.target, "loop-plus-completed", runtime.taskId);
    } catch (error) {
      deps.log?.("loop-plus-completion-message-failed", { taskId: runtime.taskId, error: errorText(error) });
    }
    appendCompletionMessages(runtime, committed);
    notifyTaskCompleted(runtime);
    releaseRuntime(runtime);
  }

  function readyCompletion(runtime: ParentRuntime, step: MainStep, decision: LoopPlusDecision,
    task: LoopTaskRecord): LoopPlusScheduler | null {
    if (step.reportOnly || !sameLoopPlusReviewIds(confirmedLoopPlusReviewIds(decision), step.eventIds)) return null;
    const staged = runtime.createScheduler({ snapshot: runtime.scheduler.snapshot() });
    if (step.eventIds.length) {
      const snapshot = runtime.scheduler.snapshot();
      const frozenEvents = [snapshot.currentReview, ...snapshot.reviewQueue];
      const expectedAcceptancePlanKeys = listLoopPlusAcceptancePlanFeedbackItems(task.loopPlusAcceptancePlan).map(item => item.key);
      const verdicts: LoopPlusReviewVerdict[] = [];
      for (const eventId of step.eventIds) {
        const frozenItem = frozenEvents.find((event) => event?.eventId === eventId);
        const completion = classifyLoopPlusFailedExecutionAcceptance({
          stage: "ready_completion",
          policyVersion: frozenItem?.acceptancePolicyVersion,
          outcome: frozenItem?.outcome,
          declaredAcceptance: "passed",
        });
        if (completion.effect !== "record") return null;
        const acceptancePlanResults = decision.acceptancePlanResults ?? [];
        const report = personalReviewSection(runtime, decision, task, eventId, true);
        verdicts.push({
          eventId,
          acceptance: completion.acceptance,
          ...(frozenItem?.acceptancePolicyVersion !== undefined
            ? { acceptancePolicyVersion: frozenItem.acceptancePolicyVersion }
            : {}),
          ...(frozenItem?.acceptanceEvidenceVersion === 1 ? {
            acceptanceEvidenceVersion: 1 as const,
            acceptancePlanResults,
            expectedAcceptancePlanKeys,
          } : decision.acceptancePlanResults ? { acceptancePlanResults: decision.acceptancePlanResults } : {}),
          ...(decision.acceptance?.checks ? { checks: decision.acceptance.checks } : {}),
          ...(report ? { reviewReport: report.body } : {}),
        });
      }
      if (!staged.submitReviewBatch(step.eventIds, verdicts).ok) return null;
    }
    if (step.reportEventIds.length && !staged.acknowledgeReports(step.reportEventIds)) return null;
    staged.ackUserMessages(step.userMessageCount);
    return staged.complete().ok ? staged : null;
  }

  async function commitReadyCompletion(runtime: ParentRuntime, step: MainStep, decision: LoopPlusDecision,
    staged: LoopPlusScheduler, original: LoopTaskRecord,
    commit: NonNullable<LoopPlusOrchestrationDeps["commitOrdinaryRun"]>): Promise<LoopPlusDecisionOutcome> {
    const before = runtime.scheduler.snapshot();
    const generation = runtime.mainGeneration;
    const lifecycle = runtime.lifecycle;
    const batchKey = loopPlusFrozenBatchKey(step.eventIds, step.reportEventIds);
    const startedAt = now();
    const diagnostic = (result: string, stage: string, attempt: number) => deps.log?.("loop-plus-completion-commit", {
      taskId: runtime.taskId, batchKey, result, stage, attempt, elapsedMs: Math.max(0, now() - startedAt),
    });
    for (let attempt = 0; ; attempt++) {
      if (runtime.released || runtime.stopRequested || runtime.autoPaused || lifecycle.settled || runtime.lifecycle !== lifecycle
        || generation !== runtime.mainGeneration) return "stop";
      if (runtime.scheduler.snapshot().seq !== before.seq) {
        diagnostic("replan", "snapshot-check", attempt);
        runtime.forcePrompt = true;
        return "continue";
      }
      let stage = "parent-read";
      let expected: LoopTaskRecord | null = null;
      let saved: LoopTaskRecord;
      try {
        let busy = false;
        expected = deps.readTask(runtime.taskId, { onUnavailable: reason => { busy = reason === "identity-lock-present"; } });
        if (!expected && busy) throw new OrdinaryUpdateIdentityLockBusy(stage);
        if (!expected || !sameLoopPlusMainParent(original, expected) || expected.status !== "running" || expected.userStopSource
          || expected.runtimeInterrupted || expected.pendingClarification
          || invalidSnapshotReason(expected)) {
          diagnostic("superseded", stage, attempt);
          runtime.autoPaused = true;
          settle(runtime);
          return "stop";
        }
        if (!isDeepStrictEqual(original.loopPlusAcceptancePlan, expected.loopPlusAcceptancePlan)
          || !isDeepStrictEqual(original.supplementalRequirements, expected.supplementalRequirements)
          || !isDeepStrictEqual(original.loopPlusBlockReview, expected.loopPlusBlockReview)) {
          diagnostic("replan", "parent-read", attempt);
          runtime.forcePrompt = true;
          return "continue";
        }
        const durable = runtime.createScheduler({ snapshot: expected.loopPlus });
        durable.updateMaxConcurrency(before.maxConcurrency);
        if (!isDeepStrictEqual(durable.snapshot(), before)) {
          diagnostic("superseded", "snapshot-check", attempt);
          runtime.autoPaused = true;
          settle(runtime);
          return "stop";
        }
        stage = "final-write";
        const patch = buildPersistencePatch({ ...runtime, scheduler: staged, decomposing: false }, expected, {
          ...completionFields(decision), ...buildResetLoopMainAiFailureState(), mainAiLastFailureCode: undefined,
          loopPlusBlockReview: undefined,
          ...(step.eventIds.length || step.reportEventIds.length ? { loopPlusMainRecoveryFailureCount: 0 } : {}),
        });
        const updated = commit(expected, patch);
        if (!updated) throw new LoopPlusUpdateUnconfirmedError(runtime.taskId);
        saved = updated;
      } catch (error) {
        if (!(error instanceof OrdinaryUpdateIdentityLockBusy)) {
          diagnostic("unconfirmed", stage, attempt);
          runtime.autoPaused = true;
          runtime.pauseStatus = "error";
          if (expected) {
            try {
              const paused = commit(expected, { status: "error", loopPlusInterruption: { phase: before.phase, reason: "persistence-failure" },
                finalSummary: "主任务已返回完成结果，保存时未能确认提交。请核对群聊中的任务记录后继续执行。" });
              if (paused) {
                runtime.retryCompletion = { paused, decision, step };
                notifyPause(runtime, "error", "loop-plus-persist-failed");
              }
            } catch (pauseError) { logPersistenceFailure(runtime.taskId, "completion-pause", pauseError, runtime); }
          }
          settle(runtime);
          return "stop";
        }
        if (attempt <= decisionCommitRetryDelaysMs.length) diagnostic(attempt < decisionCommitRetryDelaysMs.length ? "retry" : "waiting-for-watchdog", error.stage, attempt);
        await waitForDecisionCommit(runtime, attempt);
        continue;
      }
      runtime.scheduler = staged;
      runtime.decomposing = false;
      clearProtocolFailure(runtime);
      diagnostic("committed", stage, attempt);
      try {
        materializeCommittedReviewReports(saved, step.eventIds);
        recordAcceptancePlanFeedback(runtime, decision, { readTask: () => saved });
      } finally {
        publishCompletion(runtime, saved);
      }
      return "stop";
    }
  }

  async function waitForDecisionCommit(runtime: ParentRuntime, attempt: number): Promise<void> {
    if (attempt < decisionCommitRetryDelaysMs.length) return delay(decisionCommitRetryDelaysMs[attempt]);
    await waitForMainWatchdog(runtime);
  }

  async function waitForMainWatchdog(runtime: ParentRuntime): Promise<void> {
    await new Promise<void>(resolve => { runtime.wakeMainOnWatchdog = resolve; });
    runtime.wakeMainOnWatchdog = undefined;
  }

  async function commitOrdinaryAcceptance(runtime: ParentRuntime, step: MainStep, decision: LoopPlusDecision,
    original: LoopTaskRecord, commit: NonNullable<LoopPlusOrchestrationDeps["commitOrdinaryRun"]>): Promise<LoopPlusDecisionOutcome> {
    const lifecycle = runtime.lifecycle;
    const generation = runtime.mainGeneration;
    const planEpoch = runtime.acceptancePlanEpoch;
    const receipt = { current: original };
    let verified = false;
    const store = ordinaryDecisionStore(receipt, commit);
    const isCurrent = () => runtime.lifecycle === lifecycle && !lifecycle.settled && generation === runtime.mainGeneration
      && !runtime.released && !runtime.stopRequested && !runtime.autoPaused;
    const superseded = (reason: string, parent?: LoopTaskRecord | null): "stop" => {
      deps.log?.("loop-plus-acceptance-withheld", { taskId: runtime.taskId, reason, phase: runtime.scheduler.snapshot().phase });
      runtime.autoPaused = true;
      settle(runtime);
      if (deps.durableWake && parent?.status === "running" && !parent.userStopSource && !parent.pendingClarification
        && sameLoopPlusMainParent(original, parent)) {
        const detail = reason === "snapshot-diverged" ? "调度快照已变化" : "提交时无法确认原任务版本";
        try {
          commit(parent, { status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: parent.loopPlusInterruptedAt ?? now(),
            finalSummary: `主任务验收未提交：${detail}（${reason}）。${LOOP_PLUS_AUTO_RECOVERY_HINT}`,
            loopPlusInterruption: { phase: runtime.scheduler.snapshot().phase, reason: "runtime-interrupted" } });
        } catch { deps.log?.("loop-plus-main-wake-deferred", { taskId: runtime.taskId, reason: "interruption-write-unavailable" }); }
      }
      return "stop";
    };
    let steps: ReturnType<typeof loopPlusAcceptanceSteps> | undefined;
    let pending: IteratorResult<() => void, LoopPlusDecisionOutcome> | undefined;
    for (let attempt = 0; ; attempt++) {
      if (!isCurrent()) return "stop";
      let retryable = true;
      try {
        let busy = false;
        const parent = deps.readTask(runtime.taskId, { onUnavailable: reason => { busy = reason === "identity-lock-present"; } });
        if (!parent && busy) throw new OrdinaryUpdateIdentityLockBusy("acceptance-read");
        if (!parent) return superseded("parent-unavailable");
        if (!sameLoopPlusMainParent(original, parent)) return superseded("parent-identity-changed");
        if (parent.userStopSource) return superseded("user-stop");
        if (parent.status !== "running" || parent.runtimeInterrupted) return superseded("parent-interrupted");
        if (parent.pendingClarification) return superseded("pending-clarification");
        if (invalidSnapshotReason(parent)) return superseded("invalid-snapshot");
        if (!verified || !isDeepStrictEqual(parent.loopPlus, receipt.current.loopPlus)) {
          const current = runtime.scheduler.snapshot();
          const durable = runtime.createScheduler({ snapshot: parent.loopPlus });
          durable.updateMaxConcurrency(current.maxConcurrency);
          if (!isDeepStrictEqual(durable.snapshot(), current)) return superseded("snapshot-diverged", parent);
        }
        if (runtime.acceptancePlanEpoch !== planEpoch || !isDeepStrictEqual(parent.loopPlusAcceptancePlan, original.loopPlusAcceptancePlan)
          || !isDeepStrictEqual(parent.loopPlusBlockReview, receipt.current.loopPlusBlockReview)) {
          runtime.forcePrompt = true;
          return "continue";
        }
        receipt.current = parent;
        verified = true;
        if (!steps) {
          const snapshot = runtime.scheduler.snapshot();
          if (!heldBatchIntact(snapshot, step)) return "continue";
          if (parent.loopPlusBlockReview?.state === "pending") {
            updateTask(runtime.taskId, { loopPlusBlockReview: { ...parent.loopPlusBlockReview, state: "reviewed" } }, store.updateTask);
          }
          const repaired = resolveAcceptanceRepairDecision(runtime, decision, snapshot, store);
          retryable = false;
          if (typeof repaired === "string") return rejectRepairDecision(runtime, step, repaired);
          runtime.authorityWithholdCount = 0;
          steps = loopPlusAcceptanceSteps(createDecisionPort(runtime, step, repaired, store), step, repaired);
          pending = steps.next();
        }
        while (pending && !pending.done) {
          if (!isCurrent()) return "stop";
          if (runtime.acceptancePlanEpoch !== planEpoch) {
            runtime.forcePrompt = true;
            return "continue";
          }
          retryable = true;
          pending.value();
          retryable = false;
          pending = steps.next();
        }
        return pending!.value;
      } catch (error) {
        if (!isCurrent()) return "stop";
        if (!retryable || !(error instanceof OrdinaryUpdateIdentityLockBusy)) {
          logPersistenceFailure(runtime.taskId, "acceptance-commit", error, runtime);
          const latest = deps.readTask(runtime.taskId);
          if (!verified || !latest || latest.updatedAt !== receipt.current.updatedAt || !sameLoopPlusMainParent(receipt.current, latest)
            || latest.status !== "running") return superseded("commit-version-changed", latest);
          pause(runtime, "error", "loop-plus-consumer-failed", undefined, false, {}, store);
          return "stop";
        }
        if (attempt <= decisionCommitRetryDelaysMs.length) deps.log?.("loop-plus-acceptance-commit-busy", {
          taskId: runtime.taskId, stage: error.stage, attempt,
        });
      }
      await waitForDecisionCommit(runtime, attempt);
    }
  }

  function applyDecision(
    runtime: ParentRuntime,
    step: MainStep,
    parsed: LoopPlusDecisionParseResult,
    guardedParent: LoopTaskRecord | null,
  ): LoopPlusDecisionOutcome | Promise<LoopPlusDecisionOutcome> {
    const snapshot = runtime.scheduler.snapshot();
    const held = snapshot.currentReview;
    if (step.kind === "review" && !heldBatchIntact(snapshot, step)) {
      if (hasReview(runtime)) {
        return "continue";
      }
      return "wait";
    }
    if (step.eventIds.length > LOOP_PLUS_ACCEPTANCE_BATCH_MAX && step.cloneReview?.phase() === "fallback") return "continue";
    if (parsed.decision?.status === "parallel_review") {
      return startParallelReview(runtime, step, parsed.decision);
    }
    if (!parsed.decision) {
      return protocolMiss(runtime, Boolean(held), parsed.rejectionReason ?? undefined, parsed.rejectionKind, parsed.formatDiagnostic, parsed.validationDiagnostic, loopPlusProtocolParseDiagnostic(parsed));
    }
    if (runtime.queuedReviewStep === step) {
      step.deferredDecision = parsed;
      return "continue";
    }
    const decision = parsed.decision;
    const failedPass = classifyLoopPlusFailedExecutionAcceptance({
      stage: "apply_decision",
      stepKind: step.kind,
      decisionStatus: decision.status,
      events: [snapshot.currentReview, ...snapshot.reviewQueue].flatMap((event) => event && step.eventIds.includes(event.eventId)
        ? [{
            outcome: event.outcome,
            reviewAcceptance: decision.reviews?.find((review) => review.reviewEventId === event.eventId)?.acceptance,
          }]
        : []),
    });
    if (failedPass.effect === "reject_decision") {
      return protocolMiss(runtime, Boolean(held), undefined, "state", undefined, undefined,
        loopPlusProtocolBranchDiagnostic(failedPass.reasonCode));
    }
    if (!sameLoopPlusReportIds(decision.reportEventIds ?? [], step.reportEventIds)) {
      return protocolMiss(runtime, Boolean(held), undefined, "state", undefined, undefined,
        loopPlusProtocolBranchDiagnostic("state.report_batch.mismatch"));
    }
    if (step.reportOnly) {
      const port = createDecisionPort(runtime, step, decision);
      if (decision.status !== "wait" || !port.acknowledgeReports(step.reportEventIds, true)) {
        return port.protocolMiss(true, undefined, loopPlusProtocolBranchDiagnostic("state.report_batch.wait_required"));
      }
      runtime.reportStep = planReportOnlyStep(runtime);
      if (!runtime.reportStep) runtime.forcePrompt = !hasReview(runtime);
      clearProtocolFailure(runtime);
      return "continue";
    }
    const reviewArrivedDuringDecision = (Boolean(held) || snapshot.reviewQueue.length > 0) && step.kind !== "review" && step.visibleReviewCount === 0
      && (decision.status === "wait" || decision.status === "dispatch")
      && step.offeredStatuses?.includes(decision.status) === true;
    if (decision.status === "blocked" && (snapshot.reportQueue?.length ?? 0) > step.reportEventIds.length) {
      runtime.reportStep = planReportOnlyStep(runtime);
      return "continue";
    }
    if (decision.status === "blocked" && snapshot.userMessageQueue.length > step.userMessageCount) {
      const port = createDecisionPort(runtime, step, decision);
      if (!port.acknowledgeReports(step.reportEventIds, true)) return port.protocolMiss(Boolean(held));
      port.acknowledgeUserMessages(step.userMessageCount);
      port.captureRemainingUserMessagesForHeldReview();
      clearProtocolFailure(runtime);
      persist(runtime, { status: "running", loopPlusBlockReview: undefined });
      return "continue";
    }
    if (decision.status === "blocked" && step.visibleReviewCount !== undefined
      && snapshot.reviewQueue.length + Number(Boolean(held)) > step.visibleReviewCount) {
      persist(runtime, { status: "running", loopPlusBlockReview: undefined });
      return "continue";
    }
    if (decision.status === "completed") {
      if (guardedParent && deps.commitOrdinaryRun) {
        // The commit loop handles temporary lock contention and revalidates the staged completion.
        const staged = readyCompletion(runtime, step, decision, guardedParent);
        if (staged) return commitReadyCompletion(runtime, step, decision, staged, guardedParent, deps.commitOrdinaryRun);
      }
      const currentTask = deps.readTask(runtime.taskId);
      if (!currentTask || currentTask.status !== "running" || currentTask.runtimeInterrupted || currentTask.userStopSource) return "stop";
    }
    if (step.kind === "review" && decision.status === "accept" && guardedParent && deps.commitOrdinaryRun) {
      return commitOrdinaryAcceptance(runtime, step, decision, guardedParent, deps.commitOrdinaryRun);
    }
    if (step.kind === "review" && step.eventIds.length > 0
      && (decision.status === "accept" || decision.status === "completed")) {
      const authority = resolveParentContext(runtime, "acceptance-submit", step);
      if (!authority.authoritative) {
        return withholdParentAcceptance(runtime);
      }
      runtime.authorityWithholdCount = 0;
    }
    const task = deps.readTask(runtime.taskId);
    const blockReview = task?.loopPlusBlockReview;
    const resumedBlockerSummary = runtime.resumedBlockerSummary;
    runtime.resumedBlockerSummary = undefined;
    if (blockReview?.state === "pending") {
      updateTask(runtime.taskId, {
        loopPlusBlockReview: { ...blockReview, state: "reviewed" },
      });
    }
    const reviewRecoveryOptions = decision.blocker?.recoveryOptions;
    if (decision.status === "blocked" && ((!blockReview && resumedBlockerSummary === undefined)
      || (reviewRecoveryOptions?.length && !blockReview?.recoveryOptions))) {
      const port = createDecisionPort(runtime, step, decision);
      if (!port.acknowledgeReports(step.reportEventIds, true)) return port.protocolMiss(Boolean(held));
      port.acknowledgeUserMessages(step.userMessageCount);
      clearProtocolFailure(runtime);
      if (held) {
        runtime.scheduler.requeueCurrentReview();
      }
      runtime.forcePrompt = !held;
      persist(runtime, {
        status: "running",
        loopPlusBlockReview: {
          state: "pending",
          summary: decision.finalSummary,
          ...(reviewRecoveryOptions ? { recoveryOptions: reviewRecoveryOptions } : {}),
        },
      });
      deps.appendMessage(runtime.target, "loop-plus-block-review", runtime.taskId);
      deps.log?.("loop-plus-block-review", { taskId: runtime.taskId });
      return "continue";
    }
    if (decision.status === "blocked") {
      const port = createDecisionPort(runtime, step, decision);
      promotePendingAndLaunch(runtime);
      const current = runtime.scheduler.snapshot();
      const live = current.running.filter((item) => runtime.meta.get(item.subtaskId)?.executionStatus !== "blocked");
      if (live.length > 0) {
        if (!port.acknowledgeReports(step.reportEventIds, true)) return port.protocolMiss(Boolean(held));
        port.acknowledgeUserMessages(step.userMessageCount);
        clearProtocolFailure(runtime);
        persist(runtime, { status: "running", loopPlusBlockReview: undefined });
        runtime.forcePrompt = false;
        runtime.reviewWait = { scheduler: runtime.scheduler, seq: runtime.scheduler.snapshot().seq, reason: "live-work" };
        port.noteWaiting(live.length);
        return "wait";
      }
      const issue = getLoopBlockerPauseIssue(decision.blocker);
      if (issue) {
        runtime.resumedBlockerSummary = resumedBlockerSummary
          ?? (blockReview?.state === "pending" ? blockReview.summary ?? "" : undefined);
        return port.protocolMiss(Boolean(held), decision.blockerIssue ?? issue, loopPlusProtocolBranchDiagnostic("validation.blocked.invalid_blocker"));
      }
    }
    const repairDecision = resolveAcceptanceRepairDecision(runtime, decision, snapshot);
    if (typeof repairDecision === "string") return rejectRepairDecision(runtime, step, repairDecision);
    return loopPlusDecisionStrategyFor(repairDecision.status, decisionStrategies)(
      createDecisionPort(runtime, step, repairDecision), { ...step, reviewArrivedDuringDecision }, repairDecision,
    );
  }

  function rejectRepairDecision(runtime: ParentRuntime, step: MainStep, repairDecision: string): LoopPlusDecisionOutcome {
    const reasonCode: LoopPlusProtocolBranchCode = repairDecision.includes("repairSubtaskIds") ? "validation.repair.selection_invalid"
      : repairDecision.includes("缺少原任务记录")
      ? "state.repair.source_unavailable"
      : repairDecision.includes("只能关联") || repairDecision.includes("重复派发")
        ? "state.repair.linkage_conflict"
        : repairDecision.includes("未关联") ? "validation.accept.unlinked_subtasks" : "validation.invalid_decision";
    return protocolMiss(runtime, Boolean(runtime.scheduler.snapshot().currentReview), undefined, reasonCode.startsWith("state.") ? "state" : "validation",
      undefined, undefined, loopPlusProtocolBranchDiagnostic(reasonCode));
  }

  function planReportOnlyStep(runtime: ParentRuntime): MainStep | null {
    const ids = runtime.scheduler.snapshot().reportQueue?.map((item) => item.eventId) ?? [];
    return ids.length > 0 ? { ...plainStep("continue", 0, ids), reportOnly: true } : null;
  }

  function resolveAcceptanceRepairDecision(
    runtime: ParentRuntime,
    decision: LoopPlusDecision,
    snapshot: LoopPlusSchedulerSnapshot,
    store: DecisionTaskStore = deps,
  ): LoopPlusDecision | string {
    if (decision.status !== "accept" && decision.status !== "dispatch") return decision;
    const events = snapshot.currentReview ? [snapshot.currentReview, ...snapshot.reviewQueue] : snapshot.reviewQueue;
    const repairIds = new Set(snapshot.seenAttempts.filter(item => item.repairRequired).map(item => item.subtaskId));
    for (const review of decision.reviews ?? []) {
      if (review.acceptance !== "failed") continue;
      const event = events.find(item => item?.eventId === review.reviewEventId);
      if (!event) return "修复必须关联当前验收批次中的原子任务。";
      if (review.subtaskIds?.length && (review.subtaskIds.length !== 1 || review.subtaskIds[0] !== event.subtaskId)) {
        return `子任务 ${event.subtaskId} 只能使用原 ID 返工。`;
      }
      repairIds.add(event.subtaskId);
    }
    if (!repairIds.size) return decision;
    if (decision.independentSubtaskIds?.some(id => repairIds.has(id)) || decision.controls?.some(item => repairIds.has(item.id))
      || decision.reviews?.some(row => row.acceptance !== "failed" && row.subtaskIds?.some(id => repairIds.has(id)))) {
      return "不能将待返工子任务用作另一项派发或控制。";
    }
    const repairs = originalRepairSubtasks(repairIds, store.readTask(runtime.taskId));
    if (typeof repairs === "string") return repairs;
    const subtasks = [...repairs, ...(decision.subtasks ?? []).filter(item => !repairIds.has(item.id ?? ""))];
    return { ...decision, subtasks };
  }

  function originalRepairSubtasks(repairIds: Iterable<string>, parent: LoopTaskRecord | null): LoopSubtaskDecision[] | string {
    const existing = new Map(parent?.subTasks.map(item => [item.id, item]));
    const repairs: LoopSubtaskDecision[] = [];
    for (const id of repairIds) {
      const source = existing.get(id);
      if (!source) return `欠下返工的子任务 ${id} 缺少原任务记录。`;
      repairs.push({ id, title: source.title, prompt: source.prompt?.trim() || source.title, continueFromSubtaskId: id,
        requiresAcceptance: true, taskType: source.taskType, codingDelivery: source.codingDelivery,
        writeFiles: source.writeFiles, dependsOn: source.dependsOn, conflictGroup: source.conflictGroup,
        skillIds: source.skillIds, progressWeightPercent: source.progressWeightPercent });
    }
    return repairs;
  }

  async function waitForLoopPlusClarification(
    runtime: ParentRuntime,
    step: MainStep,
    decision: LoopPlusDecision,
    response: string,
  ): Promise<LoopPlusDecisionOutcome> {
    const request = decision.clarification;
    const task = deps.readTask(runtime.taskId);
    const count = task?.clarificationCount ?? 0;
    const port = createDecisionPort(runtime, step, decision);
    const snapshot = runtime.scheduler.snapshot();
    if (snapshot.userMessageQueue.length > step.userMessageCount) {
      port.acknowledgeUserMessages(step.userMessageCount);
      port.captureRemainingUserMessagesForHeldReview();
      persist(runtime, { status: "running", loopPlusBlockReview: undefined });
      return "continue";
    }
    if (!request || count >= ORCHESTRATOR_CLARIFICATION_LIMIT) {
      const reason = request ? "state.clarification.limit_reached" : "validation.invalid_decision";
      return port.protocolMiss(Boolean(snapshot.currentReview), undefined, loopPlusProtocolBranchDiagnostic(reason));
    }
    clearProtocolFailure(runtime);
    deps.removeClarificationResponse?.(runtime.target, runtime.taskId, response);
    updateTask(runtime.taskId, {
      pendingClarification: request,
      clarificationCount: count + 1,
      ...(decision.finalSummary ? { finalSummary: decision.finalSummary } : {}),
      schedulingMode: "event_driven",
      updatedAt: now(),
    });
    deps.revealClarification?.(runtime.taskId);
    return continuePendingClarification(runtime, request);
  }

  async function continuePendingClarification(runtime: ParentRuntime, request: NonNullable<LoopTaskRecord["pendingClarification"]>): Promise<LoopPlusDecisionOutcome> {
    const submission = await (deps.waitForClarification ?? waitForOrchestratorClarification)(loopClarificationScope(runtime.taskId), request, {
      timeoutMs: deps.clarificationTimeoutMs?.() ?? readHumanInteractionTimeoutMs(),
      recordHistory: deps.recordInteractionHistory,
    });
    if (runtime.stopRequested || runtime.scheduler.snapshot().parentStopped || runtime.released) {
      return "stop";
    }
    const latest = deps.readTask(runtime.taskId);
    if (!latest || latest.status !== "running" || latest.userStopSource || latest.pendingClarification?.interactionId !== request.interactionId) {
      return "stop";
    }
    if (submission.status !== "completed") {
      updateTask(runtime.taskId, {
        pendingClarification: undefined,
        updatedAt: now(),
      });
      pause(runtime, "needs-review", "loop-plus-clarification-rejected", "用户拒绝了主任务澄清，任务已暂停。");
      return "stop";
    }
    const answeredFields = submission.timedOut ? [] : request.formFields;
    const answer = formatOrchestratorClarificationAnswer(submission, answeredFields);
    const requirements = [...(latest.supplementalRequirements ?? []), answer];
    updateTask(runtime.taskId, {
      supplementalRequirements: requirements,
      pendingClarification: undefined,
      ...(submission.timedOut ? {} : { loopPlusBlockReview: undefined }),
      schedulingMode: "event_driven",
      updatedAt: now(),
    });
    clearProtocolFailure(runtime);
    resetMainFailure(runtime);
    if (runtime.scheduler.snapshot().currentReview || runtime.scheduler.snapshot().reviewQueue.length > 0) {
      return "continue";
    }
    runtime.forcePrompt = true;
    return "continue";
  }

  function clearProtocolFailure(runtime: ParentRuntime): void {
    if (runtime.protocolFailureCount > 0) {
      logProtocolRecovery(runtime, "recovered");
    }
    runtime.protocolFailureCount = 0;
    runtime.protocolFailureReason = null;
    runtime.protocolRecovery = null;
  }

  function logProtocolRecovery(runtime: ParentRuntime, result: "continuation_requested" | "paused" | "recovered"): void {
    deps.log?.("loop-plus-protocol-recovery", {
      taskId: runtime.taskId,
      attemptState: runtime.protocolFailureCount === 1 ? "first" : "retry",
      protocolFailureCount: runtime.protocolFailureCount,
      result,
    });
  }

  const dispatchCollisionCounts = new WeakMap<ParentRuntime, { active_subtask: number; duplicate_subtask: number }>();
  const terminalAttempts = new WeakMap<ParentRuntime, number>();
  const terminalObservations = new WeakMap<ParentRuntime, {
    batchKey: string;
    batchEvidence: "frozen_id_sequence";
    invocationKey: string;
    requestPhase: MainStep["kind"];
    responseShape: LoopPlusResponseShape;
    charCount: number;
    elapsedMs: number;
    attempt: number;
  }>();

  function recordMainTerminal(
    runtime: ParentRuntime,
    step: MainStep,
    content: string | null,
    elapsedMs: number,
    failed: boolean,
    failureCode: string | undefined,
  ): void {
    const classified = failed
      ? { responseShape: "execution_failed" as const, charCount: 0 }
      : classifyLoopPlusResponse(content);
    const elapsed = Math.max(0, Math.min(Math.trunc(elapsedMs), 604_800_000));
    const attempt = (terminalAttempts.get(runtime) ?? 0) + 1;
    terminalAttempts.set(runtime, attempt);
    const reasonCode = failed ? readLoopPlusTerminalReasonCode(failureCode) : undefined;
    const observation = {
      phase: "main_terminal" as const,
      requestPhase: step.kind,
      batchKey: loopPlusFrozenBatchKey(step.eventIds, step.reportEventIds),
      batchEvidence: "frozen_id_sequence" as const,
      invocationKey: loopPlusInvocationKey(),
      attempt,
      responseShape: classified.responseShape,
      charCount: classified.charCount,
      elapsedMs: elapsed,
      ...(reasonCode ? { reasonCode } : {}),
    };
    terminalObservations.set(runtime, observation);
    deps.log?.("loop-plus-main-terminal", observation);
  }

  function protocolAssociation(runtime: ParentRuntime): {
    phase: "protocol_recovery";
    batchKey: string;
    batchEvidence: "frozen_id_sequence";
    invocationKey: string;
    requestPhase: MainStep["kind"];
    responseShape: Exclude<LoopPlusResponseShape, "execution_failed">;
    charCount: number;
    elapsedMs: number;
    attempt: number;
  } | Record<string, never> {
    const observed = terminalObservations.get(runtime);
    if (!observed || observed.responseShape === "execution_failed") return {};
    return {
      phase: "protocol_recovery",
      batchKey: observed.batchKey,
      batchEvidence: observed.batchEvidence,
      invocationKey: observed.invocationKey,
      requestPhase: observed.requestPhase,
      responseShape: observed.responseShape,
      charCount: observed.charCount,
      elapsedMs: observed.elapsedMs,
      attempt: observed.attempt,
    };
  }

  function countDispatchCollisions(
    rejected: readonly { reason?: unknown }[] | null | undefined,
  ): { active_subtask: number; duplicate_subtask: number } | null {
    const counts = { active_subtask: 0, duplicate_subtask: 0 };
    for (const item of rejected ?? []) {
      if (item?.reason === "active_subtask") counts.active_subtask += 1;
      else if (item?.reason === "duplicate_subtask") counts.duplicate_subtask += 1;
    }
    return counts.active_subtask + counts.duplicate_subtask > 0 ? counts : null;
  }

  function dispatchCollisionNote(
    decisionStatus: "dispatch" | "accept" | undefined,
    counts: { active_subtask: number; duplicate_subtask: number } | null,
  ): string {
    if (!decisionStatus && !counts) return "";
    return `受控来源：${decisionStatus ?? "unknown"}。碰撞计数：active_subtask=${counts?.active_subtask ?? 0}，duplicate_subtask=${counts?.duplicate_subtask ?? 0}。`;
  }

  function protocolMiss(
    runtime: ParentRuntime,
    held: boolean,
    reason = "决策与当前调度状态不一致，请核对当前验收批次、运行中及排队任务，并重新返回合法决策。",
    rejectionKind: LoopPlusDecisionRejectionKind = "validation",
    formatDiagnostic?: LoopPlusDecisionFormatDiagnostic,
    validationDiagnostic?: LoopPlusDecisionParseResult["validationDiagnostic"],
    suppliedDiagnostic?: LoopPlusProtocolDiagnostic,
    suppliedDecisionStatus?: "dispatch" | "accept",
  ): "continue" | "stop" {
    const diagnostic = suppliedDiagnostic ?? (formatDiagnostic
      ? loopPlusProtocolParseDiagnostic({ decision: null, rejectionKind: "format", formatDiagnostic, rejectionReason: "" })
      : validationDiagnostic
        ? loopPlusProtocolParseDiagnostic({ decision: null, rejectionKind: "validation", validationDiagnostic, rejectionReason: "" })
        : loopPlusProtocolBranchDiagnostic("validation.invalid_decision"));
    const decisionStatus = diagnostic.reasonCode === "state.dispatch.rejected"
      && (suppliedDecisionStatus === "dispatch" || suppliedDecisionStatus === "accept")
      ? suppliedDecisionStatus : undefined;
    const collisionCounts = diagnostic.reasonCode === "state.dispatch.rejected"
      ? dispatchCollisionCounts.get(runtime) : undefined;
    dispatchCollisionCounts.delete(runtime);
    const collisionNote = diagnostic.reasonCode === "state.dispatch.rejected"
      ? dispatchCollisionNote(decisionStatus, collisionCounts ?? null) : "";
    const category = diagnostic.rejectionKind === "format" ? "决策 JSON 格式错误"
      : diagnostic.rejectionKind === "state" ? "宿主状态拒绝" : "决策协议校验失败";
    const diagnosticReason = `${category}（${diagnostic.rejectionKind}）。原因码：${diagnostic.reasonCode}。`
      + `${diagnostic.fieldPath ? `字段：${diagnostic.fieldPath}。` : ""}${loopPlusProtocolDiagnosticHint(diagnostic)}${collisionNote}`;
    runtime.protocolFailureCount += 1;
    runtime.protocolFailureReason = diagnosticReason;
    runtime.protocolRecovery = { diagnostic, hint: `${loopPlusProtocolDiagnosticHint(diagnostic)}${collisionNote}` };
    deps.log?.("loop-plus-protocol-miss", {
      taskId: runtime.taskId,
      held,
      protocolFailureCount: runtime.protocolFailureCount,
      rejectionKind: diagnostic.rejectionKind,
      reasonCode: diagnostic.reasonCode,
      ...(diagnostic.fieldPath ? { fieldPath: diagnostic.fieldPath } : {}),
      dispatchWindow: "closed",
      attemptState: runtime.protocolFailureCount === 1 ? "first" : "retry",
    });
    const snapshot = runtime.scheduler.snapshot();
    const terminal = runtime.released || runtime.stopRequested || runtime.autoPaused || snapshot.parentStopped || snapshot.completed;
    const recoveryStage = terminal ? "stopped"
      : "continuation_requested";
    deps.log?.("loop-plus-protocol-rejection", {
      rejectionKind: diagnostic.rejectionKind,
      reasonCode: diagnostic.reasonCode,
      ...(diagnostic.fieldPath ? { fieldPath: diagnostic.fieldPath } : {}),
      protocolFailureCount: runtime.protocolFailureCount,
      recoveryStage,
      dispatchWindow: "closed",
      ...(decisionStatus ? { decisionStatus } : {}),
      ...(collisionCounts ? { collisionCounts } : {}),
      ...protocolAssociation(runtime),
    });
    if (terminal) {
      return "stop";
    }
    logProtocolRecovery(runtime, "continuation_requested");
    return "continue";
  }

  function recordDispatchRejections(
    runtime: ParentRuntime,
    rejected: readonly { reason?: unknown }[] | null | undefined,
  ): void {
    const dispatchRejection = summarizeLoopPlusDispatchRejections(rejected);
    if (dispatchRejection) deps.log?.("loop-plus-dispatch-rejected", dispatchRejection);
    const counts = countDispatchCollisions(rejected);
    if (counts) dispatchCollisionCounts.set(runtime, counts);
    else dispatchCollisionCounts.delete(runtime);
  }

  // Expand only a committed obligation. On recovery the same dispatch path consumes it
  // together with all pieces and the original-ID integration check in one task-store update.
  function expandSplitRepairs(subtasks: readonly LoopSubtaskDecision[], snapshot: LoopPlusSchedulerSnapshot, runtime: ParentRuntime) {
    let seq = runtime.attemptSeq;
    const splits = new Map(snapshot.seenAttempts.filter(item => item.repairRequired && item.repairParts)
      .map(item => [item.subtaskId, item.repairParts!]));
    const gates = new Set<string>();
    const splitChildren = new Map<string, string[]>();
    if (!splits.size) return { tasks: subtasks, gates, splitChildren };
    const reserved = new Set([...runtime.meta.keys(), ...snapshot.seenAttempts.map(item => item.subtaskId),
      ...subtasks.map(task => task.id || buildSubtaskId(task.title))]);
    const tasks = subtasks.flatMap(task => {
      const parts = task.id && splits.get(task.id);
      if (!parts || !task.id) return [task];
      const children = parts.map(part => {
        let id: string;
        do { id = `repair-part-${++seq}`; } while (reserved.has(id));
        reserved.add(id);
        gates.add(id);
        return { id, title: part.title, requiresAcceptance: true,
          prompt: [`原任务：${task.title}`, part.prompt, `本项验收：${part.verification}`].join("\n"),
          dependsOn: task.dependsOn, conflictGroup: task.conflictGroup, writeFiles: task.writeFiles,
          taskType: task.taskType, codingDelivery: task.codingDelivery, skillIds: task.skillIds };
      });
      splitChildren.set(task.id, children.map(child => child.id!));
      return children;
    });
    return { tasks, gates, splitChildren };
  }

  function stageDispatch(runtime: ParentRuntime, subtasks: readonly LoopSubtaskDecision[], before: LoopPlusSchedulerSnapshot, requireAll = false) {
    const seqBefore = runtime.attemptSeq;
    const { tasks, gates, splitChildren } = expandSplitRepairs(subtasks, before, runtime);
    const built = tasks.map((subtask, index) => toSpec(subtask, seqBefore + index + 1));
    const specs = built.map((item) => item.spec);
    const dispatched = runtime.scheduler.dispatch(specs, { deferPromotion: true, afterReadyReviews: true, splitChildren });
    if (dispatched.rejected.length && (requireAll || dispatched.rejected.some(item => gates.has(item.subtaskId)))) {
      runtime.scheduler = runtime.createScheduler({ snapshot: before });
      return { built, gates, splitChildren, dispatched, rolledBack: true, accepted: new Set<string>() };
    }
    runtime.attemptSeq += built.length;
    const accepted = new Set(dispatched.decisions.map((item) => item.attemptId));
    built.forEach((item) => {
      if (!accepted.has(item.spec.attemptId)) {
        return;
      }
      runtime.meta.set(item.spec.subtaskId, {
        decision: item.decision,
        executionStatus: "pending",
      });
    });
    return { built, gates, splitChildren, dispatched, rolledBack: false, accepted };
  }

  function dispatchDecisions(
    runtime: ParentRuntime,
    subtasks: readonly LoopSubtaskDecision[],
    options: {
      store?: DecisionTaskStore;
      requireAll?: boolean;
    } = {},
  ) {
    const { store = deps } = options;
    if (subtasks.length === 0) {
      persist(runtime, { status: "running" }, store);
      return { decisions: [], rejected: [] };
    }
    const before = runtime.scheduler.snapshot();
    const previousMeta = new Map(runtime.meta);
    const repairIds = new Set(before.seenAttempts.filter((item) => item.repairRequired).map((item) => item.subtaskId));
    const seqBefore = runtime.attemptSeq;
    const { built, gates, splitChildren, dispatched, rolledBack, accepted } = stageDispatch(runtime, subtasks, before, options.requireAll);
    if (rolledBack) {
      recordDispatchRejections(runtime, dispatched.rejected);
      return { decisions: [], rejected: dispatched.rejected };
    }
    try {
      const saved = persist(runtime, {
        status: "running",
        ...(accepted.size > 0 ? { loopPlusBlockReview: undefined } : {}),
      }, store);
      if (repairIds.size) {
        const savedSnapshot = saved?.loopPlus as LoopPlusSchedulerSnapshot | undefined;
        for (const sourceId of splitChildren.keys()) {
          if (savedSnapshot?.seenAttempts.some(attempt => attempt.subtaskId === sourceId
            && attempt.repairRequired && attempt.splitInto === undefined)) {
            throw new Error("Split repair retirement persistence not confirmed");
          }
        }
        for (const item of built) {
          if (!(repairIds.has(item.spec.subtaskId) || gates.has(item.spec.subtaskId)) || !accepted.has(item.spec.attemptId)) continue;
          if (!saved?.subTasks.some((subtask) => subtask.id === item.spec.subtaskId)
            || savedSnapshot?.seenAttempts.some((attempt) => attempt.subtaskId === item.spec.subtaskId && attempt.repairRequired)
            || !savedSnapshot?.seenAttempts.some((attempt) => attempt.subtaskId === item.spec.subtaskId
              && attempt.attemptId === item.spec.attemptId && attempt.disposition === "open"
              && (!gates.has(item.spec.subtaskId) || attempt.acceptanceGate && isDeepStrictEqual(attempt.dependsOn ?? [], item.spec.dependsOn ?? [])))
            || ![...(savedSnapshot?.pending ?? []), ...(savedSnapshot?.running ?? [])]
              .some((attempt) => attempt.attemptId === item.spec.attemptId && attempt.subtaskId === item.spec.subtaskId)) {
            throw new Error("Repair dispatch persistence not confirmed");
          }
        }
      }
    } catch (error) {
      runtime.meta = previousMeta;
      runtime.scheduler = runtime.createScheduler({ snapshot: before });
      runtime.attemptSeq = seqBefore;
      throw error;
    }
    recordDispatchRejections(runtime, dispatched.rejected);
    deps.log?.("loop-plus-dispatched", {
      taskId: runtime.taskId,
      started: [],
      pending: runtime.scheduler.snapshot().pending.map((item) => item.attemptId),
      dependencyBlocks: runtime.scheduler.getDependencyBlocks(),
      rejected: dispatched.rejected.map((item) => ({
        subtaskId: item.subtaskId,
        attemptId: item.attemptId,
        reason: item.reason,
      })),
    });
    return { decisions: dispatched.decisions, rejected: dispatched.rejected };
  }

  function toSpec(subtask: LoopSubtaskDecision, attemptSeq: number): {
    spec: {
      subtaskId: string;
      attemptId: string;
      title: string;
      dependsOn?: string[];
      requiresAcceptance?: boolean;
      conflictGroup?: string;
      writeFiles?: string[];
    };
    decision: LoopSubtaskDecision;
  } {
    const subtaskId = subtask.id?.trim() || buildSubtaskId(subtask.title);
    const attemptId = `lp${attemptSeq}-${subtaskId}`;
    return {
      spec: {
        subtaskId,
        attemptId,
        title: subtask.title,
        ...(subtask.requiresAcceptance !== undefined ? { requiresAcceptance: subtask.requiresAcceptance } : {}),
        dependsOn: [...(subtask.dependsOn ?? [])],
        conflictGroup: subtask.conflictGroup,
        writeFiles: subtask.writeFiles,
      },
      decision: { ...subtask, id: subtaskId, dependsOn: [...(subtask.dependsOn ?? [])] },
    };
  }

  function automaticRepairIds(runtime: ParentRuntime, snapshot: LoopPlusSchedulerSnapshot): string[] {
    const owed = snapshot.seenAttempts.filter(item => item.repairRequired);
    if (!owed.length) return [];
    const queued = snapshot.currentReview ? [snapshot.currentReview, ...snapshot.reviewQueue] : snapshot.reviewQueue;
    const needsPlan = queued.some(event => runtime.coldSplitRounds.has(event.eventId))
      || collectUnplannedRepairSplits(snapshot.seenAttempts).length > 0
      || collectLoopPlusSplitReviewIds(previewCloneReviewItems(snapshot), snapshot.seenAttempts).size > 0;
    return owed.filter(item => item.repairParts || !needsPlan).sort(compareLoopPlusRepairOrder).map(item => item.subtaskId);
  }

  function promotePendingAndLaunch(runtime: ParentRuntime, store: DecisionTaskStore = deps, retryIdentityLock = false): void {
    if (runtime.autoPaused || runtime.stopRequested || runtime.released) return;
    let before = runtime.scheduler.snapshot();
    if (before.parentStopped || before.completed) return;
    const automatic = automaticRepairIds(runtime, before);
    if (automatic.length) {
      const repairs = originalRepairSubtasks(automatic, store.readTask(runtime.taskId));
      if (typeof repairs === "string") throw new Error(repairs);
      dispatchDecisions(runtime, repairs, { store });
      before = runtime.scheduler.snapshot();
    }
    runtime.scheduler.updateMaxConcurrency(maxConcurrency(runtime.taskId));
    const promoted = runtime.scheduler.promotePending();
    if (promoted.started.length === 0) return;
    // A running reservation must be durable before any process can observe it.
    persistResumeTransition(runtime, before, "running", { store, retryIdentityLock });
    launchAll(runtime, promoted.started);
  }

  function isDependencyBlocked(runtime: ParentRuntime): boolean {
    const snapshot = runtime.scheduler.snapshot();
    return snapshot.running.length === 0 && snapshot.pending.length > 0
      && !snapshot.currentReview && snapshot.reviewQueue.length === 0
      && (snapshot.reportQueue?.length ?? 0) === 0
      && runtime.scheduler.getDependencyBlocks().length > 0;
  }

  function nextLaunchEpoch(runtime: ParentRuntime, attemptId: string): number {
    runtime.startupReleases.get(attemptId)?.();
    const epoch = (runtime.launchEpoch.get(attemptId) ?? 0) + 1;
    runtime.launchEpoch.set(attemptId, epoch);
    return epoch;
  }

  function releaseUnstartedReservations(
    runtime: ParentRuntime,
    records: readonly LoopPlusExecutionRecord[],
  ): number {
    if (
      runtime.released
      || runtime.stopRequested
      || runtime.scheduler.snapshot().parentStopped
      || runtime.scheduler.snapshot().completed
    ) {
      return 0;
    }
    const attemptIds: string[] = [];
    for (const record of records) {
      if (runtime.attempts.has(record.attemptId)) {
        continue;
      }
      if (!runtime.scheduler.snapshot().running.some((item) => item.attemptId === record.attemptId)) {
        continue;
      }
      attemptIds.push(record.attemptId);
    }
    if (attemptIds.length === 0) {
      return 0;
    }
    const released = runtime.scheduler.releaseUnstarted(attemptIds);
    released.released.forEach((record) => {
      nextLaunchEpoch(runtime, record.attemptId);
      runtime.launching.delete(record.attemptId);
    });
    return released.released.length;
  }

  function releaseLaunchingReservations(runtime: ParentRuntime): void {
    const reserved = runtime.scheduler.snapshot().running.filter((item) => (
      runtime.launching.has(item.attemptId) && !runtime.attempts.has(item.attemptId)
    ));
    releaseUnstartedReservations(runtime, reserved);
  }

  function launchAll(runtime: ParentRuntime, records: readonly LoopPlusExecutionRecord[]): void {
    if (runtime.supplementCommitBlocked) return;
    records.forEach((record) => {
      const epoch = nextLaunchEpoch(runtime, record.attemptId);
      runtime.launching.add(record.attemptId);
      startupQueue.push(() => new Promise<void>((resolve) => {
        if (runtime.launchEpoch.get(record.attemptId) !== epoch) return resolve();
        const releaseStartupGate = () => {
          if (runtime.startupReleases.get(record.attemptId) === releaseStartupGate) {
            runtime.startupReleases.delete(record.attemptId);
          }
          resolve();
        };
        runtime.startupReleases.set(record.attemptId, releaseStartupGate);
        void startQueuedAttempt(runtime, record, epoch, releaseStartupGate).catch((error: unknown) => {
          releaseStartupGate();
          if (runtime.launchEpoch.get(record.attemptId) !== epoch) {
            return;
          }
          runtime.launching.delete(record.attemptId);
          const detail = errorText(error);
          deps.log?.("loop-plus-launch-failed", {
            taskId: runtime.taskId,
            attemptId: record.attemptId,
            error: detail,
          });
          if (runtime.released || runtime.scheduler.snapshot().completed || runtime.attempts.has(record.attemptId)) {
            return;
          }
          const stillRunning = runtime.scheduler.snapshot().running.some((item) => item.attemptId === record.attemptId);
          if (!stillRunning) {
            return;
          }
          safeApplyFinish(runtime, {
            subtaskId: record.subtaskId,
            attemptId: record.attemptId,
            outcome: "failed",
            detail,
          });
        });
      }));
    });
    startNextBatch();
  }

  function startNextBatch(): void {
    if (startupBatchActive || startupQueue.length === 0) return;
    startupBatchActive = true;
    const batch: Array<() => Promise<void>> = [];
    while (batch.length < 3 && startupHead < startupQueue.length) {
      batch.push(startupQueue[startupHead]!);
      startupQueue[startupHead++] = undefined;
    }
    // Compact only when each remaining slot can be charged to a consumed one.
    if (startupHead * 2 >= startupQueue.length) {
      startupQueue.splice(0, startupHead);
      startupHead = 0;
    }
    void Promise.all(batch.map(start => Promise.resolve().then(start))).finally(() => {
      startupBatchActive = false;
      startNextBatch();
    });
  }


  function finishedChatNotice(
    input: {
      subtaskId: string;
      outcome: LoopPlusExecutionOutcome;
      detail: string | null;
    },
    meta: SubtaskMeta | undefined,
  ): LoopPlusSubtaskChatNotice {
    return {
      taskId: "",
      subtaskId: input.subtaskId,
      title: meta?.decision.title ?? input.subtaskId,
      phase: "finished",
      round: LOOP_PLUS_ATTEMPT_ROUND,
      communicationFile: meta?.communicationFile,
      runStatus: input.outcome === "completed" ? "end" : input.outcome === "stopped" ? "stopped" : "error",
      assistantContent: input.detail,
    };
  }

  function notifySubtaskChat(runtime: ParentRuntime, notice: Omit<LoopPlusSubtaskChatNotice, "taskId">): void {
    if (!deps.appendSubtaskChat) {
      return;
    }
    try {
      deps.appendSubtaskChat(runtime.target, {
        ...notice,
        taskId: runtime.taskId,
      });
    } catch (error) {
      deps.log?.("loop-plus-chat-failed", {
        taskId: runtime.taskId,
        subtaskId: notice.subtaskId,
        phase: notice.phase,
        error: errorText(error),
      });
    }
  }

  type LaunchPersistResult = "committed" | "retry" | "contended" | "unconfirmed" | "cancelled";
  type LaunchPersistReason = "identity-lock-present" | "update-unconfirmed" | "write-unconfirmed" | "read-unavailable" | "reservation-absent" | "snapshot-diverged" | "stale-generation" | "stopped" | "paused";

  function logLaunchPersist(
    runtime: ParentRuntime,
    attemptId: string,
    stage: "launch-read" | "launch-commit",
    result: LaunchPersistResult,
    reason?: LaunchPersistReason,
    attempt?: number,
  ): void {
    deps.log?.("loop-plus-launch-persist", {
      taskId: runtime.taskId,
      attemptId,
      stage,
      result,
      ...(reason ? { reason } : {}),
      ...(attempt ? { attempt } : {}),
    });
  }

  type LaunchTask = LoopTaskRecord & { loopPlus: LoopPlusSchedulerSnapshot };

  function readLaunchTask(runtime: ParentRuntime): { task: LaunchTask | null; busy: boolean; failed: boolean } {
    let busy = false;
    try {
      const task = deps.readTask(runtime.taskId, {
        onUnavailable: (reason) => { busy = reason === "identity-lock-present"; },
      });
      if (!task) return { task: null, busy, failed: false };
      if (!task.loopPlus) return { task: null, busy, failed: true };
      const snapshot = createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot();
      return { task: { ...task, loopPlus: snapshot }, busy, failed: false };
    } catch {
      return { task: null, busy, failed: true };
    }
  }

  function launchReservationDurable(task: LaunchTask, record: LoopPlusExecutionRecord): boolean {
    return task.loopPlus.running.some((item) => item.attemptId === record.attemptId && item.subtaskId === record.subtaskId);
  }

  function authoritativeLaunchBlocked(task: LaunchTask): "stopped" | null {
    if (task.status === "stopped" || task.status === "completed" || task.loopPlus.parentStopped || task.loopPlus.completed) {
      return "stopped";
    }
    return null;
  }

  function launchStartCommitted(
    runtime: ParentRuntime,
    task: LaunchTask,
    record: LoopPlusExecutionRecord,
    launchedAt: number,
  ): boolean | "stale-generation" {
    if (authoritativeLaunchBlocked(task)) return false;
    const subtask = task.subTasks.find((item) => item.id === record.subtaskId);
    if (deps.commitOrdinaryRun && runtime.coldAttemptRecovery.has(record.attemptId)
      && (subtask?.launchReservation?.attemptId !== record.attemptId || subtask.launchReservation.state !== "waiting")) return false;
    const marked = launchReservationDurable(task, record) && subtask?.status === "running" && subtask.lastStartedAt === launchedAt;
    if (!marked) return false;
    if (task.loopPlus.seq !== runtime.scheduler.snapshot().seq) return "stale-generation";
    return true;
  }

  function sameExecutionIds(left: readonly { attemptId: string }[], right: readonly { attemptId: string }[]): boolean {
    return left.length === right.length && left.every((item, index) => item.attemptId === right[index]?.attemptId);
  }

  function sameReviewIds(left: readonly { eventId: string }[], right: readonly { eventId: string }[]): boolean {
    return left.length === right.length && left.every((item, index) => item.eventId === right[index]?.eventId);
  }

  function launchSnapshotAligned(runtime: ParentRuntime, task: LaunchTask): boolean {
    const disk = task.loopPlus;
    const memory = runtime.scheduler.snapshot();
    if (disk.seq !== memory.seq || disk.phase !== memory.phase || disk.parentStopped !== memory.parentStopped || disk.completed !== memory.completed) return false;
    if (disk.userMessageQueue.length !== memory.userMessageQueue.length
      || disk.userMessageQueue.some((item, index) => item !== memory.userMessageQueue[index])) return false;
    if ((disk.currentReview?.eventId ?? null) !== (memory.currentReview?.eventId ?? null)) return false;
    if (!sameReviewIds(disk.reviewQueue, memory.reviewQueue) || !sameReviewIds(disk.reportQueue ?? [], memory.reportQueue ?? [])) return false;
    if (!sameExecutionIds(disk.running, memory.running) || !sameExecutionIds(disk.pending, memory.pending)) return false;
    if (disk.seenAttempts.length !== memory.seenAttempts.length) return false;
    return disk.seenAttempts.every((item, index) => {
      const current = memory.seenAttempts[index];
      return current?.attemptId === item.attemptId
        && current.disposition === item.disposition
        && current.outcome === item.outcome
        && current.acceptance === item.acceptance
        && current.acceptanceReason === item.acceptanceReason;
    });
  }

  function launchGate(runtime: ParentRuntime, record: LoopPlusExecutionRecord, epoch: number, mainGeneration: number): LoopPlusLaunchGateResult {
    return evaluateLoopPlusLaunchGate({
      stopRequested: runtime.stopRequested,
      autoPaused: runtime.autoPaused,
      released: runtime.released,
      currentEpoch: runtime.launchEpoch.get(record.attemptId),
      epoch,
      mainGeneration,
      currentMainGeneration: runtime.mainGeneration,
      hasAttempt: runtime.attempts.has(record.attemptId),
      snapshot: () => runtime.scheduler.snapshot(),
      attemptId: record.attemptId,
    });
  }

  async function commitQueuedLaunch(
    runtime: ParentRuntime,
    record: LoopPlusExecutionRecord,
    epoch: number,
    launchedAt: number,
    communicationFile: string | undefined,
  ): Promise<boolean> {
    const mainGeneration = runtime.mainGeneration;
    const meta = runtime.meta.get(record.subtaskId);
    const saved = meta ? {
      communicationFile: meta.communicationFile,
      executionStatus: meta.executionStatus,
      executionFailure: meta.executionFailure,
      lastStartedAt: meta.lastStartedAt,
    } : undefined;
    const applyMeta = (): void => {
      if (!meta) return;
      meta.communicationFile = communicationFile;
      meta.executionStatus = "running";
      if (meta.executionFailure === UNCONFIRMED_ATTEMPT_RESULT) meta.executionFailure = undefined;
      if (Number.isFinite(launchedAt)) meta.lastStartedAt = launchedAt;
    };
    const restoreMeta = (): void => {
      if (!meta || !saved) return;
      meta.communicationFile = saved.communicationFile;
      meta.executionStatus = saved.executionStatus;
      meta.executionFailure = saved.executionFailure;
      meta.lastStartedAt = saved.lastStartedAt;
    };
    let started = false;
    const cancel = (reason: LaunchPersistReason, attempt?: number): false => {
      restoreMeta();
      logLaunchPersist(runtime, record.attemptId, "launch-commit", "cancelled", reason, attempt);
      return false;
    };
    const refuseAuthoritative = (task: LaunchTask, attempt: number): false | null => {
      const blocked = authoritativeLaunchBlocked(task);
      if (!blocked) return null;
      // The disk parent is already stopped. Leave its messages and review order
      // untouched; rewriting from memory would publish a newer acceptance.
      return cancel("stopped", attempt);
    };
    const parkAfterContention = (attempt: number, reason: LaunchPersistReason): false => {
      restoreMeta();
      const before = runtime.scheduler.snapshot();
      const stillReserved = before.running.some((item) => item.attemptId === record.attemptId)
        && !runtime.attempts.has(record.attemptId);
      const released = stillReserved && !runtime.released && !runtime.stopRequested
        && !before.parentStopped
        && !before.completed
        ? releaseUnstartedReservations(runtime, [record])
        : 0;
      let parked = runtime.scheduler.snapshot().pending.some((item) => item.attemptId === record.attemptId);
      if (released > 0) {
        try {
          persist(runtime);
          const durable = readLaunchTask(runtime);
          parked = parked && Boolean(durable.task?.loopPlus.pending.some((item) => (
            item.attemptId === record.attemptId && item.subtaskId === record.subtaskId
          )));
          if (!parked) runtime.scheduler = runtime.createScheduler({ snapshot: before });
        } catch (error) {
          parked = false;
          runtime.scheduler = runtime.createScheduler({ snapshot: before });
          logPersistenceFailure(runtime.taskId, "release-reservation", error, runtime, record.attemptId);
        }
      }
      logLaunchPersist(runtime, record.attemptId, "launch-commit", "contended", reason, attempt);
      const running = runtime.scheduler.snapshot().running.some((item) => item.attemptId === record.attemptId);
      const slot = parked ? "pending" : running ? "running" : "missing";
      const recovery = parked ? "promote-pending" : running ? "resume-interrupted" : "none";
      if (running && !parked) runtime.unstartedLaunchRecovery.add(record.attemptId);
      deps.log?.("loop-plus-launch-reservation", {
        taskId: runtime.taskId,
        attemptId: record.attemptId,
        slot,
        recovery,
      });
      return false;
    };
    try {
      for (let attempt = 1; attempt <= LAUNCH_PERSIST_ATTEMPTS; attempt += 1) {
        const gate = launchGate(runtime, record, epoch, mainGeneration);
        if (gate === "stop") {
          restoreMeta();
          logLaunchPersist(runtime, record.attemptId, "launch-commit", "cancelled", "stopped", attempt);
          return false;
        }
        if (gate === "pause") {
          restoreMeta();
          if (releaseUnstartedReservations(runtime, [record]) > 0) {
            try {
              persist(runtime);
            } catch (error) {
              logPersistenceFailure(runtime.taskId, "release-reservation", error, runtime, record.attemptId);
            }
          }
          logLaunchPersist(runtime, record.attemptId, "launch-commit", "cancelled", "paused", attempt);
          return false;
        }
        if (gate === "stale") return cancel("stale-generation", attempt);
        const read = readLaunchTask(runtime);
        if (read.failed) {
          logLaunchPersist(runtime, record.attemptId, "launch-read", "unconfirmed", "read-unavailable", attempt);
          return false;
        }
        if (read.task) {
          const refused = refuseAuthoritative(read.task, attempt);
          if (refused !== null) return refused;
        }
        const readCommitted = read.task ? launchStartCommitted(runtime, read.task, record, launchedAt) : false;
        if (readCommitted === "stale-generation") return cancel("stale-generation", attempt);
        if (readCommitted) {
          applyMeta();
          started = true;
          logLaunchPersist(runtime, record.attemptId, "launch-commit", "committed", undefined, attempt);
          return true;
        }
        if (read.task && !launchReservationDurable(read.task, record)) return cancel("reservation-absent", attempt);
        if (read.task && !launchSnapshotAligned(runtime, read.task)) {
          logLaunchPersist(runtime, record.attemptId, "launch-commit", "unconfirmed", "snapshot-diverged", attempt);
          return false;
        }
        if (!read.task) {
          const reason: LaunchPersistReason = read.busy ? "identity-lock-present" : "read-unavailable";
          if (read.busy && attempt < LAUNCH_PERSIST_ATTEMPTS) {
            logLaunchPersist(runtime, record.attemptId, "launch-read", "retry", reason, attempt);
            await delay(LAUNCH_PERSIST_RETRY_DELAYS_MS[attempt - 1]);
            continue;
          }
          if (read.busy) {
            return parkAfterContention(attempt, reason);
          }
          logLaunchPersist(runtime, record.attemptId, "launch-read", "unconfirmed", reason, attempt);
          return false;
        }
        const updatedAt = read.task.updatedAt;
        applyMeta();
        try {
          const parent = read.task;
          const commit = runtime.ordinary && parent.status === "running" ? deps.commitOrdinaryRun : undefined;
          persist(runtime, { status: runtime.scheduler.snapshot().parentStopped ? "stopped" : "running" }, commit ? {
            readTask: () => parent,
            updateTask: (_id, patch) => commit(parent, patch),
          } : deps);
          started = true;
          logLaunchPersist(runtime, record.attemptId, "launch-commit", "committed", undefined, attempt);
          return true;
        } catch (error) {
          restoreMeta();
          const provenUnpublished = error instanceof OrdinaryUpdateIdentityLockBusy || error instanceof LoopPlusUpdateUnconfirmedError;
          const after = readLaunchTask(runtime);
          if ((error instanceof OrdinaryUpdateIdentityLockBusy || error instanceof OrdinaryUpdateVersionChanged) && (after.busy || after.task)) {
            const reason: LaunchPersistReason = after.busy || error instanceof OrdinaryUpdateIdentityLockBusy ? "identity-lock-present" : "update-unconfirmed";
            if (attempt >= LAUNCH_PERSIST_ATTEMPTS) return parkAfterContention(attempt, reason);
            logLaunchPersist(runtime, record.attemptId, "launch-commit", "retry", reason, attempt);
            await delay(LAUNCH_PERSIST_RETRY_DELAYS_MS[attempt - 1]);
            continue;
          }
          if (after.task) {
            const refused = refuseAuthoritative(after.task, attempt);
            if (refused !== null) return refused;
          }
          const afterCommitted = after.task ? launchStartCommitted(runtime, after.task, record, launchedAt) : false;
          if (afterCommitted === "stale-generation") return cancel("stale-generation", attempt);
          if (afterCommitted) {
            applyMeta();
            started = true;
            logLaunchPersist(runtime, record.attemptId, "launch-commit", "committed", undefined, attempt);
            return true;
          }
          const aligned = Boolean(after.task && launchSnapshotAligned(runtime, after.task) && launchReservationDurable(after.task, record));
          const unchanged = Boolean(after.task && after.task.updatedAt === updatedAt);
          if (!provenUnpublished || after.failed || !aligned || (!unchanged && !after.busy)) {
            const reason: LaunchPersistReason = !provenUnpublished ? "write-unconfirmed"
              : after.task && !launchReservationDurable(after.task, record) ? "reservation-absent"
              : after.task && !launchSnapshotAligned(runtime, after.task) ? "snapshot-diverged"
              : "read-unavailable";
            logLaunchPersist(runtime, record.attemptId, "launch-commit", reason === "reservation-absent" ? "cancelled" : "unconfirmed", reason, attempt);
            return false;
          }
          const reason: LaunchPersistReason = error instanceof OrdinaryUpdateIdentityLockBusy || after.busy ? "identity-lock-present" : "update-unconfirmed";
          if (attempt < LAUNCH_PERSIST_ATTEMPTS) {
            logLaunchPersist(runtime, record.attemptId, "launch-commit", "retry", reason, attempt);
            await delay(LAUNCH_PERSIST_RETRY_DELAYS_MS[attempt - 1]);
            continue;
          }
          return parkAfterContention(attempt, reason);
        }
      }
      return false;
    } finally {
      if (!started) restoreMeta();
    }
  }

  async function startQueuedAttempt(
    runtime: ParentRuntime,
    record: LoopPlusExecutionRecord,
    epoch: number,
    releaseStartupGate: () => void,
  ): Promise<void> {
    let waitingForAssistantReply = false;
    try {
      const waitMs = launchDelayMs(runtime.lastLaunchAt, now());
      if (waitMs > 0) {
        await delay(waitMs);
      }
      if (runtime.launchEpoch.get(record.attemptId) !== epoch) {
        return;
      }
      if (runtime.released || runtime.scheduler.snapshot().completed) {
        return;
      }
      if (runtime.stopRequested || runtime.scheduler.snapshot().parentStopped) {
        return;
      }
      if (runtime.autoPaused) {
        if (releaseUnstartedReservations(runtime, [record]) > 0) {
          try {
            persist(runtime);
          } catch (error) {
            logPersistenceFailure(runtime.taskId, "release-reservation", error, runtime, record.attemptId);
          }
        }
        return;
      }
      const stillRunning = runtime.scheduler.snapshot().running.some((item) => item.attemptId === record.attemptId);
      if (!stillRunning || runtime.attempts.has(record.attemptId)) {
        return;
      }
      const launchedAt = now();
      runtime.lastLaunchAt = launchedAt;
      const task = deps.readTask(runtime.taskId);
      const meta = runtime.meta.get(record.subtaskId);
      const decision = meta?.decision ?? {
        id: record.subtaskId,
        title: record.title ?? record.subtaskId,
        prompt: record.title ?? record.subtaskId,
        writeFiles: record.writeFiles,
      };
      const subtask = projectSubtask(runtime, record.subtaskId, task?.subTasks ?? []);
      const resumingAttempt = runtime.coldAttemptRecovery.has(record.attemptId);
      const communicationFile = resumingAttempt && meta?.communicationFile ? meta.communicationFile
        : task && deps.prepareCommunication
          ? deps.prepareCommunication(task, subtask, runtime.attemptSeq) ?? undefined
          : meta?.communicationFile;
      if (
        runtime.launchEpoch.get(record.attemptId) !== epoch
        || runtime.autoPaused
        || runtime.stopRequested
        || runtime.scheduler.snapshot().parentStopped
        || runtime.released
        || runtime.scheduler.snapshot().completed
      ) {
        if (runtime.autoPaused) {
          if (releaseUnstartedReservations(runtime, [record]) > 0) {
            try {
              persist(runtime);
            } catch (error) {
              logPersistenceFailure(runtime.taskId, "release-reservation", error, runtime, record.attemptId);
            }
          }
        }
        return;
      }
      if (typeof launchedAt !== "number" || !Number.isFinite(launchedAt)) {
        return;
      }
      const committed = await commitQueuedLaunch(runtime, record, epoch, launchedAt, communicationFile);
      if (!committed || launchGate(runtime, record, epoch, runtime.mainGeneration) !== "ready") {
        return;
      }
      const visible = readLaunchTask(runtime);
      // Start only when this same generation still has the committed running
      // reservation. An empty reread, a pending park, or a moved seq is not
      // confirmation, and this return does not rewrite disk.
      if (!visible.task || launchStartCommitted(runtime, visible.task, record, launchedAt) !== true) {
        if (visible.busy) runtime.unstartedLaunchRecovery.add(record.attemptId);
        return;
      }
      const notifyStarted = () => notifySubtaskChat(runtime, {
        phase: "started",
        subtaskId: record.subtaskId,
        title: decision.title,
        round: LOOP_PLUS_ATTEMPT_ROUND,
        communicationFile,
      });
      const subtaskExecution = resolveLoopPlusAttemptExecution(runtime, decision);
      if (subtaskExecution.unavailableReason) {
        applyFinish(runtime, {
          subtaskId: record.subtaskId,
          attemptId: record.attemptId,
          outcome: "failed",
          detail: subtaskExecution.unavailableReason,
        });
        return;
      }
      const executionRole = subtaskExecution.role ?? "backend";
      const confirmed = visible.task;
      const reservation = confirmed.subTasks.find(item => item.id === record.subtaskId)?.launchReservation;
      const guardedCommit = runtime.ordinary && reservation?.attemptId === record.attemptId ? deps.commitOrdinaryRun : undefined;
      if (!guardedCommit) notifyStarted();
      const history = confirmed.loopPlus.seenAttempts.filter(item => item.subtaskId === record.subtaskId);
      const currentIndex = history.findIndex(item => item.attemptId === record.attemptId);
      const isReprompt = Boolean(history[currentIndex]?.replacesAttemptId);
      const source = findRepairReviewSource(history, currentIndex, decision.continueFromSubtaskId === record.subtaskId);
      let repairPrompt: string | undefined;
      if (source && !source.repairParts) {
        const eventId = buildLoopPlusFinishEventId(source.subtaskId, source.attemptId);
        const body = source.reviewReport ?? buildLoopPlusLegacyRepairReport({
          title: decision.title, eventId, reason: source.acceptanceReason, checks: source.checks,
          planResults: source.acceptancePlanResults, repairGuidance: source.repairGuidance,
          snapshot: confirmed.loopPlusAcceptancePlan,
        });
        const path = materializeReviewReport(runtime.taskId, eventId, body);
        repairPrompt = [path ? `继续本子任务，按个人审查报告修复并复验：${path}` : "继续本子任务，按以下个人审查报告修复并复验。",
          ...(executionRole === "general" ? ["保持只读，仅补充调查和证据。"] : []),
          ...(!path ? ["", body] : [])].join("\n");
      }
      const taskModelPrompt = buildLoopPlusSubtaskModelPrompt({
        subtask: decision,
        communicationFile: communicationFile ?? "",
        executionRole,
        loopSubtaskMode: subtaskExecution.mode,
        requireAcceptedDependencies: runtime.scheduler.requireAcceptedDependencies,
      });
      const fullModelPrompt = repairPrompt ? `${taskModelPrompt}\n\n${repairPrompt}` : taskModelPrompt;
      const repairHandoff = repairPrompt && `${repairPrompt}\n\n${loopPlusAttemptReportInstructions(communicationFile)}`;
      const reportOnly = isReprompt ? undefined : repairHandoff;
      const request: LoopPlusAttemptRequest = {
        ...(guardedCommit ? { claimExecution: async (signal: AbortSignal) => {
          const claimed = await claimOrdinaryLaunch(confirmed, record.subtaskId, record.attemptId, signal, deps.readTask, guardedCommit);
          if (claimed && !signal.aborted) notifyStarted();
          return claimed;
        } } : {}),
        taskId: runtime.taskId,
        subtaskId: record.subtaskId,
        ...(resumingAttempt ? { resumeAttempt: true } : {}),
        continueFromSubtaskId: decision.continueFromSubtaskId,
        dependsOn: [...(decision.dependsOn ?? [])],
        attemptId: record.attemptId,
        title: decision.title,
        prompt: reportOnly ?? (repairHandoff ? `${decision.prompt}\n\n${repairHandoff}` : decision.prompt),
        modelPrompt: reportOnly ?? fullModelPrompt,
        ...(reportOnly ? { freshSessionModelPrompt: fullModelPrompt } : {}),
        writeFiles: record.writeFiles,
        conflictGroup: record.conflictGroup ?? undefined,
        communicationFile,
        round: LOOP_PLUS_ATTEMPT_ROUND,
        targetCli: subtaskExecution.cli,
        execution: {
          role: executionRole,
          configId: subtaskExecution.configId,
          ...(subtaskExecution.model ? { model: subtaskExecution.model } : {}),
          ...(subtaskExecution.thinkingMode ? { thinkingMode: subtaskExecution.thinkingMode } : {}),
        },
      };
      let handle: LoopPlusAttemptHandle;
      try {
        handle = deps.startAttempt(request, confirmed);
        runtime.coldAttemptRecovery.delete(record.attemptId);
      } catch (error) {
        applyFinish(runtime, {
          subtaskId: record.subtaskId,
          attemptId: record.attemptId,
          outcome: "failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const inFlight: InFlightAttempt = {
        subtaskId: record.subtaskId,
        attemptId: record.attemptId,
        abort: (options) => {
          releaseStartupGate();
          handle.abort(options);
        },
        settled: false,
        isActive: handle.isActive,
        readLostOutcome: handle.readLostOutcome,
        readLostDiagnostics: handle.readLostDiagnostics,
      };
      runtime.attempts.set(record.attemptId, inFlight);
      waitingForAssistantReply = Boolean(handle.startupFinished);
      void (handle.startupFinished ?? Promise.resolve()).then(releaseStartupGate, releaseStartupGate);
      void handle.promise.then((result) => {
        releaseStartupGate();
        if (inFlight.settled) {
          loopSubtaskAutoCompactions.notify(runtime.taskId, record.subtaskId, false, undefined, record.attemptId);
          deps.log?.("loop-plus-subtask-close-decision", {
            taskId: runtime.taskId, subtaskId: record.subtaskId, attemptId: record.attemptId,
            outcome: result.outcome, reason: "attempt-already-settled",
          });
          return;
        }
        inFlight.settled = true;
        if (result.reservationUnconfirmed) {
          if (runtime.stopRequested || runtime.scheduler.snapshot().parentStopped || runtime.released) return;
          if (resumingAttempt) {
            // No CLI was admitted. Keep the original attempt recoverable through
            // the existing patrol instead of manufacturing a terminal event.
            runtime.attempts.delete(record.attemptId);
            runtime.coldAttemptRecovery.add(record.attemptId);
            runtime.unstartedLaunchRecovery.add(record.attemptId);
            if (meta) { meta.executionStatus = "blocked"; meta.executionFailure = undefined; }
            return;
          }
          safeApplyFinish(runtime, {
            subtaskId: record.subtaskId,
            attemptId: record.attemptId,
            outcome: "unconfirmed",
            detail: UNCONFIRMED_ATTEMPT_RESULT,
          });
          return;
        }
        safeApplyFinish(runtime, {
          subtaskId: record.subtaskId,
          attemptId: record.attemptId,
          outcome: result.outcome,
          detail: result.detail,
          onCompleted: handle.onCompleted,
        });
      }, (error: unknown) => {
        releaseStartupGate();
        if (inFlight.settled) {
          return;
        }
        inFlight.settled = true;
        safeApplyFinish(runtime, {
          subtaskId: record.subtaskId,
          attemptId: record.attemptId,
          outcome: "failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
      // Drop the launching marker in finally as soon as the handle exists so
      // the watchdog can reconcile it even while the next tab is waiting.
    } finally {
      if (!waitingForAssistantReply) releaseStartupGate();
      if (runtime.launchEpoch.get(record.attemptId) === epoch) {
        runtime.launching.delete(record.attemptId);
      }
    }
  }


  function resolveLoopPlusAttemptExecution(
    runtime: ParentRuntime,
    decision: { taskType?: LoopPlusTaskType; writeFiles?: string[]; codingDelivery?: boolean },
  ) {
    const task = deps.readTask(runtime.taskId);
    if (hasRetiredDepartmentIdentity(task)) return { role: "backend" as const, cli: runtime.cli, configId: null, crossCli: false, unavailableReason: "该历史任务的模式已退役。" };
    return resolveLoopPlusRoleExecution({
      mainCli: runtime.cli,
      taskType: decision.taskType,
      writeFiles: decision.writeFiles,
      codingDelivery: decision.codingDelivery,
      loopSubtaskMode: task?.loopSubtaskMode,
      loopSubtaskModeInvalid: task?.loopSubtaskModeInvalid,
      mainRoute: task?.modelRouting?.main,
      backendRoute: task?.modelRouting?.subtask,
      frontendRoute: task?.modelRouting?.subtaskFrontend,
      fullstackRoute: task?.modelRouting?.subtaskFullstack,
      originProfile: task?.originProfile,
      prompt: applyLoopModelRoutingToPrompt(runtime.prompt, task?.modelRouting, task?.originProfile),
    });
  }

  function describeLoopPlusRouting(task: LoopTaskRecord | null): { mode?: LoopSubtaskMode; summary: string } {
    const mode = resolveStoredLoopSubtaskMode({
      loopSubtaskMode: task?.loopSubtaskMode,
      loopSubtaskModeInvalid: task?.loopSubtaskModeInvalid,
      frontendRoute: task?.modelRouting?.subtaskFrontend,
    });
    if (!mode) {
      return { summary: "stored loopSubtaskMode is invalid; do not dispatch coding" };
    }
    const analysis = formatSubtaskRouteSummary(task?.modelRouting?.main, "main unrecorded");
    if (mode === "fullstack") {
      const legacyAtomic = !task?.loopSubtaskMode && !task?.modelRouting?.subtaskFullstack;
      const coding = formatSubtaskRouteSummary(
        legacyAtomic ? task?.modelRouting?.subtask : task?.modelRouting?.subtaskFullstack,
        legacyAtomic ? "legacy subtask unrecorded" : "fullstack unrecorded",
      );
      return {
        mode,
        summary: `mode=fullstack coding=${coding} analysis=${analysis}${legacyAtomic ? " legacyAtomic=yes" : ""}`,
      };
    }
    return {
      mode,
      summary: `mode=split backend=${formatSubtaskRouteSummary(task?.modelRouting?.subtask, "backend unrecorded")} frontend=${formatSubtaskRouteSummary(task?.modelRouting?.subtaskFrontend, "frontend unrecorded")} analysis=${analysis}`,
    };
  }

  function safeApplyFinish(runtime: ParentRuntime, input: AttemptFinish): void {
    try {
      applyFinish(runtime, input);
    } catch (error) {
      handleFinishError(runtime, input, error);
    }
  }

  function handleFinishError(runtime: ParentRuntime, input: AttemptFinish, error: unknown): void {
    const detail = errorText(error);
    deps.log?.("loop-plus-finish-failed", { taskId: runtime.taskId, attemptId: input.attemptId, error: detail });
    if (!runtime.released && !runtime.scheduler.snapshot().completed) {
      retainFinishFailure(runtime, "loop-plus-finish-failed", `Loop+ finish handling failed: ${detail}`);
    } else {
      settle(runtime);
    }
  }

  function applyFinish(runtime: ParentRuntime, input: AttemptFinish): void {
    if (runtime.finishes.has(input.attemptId)) return;
    if (input.outcome === "failed") {
      input = { ...input, detail: normalizeLoopSubtaskFailure(input.detail) ?? "CLI 调用失败，未捕获具体错误。" };
    }
    const delivery: FinishDelivery = { input, parent: runtime.verifiedParentContext, retries: 0, reported: false,
      stage: "parent-read", startedAt: now() };
    runtime.finishes.set(input.attemptId, delivery);
    deliverFinish(runtime, delivery);
  }

  function deliverFinish(runtime: ParentRuntime, delivery: FinishDelivery): void {
    const { input } = delivery;
    if (runtime.finishes.get(input.attemptId) !== delivery) return;
    delivery.wake = undefined;
    const currentAttempt = runtime.scheduler.snapshot().running.find((item) => item.subtaskId === input.subtaskId);
    let finishResult: true | string = "finish-threw";
    let completed = false;
    let deferred = false;
    try {
      finishResult = applyFinishResult(runtime, delivery);
      const applied = finishResult === true;
      if (applied) runtime.startupReleases.get(input.attemptId)?.();
      completed = applied && input.outcome === "completed";
      if (delivery.retries) logFinishContention(runtime, delivery, applied ? "committed" : "withheld");
    } catch (error) {
      if (!runtime.ordinary || !deps.commitOrdinaryRun
        || (!(error instanceof OrdinaryUpdateIdentityLockBusy) && !(error instanceof OrdinaryUpdateVersionChanged))) throw error;
      deferred = true;
      const retry = () => {
        try { deliverFinish(runtime, delivery); }
        catch (failure) { handleFinishError(runtime, input, failure); }
      };
      const wait = decisionCommitRetryDelaysMs[delivery.retries++];
      if (wait !== undefined) {
        logFinishContention(runtime, delivery, "retry", error);
        void delay(wait).then(retry, () => { delivery.wake = retry; });
      } else {
        if (delivery.retries === decisionCommitRetryDelaysMs.length + 1) logFinishContention(runtime, delivery, "waiting-for-watchdog", error);
        delivery.wake = retry;
      }
    } finally {
      if (!deferred) runtime.finishes.delete(input.attemptId);
      const superseded = currentAttempt && currentAttempt.attemptId !== input.attemptId;
      const logDecision = (reason: string) => deps.log?.("loop-plus-subtask-close-decision", {
        taskId: runtime.taskId, subtaskId: input.subtaskId, attemptId: input.attemptId, outcome: input.outcome,
        stage: delivery.stage, currentAttemptId: currentAttempt?.attemptId, reason,
      });
      if (deferred) logDecision(delivery.wake ? "waiting-for-watchdog" : "retry-finish");
      else if (superseded) {
        loopSubtaskAutoCompactions.notify(runtime.taskId, input.subtaskId, false, undefined, input.attemptId);
        logDecision("attempt-replaced");
      } else {
        const cleanup = completed ? input.onCompleted : undefined;
        const flight = loopSubtaskAutoCompactions.notify(runtime.taskId, input.subtaskId, completed, cleanup, input.attemptId);
        if (finishResult !== true) logDecision(finishResult);
        else if (!completed) logDecision("execution-not-completed");
        else if (!cleanup) logDecision("no-close-callback");
        else logDecision(flight ? "via-compaction-notification" : "close-directly");
        if (!flight && cleanup) {
          void cleanup().catch((error: unknown) => {
            deps.log?.("loop-plus-subtask-tab-auto-close-error", {
              taskId: runtime.taskId, subtaskId: input.subtaskId, attemptId: input.attemptId, error: errorText(error),
            });
          });
        }
      }
    }
  }

  function logFinishContention(runtime: ParentRuntime, delivery: FinishDelivery, result: string,
    cause?: OrdinaryUpdateIdentityLockBusy | OrdinaryUpdateVersionChanged): void {
    const { subtaskId, attemptId } = delivery.input;
    deps.log?.("loop-plus-finish-contention", {
      batchKey: loopPlusFrozenBatchKey([buildLoopPlusFinishEventId(subtaskId, attemptId)]),
      stage: delivery.stage, result, retry: delivery.retries, schedulerSeq: runtime.scheduler.snapshot().seq,
      elapsedMs: Math.max(0, now() - delivery.startedAt),
      ...(cause ? { reason: cause instanceof OrdinaryUpdateIdentityLockBusy ? "identity-lock-present" : "record-version-changed" } : {}),
    });
  }

  function readFinishParent(taskId: string): LoopTaskRecord | null {
    let busy = false;
    const parent = deps.readTask(taskId, { onUnavailable: reason => { busy = reason === "identity-lock-present"; } });
    if (!parent && busy) throw new OrdinaryUpdateIdentityLockBusy("parent-read");
    return parent;
  }

  function applyFinishResult(runtime: ParentRuntime, delivery: FinishDelivery): true | string {
    const { input } = delivery;
    if (runtime.released || runtime.scheduler.snapshot().completed) {
      deps.log?.("loop-plus-finish-ignored", {
        taskId: runtime.taskId,
        subtaskId: input.subtaskId,
        attemptId: input.attemptId,
        reason: "completed",
      });
      return runtime.released ? "runtime-released" : "parent-completed";
    }
    const snapshot = runtime.scheduler.snapshot();
    const openAttempt = snapshot.running.find((item) => item.subtaskId === input.subtaskId && item.attemptId === input.attemptId);
    const guardedCommit = runtime.ordinary && openAttempt ? deps.commitOrdinaryRun : undefined;
    const retainedStatus = runtime.stopRequested || snapshot.parentStopped ? "stopped" : runtime.autoPaused ? runtime.pauseStatus : undefined;
    let task: LoopTaskRecord | null = null;
    let readError: { error: unknown } | undefined;
    if (guardedCommit) {
      delivery.stage = "parent-read";
      try {
        task = readFinishParent(runtime.taskId);
      } catch (error) {
        if (error instanceof OrdinaryUpdateIdentityLockBusy) throw error;
        readError = { error };
      }
      if (task && (task.id !== runtime.taskId || hasRetiredLoopPlusIdentity(task) || task.status !== (retainedStatus ?? "running")
        || (task.userStopSource && retainedStatus !== "stopped") || task.runtimeInterrupted || !task.loopPlus || invalidSnapshotReason(task)
        || (delivery.retries && delivery.parent && !sameLoopPlusMainParent(delivery.parent, task))
        || !launchSnapshotAligned(runtime, { ...task, loopPlus: runtime.createScheduler({ snapshot: task.loopPlus }).snapshot() }))) {
        const sameParent = delivery.parent && sameLoopPlusMainParent(delivery.parent, task);
        if (deps.durableWake && guardedCommit && sameParent && !task.userStopSource && task.status !== "completed"
          && input.outcome === "completed" && !invalidSnapshotReason(task)) {
          const parent = task;
          const retained = task.status === "running" ? undefined : task.status;
          const saved = checkpointAttemptCompletion(runtime, parent, input, (_id, patch) => {
            const receipt = guardedCommit(parent, patch, retained);
            if (!receipt) throw new OrdinaryUpdateVersionChanged("finish receipt parent changed");
            return receipt;
          }, true);
          if (saved.loopPlusAttemptCompletionReceipts?.some(receipt => receipt.attemptId === input.attemptId && receipt.subtaskId === input.subtaskId)) {
            deps.log?.("loop-plus-finish-checkpointed", { taskId: runtime.taskId, attemptId: input.attemptId });
            return true;
          }
        }
        const detail = !sameParent ? "parent-identity-changed" : task.userStopSource ? "user-stop"
          : task.runtimeInterrupted ? "runtime-interrupted" : task.status !== (retainedStatus ?? "running") ? "parent-status-changed" : "snapshot-diverged";
        deps.log?.("loop-plus-finish-ignored", { taskId: runtime.taskId, attemptId: input.attemptId, reason: "parent-superseded", detail });
        return detail;
      }
      if (task) delivery.parent = task;
    }
    const staged = guardedCommit ? { ...runtime, scheduler: runtime.createScheduler({ snapshot }), meta: new Map(runtime.meta),
      launching: runtime.autoPaused ? new Set(runtime.launching) : runtime.launching,
      launchEpoch: runtime.autoPaused ? new Map(runtime.launchEpoch) : runtime.launchEpoch } : runtime;
    const originalMeta = runtime.meta.get(input.subtaskId);
    if (guardedCommit && originalMeta) staged.meta.set(input.subtaskId, { ...originalMeta });
    const adopt = () => {
      runtime.scheduler = staged.scheduler;
      runtime.meta = staged.meta;
      runtime.launching = staged.launching;
      runtime.launchEpoch = staged.launchEpoch;
    };
    const store: DecisionTaskStore = guardedCommit ? {
      readTask: () => task,
      updateTask: (_id, patch) => {
        if (!task) return null;
        try {
          const updated = guardedCommit(task, patch, retainedStatus);
          if (!updated) throw new LoopPlusUpdateUnconfirmedError(task.id);
          return updated;
        } catch (error) {
          if (error instanceof LoopPlusUpdateUnconfirmedError) {
            const current = readFinishParent(task.id);
            if (current && current.updatedAt !== task.updatedAt) throw new OrdinaryUpdateVersionChanged("Loop+ parent version changed before finish commit");
          }
          throw error;
        }
      },
    } : deps;
    if (openAttempt && ((input.outcome === "stopped" && input.detail !== "lost-process")
      || ((runtime.stopRequested || snapshot.parentStopped) && input.outcome !== "completed"))) {
      // Keep the reservation until the subtask continuation reports a result.
      const meta = staged.meta.get(input.subtaskId);
      if (meta) {
        meta.executionStatus = "blocked";
      }
      delivery.stage = "event-write";
      persist(staged, {}, store);
      adopt();
      deps.log?.("loop-plus-subtask-interrupted", {
        taskId: runtime.taskId,
        subtaskId: input.subtaskId,
        attemptId: input.attemptId,
      });
      return "interrupted-awaiting-continuation";
    }
    staged.scheduler.updateMaxConcurrency(maxConcurrency(runtime.taskId));
    const result = staged.scheduler.finish({
      subtaskId: input.subtaskId,
      attemptId: input.attemptId,
      outcome: input.outcome,
      detail: input.detail,
      orphaned: input.outcome === "unconfirmed",
    });
    if (!result.applied) {
      deps.log?.("loop-plus-finish-ignored", {
        taskId: runtime.taskId,
        subtaskId: input.subtaskId,
        attemptId: input.attemptId,
        reason: result.reason,
      });
      return result.reason ?? "finish-rejected";
    }
    const meta = setFinishMetadata(staged, input);
    try {
      if (readError) throw readError.error;
      if (!guardedCommit) task = deps.readTask(runtime.taskId);
    } catch (error) {
      adopt();
      const detail = errorText(error);
      logPersistenceFailure(runtime.taskId, "finish-read", error, runtime, input.attemptId);
      releaseUnstartedReservations(runtime, result.started);
      const retained = retainFinishFailure(runtime, "loop-plus-persist-failed", `Loop+ state persistence failed: ${detail}`, store);
      if (retained || input.outcome !== "completed") notifySubtaskChat(runtime, finishedChatNotice(input, meta));
      return "finish-read-failed";
    }
    if (task && openAttempt && input.outcome === "completed") {
      delivery.stage = "receipt-write";
      task = checkpointAttemptCompletion(runtime, task, input, store.updateTask, Boolean(guardedCommit));
    }
    if (task && deps.recordAttempt && !delivery.reported) {
      try {
        deps.recordAttempt({
          task,
          subtaskId: input.subtaskId,
          attemptId: input.attemptId,
          outcome: input.outcome,
          detail: input.detail,
          communicationFile: meta?.communicationFile,
        });
        delivery.reported = true;
      } catch (error) {
        adopt();
        const detail = errorText(error);
        deps.log?.("loop-plus-report-failed", {
          taskId: runtime.taskId,
          subtaskId: input.subtaskId,
          attemptId: input.attemptId,
          error: detail,
        });
        releaseUnstartedReservations(runtime, result.started);
        const retained = retainFinishFailure(runtime, "loop-plus-report-failed", `Loop+ attempt report failed: ${detail}`, store);
        if (retained || input.outcome !== "completed") notifySubtaskChat(runtime, finishedChatNotice(input, meta));
        return "report-write-failed";
      }
    }
    if (runtime.autoPaused) {
      releaseUnstartedReservations(staged, result.started);
    }
    delivery.stage = "event-write";
    const notice = task && input.outcome === "unconfirmed" && task.status === "running" && !task.userStopSource
      ? loopOrphanNotice(task, input.subtaskId, input.attemptId) : null;
    if (notice && !task?.loopOrphanNotices?.some(item => item.key === notice.key)) staged.scheduler.enqueueUserMessage(notice.text);
    try {
      const saved = persist(staged, task && notice ? orphanNoticePatch(task, [notice]) : {}, store);
      if (notice) drainOrphanNotices(saved);
    } catch (error) {
      if (guardedCommit && (error instanceof OrdinaryUpdateIdentityLockBusy || error instanceof OrdinaryUpdateVersionChanged)) throw error;
      adopt();
      const detail = errorText(error);
      logPersistenceFailure(runtime.taskId, "finish-commit", error, runtime, input.attemptId);
      releaseUnstartedReservations(runtime, result.started);
      const retained = retainFinishFailure(runtime, "loop-plus-persist-failed", `Loop+ state persistence failed: ${detail}`, store);
      if (retained || input.outcome !== "completed") notifySubtaskChat(runtime, finishedChatNotice(input, meta));
      return "finish-commit-failed";
    }
    adopt();
    notifySubtaskChat(runtime, finishedChatNotice(input, meta));
    if (
      runtime.autoPaused
      || runtime.released
      || runtime.stopRequested
      || runtime.scheduler.snapshot().parentStopped
      || runtime.scheduler.snapshot().completed
    ) {
      return true;
    }
    launchAll(runtime, result.started);
    // orphaned finish deliberately leaves promotion to the host. Keep normal
    // pending work moving only after the unknown result and notice are durable.
    if (input.outcome === "unconfirmed") promotePendingAndLaunch(runtime);
    relaunchUnstartedLaunchRecovery(runtime);
    // Every applied finish can unblock review selection, even when the kernel
    // wake was already latched by an earlier deferred successor.
    requestPump(runtime);
    return true;
  }

  function setFinishMetadata(runtime: ParentRuntime, input: LoopPlusAttemptCompletionReceipt & { outcome: LoopPlusExecutionOutcome }): SubtaskMeta | undefined {
    const meta = runtime.meta.get(input.subtaskId);
    if (meta) {
      if (input.outcome !== "unconfirmed" || !meta.summary) meta.summary = input.detail ?? meta.summary;
      meta.executionStatus = input.outcome === "completed" ? "completed" : "blocked";
      meta.executionFailure = input.outcome === "failed" || input.outcome === "unconfirmed" ? input.detail ?? undefined : undefined;
    }
    return meta;
  }

  function checkpointAttemptCompletion(runtime: ParentRuntime, task: LoopTaskRecord, receipt: LoopPlusAttemptCompletionReceipt,
    write: DecisionTaskStore["updateTask"], guarded: boolean): LoopTaskRecord {
    if (task.status === "completed" || invalidSnapshotReason(task)) return task;
    const durable = runtime.createScheduler({ snapshot: task.loopPlus }).snapshot();
    if (!durable.running.some((attempt) => attempt.subtaskId === receipt.subtaskId && attempt.attemptId === receipt.attemptId)) return task;
    const previous = task.loopPlusAttemptCompletionReceipts ?? [];
    if (previous.some((item) => item.attemptId === receipt.attemptId)) return task;
    try {
      return updateTask(task.id, { loopPlusAttemptCompletionReceipts: [...previous, {
        subtaskId: receipt.subtaskId, attemptId: receipt.attemptId, detail: receipt.detail,
      }] }, write);
    } catch (error) {
      if (guarded && (error instanceof OrdinaryUpdateIdentityLockBusy || error instanceof OrdinaryUpdateVersionChanged)) throw error;
      logPersistenceFailure(runtime.taskId, "finish-receipt-commit", error, runtime, receipt.attemptId);
      return task;
    }
  }

  function retainFinishFailure(runtime: ParentRuntime, message: string, finalSummary: string, store: DecisionTaskStore = deps): boolean {
    runtime.autoPaused = true;
    cancelCloneReview(runtime);
    runtime.pauseStatus = "error";
    runtime.decomposing = false;
    releaseLaunchingReservations(runtime);
    runtime.mainGeneration += 1;
    const main = runtime.currentMain;
    runtime.currentMain = null;
    runtime.currentMainRequest = null;
    runtime.currentMainStep = null;
    try {
      main?.abort();
    } catch (error) {
      deps.log?.("loop-plus-main-abort-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
    const snapshot = runtime.scheduler.snapshot();
    const status: LoopTaskStatus = snapshot.completed
      ? "completed"
      : snapshot.parentStopped || runtime.stopRequested
        ? "stopped"
        : "error";
    let retained = false;
    try {
      persist(runtime, {
        status,
        finalSummary,
        ...((status === "error" || status === "stopped") ? {
          loopPlusInterruption: {
            phase: snapshot.phase,
            reason: classifyLoopPlusInterruption({
              status,
              persistenceFailure: status === "error",
            }),
          },
        } : {}),
      }, store);
      retained = true;
    } catch (error) {
      logPersistenceFailure(runtime.taskId, "finish-pause-commit", error, runtime);
    }
    try {
      deps.appendMessage(runtime.target, message, runtime.taskId);
    } catch (error) {
      deps.log?.("loop-plus-failure-message-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
    settle(runtime);
    return retained;
  }

  function canCompleteDirectly(runtime: ParentRuntime, task: LoopTaskRecord | null): boolean {
    const snapshot = runtime.scheduler.snapshot();
    return !!task
      && snapshot.running.length === 0
      && snapshot.pending.length === 0
      && snapshot.reviewQueue.length === 0
      && (snapshot.reportQueue?.length ?? 0) === 0
      && snapshot.currentReview === null
      && listLoopPlusAcceptancePlanFeedbackItems(task.loopPlusAcceptancePlan).length === 0;
  }

  function currentReviewDependencyBlocks(runtime: ParentRuntime, step: MainStep, seq: number): LoopPlusDependencyBlock[] | undefined {
    return step.reviewSelection?.scheduler === runtime.scheduler
      && step.reviewSelection.seq === seq ? step.reviewDependencyBlocks : undefined;
  }

  function rememberVerifiedParent(runtime: ParentRuntime, task: LoopTaskRecord): void {
    runtime.verifiedParentContext = { ...task, id: task.id };
  }

  function resolveParentContext(
    runtime: ParentRuntime,
    stage: "parent-context" | "decision-validation" | "acceptance-submit",
    step: MainStep | null = null,
  ): { record: LoopTaskRecord | null; authoritative: boolean } {
    const task = deps.readTask(runtime.taskId);
    const identityMatched = !!task && task.id === runtime.taskId;
    if (identityMatched && task) {
      rememberVerifiedParent(runtime, task);
      return { record: task, authoritative: true };
    }
    const verified = runtime.verifiedParentContext?.id === runtime.taskId ? runtime.verifiedParentContext : null;
    const progress = normalizeLoopPlusProgressPercent(verified?.loopPlusProgressPercent);
    deps.log?.("loop-plus-parent-context", {
      taskId: runtime.taskId,
      stage,
      code: task ? "identity-mismatch" : "record-unreadable",
      taskPresent: task !== null,
      identityMatched: false,
      frozenContextPresent: verified !== null,
      frozenPrefixIntact: !!step && (step.eventIds.length === 0 || heldBatchIntact(runtime.scheduler.snapshot(), step)),
      acceptancePlanPresent: listLoopPlusAcceptancePlanFeedbackItems(verified?.loopPlusAcceptancePlan).length > 0,
      routePresent: Boolean(verified?.loopSubtaskMode || verified?.modelRouting),
      progressPresent: progress !== undefined,
      rootPresent: Boolean(verified?.rootPrompt?.trim()),
      authoritative: false,
      acceptanceSubmitted: false,
      fieldKnown: false,
    });
    return { record: verified, authoritative: false };
  }

  function withholdParentAcceptance(runtime: ParentRuntime): "continue" | "stop" {
    runtime.authorityWithholdCount += 1;
    if (runtime.authorityWithholdCount > LOOP_PLUS_PARENT_AUTHORITY_WITHHOLD_LIMIT) {
      pause(runtime, "needs-review", "loop-plus-protocol-paused",
        "宿主状态拒绝（state）。原因码：state.parent_context.unauthoritative。当前权威任务记录不可用，验收未提交。冻结批次保留。决策拒绝字段未知。");
      return "stop";
    }
    return "continue";
  }

  function loadedDecisionHelperScriptPath(): string | null {
    let install: string | null | undefined;
    try {
      install = deps.loadedExtensionInstallPath?.();
    } catch (error) {
      deps.log?.("loop-plus-decision-helper-path-unavailable", { error: errorText(error) });
      return null;
    }
    return resolveLoopPlusDecisionHelperScriptPath(install);
  }

  function protocolCorrectionHelperLine(scriptPath: string | null): string {
    if (!scriptPath) {
      return "Protocol correction has no loaded-extension helper path. Do not invent a script path.";
    }
    return `Protocol correction uses this same helper argv: ${JSON.stringify(loopPlusDecisionHelperArgv(scriptPath, "template"))}`;
  }

  function buildMainRequest(runtime: ParentRuntime, step: MainStep, preparingTask?: LoopTaskRecord, includeCloneEvidence = !preparingTask): LoopPlusMainRequest {
    if (step.restoreReviewBinding) {
      const prompt = "正在恢复 Loop+ 主会话以验收已交付的子任务。请只回复「已就绪」，宿主随后会发送冻结批次。";
      const snapshot = runtime.scheduler.snapshot();
      const reviewPermitEventIds = selectParallelReviewItems(previewCloneReviewItems(snapshot), snapshot.seenAttempts).map(item => item.eventId);
      return { taskId: runtime.taskId, kind: step.kind, prompt, modelPrompt: prompt, reviewEventId: null, target: runtime.target, reviewPermitEventIds };
    }
    runtime.scheduler.updateMaxConcurrency(maxConcurrency(runtime.taskId));
    const prepared = preparingTask?.id === runtime.taskId ? preparingTask : null;
    if (prepared) {
      rememberVerifiedParent(runtime, prepared);
    }
    const task = prepared ?? resolveParentContext(runtime, "parent-context", step).record;
    if (step.coldSplit) {
      if (!task) throw new LoopPlusUpdateUnconfirmedError(runtime.taskId, "cold-split-parent");
      const { event, repairRound } = step.coldSplit;
      const prompt = buildColdSplitPrompt(event, repairRound, task, runtime.scheduler.snapshot(), runtime.protocolFailureCount > 0);
      return { taskId: runtime.taskId, kind: step.kind, prompt, modelPrompt: prompt, reviewEventId: null, target: runtime.target };
    }
    const routing = describeLoopPlusRouting(task);
    const frozenReportIds = new Set(step.reportEventIds);
    const view = runtime.scheduler.wait().view;
    const snapshot = runtime.scheduler.snapshot();
    const interrupted = view.running.filter(record => isInterruptedReservation(runtime, record));
    if (runtime.currentMainStep !== step) {
      step.progressRequirementCount = task ? countLoopProgressRequirements(task.supplementalRequirements) : undefined;
      step.visibleReviewCount = view.visibleReviewCount;
      step.interruptedAttempts = runtime.ordinary ? new Map(interrupted.map(record => [record.subtaskId, record.attemptId])) : undefined;
    }
    const helperScriptPath = loadedDecisionHelperScriptPath();
    step.parallelReviewResults ??= snapshot.seenAttempts.flatMap(row => row.parallelReviewed && (row.acceptance === "passed" || row.acceptance === "failed")
      && !runtime.notifiedParallelAttempts?.has(row.attemptId)
      ? [{ subtaskId: row.subtaskId, attemptId: row.attemptId, acceptance: row.acceptance }] : []);
    const promptContext: LoopPlusMainPromptContext = {
      taskId: runtime.taskId,
      rootPrompt: task?.rootPrompt ?? runtime.prompt.displayPrompt,
      taskStoreFile: task?.taskStoreFile ?? "",
      mainCommunicationFile: task?.mainCommunicationFile ?? "",
      kind: step.kind,
      requireAcceptedDependencies: runtime.scheduler.requireAcceptedDependencies,
      acceptancePlan: task?.loopPlusAcceptancePlan ?? null,
      allowDirectCompletion: canCompleteDirectly(runtime, task),
      inlineRules: runtime.protocolFailureCount > 0,
      view: {
        ...view,
        dependencyBlocks: [
          ...(view.dependencyBlocks ?? []),
          ...(currentReviewDependencyBlocks(runtime, step, view.seq) ?? []),
        ],
      },
      currentEventId: step.eventId,
      supplementalRequirements: task?.supplementalRequirements ?? [],
      acceptanceEventIds: step.eventIds,
      acceptancePolicyVersion: step.acceptancePolicyVersion,
      reviewHistory: step.reviewHistory,
      reportEventIds: step.reportEventIds,
      reportOnly: step.reportOnly,
      requiredRepairIds: snapshot.seenAttempts.filter(item => item.repairRequired).map(item => item.subtaskId),
      reportQueue: (snapshot.reportQueue ?? [])
        .filter((item) => frozenReportIds.has(item.eventId)),
      parallelReviewResults: step.parallelReviewResults,
      allowParallelReview: step.allowParallelReview,
      ...(step.parallelReviewFailure ? { parallelReviewFailure: step.parallelReviewFailure } : {}),
      priorSubtaskFailures: getLoopPlusFailureLines(runtime, step, false),
      interruptedSubtaskIds: interrupted.map(record => record.subtaskId),
      pendingUserMessages: step.userMessageCount > 0
        ? snapshot.userMessageQueue.slice(0, step.userMessageCount)
        : [],
      maxConcurrency: maxConcurrency(runtime.taskId),
      subtaskMax: decisionSubtaskMax(runtime.taskId),
      nextStepPlan: task?.loopPlusNextStepPlan,
      progressPercent: normalizeLoopPlusProgressPercent(task?.loopPlusProgressPercent) ?? 0,
      ...(routing.mode ? { loopSubtaskMode: routing.mode } : {}),
      routingSummary: routing.summary,
      blockedReviewSummary: task?.loopPlusBlockReview?.state === "pending"
        ? task.loopPlusBlockReview.summary ?? ""
        : runtime.resumedBlockerSummary,
      recoveryOptions: task?.loopPlusBlockReview?.recoveryOptions,
      decisionHelperScriptPath: helperScriptPath,
    };
    if (runtime.currentMainStep !== step && !step.reportOnly && step.kind !== "review" && step.visibleReviewCount === 0) {
      step.offeredStatuses = buildLoopPlusDecisionHelperPromptContext(promptContext).statuses;
    }
    const correction = runtime.protocolFailureReason
      ? `\n\n${buildLoopPlusProtocolContinuationPrompt(runtime.protocolFailureReason, runtime.protocolRecovery ?? undefined)}\n${protocolCorrectionHelperLine(helperScriptPath)}` : "";
    const verifiedCloneReviewEvidence = includeCloneEvidence
      ? step.cloneReview?.readEvidence() ?? step.verifiedCloneReviewEvidence : undefined;
    const renderPrompt = (directory?: string, withEvidence = false) => buildLoopPlusMainModelPrompt({
      ...promptContext, decisionReceiptDirectory: directory,
      ...(withEvidence && verifiedCloneReviewEvidence ? { verifiedCloneReviewEvidence } : {}),
    }) + (deps.getRunningSubtaskTabs ? "\n" + runningSubtaskTabsPrompt(deps.getRunningSubtaskTabs(runtime.taskId)) : "") + correction;
    const prompt = renderPrompt();
    return {
      taskId: runtime.taskId,
      kind: step.kind,
      prompt,
      modelPrompt: verifiedCloneReviewEvidence ? renderPrompt(undefined, true) : prompt,
      ...(helperScriptPath ? { renderDecisionPrompt: renderPrompt } : {}),
      reviewEventId: step.eventId,
      reviewEventIds: step.eventIds.slice(),
      reportEventIds: step.reportEventIds.slice(),
      reportOnly: step.reportOnly,
      userMessageCount: step.userMessageCount,
      target: runtime.target,
    };
  }

  function interruptionForPersist(
    runtime: ParentRuntime,
    task: LoopTaskRecord | null,
    patch: Partial<LoopTaskRecord>,
    status: LoopTaskStatus,
    phase: LoopPlusInterruptionSource["phase"],
  ): { source: LoopPlusInterruptionSource | undefined; carried: boolean } {
    if (status !== "error" && status !== "stopped") return { source: undefined, carried: false };
    const explicit = readLoopPlusInterruptionSource(patch.loopPlusInterruption);
    if (explicit) return { source: explicit, carried: false };
    const existing = readLoopPlusInterruptionSource(task?.loopPlusInterruption);
    if (existing && task && (task.status === "error" || task.status === "stopped") && task.status === status) {
      return { source: existing, carried: true };
    }
    const backgroundSubtaskFailure = status === "error"
      && !(runtime.autoPaused && runtime.pauseStatus === "error")
      && !runtime.stopRequested
      && [...runtime.meta.values()].some((meta) => meta.executionStatus === "blocked" && Boolean(meta.executionFailure));
    return {
      source: {
        phase,
        reason: classifyLoopPlusInterruption({
          status,
          userStopSource: patch.userStopSource ?? task?.userStopSource,
          backgroundSubtaskFailure,
        }),
      },
      carried: false,
    };
  }

  function buildPersistencePatch(runtime: ParentRuntime, task: LoopTaskRecord | null, patch: Partial<LoopTaskRecord>,
    writeInterruptionLog = true): Partial<LoopTaskRecord> {
    const snapshot = runtime.scheduler.snapshot();
    const subTasks = mergeSubtasks(runtime, task?.subTasks ?? [], snapshot);
    const recoveringClaims: LoopPlusExecutionRecord[] = [];
    if (runtime.ordinary && task && deps.commitOrdinaryRun) {
      projectLaunchReservations(task, snapshot, subTasks);
      for (const record of snapshot.running) {
        if (!runtime.coldAttemptRecovery.has(record.attemptId) || hasSubtaskOwner(runtime, record)
          || (runtime.attempts.get(record.attemptId)?.settled === false) || runtime.launching.has(record.attemptId)
          || runtime.finishes.has(record.attemptId)) continue;
        const subtask = subTasks.find(item => item.id === record.subtaskId);
        if (subtask) {
          subtask.launchReservation = { attemptId: record.attemptId, state: "waiting" };
          const original = task.subTasks.find(item => item.id === record.subtaskId)?.launchReservation;
          if (original?.attemptId === record.attemptId && original.state === "claimed") recoveringClaims.push(record);
        }
      }
    }
    const runningIds = snapshot.running.map((item) => item.subtaskId);
    const status = patch.status ?? statusFor(runtime, snapshot, task);
    const receipts = task?.loopPlusAttemptCompletionReceipts;
    const openReceipts = receipts?.filter((receipt) => snapshot.running.some((attempt) =>
      attempt.subtaskId === receipt.subtaskId && attempt.attemptId === receipt.attemptId));
    const interruption = interruptionForPersist(runtime, task, patch, status, snapshot.phase);
    if (writeInterruptionLog && interruption.source) {
      deps.log?.("loop-plus-interruption-source", {
        phase: snapshot.phase,
        reason: interruption.source.reason,
        carried: interruption.carried,
      });
    }
    const result: Partial<LoopTaskRecord> = {
      ...(task?.finalSummary && task.status !== "running" && status === "running" ? { finalSummary: undefined } : {}),
      ...patch,
      ...(receipts && openReceipts?.length !== receipts.length ? {
        loopPlusAttemptCompletionReceipts: openReceipts?.length ? openReceipts : undefined,
      } : {}),
      status,
      schedulingMode: "event_driven",
      loopPlus: snapshot,
      loopPlusMainPhase: runtime.decomposing ? "decomposing" : undefined,
      activeSubtaskId: runningIds[0] ?? null,
      activeSubtaskIds: runningIds,
      subTasks,
      ...(interruption.source
        ? { loopPlusInterruption: interruption.source }
        : task?.loopPlusInterruption ? { loopPlusInterruption: undefined } : {}),
      updatedAt: now(),
    };
    return task && status === "running" ? withLoopPlusColdAttemptRecovery(result, task, recoveringClaims) : result;
  }

  function persist(runtime: ParentRuntime, patch: Partial<LoopTaskRecord> | ((parent: LoopTaskRecord) => Partial<LoopTaskRecord>) = {}, store: DecisionTaskStore = deps,
    stage = runtime.consumerFailureStage ?? "scheduler-projection"): LoopTaskRecord {
    let busy = false;
    const parent = store.readTask(runtime.taskId, {
      onUnavailable: (reason) => { busy = reason === "identity-lock-present"; },
    });
    if (!parent || parent.id !== runtime.taskId) {
      if (busy) throw new OrdinaryUpdateIdentityLockBusy(`loop-plus-${stage}-read`);
      throw new LoopPlusUpdateUnconfirmedError(runtime.taskId, `loop-plus-${stage}-read`);
    }
    const fields = typeof patch === "function" ? patch(parent) : patch;
    const committed = updateTask(runtime.taskId, buildPersistencePatch(runtime, parent, fields), store.updateTask,
      `loop-plus-${stage}-write`);
    try {
      refreshCurrentMainPrompt(runtime);
    } catch (error) {
      deps.log?.("loop-plus-refresh-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
    return committed;
  }

  function withDecisionCommitStage<T>(runtime: ParentRuntime, stage: string, commit: () => T): T {
    runtime.consumerFailureStage = stage;
    try {
      const result = commit();
      runtime.consumerFailureStage = undefined;
      return result;
    } catch (error) {
      runtime.consumerFailureStage = stage;
      throw error;
    }
  }

  function refreshCurrentMainPrompt(runtime: ParentRuntime): void {
    const request = runtime.currentMainRequest;
    const step = runtime.currentMainStep;
    if (!request || !step) {
      return;
    }
    const refreshed = buildMainRequest(runtime, step, undefined, !runtime.claimedMainRecovery);
    request.prompt = refreshed.prompt;
    request.renderDecisionPrompt = refreshed.renderDecisionPrompt;
    request.modelPrompt = request.decisionReceiptDirectory && refreshed.renderDecisionPrompt
      ? refreshed.renderDecisionPrompt(request.decisionReceiptDirectory, !runtime.claimedMainRecovery) : refreshed.modelPrompt;
  }

  function statusFor(
    runtime: ParentRuntime,
    snapshot: LoopPlusSchedulerSnapshot,
    task: LoopTaskRecord | null,
  ): LoopTaskStatus {
    if (snapshot.completed) {
      return "completed";
    }
    if (snapshot.parentStopped || runtime.stopRequested) {
      return "stopped";
    }
    if (runtime.autoPaused) {
      return runtime.pauseStatus;
    }
    if (task?.status === "error" || task?.status === "needs-review") {
      return task.status;
    }
    return "running";
  }

  function getLoopPlusFailureLines(runtime: ParentRuntime, step: MainStep, includeCurrent = true): string[] {
    const snapshot = runtime.scheduler.snapshot();
    const latest = new Map(snapshot.seenAttempts.map((attempt) => [attempt.subtaskId, attempt]));
    const events = new Map([snapshot.currentReview, ...snapshot.reviewQueue, ...(snapshot.reportQueue ?? [])]
      .filter((item): item is LoopPlusReviewItem => item !== null).map((item) => [item.attemptId, item.eventId]));
    const visible = new Set([...step.eventIds, ...step.reportEventIds]);
    const subtasks = [...runtime.meta].map(([id, meta]) => ({ id, title: meta.decision.title,
      status: meta.executionStatus ?? "pending", executionFailure: meta.executionFailure } as const));
    return getLoopSubtaskFailureLines(subtasks.filter(({ id }) => {
      const attempt = latest.get(id);
      if (attempt?.outcome !== "failed" || attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return false;
      const eventId = events.get(attempt.attemptId);
      return eventId === undefined || (includeCurrent && visible.has(eventId));
    }));
  }

  function mergeSubtasks(runtime: ParentRuntime, existing: readonly LoopSubtaskRecord[], snapshot = runtime.scheduler.snapshot()): LoopSubtaskRecord[] {
    return projectLoopPlusSubtaskRecords(runtime.meta, existing, snapshot, now);
  }

  function projectSubtask(runtime: ParentRuntime, subtaskId: string, existing: readonly LoopSubtaskRecord[]): LoopSubtaskRecord {
    return projectLoopPlusSubtaskRecord(runtime.meta, subtaskId, existing, runtime.scheduler.snapshot(), now());
  }

  function pauseExpiredRecovery(runtime: ParentRuntime, interruptedAt: number): void {
    pause(runtime, "needs-review", "loop-plus-auto-recovery-expired", "主任务已超出一小时自动恢复窗口，请手动继续。", true, { loopPlusInterruptedAt: interruptedAt });
  }

  function pause(
    runtime: ParentRuntime,
    status: Extract<LoopTaskStatus, "needs-review" | "error">,
    message: string,
    finalSummary?: string,
    preserveReservations = false,
    patch: Pick<LoopTaskRecord, "loopPlusMainRecoveryFailureCount" | "loopPlusInterruptedAt" | "loopPlusBlockerKind" | "loopExternalPrerequisite"> = {},
    store: DecisionTaskStore = deps,
  ): void {
    runtime.autoPaused = true;
    cancelCloneReview(runtime);
    runtime.pauseStatus = status;
    runtime.decomposing = false;
    if (!preserveReservations) releaseLaunchingReservations(runtime);
    const consumerFailure = status === "error" && message === "loop-plus-consumer-failed";
    const interruption = consumerFailure ? {
      phase: runtime.scheduler.snapshot().phase,
      reason: "execution-error" as const,
    } : undefined;
    const resolvedSummary = resolveLoopPlusPauseFinalSummary(status, message, finalSummary);
    runtime.pendingPause = {
      status,
      message,
      patch: {
        loopPlusInterruptedAt: now(),
        ...patch,
        status,
        ...(resolvedSummary ? { finalSummary: resolvedSummary } : {}),
        ...(interruption ? { loopPlusInterruption: interruption } : {}),
      },
      store,
      parent: runtime.verifiedParentContext ? { ...runtime.verifiedParentContext } : null,
    };
    if (commitPendingPause(runtime) === "retry") schedulePendingPauseRetry(runtime);
  }

  function commitPendingPause(runtime: ParentRuntime, pending = runtime.pendingPause): "committed" | "retry" | "superseded" | "stopped" | "unconfirmed" {
    if (!pending) return "committed";
    if (runtime.stopRequested || runtime.scheduler.snapshot().parentStopped) {
      runtime.pendingPause = undefined;
      return "stopped";
    }
    let busy = false;
    let parent: LoopTaskRecord | null = null;
    try {
      parent = pending.store.readTask(runtime.taskId, {
        onUnavailable: (reason) => { busy = reason === "identity-lock-present"; },
      });
    } catch (error) {
      const reason = error instanceof OrdinaryUpdateIdentityLockBusy
        ? "identity-lock-present" : "read-failed";
      if (logPauseCommitRetry(runtime, pending, reason, "retry")) {
        logPersistenceFailure(runtime.taskId, "pause-commit", error, runtime);
      }
      return "retry";
    }
    if (!parent) {
      const error = busy ? new OrdinaryUpdateIdentityLockBusy("pause-read") : new LoopPlusUpdateUnconfirmedError(runtime.taskId, "pause-read");
      if (logPauseCommitRetry(runtime, pending, busy ? "identity-lock-present" : "read-unavailable", "retry")) {
        logPersistenceFailure(runtime.taskId, "pause-commit", error, runtime);
      }
      return "retry";
    }
    const identity = pending.parent;
    if (!identity || !sameLoopPlusMainParent(identity, parent)) {
      logPauseCommitRetry(runtime, pending, "parent-identity-changed", "superseded");
      runtime.pendingPause = undefined;
      settle(runtime);
      return "superseded";
    }
    const currentSnapshot = runtime.scheduler.snapshot();
    const durableSnapshot = parent.loopPlus ? runtime.createScheduler({ snapshot: parent.loopPlus }) : null;
    durableSnapshot?.updateMaxConcurrency(currentSnapshot.maxConcurrency);
    if (!durableSnapshot || !isDeepStrictEqual(durableSnapshot.snapshot(), currentSnapshot)) {
      logPauseCommitRetry(runtime, pending, "snapshot-diverged", "superseded");
      runtime.pendingPause = undefined;
      settle(runtime);
      return "superseded";
    }
    if (parent.status === pending.status) {
      if (pausePatchMatches(parent, pending)) {
        completePendingPause(runtime, pending);
        return "committed";
      }
      logPauseCommitRetry(runtime, pending, "pause-state-diverged", "superseded");
      runtime.pendingPause = undefined;
      settle(runtime);
      return "superseded";
    }
    if (parent.status !== "running") {
      logPauseCommitRetry(runtime, pending, "parent-not-running", "superseded");
      runtime.pendingPause = undefined;
      settle(runtime);
      return "superseded";
    }
    try {
      const patch = buildPersistencePatch(runtime, parent, pending.patch, false);
      const saved = pending.store === deps && runtime.ordinary && deps.commitOrdinaryRun
        ? deps.commitOrdinaryRun(parent, patch)
        : updateTask(runtime.taskId, patch, pending.store.updateTask, "loop-plus-pause-commit");
      if (!saved) {
        logPauseCommitRetry(runtime, pending, "parent-version-changed", "retry");
        return "retry";
      }
      if (runtime.pendingPause !== pending) return "superseded";
      const savedScheduler = saved.loopPlus ? runtime.createScheduler({ snapshot: saved.loopPlus }) : null;
      savedScheduler?.updateMaxConcurrency(currentSnapshot.maxConcurrency);
      if (!pausePatchMatches(saved, pending) || !savedScheduler
        || !isDeepStrictEqual(savedScheduler.snapshot(), currentSnapshot)) {
        logPauseCommitRetry(runtime, pending, "write-result-diverged", "retry");
        return "retry";
      }
      if (pending.patch.loopPlusInterruption) {
        deps.log?.("loop-plus-interruption-source", {
          phase: pending.patch.loopPlusInterruption.phase,
          reason: pending.patch.loopPlusInterruption.reason,
          carried: false,
        });
      }
      completePendingPause(runtime, pending);
      return "committed";
    } catch (error) {
      const reason = error instanceof OrdinaryUpdateIdentityLockBusy
        ? "identity-lock-present" : error instanceof LoopPlusUpdateUnconfirmedError ? "update-unconfirmed" : "write-failed";
      if (logPauseCommitRetry(runtime, pending, reason, "retry")) {
        logPersistenceFailure(runtime.taskId, "pause-commit", error, runtime);
      }
      return "retry";
    }
  }

  function pausePatchMatches(task: LoopTaskRecord, pending: PendingPause): boolean {
    return Object.entries(pending.patch).every(([key, value]) => key === "status"
      || isDeepStrictEqual(task[key as keyof LoopTaskRecord], value));
  }

  function completePendingPause(runtime: ParentRuntime, pending: PendingPause): void {
    if (runtime.pendingPause !== pending) return;
    runtime.pendingPause = undefined;
    notifyPause(runtime, pending.status, pending.message);
    settle(runtime);
  }

  function logPauseCommitRetry(runtime: ParentRuntime, pending: PendingPause, reason: string,
    result: "retry" | "superseded"): boolean {
    const attempt = (pending.attempt ?? 0) + 1;
    pending.attempt = attempt;
    if (result === "retry" && attempt !== 1 && attempt !== 2 && attempt !== 4 && attempt % 10 !== 0) return false;
    deps.log?.("loop-plus-pause-commit-retry", {
      taskId: runtime.taskId,
      stage: "pause-commit",
      result,
      reason,
      attempt,
      phase: runtime.scheduler.snapshot().phase,
      schedulerSeq: runtime.scheduler.snapshot().seq,
      runningCount: runtime.scheduler.snapshot().running.length,
      pendingCount: runtime.scheduler.snapshot().pending.length,
      reviewCount: runtime.scheduler.snapshot().reviewQueue.length + Number(runtime.scheduler.snapshot().currentReview !== null),
    });
    return true;
  }

  function schedulePendingPauseRetry(runtime: ParentRuntime): void {
    if (runtime.pauseRetryScheduled || !runtime.pendingPause) return;
    runtime.pauseRetryScheduled = true;
    void (async () => {
      let attempt = 0;
      while (runtime.pendingPause && !runtime.stopRequested && !runtime.scheduler.snapshot().parentStopped) {
        const waitMs = pauseCommitRetryDelaysMs[Math.min(attempt, pauseCommitRetryDelaysMs.length - 1)];
        await delay(waitMs);
        const pending = runtime.pendingPause;
        if (!pending || runtime.stopRequested || runtime.scheduler.snapshot().parentStopped) return;
        const result = commitPendingPause(runtime, pending);
        if (result !== "retry") return;
        attempt += 1;
      }
    })().catch((error: unknown) => {
      deps.log?.("loop-plus-pause-retry-failed", {
        taskId: runtime.taskId,
        errorType: error instanceof Error ? error.name : "non-error",
      });
    }).finally(() => {
      runtime.pauseRetryScheduled = false;
      if (runtime.pendingPause && !runtime.stopRequested && !runtime.scheduler.snapshot().parentStopped) {
        schedulePendingPauseRetry(runtime);
      }
    });
  }

  function commitPendingMainFailure(runtime: ParentRuntime): void {
    const pending = runtime.pendingMainFailure;
    if (!pending) return;
    let busy = false;
    try {
      const task = deps.readTask(runtime.taskId, { onUnavailable: (reason) => { busy = reason === "identity-lock-present"; } });
      if (!task && busy) return;
      if (task?.status === "running" && sameLoopPlusMainParent(pending.parent, task) && runtime.autoPaused && !runtime.released && !runtime.stopRequested) {
        const failure = buildNextLoopMainAiFailureState(task, { failureMessage: pending.message, now: pending.at });
        const patch: Partial<LoopTaskRecord> = { ...failure, mainAiLastFailureCode: pending.code,
          status: "needs-review", ...mainFailureBlocker(pending.code), loopPlusInterruptedAt: pending.at, loopPlusMainPhase: undefined, updatedAt: now(),
          finalSummary: buildLoopMainAiFailureSummary(failure, { nonRetryable: true, code: pending.code }) };
        const updated = deps.commitOrdinaryRun ? deps.commitOrdinaryRun(task, patch) : updateTask(task.id, patch);
        if (!updated) throw new LoopPlusUpdateUnconfirmedError(task.id);
        runtime.pendingMainFailure = undefined;
        notifyPause(runtime, "needs-review", "loop-plus-main-non-retryable");
      }
      runtime.pendingMainFailure = undefined;
    } catch (error) {
      logPersistenceFailure(runtime.taskId, "main-failure-commit", error, runtime);
    }
  }

  function notifyPause(runtime: ParentRuntime, status: LoopTaskStatus, message: string): void {
    try {
      deps.appendMessage(runtime.target, message, runtime.taskId);
    } catch (error) {
      deps.log?.("loop-plus-pause-message-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
    try {
      const task = deps.readTask(runtime.taskId);
      if (task?.status === status) {
        deps.recordPause?.(task, message);
      }
    } catch (error) {
      deps.log?.("loop-plus-pause-record-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
  }

  function resetMainFailure(runtime: ParentRuntime, store: DecisionTaskStore = deps, stage = "reset-main-failure"): void {
    const task = store.readTask(runtime.taskId);
    if (!task || (!task.mainAiFailureCount && !task.mainAiFailureLimitReached && task.loopPlusInterruptedAt === undefined)) {
      return;
    }
    updateTask(runtime.taskId, {
      ...buildResetLoopMainAiFailureState(),
      mainAiLastFailureCode: undefined,
      loopPlusInterruptedAt: undefined,
      schedulingMode: "event_driven",
      updatedAt: now(),
    }, store.updateTask, `loop-plus-${stage}`);
  }

  function persistEstimatedRounds(runtime: ParentRuntime, decision: LoopPlusDecision, store: DecisionTaskStore = deps,
    stage = "estimated-rounds", requirementCount?: number): void {
    if (typeof decision.estimatedRemainingRounds !== "number" && decision.progressPercent === undefined) {
      return;
    }
    const parent = store.readTask(runtime.taskId);
    const progress = parent && parent.status !== "completed"
      ? buildLoopBatchProgressPatch(parent, "loopPlusProgressPercent", decision.progressPercent, requirementCount)
      : {};
    const updated = updateTask(runtime.taskId, {
      ...(typeof decision.estimatedRemainingRounds === "number"
        ? { estimatedRemainingRounds: decision.estimatedRemainingRounds } : {}),
      ...progress,
      schedulingMode: "event_driven",
      updatedAt: now(),
    }, store.updateTask, `loop-plus-${stage}`);
    if (updated && progress.loopPlusProgressPercent !== undefined) deps.onProgressChange?.(runtime.taskId);
  }

  function liveAcceptanceEventIds(snapshot: LoopPlusSchedulerSnapshot): string[] {
    const ids: string[] = [];
    if (snapshot.currentReview) {
      ids.push(snapshot.currentReview.eventId);
    }
    snapshot.reviewQueue.forEach((item) => {
      ids.push(item.eventId);
    });
    return ids;
  }

  function applyLoopPlusControls(
    runtime: ParentRuntime,
    controls: readonly LoopPlusControlDecision[],
  ): boolean {
    const planned = planControlCommands(runtime, controls);
    if (!planned) {
      return false;
    }
    return !commitControlPlan(runtime, controls, planned, []).controlFailure;
  }

  function controlRejectionReason(result: LoopPlusControlResult): string | null {
    if (result.ok) return null;
    const target = result.rejectedSubtaskId ? `目标 ${JSON.stringify(result.rejectedSubtaskId)}` : "目标任务";
    switch (result.reason) {
      case "not_open":
        return `controls 的${target} 已不在原等待返修、运行或排队状态，可能在本轮主模型调用期间变化。请移除该控制项，保留当前冻结验收批次，并在该任务的验收事件或报告可见时处理其结果。仍需修改时再用原子任务 ID 派发新的执行尝试。`;
      case "conflict":
        return `controls 为${target}安排的新执行与 ${result.block ? JSON.stringify(result.block.otherSubtaskId) : "其他任务"} 存在写入或冲突组冲突，请调整范围或等待冲突任务结束。`;
      case "duplicate_subtask":
      case "duplicate_attempt":
        return `controls 的${target}重复，请为同一任务只提交一项控制并核对当前执行尝试。`;
      case "parent_stopped":
      case "completed":
        return "当前父任务已停止或完成，无法提交 controls。";
      default:
        return `controls 无法应用，请核对${target}的动作、替换任务字段和依赖关系。`;
    }
  }

  function previewControlPlan(
    runtime: ParentRuntime,
    planned: ControlPlan,
  ): string | null {
    return staleInterruptionReason(runtime, planned) ?? controlRejectionReason(runtime.scheduler.applyControls(planned.commands, { dryRun: true }));
  }

  function staleInterruptionReason(runtime: ParentRuntime, planned: ControlPlan): string | null {
    if (!planned.interruptedAttempts?.size) return null;
    const { running } = runtime.scheduler.snapshot();
    for (const { subtaskId } of planned.commands) {
      const offered = planned.interruptedAttempts.get(subtaskId);
      if (offered && !running.some(record => record.attemptId === offered && record.subtaskId === subtaskId && isInterruptedReservation(runtime, record))) {
        return `子任务 ${subtaskId} 的中断状态已变化。请按最新 attempt 重新判断。`;
      }
    }
    return null;
  }

  function commitControlPlan(
    runtime: ParentRuntime,
    controls: readonly LoopPlusControlDecision[],
    planned: ControlPlan,
    subtasks: readonly LoopSubtaskDecision[],
    store: DecisionTaskStore = deps,
  ): LoopPlusDecisionWorkResult {
    const stale = staleInterruptionReason(runtime, planned);
    if (stale) return { decisions: [], rejected: [], controlFailure: stale };
    const before = runtime.scheduler.snapshot();
    const staged = { ...runtime, scheduler: runtime.createScheduler({ snapshot: before }), meta: new Map(runtime.meta), attemptSeq: planned.nextSeq };
    const result = staged.scheduler.applyControls(planned.commands, { deferPromotion: true });
    if (!result.ok) {
      deps.log?.("loop-plus-control-rejected", {
        taskId: runtime.taskId,
        reason: result.reason,
      });
      return { decisions: [], rejected: [], controlFailure: controlRejectionReason(result)! };
    }
    staged.scheduler.releaseUnstarted(result.started.map((item) => item.attemptId));
    result.closed.forEach((closed) => {
      recordControlledSubtask(staged, closed, controls.find((item) => item.id === closed.subtaskId));
    });
    const interruptedClosures = runtime.ordinary && subtasks.length ? result.closed.filter(record =>
      controls.some(control => control.id === record.subtaskId && control.action === "close") && isInterruptedReservation(runtime, record)) : [];
    if (interruptedClosures.length) {
      const outstanding = staged.scheduler.snapshot().seenAttempts.filter(item => item.disposition === "open" || item.disposition === "finished");
      const dependencies = new Set([...outstanding, ...subtasks].flatMap(item => item.dependsOn ?? []));
      const needed = interruptedClosures.find(record => dependencies.has(record.subtaskId));
      if (needed) return { decisions: [], rejected: [], controlFailure: `后继仍依赖 ${needed.subtaskId}。请用 controls.reprompt 沿原 ID 续派，保留依赖关系。` };
    }
    const dispatched = dispatchDecisions(staged, subtasks, { store, requireAll: interruptedClosures.length > 0 });
    const collisions = dispatchCollisionCounts.get(staged);
    if (collisions) dispatchCollisionCounts.set(runtime, collisions);
    else dispatchCollisionCounts.delete(runtime);
    if (interruptedClosures.length && dispatched.rejected.length) return dispatched;
    runtime.scheduler = staged.scheduler;
    runtime.meta = staged.meta;
    runtime.attemptSeq = staged.attemptSeq;
    result.closed.forEach((closed) => {
      retireControlledAttempt(runtime, closed);
      notifyControlledSubtask(runtime, closed, controls.find((item) => item.id === closed.subtaskId));
    });
    return dispatched;
  }

  function planControlCommands(
    runtime: ParentRuntime,
    controls: readonly LoopPlusControlDecision[],
  ): ControlPlan | null {
    let seq = runtime.attemptSeq;
    const commands: LoopPlusControlCommand[] = [];
    for (const control of controls) {
      if (control.action === "close") {
        commands.push({ subtaskId: control.id, action: "close" });
        continue;
      }
      const prompt = control.prompt.trim();
      const title = control.title.trim();
      if (!prompt || !title) {
        return null;
      }
      seq += 1;
      const fields = resolveLoopPlusControlledFields(control, runtime.meta.get(control.id)?.decision);
      commands.push({
        subtaskId: control.id,
        action: "reprompt",
        replacement: {
          subtaskId: control.id,
          attemptId: `lp${seq}-${control.id}`,
          title,
          writeFiles: fields.writeFiles ?? [],
          dependsOn: fields.dependsOn ?? [],
          ...(fields.conflictGroup ? { conflictGroup: fields.conflictGroup } : {}),
          ...(fields.taskType ? { taskType: fields.taskType } : {}),
          ...(fields.codingDelivery ? { codingDelivery: fields.codingDelivery } : {}),
          ...(fields.requiresAcceptance !== undefined ? { requiresAcceptance: fields.requiresAcceptance } : {}),
        },
      });
    }
    return { commands, nextSeq: seq };
  }

  function retireControlledAttempt(runtime: ParentRuntime, record: LoopPlusExecutionRecord): void {
    loopSubtaskAutoCompactions.notify(runtime.taskId, record.subtaskId, false, undefined, record.attemptId);
    nextLaunchEpoch(runtime, record.attemptId);
    runtime.launching.delete(record.attemptId);
    const inFlight = runtime.attempts.get(record.attemptId);
    if (!inFlight) {
      void deps.closeSubtaskTabs?.(runtime.taskId, record.subtaskId, record.attemptId).catch((error: unknown) => {
        deps.log?.("loop-plus-subtask-tab-auto-close-error", {
          taskId: runtime.taskId,
          subtaskId: record.subtaskId,
          attemptId: record.attemptId,
          reason: "main-abort",
          error: errorText(error),
        });
      });
      return;
    }
    inFlight.settled = true;
    inFlight.abort({ closeTab: true });
  }

  function recordControlledSubtask(
    runtime: ParentRuntime,
    closed: LoopPlusExecutionRecord,
    control: LoopPlusControlDecision | undefined,
  ): void {
    const previous = runtime.meta.get(closed.subtaskId);
    const action = control?.action ?? "close";
    const title = control?.title ?? previous?.decision.title ?? closed.title ?? closed.subtaskId;
    const prompt = action === "reprompt"
      ? (control?.prompt ?? previous?.decision.prompt ?? title)
      : (previous?.decision.prompt ?? title);
    const fields = action === "reprompt"
      ? resolveLoopPlusControlledFields(control ?? {}, previous?.decision, closed.dependsOn)
      : undefined;
    const requiresAcceptance = action === "reprompt" ? fields?.requiresAcceptance : previous?.decision.requiresAcceptance;
    const dependsOn = action === "reprompt"
      ? fields?.dependsOn ?? []
      : previous?.decision.dependsOn ?? closed.dependsOn ?? [];
    const meta: SubtaskMeta = {
      decision: {
        id: closed.subtaskId,
        dependsOn: [...dependsOn],
        title,
        prompt,
        ...(requiresAcceptance !== undefined
          ? { requiresAcceptance }
          : {}),
        continueFromSubtaskId: closed.subtaskId,
        conflictGroup: action === "reprompt" ? fields?.conflictGroup : previous?.decision.conflictGroup,
        writeFiles: action === "reprompt" ? fields?.writeFiles : previous?.decision.writeFiles,
        ...((action === "reprompt" ? fields?.taskType : previous?.decision.taskType)
          ? { taskType: action === "reprompt" ? fields?.taskType : previous?.decision.taskType }
          : {}),
        ...((action === "reprompt" ? fields?.codingDelivery : previous?.decision.codingDelivery)
          ? { codingDelivery: true }
          : {}),
      },
      communicationFile: previous?.communicationFile,
      summary: action === "close"
        ? `主任务已中断并关闭该子任务。${control?.reason ? `原因：${control.reason}` : ""}`
        : previous?.summary,
      executionStatus: action === "close" ? "blocked" : "pending",
      ...(typeof previous?.lastStartedAt === "number" ? { lastStartedAt: previous.lastStartedAt } : {}),
    };
    runtime.meta.set(closed.subtaskId, meta);
  }

  function notifyControlledSubtask(runtime: ParentRuntime, closed: LoopPlusExecutionRecord, control: LoopPlusControlDecision | undefined): void {
    const meta = runtime.meta.get(closed.subtaskId);
    const action = control?.action ?? "close";
    notifySubtaskChat(runtime, {
      phase: "finished",
      subtaskId: closed.subtaskId,
      title: meta?.decision.title ?? closed.subtaskId,
      round: LOOP_PLUS_ATTEMPT_ROUND,
      communicationFile: meta?.communicationFile,
      runStatus: "stopped",
      assistantContent: action === "close"
        ? `主任务已中断并关闭该子任务。${control?.reason ? `原因：${control.reason}` : ""}`
        : "主任务已中断该子任务，并改用新的提示词继续执行。",
    });
    deps.log?.("loop-plus-subtask-controlled", {
      taskId: runtime.taskId,
      subtaskId: closed.subtaskId,
      attemptId: closed.attemptId,
      action,
    });
  }

  function hasReview(runtime: ParentRuntime): boolean {
    const snapshot = runtime.scheduler.snapshot();
    return Boolean(snapshot.currentReview) || snapshot.reviewQueue.length > 0;
  }

  function hasReports(runtime: ParentRuntime): boolean {
    return (runtime.scheduler.snapshot().reportQueue?.length ?? 0) > 0;
  }

  function hasUserMessages(runtime: ParentRuntime): boolean {
    return runtime.scheduler.snapshot().userMessageQueue.length > 0;
  }

  function applyAcceptancePlan(taskId: string, value: unknown): { ok: true; plan?: LoopPlusAcceptancePlanSnapshot } | { ok: false; error: string } {
    const task = deps.readTask(taskId);
    if (task?.department !== undefined || task?.departmentInvalid) {
      return { ok: false, error: "该历史任务的模式已退役，不能修改验收方案。" };
    }
    if (!task || resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven") {
      return { ok: false, error: "只有 Loop+ 任务可以修改验收方案。" };
    }
    const plan = normalizeLoopPlusAcceptancePlanSnapshotForStorage(value);
    try {
      updateTask(taskId, {
        loopPlusAcceptancePlan: plan,
        updatedAt: now(),
      });
    } catch (error) {
      logPersistenceFailure(taskId, "acceptance-plan-edit", error, runtimes.get(taskId));
      return { ok: false, error: "验收方案更新失败，请稍后重试。" };
    }
    const runtime = runtimes.get(taskId);
    const recovery = runtime?.claimedMainRecovery ?? runtime?.interruptedMain;
    const kind = runtime?.currentMainRequest?.kind ?? recovery?.step.kind;
    const main = runtime?.currentMain;
    const previous = normalizeLoopPlusAcceptancePlanSnapshotForStorage(task.loopPlusAcceptancePlan);
    const unchanged = JSON.stringify(previous ?? null) === JSON.stringify(plan ?? null);
    if (runtime && !unchanged && (kind === "review" || kind === "closeout" || runtime.reviewStep?.cloneReview || runtime.reviewAdmission)) {
      if (kind === "closeout" && main && !recovery) {
        runtime.closeoutBudget = Math.max(runtime.closeoutBudget, 1);
      }
      runtime.acceptancePlanEpoch += 1;
      if (runtime.reviewAdmission) runtime.pumpRequested = true;
      cancelCloneReview(runtime);
      try {
        main?.abort();
      } catch (error) {
        deps.log?.("loop-plus-main-abort-failed", {
          taskId: runtime.taskId,
          error: errorText(error),
        });
      }
    }
    return plan ? { ok: true, plan } : { ok: true };
  }

  async function appendSupplementToCurrentMain(taskId: string, text: string,
    append: import("./loopSupplementAppend").LoopSupplementAppendPort): Promise<boolean> {
    const runtime = runtimes.get(taskId);
    const main = runtime?.currentMain;
    const request = runtime?.currentMainRequest;
    const step = runtime?.currentMainStep;
    const task = deps.readTask(taskId);
    if (!runtime || !main || !request || !step || !task || main.hasStarted?.() !== true) return false;
    const generation = runtime.mainGeneration;
    const planEpoch = runtime.acceptancePlanEpoch;
    const queue = runtime.scheduler.snapshot().userMessageQueue;
    const index = queue.length - 1;
    // The coordinator calls immediately after persisting this exact queue occurrence.
    if (index < 0 || queue[index] !== text) return false;
    const isCurrent = () => runtimes.get(taskId) === runtime && runtime.currentMain === main
      && runtime.currentMainRequest === request && runtime.currentMainStep === step
      && runtime.mainGeneration === generation && runtime.acceptancePlanEpoch === planEpoch
      && !runtime.released && !runtime.stopRequested && !runtime.stopping && !runtime.autoPaused
      && !runtime.supplementCommitBlocked && !runtime.scheduler.snapshot().parentStopped
      && !runtime.scheduler.snapshot().completed && deps.readTask(taskId)?.status === "running";
    if (!isCurrent()) return false;
    let confirmed = false;
    try { confirmed = await append({ task, target: { ...request.target, sessionId: request.target.sessionId ?? task.sessionId ?? null }, text, isCurrent }); }
    catch { return false; }
    if (!confirmed || !isCurrent()) return false;
    const current = runtime.scheduler.snapshot().userMessageQueue;
    if (step.userMessageCount === index && queue.every((message, position) => current[position] === message)) {
      // Only extend the covered FIFO prefix. The existing valid-decision commit is
      // still the sole authority that acknowledges/removes persisted messages.
      step.userMessageCount = index + 1;
    }
    return true;
  }

  function armLifecycle(runtime: ParentRuntime): void {
    runtime.pendingMainFailure = undefined;
    if (runtime.lifecycle.settled) {
      runtime.lifecycle = createLifecycle();
    }
  }

  function settle(runtime: ParentRuntime): void {
    runtime.wakeMainOnWatchdog?.();
    if (runtime.lifecycle.settled) {
      return;
    }
    runtime.lifecycle.settled = true;
    runtime.lifecycle.resolve(runtime.ordinary && runtime.autoPaused && !runtime.stopRequested ? "ordinary-paused" : undefined);
  }

  function releaseRuntime(runtime: ParentRuntime): void {
    if (runtime.released) return;
    runtime.released = true;
    for (const delivery of runtime.finishes.values()) {
      const { subtaskId, attemptId } = delivery.input;
      loopSubtaskAutoCompactions.notify(runtime.taskId, subtaskId, false, undefined, attemptId);
    }
    runtime.finishes.clear();
    runtime.startupReleases.forEach(release => release());
    cancelCloneReview(runtime);
    abortOrchestratorClarification(loopClarificationScope(runtime.taskId));
    for (const attempt of runtime.attempts.values()) if (!attempt.settled) attempt.abort();
    runtime.mainGeneration += 1;
    runtime.interruptedMain = null;
    runtime.claimedMainRecovery = null;
    const main = runtime.currentMain;
    runtime.currentMain = null;
    runtime.currentMainRequest = null;
    runtime.currentMainStep = null;
    try {
      main?.abort();
    } catch (error) {
      deps.log?.("loop-plus-main-abort-failed", {
        taskId: runtime.taskId,
        error: errorText(error),
      });
    }
    settle(runtime);
    runtimes.delete(runtime.taskId);
    deps.durableWake?.release(runtime.taskId);
  }

  return {
    canAdmitConfigLockResume,
    notifyDispatchLimitChanged(taskId: string) {
      const runtime = runtimes.get(taskId);
      const task = deps.readTask(taskId);
      if (!runtime || !task || task.status !== "running" || runtime.released || runtime.stopRequested
        || runtime.autoPaused || runtime.supplementCommitBlocked || runtime.scheduler.snapshot().parentStopped
        || runtime.scheduler.snapshot().completed) return;
      // Existing controller only: changing a setting never resumes a stopped parent.
      runtime.scheduler.updateMaxConcurrency(maxConcurrency(taskId));
      promotePendingAndLaunch(runtime);
      refreshCurrentMainPrompt(runtime);
      requestPump(runtime);
    },
    dispose: () => {
      for (const runtime of runtimes.values()) releaseRuntime(runtime);
    },
    checkWaitingTasks,
    checkInterruptedMainTasks,
    checkWaitingMainTasks,
    checkDurableMainTasks,
    tryRun,
    stopParent,
    notifySubtaskContinuation,
    hasController,
    collectRunningTaskIds,
    findRunningOrdinaryMainTaskId,
    getActiveMainActivity(taskId: string, tabId: string): LoopMainActivity | undefined {
      const runtime = runtimes.get(taskId);
      const request = runtime?.currentMainRequest;
      if (!runtime || runtime.released || runtime.stopRequested || runtime.autoPaused || request?.target.tabId !== tabId
        || runtime.currentMain?.hasStarted?.() !== true) return;
      if (runtime.currentMainStep?.restoreReviewBinding || request.interruptedNativeSessionId) return "restoring";
      if (runtime.protocolFailureReason) return "correcting";
      switch (request.kind) {
        case "initial": return "decomposing";
        case "user": return "processing_supplement";
        case "closeout": return "closing";
        case "review": return runtime.currentMainStep?.allowParallelReview ? "deciding" : undefined;
        case "continue": return request.reportEventIds?.length ? "processing_reports" : "deciding";
      }
    },
    getActiveSplitEventId(taskId: string) {
      const runtime = runtimes.get(taskId);
      if (!runtime || runtime.released || runtime.stopRequested || runtime.autoPaused || runtime.currentMain?.hasStarted?.() !== true) return;
      const step = runtime.currentMainStep;
      if (step?.coldSplit) return step.coldSplit.event.eventId;
      if (step?.kind !== "review" || step.allowParallelReview) return;
      const snapshot = runtime.scheduler.snapshot();
      const splits = collectLoopPlusSplitReviewIds(snapshot.currentReview ? [snapshot.currentReview, ...snapshot.reviewQueue] : snapshot.reviewQueue, snapshot.seenAttempts);
      return activeMainReviewEventIds(runtime, step).find(id => splits.has(id));
    },
    getWaitingSplitEventIds(taskId: string) {
      const runtime = runtimes.get(taskId);
      if (!runtime || runtime.released || runtime.stopRequested || runtime.autoPaused) return [];
      return [...runtime.coldSplitRounds.keys()];
    },
    getActiveReviewEventIds,
    getParallelReviewPhase,
    getParallelReviewProgress,
    reportAttempt,
    submitUserMessage,
    submitSupplementalRequirement,
    appendSupplementToCurrentMain,
    applyAcceptancePlan,
    canResumeInterruptedSubtask,
    resumeInterruptedSubtasks,
    resumeInterruptedSubtask,
  };
}


function nextAttemptSequence(snapshot: LoopPlusSchedulerSnapshot): number {
  let sequence = snapshot.seq;
  for (const attempt of snapshot.seenAttempts) {
    const matched = /^lp(\d+)-/.exec(attempt.attemptId);
    if (!matched) {
      continue;
    }
    const value = Number(matched[1]);
    if (Number.isSafeInteger(value) && value > sequence) {
      sequence = value;
    }
  }
  return sequence;
}

function invalidSnapshotReason(task: LoopTaskRecord): string | null {
  if (task.loopPlus === undefined || task.loopPlus === null) {
    return "missing";
  }
  try {
    createLoopPlusScheduler({ snapshot: task.loopPlus });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "invalid";
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createLifecycle(): Lifecycle {
  let resolve: Lifecycle["resolve"] = () => undefined;
  const promise = new Promise<void | "ordinary-paused">((done) => {
    resolve = done;
  });
  return { promise, resolve, settled: false };
}

function buildSubtaskId(title: string): string {
  return `subtask_${createHash("sha1").update(title).digest("hex").slice(0, 10)}`;
}
