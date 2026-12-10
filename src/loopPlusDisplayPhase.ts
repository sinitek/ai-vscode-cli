import { isLoopBlockerSummary } from "./loopBlocker";
import type { LoopPlusPanelProjection, LoopPlusPanelSeenAttempt } from "./webview/loopGroupChatPanelTypes";

type LoopPlusRunningItem = Extract<LoopPlusPanelProjection, { ok: true }>["running"][number];
type ReviewedAcceptance = NonNullable<LoopPlusPanelSeenAttempt["acceptance"]>;

export type LoopPlusPauseReason = "user-stop" | "error" | "task";

/** 活动文案只消费这些键，不再回扫 running[]。 */
export type LoopPlusActivityCopy = {
  /** activity 为 waiting，且仍有运行项在等任务存储。 */
  waitingForStorage: boolean;
  /** activity 为 waiting，且仍有运行项已中断。等存储优先于本键。 */
  awaitingContinuation: boolean;
  pauseReason: LoopPlusPauseReason;
  parallelReviewPhase?: NonNullable<Extract<LoopPlusPanelProjection, { ok: true }>["parallelReviewPhase"]>;
  /** 思考气泡保留的运行项：跳过 interrupted，保留 waitingForStorage。活动已完成时为空。 */
  thinkingRunning: readonly LoopPlusRunningItem[];
  /** 名册里没有主成员时，思考气泡沿用的主状态。 */
  thinkingMainFallback: string;
};

export type LoopPlusDisplayTask = {
  status?: string;
  userStopSource?: string | null;
  loopPlusBlockerKind?: "admin_required";
  loopPlusBlockReview?: { state?: string } | null;
  finalSummary?: string | null;
};

export type LoopPlusTerminalAttempt = {
  attemptId: string;
  disposition: LoopPlusPanelSeenAttempt["disposition"];
  outcome?: LoopPlusPanelSeenAttempt["outcome"];
  /** raw：用调度验收和 outcome 现算。normalized：已投影的 acceptance 原样使用，缺省不再重算。 */
  source: "raw" | "normalized";
  rawAcceptance?: ReviewedAcceptance;
  normalizedAcceptance?: ReviewedAcceptance;
  noRepairReason?: string;
  requiresAcceptance?: boolean;
};

export type LoopPlusTerminalStatus = "closed" | "acceptance_cancelled" | "acceptance_passed" | "acceptance_failed" | "no_acceptance";

export type LoopPlusTerminalRoster = {
  status?: LoopPlusTerminalStatus;
  acceptanceByAttemptId: ReadonlyMap<string, ReviewedAcceptance>;
};

export function resolveLoopPlusTerminalRosterStatus(input: {
  latest?: LoopPlusTerminalAttempt;
  latestAcceptance?: ReviewedAcceptance;
  latestReviewed?: LoopPlusTerminalAttempt;
  latestReviewedAcceptance?: ReviewedAcceptance;
}): LoopPlusTerminalStatus | undefined {
  const { latest, latestAcceptance, latestReviewed, latestReviewedAcceptance } = input;
  if (!latest) return undefined;
  if (latest.disposition === "closed") return "closed";
  if (latestAcceptance === "cancelled") return "acceptance_cancelled";
  if (latestAcceptance === "failed" && latest.noRepairReason) return "acceptance_passed";
  if (latest.requiresAcceptance === false
    && latest.outcome === "completed"
    && (latest.disposition === "finished" || latest.disposition === "reported")) return "no_acceptance";
  if (!latestReviewed) return undefined;
  return latestReviewedAcceptance === "failed" ? "acceptance_failed" : "acceptance_passed";
}

/**
 * 验收结论、noRepairReason、requiresAcceptance === false 三条终态放在一起。
 * 优先级：closed、cancelled、failed 且 noRepairReason、免验收，然后最近一次已复核。
 * noRepairReason 只改变名册状态，不改变 acceptance。缺省验收结论是 passed。
 */
export function resolveLoopPlusTerminalRoster(
  attempts: readonly LoopPlusTerminalAttempt[],
  recordedStatus: string | undefined,
): LoopPlusTerminalRoster {
  const acceptanceByAttemptId = new Map<string, ReviewedAcceptance>();
  let latest: LoopPlusTerminalAttempt | undefined;
  let latestReviewed: LoopPlusTerminalAttempt | undefined;
  for (const attempt of attempts) {
    latest = attempt;
    if (attempt.disposition === "reviewed") latestReviewed = attempt;
    const acceptance = resolveLoopPlusReviewedAcceptance(attempt, recordedStatus);
    if (acceptance) acceptanceByAttemptId.set(attempt.attemptId, acceptance);
  }
  const status = resolveLoopPlusTerminalRosterStatus({
    latest,
    latestAcceptance: latest ? acceptanceByAttemptId.get(latest.attemptId) : undefined,
    latestReviewed,
    latestReviewedAcceptance: latestReviewed ? acceptanceByAttemptId.get(latestReviewed.attemptId) : undefined,
  });
  if (!status) return { acceptanceByAttemptId };
  return {
    status,
    acceptanceByAttemptId,
  };
}

export function resolveLoopPlusDisplayPhase(input: {
  projection: LoopPlusPanelProjection;
  task?: LoopPlusDisplayTask;
  mainModelRunning?: boolean;
}): {
  mainStatus: string;
  activityCopy: LoopPlusActivityCopy;
  subtaskStatus(subtaskId: string, recordedStatus: string): string;
  subtaskWaitingForStorage(subtaskId: string): boolean;
  /** 未中断的修复中子任务，名册沿用现有对话按钮。 */
  openRepairSubtaskIds: readonly string[];
} {
  const { projection } = input;
  const task = input.task ?? {};
  const activityCopy = loopPlusActivityCopy(projection, task);
  let statusIndex: ReturnType<typeof createSubtaskStatusIndex> | undefined;
  const getStatusIndex = () => statusIndex ??= createSubtaskStatusIndex(projection);
  return {
    mainStatus: loopPlusMainStatus(projection, task, input.mainModelRunning === true),
    activityCopy,
    subtaskStatus(subtaskId, recordedStatus) {
      return getStatusIndex().status(subtaskId, recordedStatus);
    },
    subtaskWaitingForStorage(subtaskId) {
      return getStatusIndex().waitingForStorage(subtaskId);
    },
    openRepairSubtaskIds: projection.ok
      ? projection.running.filter((item) => item.repairing === true && item.interrupted !== true).map((item) => item.subtaskId)
      : [],
  };
}

export function resolveLoopPlusReviewedAcceptance(attempt: LoopPlusTerminalAttempt, recordedStatus: string | undefined): ReviewedAcceptance | undefined {
  if (attempt.disposition !== "reviewed") return undefined;
  if (attempt.source === "normalized") return attempt.normalizedAcceptance;
  const recordedAcceptance = attempt.rawAcceptance;
  if (recordedAcceptance === "cancelled") return "cancelled";
  if (recordedAcceptance === "failed" || attempt.outcome === "failed" || attempt.outcome === "stopped") return "failed";
  if (recordedAcceptance === "passed" || attempt.outcome === "completed") return "passed";
  if (recordedStatus === "blocked") return "failed";
  return "passed";
}

function resolveSeenAttemptRosterStatus(attempts: readonly LoopPlusPanelSeenAttempt[], recordedStatus: string): string | undefined {
  const latest = attempts.at(-1);
  if (!latest) return undefined;
  let latestReviewed: LoopPlusPanelSeenAttempt | undefined;
  for (const attempt of attempts) if (attempt.disposition === "reviewed") latestReviewed = attempt;
  const normalizeAttempt = (item: LoopPlusPanelSeenAttempt | undefined): LoopPlusTerminalAttempt | undefined => item && ({
    attemptId: item.attemptId,
    disposition: item.disposition,
    outcome: item.outcome,
    source: "normalized",
    normalizedAcceptance: item.acceptance,
    noRepairReason: item.noRepairReason,
    requiresAcceptance: item.requiresAcceptance,
  });
  const latestTerminal = normalizeAttempt(latest);
  const reviewedTerminal = normalizeAttempt(latestReviewed);
  return resolveLoopPlusTerminalRosterStatus({
    latest: latestTerminal,
    latestAcceptance: latestTerminal ? resolveLoopPlusReviewedAcceptance(latestTerminal, recordedStatus) : undefined,
    latestReviewed: reviewedTerminal,
    latestReviewedAcceptance: reviewedTerminal ? resolveLoopPlusReviewedAcceptance(reviewedTerminal, recordedStatus) : undefined,
  });
}

type LoopPlusSubtaskStatusIndex = {
  status(subtaskId: string, recordedStatus: string): string;
  waitingForStorage(subtaskId: string): boolean;
};

function createSubtaskStatusIndex(projection: LoopPlusPanelProjection): LoopPlusSubtaskStatusIndex {
  if (!projection.ok) return { status: () => "invalid", waitingForStorage: () => false };
  const firstBySubtask = <T extends { subtaskId: string }>(items: readonly T[]) => {
    const index = new Map<string, T>();
    for (const item of items) if (!index.has(item.subtaskId)) index.set(item.subtaskId, item);
    return index;
  };
  const reviewBySubtask = firstBySubtask(projection.reviewQueue);
  const runningBySubtask = firstBySubtask(projection.running);
  const pendingBySubtask = firstBySubtask(projection.pending);
  const attemptsBySubtask = new Map<string, LoopPlusPanelSeenAttempt[]>();
  for (const attempt of projection.seenAttempts) {
    const attempts = attemptsBySubtask.get(attempt.subtaskId);
    if (attempts) attempts.push(attempt);
    else attemptsBySubtask.set(attempt.subtaskId, [attempt]);
  }
  const statusCache = new Map<string, Map<string, string>>();
  const waitingStorageIds = new Set(projection.running.filter((item) => item.waitingForStorage === true).map((item) => item.subtaskId));
  return {
    status(subtaskId, recordedStatus) {
      let byRecordedStatus = statusCache.get(subtaskId);
      const cached = byRecordedStatus?.get(recordedStatus);
      if (cached !== undefined) return cached;
      const review = projection.currentReview?.subtaskId === subtaskId
        ? projection.currentReview
        : reviewBySubtask.get(subtaskId);
      let status: string;
      if (review) {
        if (projection.activeSplitEventId === review.eventId) status = "splitting";
        else if (review.waitingSplit) status = "waiting_split";
        else if ((projection.activity === "reviewing" || projection.activeSplitEventId) && projection.activeReviewEventIds?.includes(review.eventId)) status = "reviewing";
        else status = "queued_review";
      } else {
        const running = runningBySubtask.get(subtaskId);
        const pending = pendingBySubtask.get(subtaskId);
        const attempts = attemptsBySubtask.get(subtaskId) ?? [];
        const latest = attempts.at(-1);
        if (running) status = (running.waitingForStorage || running.waitingForTab) ? "pending" : running.interrupted ? "waiting_continuation" : running.repairing ? "repairing" : "running";
        else if (pending) status = pending.repairing ? "waiting_repair" : "pending";
        else if (latest?.splitInto?.length) status = "split";
        else if (latest?.repairDiscarded) status = "closed";
        else if (latest?.splitStatus) status = latest.splitStatus;
        else if (latest?.waitingRepair) status = "waiting_repair";
        else status = resolveSeenAttemptRosterStatus(attempts, recordedStatus)
          ?? (recordedStatus === "completed" ? "execution_completed"
            : recordedStatus === "blocked" ? "blocked"
            : recordedStatus === "skipped" ? "stopped"
            : "not_in_snapshot");
      }
      if (!byRecordedStatus) statusCache.set(subtaskId, byRecordedStatus = new Map());
      byRecordedStatus.set(recordedStatus, status);
      return status;
    },
    waitingForStorage(subtaskId) { return waitingStorageIds.has(subtaskId); },
  };
}

function loopPlusMainStatus(projection: LoopPlusPanelProjection, task: LoopPlusDisplayTask, mainModelRunning: boolean): string {
  if (!projection.ok) return "invalid";
  if (projection.activity === "reviewing" && projection.parallelReviewPhase === "running") {
    return mainModelRunning ? "running" : "waiting";
  }
  const blocked = projection.activity === "paused" && task.status === "needs-review"
    && (task.loopPlusBlockerKind === "admin_required"
      || (task.loopPlusBlockReview?.state === "reviewed" && isLoopBlockerSummary(task.finalSummary ?? undefined)));
  return blocked ? "blocked" : projection.activity;
}

function loopPlusActivityCopy(projection: LoopPlusPanelProjection, task: LoopPlusDisplayTask): LoopPlusActivityCopy {
  const pauseReason: LoopPlusPauseReason = task.userStopSource ? "user-stop" : task.status === "error" ? "error" : "task";
  if (!projection.ok) {
    return {
      waitingForStorage: false,
      awaitingContinuation: false,
      pauseReason,
      thinkingRunning: [],
      thinkingMainFallback: "invalid",
    };
  }
  const waiting = projection.activity === "waiting";
  return {
    waitingForStorage: waiting && projection.running.some((item) => item.waitingForStorage === true),
    awaitingContinuation: waiting && projection.running.some((item) => item.interrupted === true),
    pauseReason,
    ...(projection.parallelReviewPhase ? { parallelReviewPhase: projection.parallelReviewPhase } : {}),
    thinkingRunning: projection.activity === "completed" ? [] : projection.running.filter((item) => item.interrupted !== true && !item.waitingForTab),
    thinkingMainFallback: projection.parallelReviewPhase === "running" ? "waiting" : projection.activity,
  };
}
