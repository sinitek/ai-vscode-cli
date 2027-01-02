import {
  LOOP_PLUS_SCHEDULER_VERSION,
  CLONE_REVIEW_EVENT_MAX,
  getLoopPlusDefaultAcceptanceCheckNames,
  loopPlusExecutionFailureCheck,
  buildLoopPlusFinishEventId,
  findConflict,
  ordinaryRunningCount,
  validateDependencyGraph,
  isOutcome,
  isSettledLoopPlusAttempt,
  isPositiveInteger,
  isNonNegativeInteger,
  isRecord,
} from "./loopPlusSchedulerRules";
export { LOOP_PLUS_SCHEDULER_VERSION, buildLoopPlusFinishEventId } from "./loopPlusSchedulerRules";
import {
  readSnapshot,
  readFrozenCloneReviewPrefix,
  copyExecution,
  copyReview,
  copySeen,
  readSnapshotAcceptanceChecks,
  readSnapshotAcceptancePlanResults,
  readSnapshotAcceptancePlanKeys,
  sameAcceptancePlanKeys,
} from "./loopPlusSchedulerSnapshot";
import {
  normalizeLoopWriteFiles,
  type LoopParallelConflictReason,
} from "./loopParallel";
import { collectUnplannedRepairSplits, collectLoopPlusRepairRounds, LOOP_PLUS_COLD_SPLIT_REPAIR_ROUND, type LoopPlusRecoveredSplitDecision, collectLoopPlusReviewHistory, readLoopPlusRepairParts, requiresLoopPlusRepairSplit, type LoopPlusRepairPart } from "./loopPlusRepairAnalysis";
import { readLoopPlusDependsOn } from "./loopPlusDependencies";
import {
  knownLatestAttempts,
  planReviewBatch,
  previewCloneReviewItems as selectCloneReviewPreview,
  selectParallelReviewItems,
  unmetSplitParts,
} from "./loopPlusReviewSelection";
export { selectParallelReviewItems };
import {
  deriveLoopPlusAcceptanceItemPassed,
  usesLoopPlusAcceptanceCriteria,
  LOOP_PLUS_ACCEPTANCE_BATCH_MAX,
  LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1,
  LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
  type LoopPlusAcceptanceCriterionResult,
  type LoopPlusAcceptancePolicyVersion,
} from "./loopPlusAcceptancePolicy";
import type { LoopSubtaskFailure } from "./loopSubtaskFailure";
import { checkLoopRouteCapability, recordLoopRouteCapabilityFailure, type LoopRouteCapabilityBlock } from "./loopRouteCapabilityGuard";

export type LoopPlusSchedulerPhase =
  | "idle"
  | "waiting"
  | "review_ready"
  | "reviewing"
  | "stopped"
  | "completed";

export type LoopPlusExecutionOutcome = "completed" | "failed" | "stopped" | "unconfirmed";
export type LoopPlusExecutionState = "pending" | "running";
export type LoopPlusAttemptDisposition = "open" | "finished" | "reviewed" | "reported" | "closed";
export type LoopPlusCompletionBlocker =
  | "running"
  | "pending"
  | "report_queue"
  | "repair_required"
  | "review_queue"
  | "current_review"
  | "user_messages"
  | "parent_stopped"
  | "completed";
export type LoopPlusReviewFollowUp = "claim_next" | "wait" | "may_complete" | "stopped";
export type LoopPlusWaitAction = "review" | "wait" | "idle" | "stopped" | "completed";

export type LoopPlusSubtaskSpec = {
  subtaskId: string;
  attemptId: string;
  /** 缺省沿用完整验收；false 只要求主任务读取报告并继续。 */
  requiresAcceptance?: boolean;
  title?: string;
  conflictGroup?: string;
  writeFiles?: string[];
  dependsOn?: string[];
  routeFingerprint?: string;
};

export type LoopPlusExecutionRecord = {
  subtaskId: string;
  attemptId: string;
  requiresAcceptance?: boolean;
  title: string | null;
  conflictGroup: string | null;
  writeFiles: string[];
  dependsOn?: string[];
  routeFingerprint?: string;
  routeCapabilityHold?: { reason: "awaiting_route_change"; code: string; routeFingerprint: string; sourceAttemptId: string };
  state: LoopPlusExecutionState;
  /** New work registered while review was outstanding waits for the ready review batches. */
  afterReadyReviews?: true;
};

export type LoopPlusReviewItem = {
  eventId: string;
  subtaskId: string;
  attemptId: string;
  outcome: LoopPlusExecutionOutcome;
  detail: string | null;
  /** Structured host diagnostic retained by attempt identity. Legacy snapshots omit it. */
  failure?: LoopSubtaskFailure;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  acceptanceEvidenceVersion?: 1;
  /** 本次冻结已交给主任务普通验收，恢复时沿用同一方式。 */
  mainReviewOnly?: true;
  /** 已核验的并行失败报告达到拆分门槛，待主任务裁决并填写方案。 */
  splitReview?: true;
};

export type LoopPlusReviewAcceptance = "passed" | "failed" | "cancelled";

export type LoopPlusReviewVerdict = {
  eventId: string;
  acceptance: LoopPlusReviewAcceptance;
  reason?: string;
  noRepairReason?: string;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  acceptanceEvidenceVersion?: 1;
  checks?: Array<{ name: string; passed: boolean; detail?: string; criteria?: LoopPlusAcceptanceCriterionResult[] }>;
  acceptancePlanResults?: Array<{ key: string; passed: boolean; reason?: string; criteria?: LoopPlusAcceptanceCriterionResult[] }>;
  expectedAcceptancePlanKeys?: string[];
  repairGuidance?: string;
  repairParts?: LoopPlusRepairPart[];
  reviewReport?: string;
  repairRequired?: true;
};

type VerifiedCloneReviewBatch = { eventIds: readonly string[]; splitEventIds?: readonly string[] };

export type LoopPlusSeenAttempt = {
  parallelReviewed?: true;
  subtaskId: string;
  attemptId: string;
  requiresAcceptance?: boolean;
  disposition: LoopPlusAttemptDisposition;
  outcome?: LoopPlusExecutionOutcome;
  /** Structured host diagnostic retained by attempt identity. Legacy snapshots omit it. */
  failure?: LoopSubtaskFailure;
  acceptance?: LoopPlusReviewAcceptance;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  acceptanceReason?: string;
  noRepairReason?: string;
  acceptanceEvidenceVersion?: 1;
  checks?: Array<{ name: string; passed: boolean; detail?: string; criteria?: LoopPlusAcceptanceCriterionResult[] }>;
  acceptancePlanResults?: Array<{ key: string; passed: boolean; reason?: string; criteria?: LoopPlusAcceptanceCriterionResult[] }>;
  expectedAcceptancePlanKeys?: string[];
  repairGuidance?: string;
  repairParts?: LoopPlusRepairPart[];
  reviewReport?: string;
  /** 后继必须等待该拆分交付正式验收通过。 */
  acceptanceGate?: true;
  /** 原逻辑 ID 已退役，其依赖由这些分别验收的新任务满足。 */
  splitInto?: string[];
  repairOfAttemptId?: string;
  repairRequired?: true;
  repairDispatch?: "parallel" | "main";
  /** FIFO position assigned when the frozen verdict creates an automatic reservation. */
  repairOrder?: number;
  repairDiscardReason?: string;
  dependsOn?: string[];
  /** Present only when reprompt created this attempt in place of that closed attempt. */
  replacesAttemptId?: string;
};

export function compareLoopPlusRepairOrder(a: LoopPlusSeenAttempt, b: LoopPlusSeenAttempt): number {
  if (Boolean(a.repairParts) !== Boolean(b.repairParts)) return a.repairParts ? -1 : 1;
  // Stable sort keeps pre-existing reservations from older snapshots in registration order.
  // A legacy overflow entry followed the reservations that already had a FIFO position.
  if ((a.repairDispatch === "main") !== (b.repairDispatch === "main")) return a.repairDispatch === "main" ? 1 : -1;
  return (a.repairOrder ?? 0) - (b.repairOrder ?? 0);
}

export type LoopPlusDependencyBlock = {
  subtaskId: string;
  attemptId: string;
  dependencyId: string;
  dependencyAttemptId: string | null;
  reason: "execution_pending" | "review_pending" | "report_pending" | "failed" | "closed";
};

export type LoopPlusSchedulerSnapshot = {
  version: typeof LOOP_PLUS_SCHEDULER_VERSION;
  maxConcurrency: number;
  phase: LoopPlusSchedulerPhase;
  parentStopped: boolean;
  completed: boolean;
  seq: number;
  wakeSeq: number;
  wakePending: boolean;
  userMessageQueue: string[];
  running: LoopPlusExecutionRecord[];
  pending: LoopPlusExecutionRecord[];
  /** 无需完整验收但仍等待主任务读取的完成报告。旧快照可省略。 */
  reportQueue?: LoopPlusReviewItem[];
  reviewQueue: LoopPlusReviewItem[];
  currentReview: LoopPlusReviewItem | null;
  /** Exact submission prefix selected by the host. The persisted name also supports older clone batches. */
  frozenCloneReviewEventIds?: string[];
  /** 第二批保留在验收队列中，等待前批提交后提升为冻结前缀。 */
  queuedCloneReviewEventIds?: string[];
  /** 只由匹配的主模型 JSON 建立，宿主重建后仍须重新取得原生授权。 */
  authorizedCloneReviewBatches?: string[][];
  routeCapabilityBlocks?: LoopRouteCapabilityBlock[];
  routeCapabilityHold?: { reason: "awaiting_route_change"; code: string; routeFingerprint: string; sourceAttemptId: string };
  seenAttempts: LoopPlusSeenAttempt[];
};

export type LoopPlusConflictBlock = {
  reason: LoopParallelConflictReason;
  value: string;
  otherSubtaskId: string;
  otherAttemptId: string;
};

export type LoopPlusSchedulerView = {
  phase: LoopPlusSchedulerPhase;
  seq: number;
  wake: boolean;
  wakeSeq: number;
  userMessageQueue: string[];
  running: LoopPlusExecutionRecord[];
  pending: LoopPlusExecutionRecord[];
  reportQueue?: LoopPlusReviewItem[];
  reviewQueue: LoopPlusReviewItem[];
  currentReview: LoopPlusReviewItem | null;
  visibleReviewCount: number;
  canComplete: boolean;
  blockers: LoopPlusCompletionBlocker[];
  dependencyBlocks?: LoopPlusDependencyBlock[];
};

/**
 * Host-owned integration contract. The scheduler never calls these methods and
 * never touches VS Code, a CLI, or disk. The host must launch only `started`,
 * wake the single main task on a new finish/report wake edge, and persist
 * snapshots itself. `maxConcurrency` is a required host policy; this kernel
 * does not invent a numeric cap or a launch delay. Write and conflict-group
 * overlap stay in loopParallel. A stopped parent stays stopped until
 * `resumeParent`; the host must not clear `snapshot.parentStopped` by hand.
 * `releaseUnstarted` returns reservations that have not actually started, and
 * `promotePending` is the only extra admission path. Hosts must not rewrite
 * `running`, `pending`, `seenAttempts`, or `parentStopped` on a snapshot.
 */
export type LoopPlusSchedulerHostContract = {
  maxConcurrency: number;
  launchAttempts: (attempts: readonly LoopPlusExecutionRecord[]) => void;
  wakeMainReviewer: (signal: { wakeSeq: number }) => void;
  persistSnapshot: (snapshot: LoopPlusSchedulerSnapshot) => void;
};

export type LoopPlusSchedulerOptions = {
  maxConcurrency?: number;
  snapshot?: unknown;
  requireAcceptedDependencies?: boolean;
};

function copyFailure(failure: LoopSubtaskFailure): LoopSubtaskFailure {
  return {
    code: failure.code,
    category: failure.category,
    retryDisposition: failure.retryDisposition,
    ...(failure.routeFingerprint ? { routeFingerprint: failure.routeFingerprint } : {}),
    ...(failure.providerEvent ? { providerEvent: failure.providerEvent } : {}),
    ...(failure.detail ? { detail: failure.detail } : {}),
  };
}

export function requiresLoopPlusAcceptedDependencies(task: { department?: unknown; departmentInvalid?: boolean }): boolean {
  return task.department !== undefined || task.departmentInvalid === true;
}

export type LoopPlusDispatchRejectionReason =
  | "invalid_spec"
  | "duplicate_attempt"
  | "active_subtask"
  | "duplicate_subtask"
  | "parent_stopped"
  | "completed"
  | "invalid_dependencies";

export type LoopPlusDispatchDecision = {
  subtaskId: string;
  attemptId: string;
  admission: "started" | "pending";
  block: LoopPlusConflictBlock | null;
  concurrencyBlocked: boolean;
  dependencyBlocks?: LoopPlusDependencyBlock[];
};

export type LoopPlusDispatchRejection = {
  subtaskId: string;
  attemptId: string;
  reason: LoopPlusDispatchRejectionReason;
  detail?: string;
};

export type LoopPlusDispatchResult = {
  decisions: LoopPlusDispatchDecision[];
  rejected: LoopPlusDispatchRejection[];
  started: LoopPlusExecutionRecord[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusFinishReason =
  | "applied"
  | "duplicate"
  | "stale_attempt"
  | "unknown_attempt"
  | "invalid_spec";

export type LoopPlusFinishInput = {
  subtaskId: string;
  attemptId: string;
  outcome: LoopPlusExecutionOutcome;
  detail?: string | null;
  failure?: LoopSubtaskFailure;
  orphaned?: boolean;
};

export type LoopPlusFinishResult = {
  applied: boolean;
  reason: LoopPlusFinishReason;
  eventId: string | null;
  item: LoopPlusReviewItem | null;
  wake: boolean;
  started: LoopPlusExecutionRecord[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusClaimReason =
  | "claimed"
  | "already_held"
  | "empty"
  | "parent_stopped"
  | "completed";

export type LoopPlusClaimResult = {
  ok: boolean;
  reason: LoopPlusClaimReason;
  item: LoopPlusReviewItem | null;
  view: LoopPlusSchedulerView;
};

export type LoopPlusSubmitReviewReason =
  | "submitted"
  | "mismatch"
  | "no_current"
  | "invalid_event"
  | "parent_stopped";

export type LoopPlusSubmitReviewResult = {
  ok: boolean;
  reason: LoopPlusSubmitReviewReason;
  followUp: LoopPlusReviewFollowUp;
  view: LoopPlusSchedulerView;
};

export type LoopPlusPrepareReviewBatchResult = {
  items: LoopPlusReviewItem[];
  dependencyBlocks: LoopPlusDependencyBlock[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusWaitResult = {
  action: LoopPlusWaitAction;
  view: LoopPlusSchedulerView;
};

export type LoopPlusCompleteResult = {
  ok: boolean;
  alreadyCompleted: boolean;
  blockers: LoopPlusCompletionBlocker[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusStopResult = {
  stopped: boolean;
  alreadyStopped: boolean;
  reason: "stopped" | "already_stopped" | "completed";
  view: LoopPlusSchedulerView;
};

export type LoopPlusRequeueResult = {
  requeued: boolean;
  item: LoopPlusReviewItem | null;
  view: LoopPlusSchedulerView;
};

export type LoopPlusResumeReason =
  | "resumed"
  | "not_stopped"
  | "completed"
  | "running_outstanding";

export type LoopPlusResumeResult = {
  ok: boolean;
  reason: LoopPlusResumeReason;
  started: LoopPlusExecutionRecord[];
  wake: boolean;
  view: LoopPlusSchedulerView;
};

export type LoopPlusReleaseResult = {
  released: LoopPlusExecutionRecord[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusPromoteResult = {
  started: LoopPlusExecutionRecord[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusUserMessageResult = {
  queued: boolean;
  depth: number;
  view: LoopPlusSchedulerView;
};

export type LoopPlusAckUserMessagesResult = {
  acked: string[];
  view: LoopPlusSchedulerView;
};

export type LoopPlusControlAction = "close" | "reprompt";

export type LoopPlusControlCommand = {
  subtaskId: string;
  action: LoopPlusControlAction;
  waitingRepair?: { attemptId: string; reason: string };
  replacement?: unknown;
};

export type LoopPlusControlReason =
  | "applied"
  | "invalid"
  | "not_open"
  | "conflict"
  | "parent_stopped"
  | "completed"
  | "duplicate_subtask"
  | "duplicate_attempt";

export type LoopPlusControlResult = {
  ok: boolean;
  reason: LoopPlusControlReason;
  rejectedSubtaskId?: string;
  closed: LoopPlusExecutionRecord[];
  started: LoopPlusExecutionRecord[];
  block: LoopPlusConflictBlock | null;
  view: LoopPlusSchedulerView;
};

export type LoopPlusScheduler = {
  readonly requireAcceptedDependencies: boolean;
  /** 更新准入容量；不取消已有预留，也不自行启动排队任务。 */
  updateMaxConcurrency: (value: number) => void;
  dispatch: (specs: readonly unknown[], options?: LoopPlusDispatchOptions) => LoopPlusDispatchResult;
  applyControls: (
    commands: readonly LoopPlusControlCommand[],
    options?: { dryRun?: boolean; deferPromotion?: boolean },
  ) => LoopPlusControlResult;
  finish: (input: LoopPlusFinishInput) => LoopPlusFinishResult;
  acknowledgeReports: (eventIds: readonly string[]) => boolean;
  resolveColdSplit: (eventId: string, decision: LoopPlusRecoveredSplitDecision) => boolean;
  claimNextReview: () => LoopPlusClaimResult;
  submitReview: (eventId: string) => LoopPlusSubmitReviewResult;
  submitReviewBatch: (
    eventIds: readonly string[],
    acceptance?: LoopPlusReviewAcceptance | readonly LoopPlusReviewVerdict[],
    verifiedBatch?: VerifiedCloneReviewBatch,
  ) => LoopPlusSubmitReviewResult;
  prepareReviewBatch: (maxItems: number, freezeForSubmission?: boolean) => LoopPlusPrepareReviewBatchResult;
  prepareQueuedReviewBatch: (maxItems: number, excludedEventIds?: readonly string[]) => LoopPlusPrepareReviewBatchResult;
  authorizeCloneReviewBatch: (eventIds: readonly string[]) => boolean;
  fallbackToMainReview: (expectedIds: readonly string[], splitEventIds?: readonly string[]) => string[] | undefined;
  wait: () => LoopPlusWaitResult;
  complete: () => LoopPlusCompleteResult;
  stopParent: () => LoopPlusStopResult;
  resumeParent: (recoverableAttemptIds?: ReadonlySet<string>) => LoopPlusResumeResult;
  restoreInterruptedReview: (record: Omit<LoopPlusExecutionRecord, "state">) => boolean;
  requeueCurrentReview: () => LoopPlusRequeueResult;
  enqueueUserMessage: (text: string) => LoopPlusUserMessageResult;
  ackUserMessages: (count: number) => LoopPlusAckUserMessagesResult;
  releaseUnstarted: (attemptIds: readonly string[], options?: { reconcileStopped?: boolean }) => LoopPlusReleaseResult;
  promotePending: () => LoopPlusPromoteResult;
  getCompletionBlockers: () => LoopPlusCompletionBlocker[];
  snapshot: () => LoopPlusSchedulerSnapshot;
  getDependencyBlocks: () => LoopPlusDependencyBlock[];
};

type ParsedSpec = {
  subtaskId: string;
  attemptId: string;
  requiresAcceptance?: boolean;
  title: string | null;
  conflictGroup: string | null;
  writeFiles: string[];
  dependsOn?: string[];
  routeFingerprint?: string;
};

type LoopPlusDispatchOptions = {
  afterReadyReviews?: boolean;
  deferPromotion?: boolean;
  splitChildren?: ReadonlyMap<string, readonly string[]>;
};

export function createLoopPlusScheduler(options: LoopPlusSchedulerOptions = {}): LoopPlusScheduler {
  const restored = options.snapshot === undefined ? null : readSnapshot(options.snapshot);
  let maxConcurrency: number;
  if (isPositiveInteger(options.maxConcurrency)) {
    maxConcurrency = options.maxConcurrency;
  } else if (restored) {
    maxConcurrency = restored.maxConcurrency;
  } else {
    throw new Error("Invalid Loop+ maxConcurrency");
  }
  let parentStopped = restored?.parentStopped ?? false;
  let completed = restored?.completed ?? false;
  let seq = restored?.seq ?? 0;
  let wakeSeq = restored?.wakeSeq ?? 0;
  let wakePending = restored?.wakePending ?? false;
  let running = restored?.running.map(copyExecution) ?? [];
  let pending = restored?.pending.map(copyExecution) ?? [];
  let reportQueue = restored?.reportQueue?.map(copyReview) ?? [];
  let reviewQueue = restored?.reviewQueue.map(copyReview) ?? [];
  let currentReview = restored?.currentReview ? copyReview(restored.currentReview) : null;
  let frozenCloneReviewEventIds = restored?.frozenCloneReviewEventIds;
  let queuedCloneReviewEventIds = restored?.queuedCloneReviewEventIds;
  let authorizedCloneReviewBatches = restored?.authorizedCloneReviewBatches?.map(ids => ids.slice()) ?? [];
  let seenAttempts = restored?.seenAttempts.map(copySeen) ?? [];
  let userMessageQueue = restored?.userMessageQueue.slice() ?? [];
  let routeCapabilityBlocks = restored?.routeCapabilityBlocks?.map(block => ({ ...block })) ?? [];
  normalizeWake();

  function updateMaxConcurrency(value: number): void {
    if (!isPositiveInteger(value)) {
      throw new Error("Invalid Loop+ maxConcurrency");
    }
    if (maxConcurrency !== value) {
      maxConcurrency = value;
      commit();
    }
  }

  function snapshot(): LoopPlusSchedulerSnapshot {
    const frozenPrefix = readFrozenCloneReviewPrefix(frozenCloneReviewEventIds, currentReview, reviewQueue);
    return {
      version: LOOP_PLUS_SCHEDULER_VERSION,
      // Grandfather ordinary reservations when the setting is lowered. Overflow
      // from repairs must never become extra capacity after a snapshot round trip.
      maxConcurrency: running.length <= maxConcurrency ? maxConcurrency
        : Math.max(maxConcurrency, ordinaryRunningCount(running, seenAttempts)),
      phase: phase(),
      parentStopped,
      completed,
      seq,
      wakeSeq,
      wakePending,
      userMessageQueue: userMessageQueue.slice(),
      running: running.map(copyExecution),
      pending: pending.map(copyExecution),
      ...(reportQueue.length > 0 ? { reportQueue: reportQueue.map(copyReview) } : {}),
      reviewQueue: reviewQueue.map(copyReview),
      currentReview: currentReview ? copyReview(currentReview) : null,
      ...(frozenPrefix ? { frozenCloneReviewEventIds: frozenPrefix } : {}),
      ...(queuedCloneReviewEventIds?.length ? { queuedCloneReviewEventIds: queuedCloneReviewEventIds.slice() } : {}),
      ...(authorizedCloneReviewBatches.length ? { authorizedCloneReviewBatches: authorizedCloneReviewBatches.map(ids => ids.slice()) } : {}),
      ...(routeCapabilityBlocks.length ? { routeCapabilityBlocks: routeCapabilityBlocks.map(block => ({ ...block })) } : {}),
      ...(pending.find(item => item.routeCapabilityHold)?.routeCapabilityHold
        ? { routeCapabilityHold: { ...pending.find(item => item.routeCapabilityHold)!.routeCapabilityHold! } } : {}),
      seenAttempts: seenAttempts.map(copySeen),
    };
  }

  function view(): LoopPlusSchedulerView {
    const blockers = completionBlockers();
    const current = currentReview ? copyReview(currentReview) : null;
    const queue = reviewQueue.map(copyReview);
    const dependencyBlocks = collectDependencyBlocks(pending);
    return {
      phase: phase(),
      seq,
      wake: visibleWake(),
      wakeSeq,
      userMessageQueue: userMessageQueue.slice(),
      running: running.map(copyExecution),
      pending: pending.map(copyExecution),
      ...(reportQueue.length > 0 ? { reportQueue: reportQueue.map(copyReview) } : {}),
      reviewQueue: queue,
      currentReview: current,
      visibleReviewCount: queue.length + (current ? 1 : 0),
      canComplete: blockers.length === 0,
      blockers,
      ...(dependencyBlocks.length > 0 ? { dependencyBlocks } : {}),
    };
  }

  function dispatch(specs: readonly unknown[], options?: LoopPlusDispatchOptions): LoopPlusDispatchResult {
    if (!Array.isArray(specs)) {
      throw new Error("Invalid Loop+ dispatch specs");
    }
    const decisions: LoopPlusDispatchDecision[] = [];
    const rejected: LoopPlusDispatchRejection[] = [];
    let accepted: Array<{ parsed: ParsedSpec; record: LoopPlusExecutionRecord }> = [];
    const repairs = new Map(seenAttempts.filter((item) => item.repairRequired).map((item) => [item.subtaskId, item]));
    const unplannedSplits = new Set(collectUnplannedRepairSplits(seenAttempts).map(item => item.subtaskId));
    const latestAttempts = knownLatestAttempts(seenAttempts);
    const candidateAttempts = new Set<string>();
    const candidateSubtasks = new Set<string>();
    for (const spec of specs) {
      const ids = rejectionIds(spec);
      const parsed = parseSpec(spec);
      if (!parsed || unplannedSplits.has(parsed.subtaskId) || latestAttempts.get(parsed.subtaskId)?.splitInto || repairs.get(parsed.subtaskId)?.repairParts
        || (parsed.requiresAcceptance === false && (repairs.has(parsed.subtaskId)
        || seenAttempts.some(item => item.subtaskId === parsed.subtaskId && item.acceptanceGate)))) {
        rejected.push({ ...ids, reason: "invalid_spec" });
        continue;
      }
      const duplicate = seenAttempts.find((item) => item.attemptId === parsed.attemptId);
      if (duplicate || candidateAttempts.has(parsed.attemptId)) {
        rejected.push({ ...ids, reason: "duplicate_attempt" });
        continue;
      }
      if (candidateSubtasks.has(parsed.subtaskId)) {
        rejected.push({ ...ids, reason: "duplicate_subtask" });
        continue;
      }
      let active = seenAttempts.find((item) => (
        item.subtaskId === parsed.subtaskId && !isSettledLoopPlusAttempt(item.disposition)
      ));
      if (active?.disposition === "open") {
        const held = pending.find(item => item.attemptId === active?.attemptId && item.routeCapabilityHold);
        if (held && parsed.routeFingerprint && held.routeFingerprint !== parsed.routeFingerprint) {
          pending = pending.filter(item => item.attemptId !== held.attemptId);
          active.disposition = "closed";
          active = undefined;
        }
      }
      if (active) {
        // 旧活动拒绝也占用本批逻辑 ID，同批后续相同 ID 才能记成 duplicate_subtask。
        candidateSubtasks.add(parsed.subtaskId);
        rejected.push({ ...ids, reason: "active_subtask" });
        continue;
      }
      if (parentStopped) {
        rejected.push({ ...ids, reason: "parent_stopped" });
        continue;
      }
      if (completed) {
        rejected.push({ ...ids, reason: "completed" });
        continue;
      }
      const latestFailure = [...seenAttempts].reverse().find(item => item.subtaskId === parsed.subtaskId && item.failure)?.failure;
      const routeBlock = checkLoopRouteCapability(routeCapabilityBlocks, {
        code: latestFailure?.code,
        routeFingerprint: parsed.routeFingerprint,
      });
      const routeCapabilityHold = routeBlock.allowed ? undefined : {
        reason: "awaiting_route_change" as const,
        code: routeBlock.code,
        routeFingerprint: routeBlock.routeFingerprint,
        sourceAttemptId: routeBlock.sourceAttemptId,
      };
      candidateAttempts.add(parsed.attemptId);
      candidateSubtasks.add(parsed.subtaskId);
      accepted.push({ parsed, record: { ...createExecution(parsed, "pending"), ...(routeCapabilityHold ? { routeCapabilityHold } : {}) } });
    }
    if (accepted.length === 0) {
      return { decisions, rejected, started: [], view: view() };
    }
    const splitChildren = options?.splitChildren;
    const gates = new Set<string>();
    const byId = new Map(accepted.map(({ parsed }) => [parsed.subtaskId, parsed]));
    for (const [sourceId, children] of splitChildren ?? []) {
      const source = repairs.get(sourceId);
      if (!source?.repairParts || source.repairParts.length !== children.length || new Set(children).size !== children.length
        || !children.every(id => byId.get(id)?.requiresAcceptance === true && !latestAttempts.has(id) && !gates.has(id))) {
        for (const { parsed } of accepted) rejected.push({
          subtaskId: parsed.subtaskId, attemptId: parsed.attemptId, reason: "invalid_dependencies",
          detail: "拆分返修须一次登记方案中的全部新任务，每项分别验收。",
        });
        return { decisions, rejected, started: [], view: view() };
      }
      children.forEach(id => gates.add(id));
      // Include the replacement edges in cycle validation before consuming the obligation.
      latestAttempts.set(sourceId, { ...source, splitInto: [...children] });
    }
    const allowPartial = !gates.size && accepted.some(({ parsed }) => repairs.has(parsed.subtaskId));
    while (accepted.length > 0) {
      const invalid = new Set<string>();
      const graphError = validateDependencyGraph(latestAttempts, accepted.map(({ parsed }) => parsed), invalid);
      if (!graphError) break;
      const invalidCandidates = allowPartial ? accepted.filter(({ parsed }) => invalid.has(parsed.subtaskId)) : [];
      const refused = new Set(invalidCandidates.length > 0 ? invalidCandidates : accepted);
      for (const { parsed } of refused) {
        rejected.push({ subtaskId: parsed.subtaskId, attemptId: parsed.attemptId, reason: "invalid_dependencies", detail: graphError });
      }
      accepted = accepted.filter((item) => !refused.has(item));
    }
    if (accepted.length === 0) return { decisions, rejected, started: [], view: view() };
    for (const [sourceId, children] of splitChildren ?? []) {
      const source = repairs.get(sourceId)!;
      source.splitInto = [...children];
      delete source.repairRequired;
      delete source.repairDispatch;
      delete source.repairOrder;
      latestAttempts.set(sourceId, source);
    }
    for (const { parsed, record } of accepted) {
      const acceptanceGate = gates.has(parsed.subtaskId) || latestAttempts.get(parsed.subtaskId)?.acceptanceGate;
      if (options?.afterReadyReviews && (currentReview || reviewQueue.length) && !acceptanceGate && !repairs.has(parsed.subtaskId)) {
        record.afterReadyReviews = true;
      }
      pending.push(record);
      seenAttempts.push({
        ...(acceptanceGate ? { acceptanceGate: true } : {}),
        subtaskId: parsed.subtaskId,
        attemptId: parsed.attemptId,
        disposition: "open",
        ...(parsed.requiresAcceptance !== undefined ? { requiresAcceptance: parsed.requiresAcceptance } : {}),
        ...(parsed.dependsOn !== undefined ? { dependsOn: parsed.dependsOn.slice() } : {}),
      });
      latestAttempts.set(parsed.subtaskId, seenAttempts[seenAttempts.length - 1]);
      const repair = repairs.get(parsed.subtaskId);
      if (repair) {
        seenAttempts[seenAttempts.length - 1].repairOfAttemptId = repair.attemptId;
        delete repair.repairRequired;
        delete repair.repairDispatch;
        delete repair.repairOrder;
      }
    }
    const started = options?.deferPromotion ? [] : promote(latestAttempts, false);
    const startedIds = new Set(started.map((item) => item.attemptId));
    for (const { record } of accepted) {
      if (startedIds.has(record.attemptId)) {
        decisions.push({
          subtaskId: record.subtaskId,
          attemptId: record.attemptId,
          admission: "started",
          block: null,
          concurrencyBlocked: false,
        });
        continue;
      }
      const explanation = explainPending(record.attemptId, latestAttempts);
      decisions.push({
        subtaskId: record.subtaskId,
        attemptId: record.attemptId,
        admission: "pending",
        block: explanation.block,
        concurrencyBlocked: explanation.concurrencyBlocked,
        ...(explanation.dependencyBlocks.length > 0 ? { dependencyBlocks: explanation.dependencyBlocks } : {}),
      });
    }
    commit();
    return { decisions, rejected, started, view: view() };
  }

  function finish(input: LoopPlusFinishInput): LoopPlusFinishResult {
    const subtaskId = typeof input?.subtaskId === "string" ? input.subtaskId.trim() : "";
    const attemptId = typeof input?.attemptId === "string" ? input.attemptId.trim() : "";
    const detailValid = input?.detail === undefined || input.detail === null || typeof input.detail === "string";
    if (!subtaskId || !attemptId || !isOutcome(input?.outcome) || !detailValid) {
      return finishResult("invalid_spec", false, null, null, false, []);
    }
    const eventId = buildLoopPlusFinishEventId(subtaskId, attemptId);
    const seen = seenAttempts.find((item) => item.attemptId === attemptId);
    if (!seen || seen.subtaskId !== subtaskId) {
      const subtaskKnown = seenAttempts.some((item) => item.subtaskId === subtaskId);
      return finishResult(subtaskKnown || seen ? "stale_attempt" : "unknown_attempt", false, eventId, null, false, []);
    }
    if (seen.disposition !== "open") {
      const newerOpen = seenAttempts.some((item) => (
        item.subtaskId === subtaskId && item.disposition === "open" && item.attemptId !== attemptId
      ));
      return finishResult(newerOpen ? "stale_attempt" : "duplicate", false, eventId, null, false, []);
    }
    running = running.filter((item) => item.attemptId !== attemptId);
    pending = pending.filter((item) => item.attemptId !== attemptId);
    seen.disposition = "finished";
    seen.outcome = input.outcome;
    if (input.failure) {
      seen.failure = copyFailure(input.failure);
      routeCapabilityBlocks = recordLoopRouteCapabilityFailure(routeCapabilityBlocks, input.failure, attemptId).map(block => ({ ...block }));
    }
    if (input.orphaned && seen.requiresAcceptance === false) seen.requiresAcceptance = true;
    const item: LoopPlusReviewItem = {
      eventId,
      subtaskId,
      attemptId,
      outcome: input.outcome,
      detail: typeof input.detail === "string" && input.detail.trim() ? input.detail.trim() : null,
      ...(input.failure ? { failure: copyFailure(input.failure) } : {}),
      acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
      ...(seen.requiresAcceptance === false ? {} : { acceptanceEvidenceVersion: 1 }),
    };
    if (seen.requiresAcceptance === false && input.outcome === "completed") {
      reportQueue.push(item);
      const wake = latchWake();
      const started = promote();
      commit();
      return finishResult("applied", true, eventId, item, wake, started);
    }
    reviewQueue.push(item);
    const openedReview = !currentReview && !parentStopped && !completed;
    if (openedReview) {
      currentReview = reviewQueue.shift() ?? null;
    }
    const wake = openedReview ? latchWake() : false;
    const started = input.orphaned ? [] : promote();
    commit();
    return finishResult("applied", true, eventId, item, wake, started);
  }

  function acknowledgeReports(eventIds: readonly string[]): boolean {
    if (parentStopped || completed || eventIds.length > reportQueue.length
      || !eventIds.every((id, index) => reportQueue[index].eventId === id)) return false;
    if (eventIds.length === 0) return true;
    const consumed = reportQueue.splice(0, eventIds.length);
    for (const item of consumed) {
      const seen = seenAttempts.find((entry) => entry.attemptId === item.attemptId);
      if (seen) seen.disposition = "reported";
    }
    normalizeWake();
    commit();
    return true;
  }

  function claimNextReview(): LoopPlusClaimResult {
    if (completed) {
      return { ok: false, reason: "completed", item: null, view: view() };
    }
    if (parentStopped) {
      return { ok: false, reason: "parent_stopped", item: null, view: view() };
    }
    if (currentReview) {
      const item = copyReview(currentReview);
      clearWake();
      return { ok: true, reason: "already_held", item, view: view() };
    }
    const next = reviewQueue.shift();
    if (!next) {
      return { ok: false, reason: "empty", item: null, view: view() };
    }
    currentReview = next;
    wakePending = false;
    commit();
    return { ok: true, reason: "claimed", item: copyReview(next), view: view() };
  }

  function resolveColdSplit(eventId: string, decision: LoopPlusRecoveredSplitDecision): boolean {
    if (parentStopped || completed) return false;
    const event = currentReview?.eventId === eventId ? currentReview : reviewQueue.find(item => item.eventId === eventId);
    const seen = event ? seenAttempts.find(item => item.attemptId === event.attemptId)
      : collectUnplannedRepairSplits(seenAttempts).find(item => buildLoopPlusFinishEventId(item.subtaskId, item.attemptId) === eventId);
    if (!seen || (event && (seen.disposition !== "finished"
      || (collectLoopPlusRepairRounds(seenAttempts).repairRoundByAttempt.get(seen.attemptId) ?? 0) < LOOP_PLUS_COLD_SPLIT_REPAIR_ROUND))) return false;
    if ("repairParts" in decision) {
      const parts = readLoopPlusRepairParts(decision.repairParts);
      if (!parts) return false;
      if (event) seen.disposition = "closed";
      seen.repairParts = parts;
      seen.repairRequired = true;
    } else {
      if (!decision.cancelReason.trim()) return false;
      if (event) {
        seen.disposition = "reviewed";
        recordReviewedAcceptance(seen, { eventId, acceptance: "cancelled", reason: decision.cancelReason,
          acceptancePolicyVersion: event.acceptancePolicyVersion, acceptanceEvidenceVersion: event.acceptanceEvidenceVersion });
      } else {
        seen.repairDiscardReason = decision.cancelReason.trim();
        delete seen.repairRequired;
        delete seen.repairDispatch;
        delete seen.repairOrder;
      }
    }
    frozenCloneReviewEventIds = frozenCloneReviewEventIds?.filter(id => id !== eventId);
    // A frozen dependent must be selected again against the replacement deliveries.
    if ("repairParts" in decision && frozenCloneReviewEventIds?.length) {
      const frozen = new Set(frozenCloneReviewEventIds);
      const latest = knownLatestAttempts(seenAttempts);
      if (seenAttempts.some(item => frozen.has(buildLoopPlusFinishEventId(item.subtaskId, item.attemptId))
        && item.dependsOn?.some(id => unmetSplitParts(latest.get(id), latest)?.includes(seen)))) frozenCloneReviewEventIds = undefined;
    }
    if (currentReview?.eventId === eventId) currentReview = reviewQueue.shift() ?? null;
    else reviewQueue = reviewQueue.filter(item => item.eventId !== eventId);
    normalizeWake();
    commit();
    return true;
  }

  function submitReview(eventId: string): LoopPlusSubmitReviewResult {
    return submitReviewBatch([eventId]);
  }

  function submitReviewBatch(
    eventIds: readonly string[],
    acceptance?: LoopPlusReviewAcceptance | readonly LoopPlusReviewVerdict[],
    verifiedBatch?: VerifiedCloneReviewBatch,
  ): LoopPlusSubmitReviewResult {
    if (!Array.isArray(eventIds) || eventIds.length === 0) {
      return { ok: false, reason: "invalid_event", followUp: followUp(), view: view() };
    }
    const ids: string[] = [];
    const seenIds = new Set<string>();
    for (const eventId of eventIds) {
      if (typeof eventId !== "string" || !eventId.trim()) {
        return { ok: false, reason: "invalid_event", followUp: followUp(), view: view() };
      }
      const normalized = eventId.trim();
      if (seenIds.has(normalized)) {
        return { ok: false, reason: "invalid_event", followUp: followUp(), view: view() };
      }
      seenIds.add(normalized);
      ids.push(normalized);
    }
    const alreadyReviewed = (eventId: string) => seenAttempts.some((item) => (
      item.disposition === "reviewed"
      && buildLoopPlusFinishEventId(item.subtaskId, item.attemptId) === eventId
    ));
    if (ids.every(alreadyReviewed)) {
      return { ok: true, reason: "submitted", followUp: followUp(), view: view() };
    }
    if (parentStopped) {
      return { ok: false, reason: "parent_stopped", followUp: followUp(), view: view() };
    }
    const frozenPrefix = readFrozenCloneReviewPrefix(frozenCloneReviewEventIds, currentReview, reviewQueue);
    const mismatch = (): LoopPlusSubmitReviewResult => ({ ok: false, reason: "mismatch", followUp: followUp(), view: view() });
    if (!currentReview) return { ok: false, reason: "no_current", followUp: followUp(), view: view() };
    const queue = [currentReview, ...reviewQueue];
    let accepted: LoopPlusReviewItem[];
    if (verifiedBatch) {
      if (!frozenPrefix || !Array.isArray(acceptance)
        || verifiedBatch.eventIds.length !== frozenPrefix.length || !frozenPrefix.every((id, index) => id === verifiedBatch.eventIds[index])) return mismatch();
      accepted = queue.slice(0, frozenPrefix.length).filter(item => seenIds.has(item.eventId));
      if (selectParallelReviewItems(accepted, seenAttempts).length !== accepted.length) return mismatch();
    } else {
      if (frozenPrefix && ids.length !== frozenPrefix.length) return mismatch();
      accepted = queue.slice(0, ids.length);
    }
    if (accepted.length !== ids.length || !accepted.every((item, index) => item.eventId === ids[index])) return mismatch();
    const batchPolicyVersion = currentReview.acceptancePolicyVersion ?? LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1;
    if (accepted.some(item => reviewPolicyVersion(item) !== batchPolicyVersion)) return mismatch();
    const verdicts = acceptanceByEvent(accepted, acceptance, batchPolicyVersion);
    if (verdicts === null) {
      return { ok: false, reason: "invalid_event", followUp: followUp(), view: view() };
    }
    // Validate the final outcome against committed history before mutating any row in the batch.
    const history = collectLoopPlusReviewHistory(accepted, seenAttempts);
    for (const [index, item] of accepted.entries()) {
      const verdict = verdicts?.get(item.eventId);
      const failed = verdict && verdict.acceptance !== "cancelled" && (verdict.acceptance === "failed" || outcomeBlocksAcceptancePass(item.outcome));
      const needsSplit = failed && requiresLoopPlusRepairSplit(history[index].priorAcceptanceFailures);
      if (Boolean(needsSplit) !== Boolean(verdict?.repairParts)
        || verdict?.repairParts && (verifiedBatch || !readLoopPlusRepairParts(verdict.repairParts))) {
        return { ok: false, reason: "invalid_event", followUp: followUp(), view: view() };
      }
    }
    let repairOrder = seenAttempts.reduce((max, item) => Math.max(max, item.repairOrder ?? 0), 0);
    for (const item of accepted) {
      const seen = seenAttempts.find((entry) => entry.attemptId === item.attemptId);
      if (seen) {
        seen.disposition = "reviewed";
        recordReviewedAcceptance(seen, verdicts?.get(item.eventId));
        if (verifiedBatch) {
          seen.parallelReviewed = true;
          if (seen.repairRequired) {
            seen.repairDispatch = "parallel";
            seen.repairOrder = ++repairOrder;
          }
        }
      }
    }
    currentReview = null;
    reviewQueue = queue.filter(item => !seenIds.has(item.eventId));
    authorizedCloneReviewBatches = authorizedCloneReviewBatches.filter(batch => !batch.some(id => seenIds.has(id)));
    frozenCloneReviewEventIds = undefined;
    if (verifiedBatch && frozenPrefix && accepted.length < frozenPrefix.length) {
      freezeMainReviewPrefix(reviewQueue.slice(0, frozenPrefix.length - accepted.length), verifiedBatch.splitEventIds);
    }
    if (!frozenCloneReviewEventIds && queuedCloneReviewEventIds?.length) {
      const nextIds = new Set(queuedCloneReviewEventIds);
      const next = reviewQueue.filter(item => nextIds.has(item.eventId));
      currentReview = next.shift() ?? null;
      reviewQueue = [...next, ...reviewQueue.filter(item => !nextIds.has(item.eventId))];
      frozenCloneReviewEventIds = queuedCloneReviewEventIds;
      queuedCloneReviewEventIds = undefined;
    }
    wakePending = false;
    if (reportQueue.length > 0) latchWake();
    commit();
    return { ok: true, reason: "submitted", followUp: followUp(), view: view() };
  }

  function freezeMainReviewPrefix(items: LoopPlusReviewItem[], splitEventIds?: readonly string[]): string[] {
    queuedCloneReviewEventIds = undefined;
    authorizedCloneReviewBatches = [];
    for (const item of items) {
      if (splitEventIds?.includes(item.eventId)) {
        item.splitReview = true;
        item.mainReviewOnly = true;
      }
    }
    // Only receipts validated against this frozen batch can advance a split ahead of its siblings.
    const ordered = items.slice().sort((left, right) => Number(!!right.splitReview) - Number(!!left.splitReview));
    const handedOff = new Set(ordered.map(item => item.eventId));
    currentReview = ordered[0];
    reviewQueue = [...ordered.slice(1), ...reviewQueue.filter(item => !handedOff.has(item.eventId))];
    const prefix = ordered.slice(0, LOOP_PLUS_ACCEPTANCE_BATCH_MAX);
    for (const item of prefix) item.mainReviewOnly = true;
    frozenCloneReviewEventIds = prefix.map(item => item.eventId);
    return frozenCloneReviewEventIds.slice();
  }

  function fallbackToMainReview(expectedIds: readonly string[], splitEventIds?: readonly string[]): string[] | undefined {
    const frozen = readFrozenCloneReviewPrefix(frozenCloneReviewEventIds, currentReview, reviewQueue);
    if (parentStopped || completed || !frozen || frozen.length !== expectedIds.length
      || !frozen.every((id, index) => id === expectedIds[index])) return;
    if (currentReview?.mainReviewOnly && frozen.length <= LOOP_PLUS_ACCEPTANCE_BATCH_MAX) return frozen;
    currentReview ??= reviewQueue.shift()!;
    const ids = freezeMainReviewPrefix([currentReview, ...reviewQueue.slice(0, frozen.length - 1)], splitEventIds);
    commit();
    return ids;
  }

  function prepareReviewBatch(maxItems: number, freezeForSubmission = false): LoopPlusPrepareReviewBatchResult {
    if (!Number.isSafeInteger(maxItems) || maxItems <= 0) {
      throw new RangeError("Invalid Loop+ review batch size");
    }
    const candidates = currentReview ? [currentReview, ...reviewQueue] : reviewQueue.slice();
    const frozenPrefix = readFrozenCloneReviewPrefix(frozenCloneReviewEventIds, currentReview, reviewQueue);
    const plan = frozenPrefix ? {
      items: candidates.slice(0, frozenPrefix.length), selectedEvents: new Set(frozenPrefix), dependencyBlocks: [],
    } : planReviewBatch(candidates, seenAttempts, maxItems);
    const shouldFreeze = !frozenPrefix && plan.items.length > 0 && freezeForSubmission;
    const batchPolicyVersion = plan.items[0]
      ? reviewPolicyVersion(plan.items[0])
      : currentReview
        ? reviewPolicyVersion(currentReview)
        : reviewQueue[0]
          ? reviewPolicyVersion(reviewQueue[0])
          : LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION;
    const selected = parentStopped || completed ? [] : plan.items.map((item) => ({
      ...item,
      acceptancePolicyVersion: batchPolicyVersion,
    }));
    if (!parentStopped && !completed) {
      const remainder = candidates.filter((item) => !plan.selectedEvents.has(item.eventId));
      const nextCurrent = selected[0] ?? null;
      const nextQueue: LoopPlusReviewItem[] = [...selected.slice(1), ...remainder];
      const changed = currentReview?.eventId !== nextCurrent?.eventId
        || !sameReviewEventOrder(reviewQueue, nextQueue);
      if (changed || shouldFreeze) {
        currentReview = nextCurrent ? copyReview(nextCurrent) : null;
        reviewQueue = nextQueue.map(copyReview);
        frozenCloneReviewEventIds = shouldFreeze ? selected.map(({ eventId }) => eventId) : frozenPrefix;
        wakePending = false;
        if (reportQueue.length > 0) latchWake();
        commit();
      }
    }
    return {
      items: selected.map(copyReview),
      dependencyBlocks: plan.dependencyBlocks.map((block) => ({ ...block })),
      view: view(),
    };
  }

  function prepareQueuedReviewBatch(maxItems: number, excludedEventIds: readonly string[] = []): LoopPlusPrepareReviewBatchResult {
    if (!Number.isSafeInteger(maxItems) || maxItems <= 0) throw new RangeError("Invalid Loop+ review batch size");
    const candidates = currentReview ? [currentReview, ...reviewQueue] : reviewQueue.slice();
    const held = new Set(frozenCloneReviewEventIds);
    const available = candidates.filter(item => !held.has(item.eventId));
    const plan = queuedCloneReviewEventIds
      ? { items: queuedCloneReviewEventIds.flatMap(id => available.filter(item => item.eventId === id)), dependencyBlocks: [] }
      : planReviewBatch(available.filter(item => !excludedEventIds.includes(item.eventId)), seenAttempts, Math.min(maxItems, CLONE_REVIEW_EVENT_MAX));
    const items = parentStopped || completed || !held.size ? [] : plan.items;
    if (items.length && !queuedCloneReviewEventIds) {
      queuedCloneReviewEventIds = items.map(item => item.eventId);
      const selected = new Set(queuedCloneReviewEventIds);
      const prefix = candidates.filter(item => held.has(item.eventId));
      const ordered = [...prefix, ...items, ...available.filter(item => !selected.has(item.eventId))];
      currentReview = ordered.shift() ?? null;
      reviewQueue = ordered;
      commit();
    }
    return { items: items.map(copyReview), dependencyBlocks: plan.dependencyBlocks.map(block => ({ ...block })), view: view() };
  }

  function authorizeCloneReviewBatch(eventIds: readonly string[]): boolean {
    const matches = (ids: readonly string[] | undefined) => !!ids?.length && ids.length === eventIds.length
      && ids.every((id, index) => id === eventIds[index]);
    if (parentStopped || completed || ![frozenCloneReviewEventIds, queuedCloneReviewEventIds].some(matches)) return false;
    if (!authorizedCloneReviewBatches.some(matches)) {
      authorizedCloneReviewBatches.push(eventIds.slice());
      commit();
    }
    return true;
  }

  function wait(): LoopPlusWaitResult {
    return { action: waitAction(phase()), view: view() };
  }

  function complete(): LoopPlusCompleteResult {
    if (completed) {
      return { ok: true, alreadyCompleted: true, blockers: [], view: view() };
    }
    const blockers = completionBlockers();
    if (blockers.length > 0) {
      return { ok: false, alreadyCompleted: false, blockers, view: view() };
    }
    completed = true;
    wakePending = false;
    commit();
    return { ok: true, alreadyCompleted: false, blockers: [], view: view() };
  }

  function stopParent(): LoopPlusStopResult {
    if (completed) {
      return { stopped: false, alreadyStopped: false, reason: "completed", view: view() };
    }
    if (parentStopped) {
      return { stopped: true, alreadyStopped: true, reason: "already_stopped", view: view() };
    }
    parentStopped = true;
    wakePending = false;
    commit();
    return { stopped: true, alreadyStopped: false, reason: "stopped", view: view() };
  }

  function resumeParent(recoverableAttemptIds?: ReadonlySet<string>): LoopPlusResumeResult {
    if (completed) {
      return { ok: false, reason: "completed", started: [], wake: false, view: view() };
    }
    if (!parentStopped) {
      return { ok: false, reason: "not_stopped", started: [], wake: false, view: view() };
    }
    if (running.some(attempt => !recoverableAttemptIds?.has(attempt.attemptId))) {
      return { ok: false, reason: "running_outstanding", started: [], wake: false, view: view() };
    }
    parentStopped = false;
    if (currentReview) {
      const held = currentReview;
      currentReview = null;
      if (!reviewQueue.some((queued) => queued.eventId === held.eventId)) {
        reviewQueue.unshift(held);
      }
    }
    const started = promote();
    wakePending = false;
    const wake = latchWake();
    commit();
    return { ok: true, reason: "resumed", started, wake, view: view() };
  }

  function restoreInterruptedReview(record: Omit<LoopPlusExecutionRecord, "state">): boolean {
    const restored = copyExecution({ ...record, state: "running" });
    const seen = knownLatestAttempts(seenAttempts).get(record.subtaskId);
    if (completed || seen?.attemptId !== record.attemptId || seen.disposition !== "finished" || seen.acceptance
      || (seen.outcome !== "stopped" && seen.outcome !== "unconfirmed") || findConflict(restored, running)) return false;
    const eventId = buildLoopPlusFinishEventId(record.subtaskId, record.attemptId);
    if (currentReview?.eventId !== eventId && !reviewQueue.some(item => item.eventId === eventId)) return false;
    if (currentReview?.eventId === eventId) currentReview = null;
    reviewQueue = reviewQueue.filter(item => item.eventId !== eventId);
    frozenCloneReviewEventIds = frozenCloneReviewEventIds?.filter(id => id !== eventId);
    queuedCloneReviewEventIds = queuedCloneReviewEventIds?.filter(id => id !== eventId);
    seen.disposition = "open";
    delete seen.outcome;
    if (record.requiresAcceptance === undefined) delete seen.requiresAcceptance;
    else seen.requiresAcceptance = record.requiresAcceptance;
    running.push(restored);
    commit();
    return true;
  }

  function releaseUnstarted(attemptIds: readonly string[], options?: { reconcileStopped?: boolean }): LoopPlusReleaseResult {
    if (completed || (parentStopped && !options?.reconcileStopped)) {
      return { released: [], view: view() };
    }
    const wanted = new Set<string>();
    for (const attemptId of attemptIds) {
      if (typeof attemptId !== "string") {
        continue;
      }
      const normalized = attemptId.trim();
      if (normalized) {
        wanted.add(normalized);
      }
    }
    if (wanted.size === 0) {
      return { released: [], view: view() };
    }
    const parked: LoopPlusExecutionRecord[] = [];
    const stillRunning: LoopPlusExecutionRecord[] = [];
    for (const record of running) {
      if (!wanted.has(record.attemptId)) {
        stillRunning.push(record);
        continue;
      }
      const pendingRecord = copyExecution(record);
      pendingRecord.state = "pending";
      parked.push(pendingRecord);
    }
    if (parked.length === 0) {
      return { released: [], view: view() };
    }
    running = stillRunning;
    pending = parked.concat(pending);
    commit();
    return { released: parked.map(copyExecution), view: view() };
  }

  function promotePending(): LoopPlusPromoteResult {
    const started = promote();
    if (started.length > 0) {
      commit();
    }
    return { started, view: view() };
  }

  function enqueueUserMessage(text: string): LoopPlusUserMessageResult {
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (!trimmed || parentStopped || completed) {
      return { queued: false, depth: userMessageQueue.length, view: view() };
    }
    userMessageQueue.push(trimmed);
    commit();
    return { queued: true, depth: userMessageQueue.length, view: view() };
  }

  function ackUserMessages(count: number): LoopPlusAckUserMessagesResult {
    if (!isNonNegativeInteger(count) || count <= 0 || userMessageQueue.length === 0) {
      return { acked: [], view: view() };
    }
    const acked = userMessageQueue.slice(0, count);
    userMessageQueue = userMessageQueue.slice(acked.length);
    if (acked.length > 0) {
      commit();
    }
    return { acked, view: view() };
  }

  function requeueCurrentReview(): LoopPlusRequeueResult {
    if (!currentReview) {
      return { requeued: false, item: null, view: view() };
    }
    const item = currentReview;
    currentReview = null;
    if (!reviewQueue.some((queued) => queued.eventId === item.eventId)) {
      reviewQueue.unshift(item);
    }
    latchWake();
    commit();
    return { requeued: true, item: copyReview(item), view: view() };
  }

  function promote(latestAttempts?: ReadonlyMap<string, LoopPlusSeenAttempt> | null, reserveOutstandingRepairs = true): LoopPlusExecutionRecord[] {
    if (parentStopped || completed) {
      return [];
    }
    if (!pending.length) return [];
    const latest = latestAttempts ?? knownLatestAttempts(seenAttempts);
    const { repairRoundByAttempt } = collectLoopPlusRepairRounds(seenAttempts);
    const isRepair = (record: LoopPlusExecutionRecord) => repairRoundByAttempt.has(record.attemptId);
    // Stable within each group. Split children are new deliveries and use normal capacity.
    const priority = (record: LoopPlusExecutionRecord) => latest.get(record.subtaskId)?.acceptanceGate ? 0 : isRepair(record) ? 1 : 2;
    const candidates = pending.slice().sort((a, b) => priority(a) - priority(b));
    const started: LoopPlusExecutionRecord[] = [];
    const active = [...running];
    const obligations = reserveOutstandingRepairs && seenAttempts.some(item => item.repairRequired);
    const reviewFirst = candidates.some(item => item.afterReadyReviews) && (currentReview || reviewQueue.length > 0)
      && planReviewBatch(currentReview ? [currentReview, ...reviewQueue] : reviewQueue, seenAttempts, 1).items.length > 0;
    for (const candidate of candidates) {
      if (candidate.routeCapabilityHold) continue;
      if (candidate.afterReadyReviews && reviewFirst) continue;
      const dependencies = candidate.dependsOn ?? [];
      if (dependencies.length && !dependencySatisfied(dependencies, latest)) continue;
      // A verdict may have been saved immediately before a restart. Register its
      // repair first so ordinary work cannot take its write scope in the meantime.
      if (!isRepair(candidate) && (active.length >= maxConcurrency || (obligations && !latest.get(candidate.subtaskId)?.acceptanceGate))) continue;
      if (findConflict(candidate, active)) continue;
      const record = { ...candidate, state: "running" as const };
      delete record.afterReadyReviews;
      started.push(record);
      active.push(record);
    }
    if (started.length) {
      const ids = new Set(started.map(item => item.attemptId));
      pending = pending.filter(item => !ids.has(item.attemptId));
      running = active;
    }
    return started.map(copyExecution);
  }

  function explainPending(
    attemptId: string,
    latestAttempts?: ReadonlyMap<string, LoopPlusSeenAttempt> | null,
  ): { block: LoopPlusConflictBlock | null; concurrencyBlocked: boolean; dependencyBlocks: LoopPlusDependencyBlock[] } {
    const candidate = pending.find((item) => item.attemptId === attemptId);
    if (!candidate) {
      return { block: null, concurrencyBlocked: false, dependencyBlocks: [] };
    }
    const dependencyBlocks = dependencyBlocksFor(candidate, latestAttempts);
    const runningConflict = findConflict(candidate, running);
    if (runningConflict) {
      return { block: runningConflict, concurrencyBlocked: false, dependencyBlocks };
    }
    return { block: null, concurrencyBlocked: running.length >= maxConcurrency
      && !collectLoopPlusRepairRounds(seenAttempts).repairRoundByAttempt.has(attemptId), dependencyBlocks };
  }

  function getDependencyBlocks(): LoopPlusDependencyBlock[] {
    return collectDependencyBlocks(pending);
  }

  function collectDependencyBlocks(candidates: readonly LoopPlusExecutionRecord[]): LoopPlusDependencyBlock[] {
    const latest = dependencyIndexFor(candidates);
    return candidates.flatMap((candidate) => dependencyBlocksFor(candidate, latest));
  }

  function dependencyIndexFor(candidates: readonly LoopPlusExecutionRecord[]): ReadonlyMap<string, LoopPlusSeenAttempt> | null {
    return candidates.some((candidate) => (candidate.dependsOn?.length ?? 0) > 0)
      ? knownLatestAttempts(seenAttempts)
      : null;
  }

  function dependencyBlocksFor(
    candidate: LoopPlusExecutionRecord,
    latest: ReadonlyMap<string, LoopPlusSeenAttempt> | null = null,
  ): LoopPlusDependencyBlock[] {
    const blocks: LoopPlusDependencyBlock[] = [];
    const latestIndex = latest ?? (candidate.dependsOn?.length ? knownLatestAttempts(seenAttempts) : null);
    for (const dependencyId of candidate.dependsOn ?? []) {
      const dependency = latestIndex?.get(dependencyId);
      const parts = latestIndex && unmetSplitParts(dependency, latestIndex);
      if (parts) {
        for (const part of parts) blocks.push({
          subtaskId: candidate.subtaskId, attemptId: candidate.attemptId, dependencyId: part.subtaskId,
          dependencyAttemptId: part.attemptId, reason: dependencyBlockReason(part),
        });
        continue;
      }
      if (dependency && isDependencySatisfied(dependency)) continue;
      blocks.push({
        subtaskId: candidate.subtaskId,
        attemptId: candidate.attemptId,
        dependencyId,
        dependencyAttemptId: dependency?.attemptId ?? null,
        reason: dependency ? dependencyBlockReason(dependency) : "execution_pending",
      });
    }
    return blocks;
  }

  function dependencySatisfied(
    dependencies: readonly string[],
    latest: ReadonlyMap<string, LoopPlusSeenAttempt>,
  ): boolean {
    return dependencies.every((id) => {
      const attempt = latest.get(id);
      const parts = unmetSplitParts(attempt, latest);
      if (parts) return parts.length === 0;
      return !!attempt && isDependencySatisfied(attempt);
    });
  }

  function isDependencySatisfied(attempt: LoopPlusSeenAttempt): boolean {
    if (attempt.outcome !== "completed" || attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return false;
    if (attempt.acceptanceGate || attempt.repairParts) return attempt.acceptance === "passed";
    if (!options.requireAcceptedDependencies) return true;
    return (attempt.disposition === "reviewed" && attempt.acceptance === "passed")
      || (attempt.requiresAcceptance === false && attempt.disposition === "reported");
  }

  function latchWake(): boolean {
    if (parentStopped || completed || wakePending || (!currentReview && reviewQueue.length === 0 && reportQueue.length === 0)) {
      return false;
    }
    wakePending = true;
    wakeSeq += 1;
    return true;
  }

  function clearWake(): void {
    if (!wakePending) {
      return;
    }
    wakePending = false;
    commit();
  }

  function normalizeWake(): void {
    if (parentStopped || completed || (!currentReview && reviewQueue.length === 0 && reportQueue.length === 0)) {
      wakePending = false;
    }
  }

  function visibleWake(): boolean {
    return wakePending
      && !parentStopped
      && !completed
      && (currentReview !== null || reviewQueue.length > 0 || reportQueue.length > 0);
  }

  function phase(): LoopPlusSchedulerPhase {
    if (completed) {
      return "completed";
    }
    if (parentStopped) {
      return "stopped";
    }
    if (currentReview) {
      return "reviewing";
    }
    if (reviewQueue.length > 0) {
      return "review_ready";
    }
    if (reportQueue.length > 0 || running.length > 0 || pending.length > 0) {
      return "waiting";
    }
    return "idle";
  }

  function completionBlockers(): LoopPlusCompletionBlocker[] {
    const blockers: LoopPlusCompletionBlocker[] = [];
    if (completed) {
      blockers.push("completed");
    }
    if (parentStopped) {
      blockers.push("parent_stopped");
    }
    if (running.length > 0) {
      blockers.push("running");
    }
    if (pending.length > 0) {
      blockers.push("pending");
    }
    if (reportQueue.length > 0) {
      blockers.push("report_queue");
    }
    if (seenAttempts.some((item) => item.repairRequired)) {
      blockers.push("repair_required");
    }
    if (reviewQueue.length > 0) {
      blockers.push("review_queue");
    }
    if (currentReview) {
      blockers.push("current_review");
    }
    if (userMessageQueue.length > 0) {
      blockers.push("user_messages");
    }
    return blockers;
  }

  function followUp(): LoopPlusReviewFollowUp {
    if (completed) {
      return "may_complete";
    }
    if (parentStopped) {
      return "stopped";
    }
    if (currentReview || reviewQueue.length > 0) {
      return "claim_next";
    }
    if (running.length > 0 || pending.length > 0) {
      return "wait";
    }
    return "may_complete";
  }

  function commit(): void {
    frozenCloneReviewEventIds = readFrozenCloneReviewPrefix(frozenCloneReviewEventIds, currentReview, reviewQueue);
    const queued = (currentReview ? [currentReview, ...reviewQueue] : reviewQueue).slice(frozenCloneReviewEventIds?.length ?? 0);
    queuedCloneReviewEventIds = frozenCloneReviewEventIds
      ? readFrozenCloneReviewPrefix(queuedCloneReviewEventIds, null, queued) : undefined;
    authorizedCloneReviewBatches = authorizedCloneReviewBatches.filter(batch =>
      [frozenCloneReviewEventIds, queuedCloneReviewEventIds].some(ids => ids?.length === batch.length
        && ids.every((id, index) => id === batch[index])));
    seq += 1;
  }

  function finishResult(
    reason: LoopPlusFinishReason,
    applied: boolean,
    eventId: string | null,
    item: LoopPlusReviewItem | null,
    wake: boolean,
    started: LoopPlusExecutionRecord[],
  ): LoopPlusFinishResult {
    return {
      applied,
      reason,
      eventId,
      item: item ? copyReview(item) : null,
      wake,
      started,
      view: view(),
    };
  }

  function applyControls(
    commands: readonly LoopPlusControlCommand[],
    options?: { dryRun?: boolean; deferPromotion?: boolean },
  ): LoopPlusControlResult {
    const dryRun = options?.dryRun === true;
    const rejected = (
      reason: LoopPlusControlReason,
      block: LoopPlusConflictBlock | null = null,
      rejectedSubtaskId?: string,
    ): LoopPlusControlResult => ({
      ok: false,
      reason,
      ...(rejectedSubtaskId ? { rejectedSubtaskId } : {}),
      closed: [],
      started: [],
      block,
      view: view(),
    });
    if (completed) {
      return rejected("completed");
    }
    if (parentStopped) {
      return rejected("parent_stopped");
    }
    if (!Array.isArray(commands) || commands.length === 0) {
      return rejected("invalid");
    }
    const seenSubtasks = new Set<string>();
    const discardedRepairs = new Map<LoopPlusSeenAttempt, string>();
    const planned: Array<{
      attemptId: string;
      replacement: ParsedSpec | null;
    }> = [];
    for (const command of commands) {
      const subtaskId = typeof command?.subtaskId === "string" ? command.subtaskId.trim() : "";
      if (!subtaskId || seenSubtasks.has(subtaskId)) {
        return rejected(subtaskId ? "duplicate_subtask" : "invalid", null, subtaskId);
      }
      if (command.action !== "close" && command.action !== "reprompt") {
        return rejected("invalid");
      }
      seenSubtasks.add(subtaskId);
      if (command.waitingRepair) {
        const { attemptId, reason } = command.waitingRepair;
        if (command.action !== "close" || !reason.trim()) return rejected("invalid", null, subtaskId);
        const source = seenAttempts.find(item => item.subtaskId === subtaskId && item.attemptId === attemptId
          && item.repairRequired && item.repairDispatch === "main");
        if (!source) return rejected("not_open", null, subtaskId);
        discardedRepairs.set(source, reason.trim());
        continue;
      }
      const open = seenAttempts.find((item) => item.subtaskId === subtaskId && item.disposition === "open");
      const record = running.concat(pending).find((item) => (
        item.subtaskId === subtaskId && item.attemptId === open?.attemptId
      ));
      if (!open || !record) {
        return rejected("not_open", null, subtaskId);
      }
      let replacement: ParsedSpec | null = null;
      if (command.action === "reprompt") {
        replacement = parseSpec(command.replacement);
        if (!replacement || replacement.subtaskId !== subtaskId || open.acceptanceGate && replacement.requiresAcceptance === false) {
          return rejected("invalid", null, subtaskId);
        }
        if (isRecord(command.replacement) && command.replacement.dependsOn === undefined) {
          replacement.dependsOn = open.dependsOn?.slice();
        }
        const duplicate = seenAttempts.some((item) => item.attemptId === replacement?.attemptId)
          || planned.some((item) => item.replacement?.attemptId === replacement?.attemptId);
        if (duplicate) {
          return rejected("duplicate_attempt", null, subtaskId);
        }
      }
      planned.push({ attemptId: open.attemptId, replacement });
    }
    const removed = new Set(planned.map((item) => item.attemptId));
    const survivors = running.concat(pending).filter((item) => !removed.has(item.attemptId));
    const admitted: ParsedSpec[] = [];
    for (const item of planned) {
      if (!item.replacement) {
        continue;
      }
      const candidate = createExecution(item.replacement, "pending");
      const others = survivors.concat(admitted.map((spec) => createExecution(spec, "pending")));
      const block = findConflict(candidate, others);
      if (block) {
        return rejected("conflict", block, candidate.subtaskId);
      }
      admitted.push(item.replacement);
    }
    const dependencyError = validateDependencyGraph(knownLatestAttempts(seenAttempts), admitted);
    if (dependencyError) {
      return rejected("invalid");
    }
    if (dryRun) {
      return {
        ok: true,
        reason: "applied",
        closed: [],
        started: [],
        block: null,
        view: view(),
      };
    }
    for (const [source, reason] of discardedRepairs) {
      delete source.repairRequired;
      delete source.repairDispatch;
      delete source.repairOrder;
      source.repairDiscardReason = reason;
    }
    const closed = running.concat(pending)
      .filter((item) => removed.has(item.attemptId))
      .map(copyExecution);
    running = running.filter((item) => !removed.has(item.attemptId));
    pending = pending.filter((item) => !removed.has(item.attemptId));
    for (const item of planned) {
      const seen = seenAttempts.find((entry) => entry.attemptId === item.attemptId);
      if (seen) {
        seen.disposition = "closed";
        seen.outcome = "stopped";
      }
    }
    const replacedAttemptIdByReplacement = new Map(planned.flatMap((item) => (
      item.replacement ? [[item.replacement.attemptId, item.attemptId] as const] : []
    )));
    for (const spec of admitted) {
      pending.push(createExecution(spec, "pending"));
      const replacesAttemptId = replacedAttemptIdByReplacement.get(spec.attemptId);
      seenAttempts.push({
        subtaskId: spec.subtaskId,
        attemptId: spec.attemptId,
        disposition: "open",
        ...(spec.requiresAcceptance !== undefined ? { requiresAcceptance: spec.requiresAcceptance } : {}),
        ...(spec.dependsOn !== undefined ? { dependsOn: spec.dependsOn.slice() } : {}),
        ...(replacesAttemptId ? { replacesAttemptId } : {}),
        ...(seenAttempts.find(item => item.attemptId === replacesAttemptId)?.acceptanceGate ? { acceptanceGate: true } : {}),
      });
    }
    const started = options?.deferPromotion ? [] : promote();
    commit();
    return {
      ok: true,
      reason: "applied",
      closed,
      started,
      block: null,
      view: view(),
    };
  }

  return {
    get requireAcceptedDependencies() { return Boolean(options.requireAcceptedDependencies); },
    updateMaxConcurrency,
    dispatch,
    applyControls,
    finish,
    claimNextReview,
    submitReview,
    submitReviewBatch,
    resolveColdSplit,
    prepareReviewBatch,
    prepareQueuedReviewBatch,
    authorizeCloneReviewBatch,
    fallbackToMainReview,
    wait,
    complete,
    stopParent,
    resumeParent,
    restoreInterruptedReview,
    requeueCurrentReview,
    enqueueUserMessage,
    ackUserMessages,
    releaseUnstarted,
    promotePending,
    acknowledgeReports,
    getCompletionBlockers: completionBlockers,
    getDependencyBlocks,
    snapshot,
  };
}

function parseSpec(value: unknown): ParsedSpec | null {
  if (!isRecord(value)) {
    return null;
  }
  const subtaskId = typeof value.subtaskId === "string" ? value.subtaskId.trim() : "";
  const attemptId = typeof value.attemptId === "string" ? value.attemptId.trim() : "";
  if (!subtaskId || !attemptId) {
    return null;
  }
  if (value.requiresAcceptance !== undefined && typeof value.requiresAcceptance !== "boolean") return null;
  const dependsOn = readLoopPlusDependsOn(value.dependsOn, subtaskId);
  if (dependsOn === null) return null;
  return {
    subtaskId,
    attemptId,
    ...(value.requiresAcceptance !== undefined ? { requiresAcceptance: value.requiresAcceptance } : {}),
    title: cleanText(value.title),
    conflictGroup: cleanText(value.conflictGroup),
    writeFiles: normalizeLoopWriteFiles(value.writeFiles),
    ...(dependsOn.length > 0 ? { dependsOn } : {}),
    ...(typeof value.routeFingerprint === "string" && value.routeFingerprint.trim() ? { routeFingerprint: value.routeFingerprint.trim() } : {}),
  };
}

function rejectionIds(value: unknown): { subtaskId: string; attemptId: string } {
  if (!isRecord(value)) {
    return { subtaskId: "", attemptId: "" };
  }
  return {
    subtaskId: typeof value.subtaskId === "string" ? value.subtaskId.trim() : "",
    attemptId: typeof value.attemptId === "string" ? value.attemptId.trim() : "",
  };
}

function createExecution(spec: ParsedSpec, state: LoopPlusExecutionState): LoopPlusExecutionRecord {
  return {
    subtaskId: spec.subtaskId,
    attemptId: spec.attemptId,
    ...(spec.requiresAcceptance !== undefined ? { requiresAcceptance: spec.requiresAcceptance } : {}),
    title: spec.title,
    conflictGroup: spec.conflictGroup,
    writeFiles: spec.writeFiles.slice(),
    ...(spec.dependsOn !== undefined ? { dependsOn: spec.dependsOn.slice() } : {}),
    ...(spec.routeFingerprint ? { routeFingerprint: spec.routeFingerprint } : {}),
    state,
  };
}

function waitAction(current: LoopPlusSchedulerPhase): LoopPlusWaitAction {
  switch (current) {
    case "reviewing":
    case "review_ready":
      return "review";
    case "waiting":
      return "wait";
    case "idle":
      return "idle";
    case "stopped":
      return "stopped";
    case "completed":
      return "completed";
    default: {
      const unexpected: never = current;
      throw new Error(`Unexpected Loop+ phase: ${unexpected}`);
    }
  }
}

/** Preview the same dependency- and policy-ordered events that prepareReviewBatch can freeze. */
export function previewCloneReviewItems(snapshot: LoopPlusSchedulerSnapshot): LoopPlusReviewItem[] {
  return selectCloneReviewPreview(snapshot, CLONE_REVIEW_EVENT_MAX);
}

function sameReviewEventOrder(left: readonly LoopPlusReviewItem[], right: readonly LoopPlusReviewItem[]): boolean {
  return left.length === right.length && left.every((item, index) => item.eventId === right[index].eventId);
}

function reviewPolicyVersion(item: LoopPlusReviewItem): LoopPlusAcceptancePolicyVersion {
  return item.acceptancePolicyVersion ?? LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1;
}

function dependencyBlockReason(attempt: LoopPlusSeenAttempt): LoopPlusDependencyBlock["reason"] {
  if (attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return "closed";
  if (attempt.outcome === "failed" || attempt.outcome === "stopped"
    || (attempt.disposition === "reviewed" && attempt.acceptance === "failed")) return "failed";
  if (attempt.disposition === "open") return "execution_pending";
  if (attempt.requiresAcceptance === false) return "report_pending";
  return "review_pending";
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** 执行失败或停止时，缺省填入的返工句。调用方不得改写这句原文。 */
export const LOOP_PLUS_FAILED_EXECUTION_REPAIR_GUIDANCE =
  "检查本任务实际产物，完成尚未交付的部分并运行针对性复验。";

export type LoopPlusFailedExecutionAcceptanceEffect =
  | { effect: "reject_decision"; reasonCode: "state.review_batch.failed_cannot_pass" }
  | {
      effect: "coerce_verdict";
      acceptance: "failed";
      repairRequired: true;
      verdictRepairGuidance: string;
      reportRepairGuidance: string;
      reason: string;
      reportReason: string;
      failureDetail: string;
      failureCheck: string;
    }
  | { effect: "invalid_submission" }
  | {
      effect: "record";
      acceptance: LoopPlusReviewAcceptance;
      /** 为 true 时，只有 recordReviewedAcceptance 把 unconfirmed 写成 completed。 */
      promoteUnconfirmedToCompleted: boolean;
      dropRepairGuidance: boolean;
      repairRequired: boolean;
    }
  | { effect: "unchanged" };

export type LoopPlusFailedExecutionAcceptanceInput = {
  stage:
    | "decision_evidence"
    | "apply_decision"
    | "submit_review"
    | "ready_completion"
    | "scheduler_submission"
    | "persist";
  policyVersion?: LoopPlusAcceptancePolicyVersion;
  outcome?: LoopPlusExecutionOutcome;
  declaredAcceptance?: LoopPlusReviewAcceptance;
  bareBatchAcceptance?: boolean;
  checksAllPassed?: boolean;
  repairGuidance?: string;
  reportRepairGuidance?: string;
  decisionStatus?: string;
  stepKind?: string;
  events?: readonly { outcome?: LoopPlusExecutionOutcome; reviewAcceptance?: LoopPlusReviewAcceptance }[];
  reason?: string;
  reviewReason?: string;
  eventDetail?: string;
};

function outcomeBlocksAcceptancePass(outcome: string | undefined): boolean {
  return outcome === "failed" || outcome === "stopped";
}

function recordedAcceptance(
  acceptance: LoopPlusReviewAcceptance,
  options: { promoteUnconfirmedToCompleted?: boolean; dropRepairGuidance?: boolean; repairRequired?: boolean } = {},
): LoopPlusFailedExecutionAcceptanceEffect {
  return {
    effect: "record",
    acceptance,
    promoteUnconfirmedToCompleted: options.promoteUnconfirmedToCompleted === true,
    dropRepairGuidance: options.dropRepairGuidance === true,
    repairRequired: options.repairRequired === true,
  };
}

/**
 * 失败或停止的执行能不能记成验收通过。
 * 协议拒绝、提交改写、调度拒绝和落盘各自返回，不能并成一种后果。
 */
export function classifyLoopPlusFailedExecutionAcceptance(
  input: LoopPlusFailedExecutionAcceptanceInput,
): LoopPlusFailedExecutionAcceptanceEffect {
  switch (input.stage) {
    case "decision_evidence":
      return classifyDecisionEvidence(input);
    case "apply_decision":
      return classifyApplyDecision(input);
    case "submit_review":
      return classifySubmitReview(input);
    case "ready_completion":
      return classifyReadyCompletion(input);
    case "scheduler_submission":
      return classifySchedulerSubmission(input);
    case "persist":
      return classifyPersist(input);
    default:
      return { effect: "unchanged" };
  }
}

function classifyDecisionEvidence(input: LoopPlusFailedExecutionAcceptanceInput): LoopPlusFailedExecutionAcceptanceEffect {
  const declared = input.declaredAcceptance ?? "passed";
  if (!usesLoopPlusAcceptanceCriteria(input.policyVersion) || declared === "cancelled") return recordedAcceptance(declared);
  const acceptance = input.checksAllPassed && !outcomeBlocksAcceptancePass(input.outcome) ? "passed" : "failed";
  return recordedAcceptance(acceptance, { dropRepairGuidance: acceptance === "passed" });
}

function classifyApplyDecision(input: LoopPlusFailedExecutionAcceptanceInput): LoopPlusFailedExecutionAcceptanceEffect {
  if (input.stepKind !== "review" || input.decisionStatus !== "accept" && input.decisionStatus !== "completed") {
    return { effect: "unchanged" };
  }
  const blocked = (input.events ?? []).some((event) => outcomeBlocksAcceptancePass(event.outcome)
    && (input.decisionStatus === "completed" || event.reviewAcceptance === "passed"));
  return blocked
    ? { effect: "reject_decision", reasonCode: "state.review_batch.failed_cannot_pass" }
    : { effect: "unchanged" };
}

function classifySubmitReview(input: LoopPlusFailedExecutionAcceptanceInput): LoopPlusFailedExecutionAcceptanceEffect {
  if (!outcomeBlocksAcceptancePass(input.outcome) || input.declaredAcceptance === "cancelled") {
    return { effect: "unchanged" };
  }
  const detail = input.eventDetail ?? "";
  return {
    effect: "coerce_verdict",
    acceptance: "failed",
    repairRequired: true,
    verdictRepairGuidance: input.repairGuidance ?? LOOP_PLUS_FAILED_EXECUTION_REPAIR_GUIDANCE,
    reportRepairGuidance: input.reportRepairGuidance ?? LOOP_PLUS_FAILED_EXECUTION_REPAIR_GUIDANCE,
    reason: input.reason ?? `${detail}，必须修复并复验。`,
    reportReason: input.reviewReason ?? detail,
    failureDetail: detail,
    failureCheck: loopPlusExecutionFailureCheck(input.policyVersion),
  };
}

function classifyReadyCompletion(input: LoopPlusFailedExecutionAcceptanceInput): LoopPlusFailedExecutionAcceptanceEffect {
  if (outcomeBlocksAcceptancePass(input.outcome)) {
    return { effect: "reject_decision", reasonCode: "state.review_batch.failed_cannot_pass" };
  }
  return recordedAcceptance("passed", { promoteUnconfirmedToCompleted: input.outcome === "unconfirmed" });
}

function classifySchedulerSubmission(input: LoopPlusFailedExecutionAcceptanceInput): LoopPlusFailedExecutionAcceptanceEffect {
  const current = usesLoopPlusAcceptanceCriteria(input.policyVersion);
  if (input.bareBatchAcceptance) {
    if (current) return { effect: "invalid_submission" };
    const acceptance = input.declaredAcceptance === "failed" ? "failed" : "passed";
    return recordedAcceptance(acceptance, { repairRequired: acceptance === "failed" });
  }
  const declared = input.declaredAcceptance;
  if (declared !== "passed" && declared !== "failed" && declared !== "cancelled") {
    return { effect: "invalid_submission" };
  }
  const acceptance = declared === "cancelled"
    ? "cancelled"
    : current
      ? outcomeBlocksAcceptancePass(input.outcome) || !input.checksAllPassed ? "failed" : "passed"
      : declared;
  if (current && acceptance === "failed" && !input.repairGuidance) return { effect: "invalid_submission" };
  return recordedAcceptance(acceptance, { dropRepairGuidance: acceptance === "passed" });
}

function classifyPersist(input: LoopPlusFailedExecutionAcceptanceInput): LoopPlusFailedExecutionAcceptanceEffect {
  const declared = input.declaredAcceptance;
  if (declared === "cancelled") return recordedAcceptance("cancelled");
  if (declared !== "passed" && declared !== "failed") return { effect: "unchanged" };
  const acceptance = declared === "failed" || outcomeBlocksAcceptancePass(input.outcome) ? "failed" : "passed";
  return recordedAcceptance(acceptance, {
    promoteUnconfirmedToCompleted: acceptance === "passed" && input.outcome === "unconfirmed",
    repairRequired: acceptance === "failed",
  });
}

export function markLoopPlusExecutionCheckFailed(check: {
  name: string;
  passed: boolean;
  detail?: string;
  criteria?: LoopPlusAcceptanceCriterionResult[];
}, detail: string, failureCheck: string): {
  name: string;
  passed: boolean;
  detail?: string;
  criteria?: LoopPlusAcceptanceCriterionResult[];
} {
  if (check.name !== failureCheck) return check;
  let failedHighCriterion = false;
  const criteria = check.criteria?.map((criterion) => {
    if (criterion.priority !== "high" || failedHighCriterion) return criterion;
    failedHighCriterion = true;
    return { ...criterion, passed: false, detail };
  });
  return {
    ...check,
    passed: criteria ? deriveLoopPlusAcceptanceItemPassed(criteria) : false,
    detail,
    ...(criteria ? { criteria } : {}),
  };
}

function acceptanceByEvent(
  events: readonly LoopPlusReviewItem[],
  acceptance: LoopPlusReviewAcceptance | readonly LoopPlusReviewVerdict[] | undefined,
  policyVersion: LoopPlusAcceptancePolicyVersion,
): Map<string, LoopPlusReviewVerdict> | undefined | null {
  if (acceptance === undefined) {
    return undefined;
  }
  const eventIds = events.map(({ eventId }) => eventId);
  if (acceptance === "passed" || acceptance === "failed") {
    const recorded = classifyLoopPlusFailedExecutionAcceptance({
      stage: "scheduler_submission",
      policyVersion,
      bareBatchAcceptance: true,
      declaredAcceptance: acceptance,
    });
    if (recorded.effect !== "record") return null;
    return new Map(eventIds.map((eventId) => [eventId, {
      eventId,
      acceptance: recorded.acceptance,
      ...(recorded.repairRequired ? { repairRequired: true as const } : {}),
    }]));
  }
  if (!Array.isArray(acceptance) || acceptance.length !== eventIds.length) {
    return null;
  }
  const verdicts = new Map<string, LoopPlusReviewVerdict>();
  for (let index = 0; index < events.length; index += 1) {
    const verdict = acceptance[index];
    const event = events[index];
    const eventId = event.eventId;
    if (!verdict || verdict.eventId !== eventId) {
      return null;
    }
    if (usesLoopPlusAcceptanceCriteria(policyVersion)
      && verdict.acceptancePolicyVersion !== policyVersion) return null;
    if (verdict.acceptance !== "passed" && verdict.acceptance !== "failed" && verdict.acceptance !== "cancelled") {
      return null;
    }
    if (verdict.acceptance === "cancelled" && (typeof verdict.reason !== "string"
      || !verdict.reason.trim())) return null;
    if (verdict.noRepairReason !== undefined) return null;
    if (verdict.repairRequired !== undefined && (verdict.repairRequired !== true || verdict.acceptance !== "failed")) return null;
    if (verdict.reviewReport !== undefined && (typeof verdict.reviewReport !== "string" || !verdict.reviewReport.trim())) return null;
    if (verdict.repairGuidance !== undefined && (!verdict.repairGuidance.trim()
      || verdict.acceptance !== "failed" && !usesLoopPlusAcceptanceCriteria(policyVersion))) return null;
    const checks = readSnapshotAcceptanceChecks(verdict.checks, "review.checks", policyVersion);
    const planResults = readSnapshotAcceptancePlanResults(verdict.acceptancePlanResults, "review.acceptancePlanResults", policyVersion);
    const expectedAcceptancePlanKeys = readSnapshotAcceptancePlanKeys(
      verdict.expectedAcceptancePlanKeys, "review.expectedAcceptancePlanKeys",
    );
    if (verdict.acceptanceEvidenceVersion !== undefined
      && verdict.acceptanceEvidenceVersion !== event.acceptanceEvidenceVersion) return null;
    const acceptanceEvidenceVersion = event.acceptanceEvidenceVersion;
    const allChecksPassed = Boolean(checks?.every((check) => check.passed) && (planResults ?? []).every((item) => item.passed));
    if (verdict.checks !== undefined && !checks || verdict.acceptancePlanResults !== undefined && !planResults
      || verdict.expectedAcceptancePlanKeys !== undefined && !expectedAcceptancePlanKeys
      || verdict.acceptance === "cancelled" && (checks || planResults || expectedAcceptancePlanKeys)
      || acceptanceEvidenceVersion && verdict.acceptance !== "cancelled"
        && (!expectedAcceptancePlanKeys || !planResults || !sameAcceptancePlanKeys(expectedAcceptancePlanKeys, planResults))
      || verdict.acceptance !== "failed" && verdict.repairGuidance
        && !usesLoopPlusAcceptanceCriteria(policyVersion)
      || usesLoopPlusAcceptanceCriteria(policyVersion) && verdict.acceptance !== "cancelled"
        && (!checks || checks.length !== getLoopPlusDefaultAcceptanceCheckNames(policyVersion).length
          || !getLoopPlusDefaultAcceptanceCheckNames(policyVersion).every((name) => checks.some((check) => check.name === name)))) return null;
    const recorded = classifyLoopPlusFailedExecutionAcceptance({
      stage: "scheduler_submission",
      policyVersion,
      outcome: event.outcome,
      declaredAcceptance: verdict.acceptance,
      checksAllPassed: allChecksPassed,
      repairGuidance: verdict.repairGuidance,
    });
    if (recorded.effect !== "record") return null;
    const normalizedVerdict: LoopPlusReviewVerdict = {
      ...verdict,
      ...(acceptanceEvidenceVersion ? { acceptanceEvidenceVersion } : {}),
      ...(expectedAcceptancePlanKeys !== undefined ? { expectedAcceptancePlanKeys } : {}),
      acceptance: recorded.acceptance,
    };
    if (recorded.dropRepairGuidance) {
      delete normalizedVerdict.repairGuidance;
      delete normalizedVerdict.repairRequired;
    }
    verdicts.set(eventId, normalizedVerdict);
  }
  return verdicts;
}

function recordReviewedAcceptance(
  seen: LoopPlusSeenAttempt,
  verdict: LoopPlusReviewVerdict | undefined,
): void {
  if (!verdict) return;
  const { acceptance } = verdict;
  if (verdict.acceptancePolicyVersion) seen.acceptancePolicyVersion = verdict.acceptancePolicyVersion;
  if (verdict.acceptanceEvidenceVersion) seen.acceptanceEvidenceVersion = verdict.acceptanceEvidenceVersion;
  if (verdict.reviewReport) seen.reviewReport = verdict.reviewReport;
  if (acceptance === "failed" && verdict.reason) seen.acceptanceReason = verdict.reason.trim();
  if (verdict.checks) seen.checks = verdict.checks.map(item => ({ ...item, ...(item.criteria ? { criteria: item.criteria.map(criterion => ({ ...criterion })) } : {}) }));
  if (verdict.acceptancePlanResults) seen.acceptancePlanResults = verdict.acceptancePlanResults.map(item => ({ ...item, ...(item.criteria ? { criteria: item.criteria.map(criterion => ({ ...criterion })) } : {}) }));
  if (verdict.expectedAcceptancePlanKeys !== undefined) seen.expectedAcceptancePlanKeys = verdict.expectedAcceptancePlanKeys.slice();
  if (verdict.repairGuidance) seen.repairGuidance = verdict.repairGuidance.trim();
  const recorded = classifyLoopPlusFailedExecutionAcceptance({
    stage: "persist",
    outcome: seen.outcome,
    declaredAcceptance: acceptance,
  });
  if (recorded.effect !== "record") return;
  if (recorded.acceptance === "cancelled") {
    seen.acceptance = "cancelled";
    seen.acceptanceReason = verdict.reason!.trim();
    return;
  }
  seen.acceptance = recorded.acceptance;
  if (recorded.promoteUnconfirmedToCompleted) seen.outcome = "completed";
  if (verdict.noRepairReason) seen.noRepairReason = verdict.noRepairReason.trim();
  if (verdict.repairParts) seen.repairParts = readLoopPlusRepairParts(verdict.repairParts);
  if (recorded.repairRequired) seen.repairRequired = true;
}
