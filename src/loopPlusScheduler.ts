import {
  buildLoopSubtaskExecutionPlan,
  normalizeLoopWriteFiles,
  type LoopParallelCandidate,
  type LoopParallelConflictReason,
} from "./loopParallel";
import { collectUnplannedRepairSplits, collectLoopPlusRepairRounds, collectLoopPlusSplitReviewIds, LOOP_PLUS_COLD_SPLIT_REPAIR_ROUND, type LoopPlusRecoveredSplitDecision, collectLoopPlusReviewHistory, readLoopPlusRepairParts, requiresLoopPlusRepairSplit, type LoopPlusRepairPart } from "./loopPlusRepairAnalysis";
import { readLoopPlusDependsOn } from "./loopPlusDependencies";
import { CLONE_REVIEW_EVENT_MAX } from "./loopplusclonereview";
import { getLoopPlusDefaultAcceptanceCheckNames } from "./loopPlusAcceptancePlan";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  normalizeLoopPlusAcceptanceCriterionResults,
  usesLoopPlusAcceptanceCriteria,
  isLoopPlusAcceptancePolicyVersion,
  LOOP_PLUS_ACCEPTANCE_BATCH_MAX,
  LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1,
  LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
  type LoopPlusAcceptanceCriterionResult,
  type LoopPlusAcceptancePolicyVersion,
} from "./loopPlusAcceptancePolicy";

export const LOOP_PLUS_SCHEDULER_VERSION = 1;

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
};

export type LoopPlusExecutionRecord = {
  subtaskId: string;
  attemptId: string;
  requiresAcceptance?: boolean;
  title: string | null;
  conflictGroup: string | null;
  writeFiles: string[];
  dependsOn?: string[];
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
  fallbackToMainReview: (expectedIds: readonly string[], splitEventIds?: readonly string[]) => string[] | undefined;
  wait: () => LoopPlusWaitResult;
  complete: () => LoopPlusCompleteResult;
  stopParent: () => LoopPlusStopResult;
  resumeParent: () => LoopPlusResumeResult;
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
};

type LoopPlusDispatchOptions = {
  afterReadyReviews?: boolean;
  deferPromotion?: boolean;
  splitChildren?: ReadonlyMap<string, readonly string[]>;
};

const EXECUTION_OUTCOMES: readonly LoopPlusExecutionOutcome[] = ["completed", "failed", "stopped", "unconfirmed"];

const LOOP_PLUS_FINISH_EVENT_PREFIX = "loop-plus-finish#";

/**
 * Unpublished snapshots used `loop-plus-finish:${subtaskId}:${attemptId}`.
 * Those ids were never released and are ambiguous when either part contains
 * a colon. Current ids use a different prefix plus length prefixes, so an old
 * confirmation cannot address a different tuple. Restore rejects any event id
 * that is not the canonical encoding of its stored subtask and attempt.
 */
export function buildLoopPlusFinishEventId(subtaskId: string, attemptId: string): string {
  return `${LOOP_PLUS_FINISH_EVENT_PREFIX}${encodeLoopPlusIdPart(subtaskId)}${encodeLoopPlusIdPart(attemptId)}`;
}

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
  let seenAttempts = restored?.seenAttempts.map(copySeen) ?? [];
  let userMessageQueue = restored?.userMessageQueue.slice() ?? [];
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
      const active = seenAttempts.find((item) => (
        item.subtaskId === parsed.subtaskId && !isSettledLoopPlusAttempt(item.disposition)
      ));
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
      candidateAttempts.add(parsed.attemptId);
      candidateSubtasks.add(parsed.subtaskId);
      accepted.push({ parsed, record: createExecution(parsed, "pending") });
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
    if (input.orphaned && seen.requiresAcceptance === false) seen.requiresAcceptance = true;
    const item: LoopPlusReviewItem = {
      eventId,
      subtaskId,
      attemptId,
      outcome: input.outcome,
      detail: typeof input.detail === "string" && input.detail.trim() ? input.detail.trim() : null,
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
    frozenCloneReviewEventIds = undefined;
    if (verifiedBatch && frozenPrefix && accepted.length < frozenPrefix.length) {
      freezeMainReviewPrefix(reviewQueue.slice(0, frozenPrefix.length - accepted.length), verifiedBatch.splitEventIds);
    }
    wakePending = false;
    if (reportQueue.length > 0) latchWake();
    commit();
    return { ok: true, reason: "submitted", followUp: followUp(), view: view() };
  }

  function freezeMainReviewPrefix(items: LoopPlusReviewItem[], splitEventIds?: readonly string[]): string[] {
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

  function resumeParent(): LoopPlusResumeResult {
    if (completed) {
      return { ok: false, reason: "completed", started: [], wake: false, view: view() };
    }
    if (!parentStopped) {
      return { ok: false, reason: "not_stopped", started: [], wake: false, view: view() };
    }
    if (running.length > 0) {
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
    fallbackToMainReview,
    wait,
    complete,
    stopParent,
    resumeParent,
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


function encodeLoopPlusIdPart(value: string): string {
  return `${value.length}:${value}`;
}

function parseLoopPlusFinishEventId(eventId: string): { subtaskId: string; attemptId: string } | null {
  if (!eventId.startsWith(LOOP_PLUS_FINISH_EVENT_PREFIX)) {
    return null;
  }
  const first = readEncodedLoopPlusIdPart(eventId, LOOP_PLUS_FINISH_EVENT_PREFIX.length);
  if (!first) {
    return null;
  }
  const second = readEncodedLoopPlusIdPart(eventId, first.next);
  if (!second || second.next !== eventId.length) {
    return null;
  }
  return { subtaskId: first.value, attemptId: second.value };
}

function readEncodedLoopPlusIdPart(value: string, start: number): { value: string; next: number } | null {
  const separator = value.indexOf(":", start);
  if (separator <= start) {
    return null;
  }
  const lengthText = value.slice(start, separator);
  if (!/^[1-9][0-9]*$/.test(lengthText)) {
    return null;
  }
  const length = Number(lengthText);
  if (!Number.isSafeInteger(length)) {
    return null;
  }
  const valueStart = separator + 1;
  const valueEnd = valueStart + length;
  if (valueEnd > value.length) {
    return null;
  }
  return { value: value.slice(valueStart, valueEnd), next: valueEnd };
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
    state,
  };
}

function findConflict(
  candidate: LoopPlusExecutionRecord,
  others: readonly LoopPlusExecutionRecord[],
): LoopPlusConflictBlock | null {
  for (const other of others) {
    const plan = buildLoopSubtaskExecutionPlan([toCandidate(other), toCandidate(candidate)]);
    const conflict = plan.conflicts[0];
    if (!conflict) {
      continue;
    }
    return {
      reason: conflict.reason,
      value: conflict.value,
      otherSubtaskId: other.subtaskId,
      otherAttemptId: other.attemptId,
    };
  }
  return null;
}

function toCandidate(record: LoopPlusExecutionRecord): LoopParallelCandidate {
  return {
    id: record.attemptId,
    ...(record.title ? { title: record.title } : {}),
    ...(record.conflictGroup ? { conflictGroup: record.conflictGroup } : {}),
    writeFiles: record.writeFiles,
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

function readFrozenCloneReviewPrefix(value: unknown, current: LoopPlusReviewItem | null,
  queue: readonly LoopPlusReviewItem[]): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > CLONE_REVIEW_EVENT_MAX) return undefined;
  const prefix = (current ? [current, ...queue.slice(0, value.length - 1)] : queue.slice(0, value.length)).map(({ eventId }) => eventId);
  return prefix.length === value.length && prefix.every((id, index) => id === value[index]) ? prefix : undefined;
}

function readSnapshot(value: unknown): LoopPlusSchedulerSnapshot {
  if (!isRecord(value)) {
    invalidSnapshot("snapshot");
  }
  if (value.version !== LOOP_PLUS_SCHEDULER_VERSION) {
    invalidSnapshot("version");
  }
  if (!isPositiveInteger(value.maxConcurrency)) {
    invalidSnapshot("maxConcurrency");
  }
  if (typeof value.parentStopped !== "boolean" || typeof value.completed !== "boolean") {
    invalidSnapshot("flags");
  }
  if (typeof value.wakePending !== "boolean") {
    invalidSnapshot("wakePending");
  }
  if (!isNonNegativeInteger(value.seq) || !isNonNegativeInteger(value.wakeSeq)) {
    invalidSnapshot("seq");
  }
  const running = readExecutions(value.running, "running");
  const pending = readExecutions(value.pending, "pending");
  const reportQueue = value.reportQueue === undefined ? [] : readReviews(value.reportQueue, "reportQueue");
  const reviewQueue = readReviews(value.reviewQueue, "reviewQueue");
  const currentReview = value.currentReview === null ? null : readReview(value.currentReview, "currentReview");
  const frozenCloneReviewEventIds = readFrozenCloneReviewPrefix(value.frozenCloneReviewEventIds, currentReview, reviewQueue);
  if (value.frozenCloneReviewEventIds !== undefined && !frozenCloneReviewEventIds) invalidSnapshot("frozenCloneReviewEventIds");
  const seenAttempts = readSeenAttempts(value.seenAttempts);
  const snapshot: LoopPlusSchedulerSnapshot = {
    version: LOOP_PLUS_SCHEDULER_VERSION,
    maxConcurrency: value.maxConcurrency,
    phase: "idle",
    parentStopped: value.parentStopped,
    completed: value.completed,
    seq: value.seq,
    wakeSeq: value.wakeSeq,
    wakePending: value.wakePending,
    userMessageQueue: readUserMessages(value.userMessageQueue),
    running,
    pending,
    ...(reportQueue.length > 0 ? { reportQueue } : {}),
    reviewQueue,
    currentReview,
    seenAttempts,
    ...(frozenCloneReviewEventIds ? { frozenCloneReviewEventIds } : {}),
  };
  validateAttemptGraph(snapshot);
  if (retireLegacySplitIntegrations(snapshot)) validateAttemptGraph(snapshot);
  return snapshot;
}

// Older hosts queued a same-ID integration attempt after splitting the failed task.
// Close unfinished integration work and keep unrelated frozen receipts in order.
function retireLegacySplitIntegrations(snapshot: LoopPlusSchedulerSnapshot): boolean {
  const previous = new Map<string, LoopPlusSeenAttempt>();
  const retired = new Set<string>();
  const removedEvents = new Set<string>();
  for (const attempt of snapshot.seenAttempts) {
    const source = previous.get(attempt.subtaskId);
    if (source?.repairParts && !source.splitInto && attempt.repairOfAttemptId === source.attemptId
      && attempt.acceptanceGate && attempt.dependsOn?.length === source.repairParts.length
      && attempt.dependsOn.every(id => snapshot.seenAttempts.some(row => row.subtaskId === id && row.acceptanceGate))) {
      source.splitInto = attempt.dependsOn.slice();
      retired.add(source.subtaskId);
    }
    if (retired.has(attempt.subtaskId)) {
      if (!isSettledLoopPlusAttempt(attempt.disposition)) {
        attempt.disposition = "closed";
        removedEvents.add(buildLoopPlusFinishEventId(attempt.subtaskId, attempt.attemptId));
      }
      delete attempt.repairRequired;
      delete attempt.repairDispatch;
      delete attempt.repairOrder;
    }
    previous.set(attempt.subtaskId, attempt);
  }
  if (!retired.size) return false;
  snapshot.running = snapshot.running.filter(item => !retired.has(item.subtaskId));
  snapshot.pending = snapshot.pending.filter(item => !retired.has(item.subtaskId));
  snapshot.reviewQueue = snapshot.reviewQueue.filter(item => !removedEvents.has(item.eventId));
  if (snapshot.frozenCloneReviewEventIds) {
    snapshot.frozenCloneReviewEventIds = snapshot.frozenCloneReviewEventIds.filter(id => !removedEvents.has(id));
    if (!snapshot.frozenCloneReviewEventIds.length) delete snapshot.frozenCloneReviewEventIds;
  }
  if (snapshot.currentReview && removedEvents.has(snapshot.currentReview.eventId)) {
    snapshot.currentReview = snapshot.reviewQueue.shift() ?? null;
  }
  snapshot.seq += 1;
  snapshot.wakePending = !snapshot.parentStopped && !snapshot.completed
    && Boolean(snapshot.currentReview || snapshot.reviewQueue.length || snapshot.reportQueue?.length);
  return true;
}

function readUserMessages(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    invalidSnapshot("userMessageQueue");
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || !item.trim() || item.trim() !== item) {
      invalidSnapshot(`userMessageQueue[${index}]`);
    }
    return item;
  });
}

function readExecutions(value: unknown, field: string): LoopPlusExecutionRecord[] {
  if (!Array.isArray(value)) {
    invalidSnapshot(field);
  }
  return value.map((item, index) => readExecution(item, `${field}[${index}]`, field === "running" ? "running" : "pending"));
}

function readExecution(value: unknown, field: string, state: LoopPlusExecutionState): LoopPlusExecutionRecord {
  if (!isRecord(value) || value.state !== state) {
    invalidSnapshot(field);
  }
  const subtaskId = readRequiredId(value.subtaskId, field);
  const dependsOn = readSnapshotDependsOn(value.dependsOn, subtaskId, field);
  if (value.afterReadyReviews !== undefined && (value.afterReadyReviews !== true || state !== "pending")) invalidSnapshot(field);
  return {
    subtaskId,
    attemptId: readRequiredId(value.attemptId, field),
    ...readOptionalBoolean(value.requiresAcceptance, `${field}.requiresAcceptance`),
    title: readNullableString(value.title, field),
    conflictGroup: readNullableString(value.conflictGroup, field),
    writeFiles: readWriteFiles(value.writeFiles, field),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(value.afterReadyReviews === true ? { afterReadyReviews: true } : {}),
    state,
  };
}

function readReviews(value: unknown, field: string): LoopPlusReviewItem[] {
  if (!Array.isArray(value)) {
    invalidSnapshot(field);
  }
  return value.map((item, index) => readReview(item, `${field}[${index}]`));
}

function readReview(value: unknown, field: string): LoopPlusReviewItem {
  if (!isRecord(value) || !isOutcome(value.outcome)) {
    invalidSnapshot(field);
  }
  const subtaskId = readRequiredId(value.subtaskId, field);
  const attemptId = readRequiredId(value.attemptId, field);
  const eventId = readRequiredId(value.eventId, field);
  const acceptancePolicyVersion = value.acceptancePolicyVersion === undefined
    ? undefined
    : readAcceptancePolicyVersion(value.acceptancePolicyVersion, `${field}.acceptancePolicyVersion`);
  const acceptanceEvidenceVersion = value.acceptanceEvidenceVersion === undefined
    ? undefined
    : readAcceptanceEvidenceVersion(value.acceptanceEvidenceVersion, `${field}.acceptanceEvidenceVersion`);
  if (acceptanceEvidenceVersion && !usesLoopPlusAcceptanceCriteria(acceptancePolicyVersion)) {
    invalidSnapshot(`${field}.acceptanceEvidenceVersion`);
  }
  const parsedEventId = parseLoopPlusFinishEventId(eventId);
  if (
    eventId !== buildLoopPlusFinishEventId(subtaskId, attemptId)
    || !parsedEventId
    || parsedEventId.subtaskId !== subtaskId
    || parsedEventId.attemptId !== attemptId
  ) {
    invalidSnapshot(field);
  }
  return {
    eventId,
    subtaskId,
    attemptId,
    outcome: value.outcome,
    detail: readNullableString(value.detail, field),
    ...(value.mainReviewOnly === true ? { mainReviewOnly: true } : {}),
    ...(value.mainReviewOnly === true && value.splitReview === true ? { splitReview: true } : {}),
    ...(acceptancePolicyVersion ? { acceptancePolicyVersion } : {}),
    ...(acceptanceEvidenceVersion ? { acceptanceEvidenceVersion } : {}),
  };
}

function readSeenAttempts(value: unknown): LoopPlusSeenAttempt[] {
  if (!Array.isArray(value)) {
    invalidSnapshot("seenAttempts");
  }
  return value.map((item, index) => {
    if (!isRecord(item) || !isDisposition(item.disposition)) {
      invalidSnapshot(`seenAttempts[${index}]`);
    }
    const outcome = readSeenOutcome(item.outcome, `seenAttempts[${index}]`);
    const acceptance = readSeenAcceptance(item.acceptance, `seenAttempts[${index}]`);
    if (item.disposition === "open" && outcome) {
      invalidSnapshot(`seenAttempts[${index}]`);
    }
    if (item.disposition !== "reviewed" && acceptance) {
      invalidSnapshot(`seenAttempts[${index}]`);
    }
    const acceptanceReason = typeof item.acceptanceReason === "string" ? item.acceptanceReason.trim() : undefined;
    if (acceptance === "cancelled" && !acceptanceReason) {
      invalidSnapshot(`seenAttempts[${index}].acceptanceReason`);
    }
    const noRepairReason = typeof item.noRepairReason === "string" ? item.noRepairReason.trim() : undefined;
    if (item.noRepairReason !== undefined && (acceptance !== "failed" || !noRepairReason)) {
      invalidSnapshot(`seenAttempts[${index}].noRepairReason`);
    }
    const repairParts = readLoopPlusRepairParts(item.repairParts);
    const splitWithoutReview = item.disposition === "closed" && Boolean(outcome && repairParts);
    if (item.repairParts !== undefined && (!repairParts || !splitWithoutReview && acceptance !== "failed")) invalidSnapshot(`seenAttempts[${index}].repairParts`);
    if (item.repairRequired !== undefined && (item.repairRequired !== true || !splitWithoutReview && acceptance !== "failed"
      || noRepairReason)) invalidSnapshot(`seenAttempts[${index}].repairRequired`);
    if (item.repairDispatch !== undefined && (item.repairRequired !== true || splitWithoutReview
      || (item.repairDispatch !== "main" && item.repairDispatch !== "parallel"))) invalidSnapshot(`seenAttempts[${index}].repairDispatch`);
    const repairOrder = item.repairOrder;
    if (repairOrder !== undefined && (item.repairDispatch !== "parallel" || typeof repairOrder !== "number"
      || !Number.isSafeInteger(repairOrder) || repairOrder < 1)) invalidSnapshot(`seenAttempts[${index}].repairOrder`);
    const repairDiscardReason = typeof item.repairDiscardReason === "string" ? item.repairDiscardReason.trim() : undefined;
    if (item.repairDiscardReason !== undefined && (!repairDiscardReason || acceptance !== "failed"
      || item.repairRequired || noRepairReason)) invalidSnapshot(`seenAttempts[${index}].repairDiscardReason`);
    if (item.acceptanceGate !== undefined && item.acceptanceGate !== true) invalidSnapshot(`seenAttempts[${index}].acceptanceGate`);
    const reviewReport = item.reviewReport;
    if (reviewReport !== undefined && (!acceptance || typeof reviewReport !== "string" || !reviewReport.trim())) invalidSnapshot(`seenAttempts[${index}].reviewReport`);
    const repairOfAttemptId = item.repairOfAttemptId === undefined ? undefined : readRequiredId(item.repairOfAttemptId, `seenAttempts[${index}].repairOfAttemptId`);
    const acceptancePolicyVersion = item.acceptancePolicyVersion === undefined
      ? undefined
      : readAcceptancePolicyVersion(item.acceptancePolicyVersion, `seenAttempts[${index}].acceptancePolicyVersion`);
    const acceptanceEvidenceVersion = item.acceptanceEvidenceVersion === undefined
      ? undefined
      : readAcceptanceEvidenceVersion(item.acceptanceEvidenceVersion, `seenAttempts[${index}].acceptanceEvidenceVersion`);
    const checks = readSnapshotAcceptanceChecks(item.checks, `seenAttempts[${index}].checks`, acceptancePolicyVersion);
    const acceptancePlanResults = readSnapshotAcceptancePlanResults(
      item.acceptancePlanResults, `seenAttempts[${index}].acceptancePlanResults`, acceptancePolicyVersion,
    );
    const expectedAcceptancePlanKeys = readSnapshotAcceptancePlanKeys(
      item.expectedAcceptancePlanKeys, `seenAttempts[${index}].expectedAcceptancePlanKeys`,
    );
    const repairGuidance = typeof item.repairGuidance === "string" ? item.repairGuidance.trim() : undefined;
    if (item.checks !== undefined && !checks || item.acceptancePlanResults !== undefined && !acceptancePlanResults
      || item.expectedAcceptancePlanKeys !== undefined && !expectedAcceptancePlanKeys
      || item.repairGuidance !== undefined && (acceptance !== "failed" || !repairGuidance)) invalidSnapshot(`seenAttempts[${index}].reviewEvidence`);
    if ((acceptance === "cancelled" && (checks || acceptancePlanResults || expectedAcceptancePlanKeys || repairGuidance))
      || (acceptance !== "failed" && repairGuidance)) invalidSnapshot(`seenAttempts[${index}].reviewEvidence`);
    if (expectedAcceptancePlanKeys !== undefined
      && !sameAcceptancePlanKeys(expectedAcceptancePlanKeys, acceptancePlanResults)) {
      invalidSnapshot(`seenAttempts[${index}].acceptancePlanResults`);
    }
    if (acceptanceEvidenceVersion && !usesLoopPlusAcceptanceCriteria(acceptancePolicyVersion)) {
      invalidSnapshot(`seenAttempts[${index}].acceptanceEvidenceVersion`);
    }
    if (acceptanceEvidenceVersion && acceptance !== "cancelled"
      && (expectedAcceptancePlanKeys === undefined
        || !acceptancePlanResults
        || !sameAcceptancePlanKeys(expectedAcceptancePlanKeys, acceptancePlanResults)
        || !checks
        || !getLoopPlusDefaultAcceptanceCheckNames(acceptancePolicyVersion).every((name) => checks.some((check) => check.name === name))
        || checks.length !== getLoopPlusDefaultAcceptanceCheckNames(acceptancePolicyVersion).length
        || checks.some((check) => !getLoopPlusDefaultAcceptanceCheckNames(acceptancePolicyVersion).includes(check.name)))) {
      invalidSnapshot(`seenAttempts[${index}].reviewEvidence`);
    }
    const subtaskId = readRequiredId(item.subtaskId, `seenAttempts[${index}]`);
    const dependsOn = readSnapshotDependsOn(item.dependsOn, subtaskId, `seenAttempts[${index}]`);
    const splitInto = readLoopPlusDependsOn(item.splitInto, subtaskId);
    if (item.splitInto !== undefined && (!splitInto || !repairParts || splitInto.length !== repairParts.length
      || item.repairRequired || item.repairDiscardReason)) invalidSnapshot(`seenAttempts[${index}].splitInto`);
    const replacesAttemptId = item.replacesAttemptId === undefined
      ? undefined
      : readRequiredId(item.replacesAttemptId, `seenAttempts[${index}].replacesAttemptId`);
    return {
      subtaskId,
      attemptId: readRequiredId(item.attemptId, `seenAttempts[${index}]`),
      disposition: item.disposition,
      ...readOptionalBoolean(item.requiresAcceptance, `seenAttempts[${index}].requiresAcceptance`),
      ...(outcome ? { outcome } : {}),
      ...(acceptance ? { acceptance } : {}),
      ...(acceptancePolicyVersion ? { acceptancePolicyVersion } : {}),
      ...(acceptanceEvidenceVersion ? { acceptanceEvidenceVersion } : {}),
      ...(acceptanceReason ? { acceptanceReason } : {}),
      ...(noRepairReason ? { noRepairReason } : {}),
      ...(repairDiscardReason ? { repairDiscardReason } : {}),
      ...(repairParts ? { repairParts } : {}),
      ...(splitInto?.length ? { splitInto } : {}),
      ...(item.acceptanceGate ? { acceptanceGate: true } : {}),
      ...(reviewReport ? { reviewReport } : {}),
      ...(item.parallelReviewed === true && item.disposition === "reviewed" && acceptance ? { parallelReviewed: true as const } : {}),
      ...(repairOfAttemptId ? { repairOfAttemptId } : {}),
      ...(checks ? { checks } : {}),
      ...(acceptancePlanResults ? { acceptancePlanResults } : {}),
      ...(expectedAcceptancePlanKeys !== undefined ? { expectedAcceptancePlanKeys } : {}),
      ...(repairGuidance ? { repairGuidance } : {}),
      ...(item.repairRequired === true ? { repairRequired: true } : {}),
      ...(item.repairDispatch ? { repairDispatch: item.repairDispatch } : {}),
      ...(repairOrder !== undefined ? { repairOrder } : {}),
      ...(dependsOn !== undefined ? { dependsOn } : {}),
      ...(replacesAttemptId ? { replacesAttemptId } : {}),
    };
  });
}

function ordinaryRunningCount(running: readonly LoopPlusExecutionRecord[], attempts: readonly LoopPlusSeenAttempt[]): number {
  const { repairRoundByAttempt } = collectLoopPlusRepairRounds(attempts);
  return running.filter(record => !repairRoundByAttempt.has(record.attemptId)).length;
}

function validateAttemptGraph(input: {
  maxConcurrency: number;
  running: LoopPlusExecutionRecord[];
  pending: LoopPlusExecutionRecord[];
  reviewQueue: LoopPlusReviewItem[];
  reportQueue?: LoopPlusReviewItem[];
  currentReview: LoopPlusReviewItem | null;
  seenAttempts: LoopPlusSeenAttempt[];
  parentStopped: boolean;
  completed: boolean;
}): void {
  if (input.running.length > input.maxConcurrency && ordinaryRunningCount(input.running, input.seenAttempts) > input.maxConcurrency) {
    invalidSnapshot("maxConcurrency");
  }
  const acceptedRunning: LoopPlusExecutionRecord[] = [];
  for (const record of input.running) {
    if (findConflict(record, acceptedRunning)) {
      invalidSnapshot("running");
    }
    acceptedRunning.push(record);
  }
  const seenById = new Map<string, LoopPlusSeenAttempt>();
  for (const seen of input.seenAttempts) {
    if (seenById.has(seen.attemptId)) {
      invalidSnapshot("seenAttempts");
    }
    seenById.set(seen.attemptId, seen);
  }
  const placed = new Map<string, { subtaskId: string; kind: LoopPlusAttemptDisposition; execution?: LoopPlusExecutionRecord }>();
  for (const record of input.running) {
    placeAttempt(placed, record.attemptId, record.subtaskId, "open", record);
  }
  for (const record of input.pending) {
    placeAttempt(placed, record.attemptId, record.subtaskId, "open", record);
  }
  for (const item of input.reportQueue ?? []) {
    placeAttempt(placed, item.attemptId, item.subtaskId, "finished");
    const seen = seenById.get(item.attemptId);
    if (item.outcome !== "completed" || seen?.requiresAcceptance !== false || seen.outcome !== item.outcome) {
      invalidSnapshot("reportQueue");
    }
  }
  for (const item of input.reviewQueue) {
    if (item.outcome === "completed"
      && seenById.get(item.attemptId)?.requiresAcceptance === false) {
      invalidSnapshot("reviewQueue");
    }
    placeAttempt(placed, item.attemptId, item.subtaskId, "finished");
  }
  if (input.currentReview) {
    if (input.currentReview.outcome === "completed"
      && seenById.get(input.currentReview.attemptId)?.requiresAcceptance === false) {
      invalidSnapshot("currentReview");
    }
    placeAttempt(placed, input.currentReview.attemptId, input.currentReview.subtaskId, "finished");
  }
  const unreviewedSubtasks = new Set<string>();
  for (const actual of placed.values()) {
    if (unreviewedSubtasks.has(actual.subtaskId)) {
      invalidSnapshot("active_subtask");
    }
    unreviewedSubtasks.add(actual.subtaskId);
  }
  for (const seen of input.seenAttempts) {
    const actual = placed.get(seen.attemptId);
    if (isSettledLoopPlusAttempt(seen.disposition)) {
      if (actual) {
        invalidSnapshot("seenAttempts");
      }
      if (seen.disposition === "reported" && (seen.requiresAcceptance !== false || seen.outcome !== "completed")) {
        invalidSnapshot("seenAttempts");
      }
      continue;
    }
    if (!actual || actual.kind !== seen.disposition || actual.subtaskId !== seen.subtaskId) {
      invalidSnapshot("seenAttempts");
    }
    const execution = actual.execution;
    if (execution) {
      if ((execution.requiresAcceptance !== false) !== (seen.requiresAcceptance !== false)) {
        invalidSnapshot("requiresAcceptance");
      }
      if (!sameStringArray(execution.dependsOn ?? [], seen.dependsOn ?? [])) {
        invalidSnapshot("dependsOn");
      }
    }
  }
  for (const attemptId of placed.keys()) {
    if (!seenById.has(attemptId)) {
      invalidSnapshot("seenAttempts");
    }
  }
  validateReplacementLinks(input.seenAttempts);
  const latestAttempts = knownLatestAttempts(input.seenAttempts);
  if (input.seenAttempts.some(item => item.splitInto?.some(id => !latestAttempts.get(id)?.acceptanceGate))) {
    invalidSnapshot("splitInto");
  }
  if (input.seenAttempts.some((item) => item.repairRequired && latestAttempts.get(item.subtaskId) !== item)) {
    invalidSnapshot("repairRequired");
  }
  if (validateDependencyGraph(latestAttempts, [])) {
    invalidSnapshot("dependsOn");
  }
  const workLeft = input.running.length > 0
    || input.pending.length > 0
    || (input.reportQueue?.length ?? 0) > 0
    || input.seenAttempts.some((item) => item.repairRequired)
    || input.reviewQueue.length > 0
    || input.currentReview !== null;
  if (input.completed && (workLeft || input.parentStopped)) {
    invalidSnapshot("completed");
  }
}

function placeAttempt(
  placed: Map<string, { subtaskId: string; kind: LoopPlusAttemptDisposition; execution?: LoopPlusExecutionRecord }>,
  attemptId: string,
  subtaskId: string,
  kind: LoopPlusAttemptDisposition,
  execution?: LoopPlusExecutionRecord,
): void {
  if (placed.has(attemptId)) {
    invalidSnapshot("attemptId");
  }
  placed.set(attemptId, { subtaskId, kind, execution });
}

function readWriteFiles(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    invalidSnapshot(field);
  }
  return normalizeLoopWriteFiles(value);
}

function readSnapshotDependsOn(value: unknown, subtaskId: string, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  const parsed = readLoopPlusDependsOn(value, subtaskId);
  if (parsed === null) invalidSnapshot(`${field}.dependsOn`);
  return parsed.length > 0 ? parsed : undefined;
}

function knownLatestAttempts(attempts: readonly LoopPlusSeenAttempt[]): Map<string, LoopPlusSeenAttempt> {
  const latest = new Map<string, LoopPlusSeenAttempt>();
  for (const attempt of attempts) {
    // Retired split sources remain the dependency identity after legacy attempts close.
    if (attempt.splitInto || !latest.get(attempt.subtaskId)?.splitInto) latest.set(attempt.subtaskId, attempt);
  }
  return latest;
}

/** Only explicit split replacements impose a pass gate on every current leaf. */
function unmetSplitParts(source: LoopPlusSeenAttempt | undefined, latest: ReadonlyMap<string, LoopPlusSeenAttempt>): LoopPlusSeenAttempt[] | undefined {
  if (!source?.repairParts || !source.splitInto && !source.repairRequired) return undefined;
  const unmet: LoopPlusSeenAttempt[] = [];
  const pending = [source];
  const visited = new Set<string>();
  while (pending.length) {
    const attempt = pending.pop()!;
    if (visited.has(attempt.subtaskId)) continue;
    visited.add(attempt.subtaskId);
    if (attempt.splitInto) {
      for (let index = attempt.splitInto.length - 1; index >= 0; index--) pending.push(latest.get(attempt.splitInto[index])!);
    } else if (attempt.disposition !== "reviewed" || attempt.acceptance !== "passed" || attempt.outcome !== "completed") {
      unmet.push(attempt);
    }
  }
  return unmet;
}

/** Preview the same dependency- and policy-ordered events that prepareReviewBatch can freeze. */
export function previewCloneReviewItems(snapshot: LoopPlusSchedulerSnapshot): LoopPlusReviewItem[] {
  const candidates = snapshot.currentReview ? [snapshot.currentReview, ...snapshot.reviewQueue] : snapshot.reviewQueue;
  if (snapshot.frozenCloneReviewEventIds) return candidates.slice(0, snapshot.frozenCloneReviewEventIds.length);
  return planReviewBatch(candidates, snapshot.seenAttempts, CLONE_REVIEW_EVENT_MAX).items;
}

/** Keep the frozen order. A delivery that depends on an item reserved for the main reviewer also waits. */
export function selectParallelReviewItems(items: readonly LoopPlusReviewItem[], attempts: readonly LoopPlusSeenAttempt[]): LoopPlusReviewItem[] {
  if (items[0]?.mainReviewOnly) return [];
  const latest = knownLatestAttempts(attempts);
  const selected = new Set<string>();
  return items.filter(item => {
    const attempt = latest.get(item.subtaskId);
    if (item.mainReviewOnly || item.outcome !== "completed" || attempt?.attemptId !== item.attemptId
      || attempt.disposition !== "finished" || attempt.outcome !== "completed") return false;
    if (attempt.dependsOn?.some(id => {
      const dependency = latest.get(id);
      const parts = unmetSplitParts(dependency, latest);
      if (parts) return parts.length > 0;
      return !selected.has(id) && (!dependency || !isReviewDependencyProcessed(dependency));
    })) return false;
    selected.add(item.subtaskId);
    return true;
  });
}

function planReviewBatch(
  candidates: readonly LoopPlusReviewItem[],
  seenAttempts: readonly LoopPlusSeenAttempt[],
  maxItems: number,
): { items: LoopPlusReviewItem[]; selectedEvents: Set<string>; dependencyBlocks: LoopPlusDependencyBlock[] } {
  const splits = collectLoopPlusSplitReviewIds(candidates, seenAttempts);
  if (splits.size) candidates = candidates.slice().sort((left, right) => Number(splits.has(right.eventId)) - Number(splits.has(left.eventId)));
  const latest = knownLatestAttempts(seenAttempts);
  const seenByAttempt = new Map<string, LoopPlusSeenAttempt>();
  for (const attempt of seenAttempts) seenByAttempt.set(attempt.attemptId, attempt);
  const candidateIndex = new Map<string, number>();
  for (let index = 0; index < candidates.length; index += 1) {
    candidateIndex.set(candidates[index].attemptId, index);
  }

  const outgoing = candidates.map(() => [] as number[]);
  const incoming = candidates.map(() => [] as number[]);
  const indegree = candidates.map(() => 0);
  const directBlocks: LoopPlusDependencyBlock[][] = candidates.map(() => []);
  for (let index = 0; index < candidates.length; index += 1) {
    const item = candidates[index];
    const eventAttempt = seenByAttempt.get(item.attemptId);
    for (const dependencyId of eventAttempt?.dependsOn ?? []) {
      const dependency = latest.get(dependencyId);
      const parts = unmetSplitParts(dependency, latest);
      if (parts) {
        for (const part of parts) directBlocks[index].push({
          subtaskId: item.subtaskId, attemptId: item.attemptId, dependencyId: part.subtaskId,
          dependencyAttemptId: part.attemptId, reason: dependencyBlockReason(part),
        });
        continue;
      }
      if (dependency && isReviewDependencyProcessed(dependency)) continue;
      if (dependency?.disposition === "finished") {
        const prerequisiteIndex = candidateIndex.get(dependency.attemptId);
        if (prerequisiteIndex !== undefined) {
          outgoing[prerequisiteIndex].push(index);
          incoming[index].push(prerequisiteIndex);
          indegree[index] += 1;
          continue;
        }
      }
      directBlocks[index].push({
        subtaskId: item.subtaskId,
        attemptId: item.attemptId,
        dependencyId,
        dependencyAttemptId: dependency?.attemptId ?? null,
        reason: dependency ? dependencyReviewBlockReason(dependency) : "execution_pending",
      });
    }
  }

  const ready = new StableIndexHeap();
  for (let index = 0; index < candidates.length; index += 1) {
    if (indegree[index] === 0 && directBlocks[index].length === 0) ready.push(index);
  }
  const selectedIndexes: number[] = [];
  let batchPolicyVersion: LoopPlusAcceptancePolicyVersion | undefined;
  while (ready.size > 0 && selectedIndexes.length < maxItems) {
    const index = ready.pop();
    const policyVersion = reviewPolicyVersion(candidates[index]);
    batchPolicyVersion ??= policyVersion;
    if (policyVersion !== batchPolicyVersion) continue;
    selectedIndexes.push(index);
    for (const dependent of outgoing[index]) {
      indegree[dependent] -= 1;
      if (indegree[dependent] === 0 && directBlocks[dependent].length === 0) ready.push(dependent);
    }
  }

  const items = selectedIndexes.map(index => candidates[index]);
  const selectedEvents = new Set(items.map(({ eventId }) => eventId));
  const dependencyBlocks: LoopPlusDependencyBlock[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    if (selectedEvents.has(candidates[index].eventId)) continue;
    dependencyBlocks.push(...directBlocks[index]);
    for (const dependencyIndex of incoming[index]) {
      if (selectedEvents.has(candidates[dependencyIndex].eventId)) continue;
      const prerequisite = candidates[dependencyIndex];
      dependencyBlocks.push({
        subtaskId: candidates[index].subtaskId,
        attemptId: candidates[index].attemptId,
        dependencyId: prerequisite.subtaskId,
        dependencyAttemptId: prerequisite.attemptId,
        reason: dependencyReviewBlockReason(latest.get(prerequisite.subtaskId)!),
      });
    }
  }
  return {
    items,
    selectedEvents,
    dependencyBlocks,
  };
}

function isReviewDependencyProcessed(attempt: LoopPlusSeenAttempt): boolean {
  return attempt.disposition === "reviewed" || attempt.disposition === "reported" || attempt.disposition === "closed";
}

function reviewPolicyVersion(item: LoopPlusReviewItem): LoopPlusAcceptancePolicyVersion {
  return item.acceptancePolicyVersion ?? LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1;
}

function dependencyReviewBlockReason(attempt: LoopPlusSeenAttempt): LoopPlusDependencyBlock["reason"] {
  if (attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return "closed";
  if (attempt.disposition === "open") return "execution_pending";
  if (attempt.requiresAcceptance === false && attempt.outcome === "completed") return "report_pending";
  if (attempt.outcome === "failed" || attempt.outcome === "stopped") return "failed";
  return "review_pending";
}

function sameReviewEventOrder(left: readonly LoopPlusReviewItem[], right: readonly LoopPlusReviewItem[]): boolean {
  return left.length === right.length && left.every((item, index) => item.eventId === right[index].eventId);
}

class StableIndexHeap {
  private readonly values: number[] = [];

  get size(): number {
    return this.values.length;
  }

  push(value: number): void {
    let index = this.values.length;
    this.values.push(value);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.values[parent] <= value) break;
      this.values[index] = this.values[parent];
      index = parent;
    }
    this.values[index] = value;
  }

  pop(): number {
    const first = this.values[0];
    const last = this.values.pop() as number;
    if (this.values.length === 0) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      if (left >= this.values.length) break;
      const right = left + 1;
      const child = right < this.values.length && this.values[right] < this.values[left] ? right : left;
      if (this.values[child] >= last) break;
      this.values[index] = this.values[child];
      index = child;
    }
    this.values[index] = last;
    return first;
  }
}

function dependencyBlockReason(attempt: LoopPlusSeenAttempt): LoopPlusDependencyBlock["reason"] {
  if (attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return "closed";
  if (attempt.outcome === "failed" || attempt.outcome === "stopped"
    || (attempt.disposition === "reviewed" && attempt.acceptance === "failed")) return "failed";
  if (attempt.disposition === "open") return "execution_pending";
  if (attempt.requiresAcceptance === false) return "report_pending";
  return "review_pending";
}

function validateDependencyGraph(
  historical: Map<string, LoopPlusSeenAttempt>,
  candidates: readonly ParsedSpec[],
  invalid?: Set<string>,
): string | null {
  const graph = new Map<string, readonly string[]>();
  for (const [id, attempt] of historical) {
    graph.set(id, attempt.splitInto ?? attempt.dependsOn ?? []);
  }
  for (const candidate of candidates) graph.set(candidate.subtaskId, candidate.dependsOn ?? []);
  for (const [id, dependencies] of graph) {
    for (const dependency of dependencies) {
      if (!graph.has(dependency)) {
        invalid?.add(id);
        return `Unknown dependency "${dependency}" referenced by "${id}".`;
      }
    }
  }
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of graph.keys()) indegree.set(id, 0);
  for (const [id, dependencies] of graph) {
    indegree.set(id, dependencies.length);
    for (const dependency of dependencies) {
      const list = dependents.get(dependency) ?? [];
      list.push(id);
      dependents.set(dependency, list);
    }
  }
  const ready: string[] = [];
  for (const [id, count] of indegree) if (count === 0) ready.push(id);
  let visited = 0;
  for (let cursor = 0; cursor < ready.length; cursor += 1) {
    const id = ready[cursor];
    visited += 1;
    for (const dependent of dependents.get(id) ?? []) {
      const count = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, count);
      if (count === 0) ready.push(dependent);
    }
  }
  if (visited === graph.size) return null;
  for (const [id, count] of indegree) if (count > 0) invalid?.add(id);
  return "Dependency graph contains a cycle.";
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function readRequiredId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    invalidSnapshot(field);
  }
  return value.trim();
}

function readNullableString(value: unknown, field: string): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    invalidSnapshot(field);
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function copyExecution(record: LoopPlusExecutionRecord): LoopPlusExecutionRecord {
  return {
    subtaskId: record.subtaskId,
    attemptId: record.attemptId,
    ...(record.requiresAcceptance !== undefined ? { requiresAcceptance: record.requiresAcceptance } : {}),
    title: record.title,
    conflictGroup: record.conflictGroup,
    writeFiles: record.writeFiles.slice(),
    ...(record.dependsOn !== undefined ? { dependsOn: record.dependsOn.slice() } : {}),
    ...(record.afterReadyReviews ? { afterReadyReviews: true } : {}),
    state: record.state,
  };
}

function copyReview(record: LoopPlusReviewItem): LoopPlusReviewItem {
  return {
    eventId: record.eventId,
    subtaskId: record.subtaskId,
    attemptId: record.attemptId,
    outcome: record.outcome,
    detail: record.detail,
    ...(record.mainReviewOnly ? { mainReviewOnly: true } : {}),
    ...(record.splitReview ? { splitReview: true } : {}),
    ...(record.acceptancePolicyVersion ? { acceptancePolicyVersion: record.acceptancePolicyVersion } : {}),
    ...(record.acceptanceEvidenceVersion ? { acceptanceEvidenceVersion: record.acceptanceEvidenceVersion } : {}),
  };
}

function validateReplacementLinks(seenAttempts: readonly LoopPlusSeenAttempt[]): void {
  const byId = new Map<string, LoopPlusSeenAttempt>();
  const previousBySubtask = new Map<string, LoopPlusSeenAttempt>();
  const replaced = new Set<string>();
  for (const [index, attempt] of seenAttempts.entries()) {
    const sourceId = attempt.replacesAttemptId;
    if (sourceId) {
      const source = byId.get(sourceId);
      if (!source || source.subtaskId !== attempt.subtaskId || source.disposition !== "closed"
        || previousBySubtask.get(attempt.subtaskId) !== source || replaced.has(sourceId)) {
        invalidSnapshot(`seenAttempts[${index}].replacesAttemptId`);
      }
      replaced.add(sourceId);
    }
    byId.set(attempt.attemptId, attempt);
    previousBySubtask.set(attempt.subtaskId, attempt);
  }
}

function copySeen(record: LoopPlusSeenAttempt): LoopPlusSeenAttempt {
  return {
    subtaskId: record.subtaskId,
    attemptId: record.attemptId,
    disposition: record.disposition,
    ...(record.requiresAcceptance !== undefined ? { requiresAcceptance: record.requiresAcceptance } : {}),
    ...(record.outcome ? { outcome: record.outcome } : {}),
    ...(record.acceptance ? { acceptance: record.acceptance } : {}),
    ...(record.acceptancePolicyVersion ? { acceptancePolicyVersion: record.acceptancePolicyVersion } : {}),
    ...(record.acceptanceEvidenceVersion ? { acceptanceEvidenceVersion: record.acceptanceEvidenceVersion } : {}),
    ...(record.acceptanceReason ? { acceptanceReason: record.acceptanceReason } : {}),
    ...(record.repairDiscardReason ? { repairDiscardReason: record.repairDiscardReason } : {}),
    ...(record.noRepairReason ? { noRepairReason: record.noRepairReason } : {}),
    ...(record.reviewReport ? { reviewReport: record.reviewReport } : {}),
    ...(record.parallelReviewed ? { parallelReviewed: true } : {}),
    ...(record.repairOfAttemptId ? { repairOfAttemptId: record.repairOfAttemptId } : {}),
    ...(record.checks ? { checks: record.checks.map(item => ({ ...item,
      ...(item.criteria ? { criteria: item.criteria.map(criterion => ({ ...criterion })) } : {}) })) } : {}),
    ...(record.acceptancePlanResults ? { acceptancePlanResults: record.acceptancePlanResults.map(item => ({ ...item,
      ...(item.criteria ? { criteria: item.criteria.map(criterion => ({ ...criterion })) } : {}) })) } : {}),
    ...(record.expectedAcceptancePlanKeys !== undefined ? { expectedAcceptancePlanKeys: record.expectedAcceptancePlanKeys.slice() } : {}),
    ...(record.repairGuidance ? { repairGuidance: record.repairGuidance } : {}),
    ...(record.repairParts ? { repairParts: record.repairParts.map(part => ({ ...part })) } : {}),
    ...(record.splitInto ? { splitInto: record.splitInto.slice() } : {}),
    ...(record.acceptanceGate ? { acceptanceGate: true } : {}),
    ...(record.repairRequired ? { repairRequired: true } : {}),
    ...(record.repairDispatch ? { repairDispatch: record.repairDispatch } : {}),
    ...(record.repairOrder !== undefined ? { repairOrder: record.repairOrder } : {}),
    ...(record.dependsOn !== undefined ? { dependsOn: record.dependsOn.slice() } : {}),
    ...(record.replacesAttemptId ? { replacesAttemptId: record.replacesAttemptId } : {}),
  };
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
      testsCheckDetail: string;
      markTestsCheckFailed: true;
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
    testsCheckDetail: detail,
    markTestsCheckFailed: true,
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

export function markLoopPlusTestsCheckFailed(check: {
  name: string;
  passed: boolean;
  detail?: string;
  criteria?: LoopPlusAcceptanceCriterionResult[];
}, detail: string): {
  name: string;
  passed: boolean;
  detail?: string;
  criteria?: LoopPlusAcceptanceCriterionResult[];
} {
  if (check.name !== "tests") return check;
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

function readSeenAcceptance(value: unknown, field: string): LoopPlusReviewAcceptance | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value !== "passed" && value !== "failed" && value !== "cancelled") {
    invalidSnapshot(field);
  }
  return value;
}

function readSeenOutcome(value: unknown, field: string): LoopPlusExecutionOutcome | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isOutcome(value)) {
    invalidSnapshot(field);
  }
  return value;
}

function readSnapshotAcceptanceChecks(
  value: unknown,
  field: string,
  policyVersion?: LoopPlusAcceptancePolicyVersion,
): LoopPlusSeenAttempt["checks"] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 12) invalidSnapshot(field);
  const checks = value.map(item => {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim() || typeof item.passed !== "boolean"
      || item.detail !== undefined && (typeof item.detail !== "string" || !item.detail.trim())) invalidSnapshot(field);
    const name = item.name.trim();
    const criteria = item.criteria === undefined
      ? undefined
      : normalizeLoopPlusAcceptanceCriterionResults(item.criteria, getLoopPlusDefaultAcceptanceCriteria(name, policyVersion ?? 1));
    if (item.criteria !== undefined && !criteria
      || usesLoopPlusAcceptanceCriteria(policyVersion) && !criteria
      || criteria && item.passed !== deriveLoopPlusAcceptanceItemPassed(criteria)) invalidSnapshot(field);
    return {
      name,
      passed: item.passed,
      ...(item.detail ? { detail: item.detail.trim() } : {}),
      ...(criteria ? { criteria } : {}),
    };
  });
  if (new Set(checks.map(item => item.name)).size !== checks.length) invalidSnapshot(field);
  return checks;
}

function readSnapshotAcceptancePlanResults(
  value: unknown,
  field: string,
  policyVersion?: LoopPlusAcceptancePolicyVersion,
): LoopPlusSeenAttempt["acceptancePlanResults"] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 12) invalidSnapshot(field);
  const results = value.map(item => {
    if (!isRecord(item) || typeof item.key !== "string" || !item.key.trim() || typeof item.passed !== "boolean"
      || item.reason !== undefined && (typeof item.reason !== "string" || !item.reason.trim())) invalidSnapshot(field);
    const key = item.key.trim();
    const criteria = item.criteria === undefined
      ? undefined
      : normalizeLoopPlusAcceptanceCriterionResults(item.criteria, getLoopPlusAdditionalAcceptanceCriteria(key, policyVersion ?? 1));
    if (item.criteria !== undefined && !criteria
      || usesLoopPlusAcceptanceCriteria(policyVersion) && !criteria
      || criteria && item.passed !== deriveLoopPlusAcceptanceItemPassed(criteria)) invalidSnapshot(field);
    return {
      key,
      passed: item.passed,
      ...(item.reason ? { reason: item.reason.trim() } : {}),
      ...(criteria ? { criteria } : {}),
    };
  });
  if (new Set(results.map(item => item.key)).size !== results.length) invalidSnapshot(field);
  return results;
}

function readSnapshotAcceptancePlanKeys(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 12) invalidSnapshot(field);
  const keys = value.map(item => {
    if (typeof item !== "string" || !item.trim()) invalidSnapshot(field);
    return item.trim();
  });
  if (new Set(keys).size !== keys.length) invalidSnapshot(field);
  return keys;
}

function sameAcceptancePlanKeys(
  expectedKeys: readonly string[],
  results: readonly { key: string }[] | undefined,
): boolean {
  return Boolean(results && results.length === expectedKeys.length
    && expectedKeys.every(key => results.some(result => result.key === key)));
}

function readAcceptancePolicyVersion(value: unknown, field: string): LoopPlusAcceptancePolicyVersion {
  if (isLoopPlusAcceptancePolicyVersion(value)) return value;
  invalidSnapshot(field);
}

function readAcceptanceEvidenceVersion(value: unknown, field: string): 1 {
  if (value === 1) return value;
  invalidSnapshot(field);
}

function isOutcome(value: unknown): value is LoopPlusExecutionOutcome {
  return typeof value === "string" && EXECUTION_OUTCOMES.some((outcome) => outcome === value);
}

function isDisposition(value: unknown): value is LoopPlusAttemptDisposition {
  return value === "open" || value === "finished" || value === "reviewed" || value === "reported" || value === "closed";
}

function isSettledLoopPlusAttempt(disposition: LoopPlusAttemptDisposition): boolean {
  return disposition === "reviewed" || disposition === "reported" || disposition === "closed";
}

function readOptionalBoolean(value: unknown, field: string): { requiresAcceptance?: boolean } {
  if (value === undefined) return {};
  if (typeof value !== "boolean") invalidSnapshot(field);
  return { requiresAcceptance: value };
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalidSnapshot(reason: string): never {
  throw new Error(`Invalid Loop+ scheduler snapshot: ${reason}`);
}
