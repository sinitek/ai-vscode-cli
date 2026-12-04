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
  for (const attempt of attempts) {
    const acceptance = reviewedAcceptance(attempt, recordedStatus);
    if (acceptance) acceptanceByAttemptId.set(attempt.attemptId, acceptance);
  }
  const latest = attempts[attempts.length - 1];
  if (!latest) return { acceptanceByAttemptId };
  if (latest.disposition === "closed") return { status: "closed", acceptanceByAttemptId };
  const latestAcceptance = acceptanceByAttemptId.get(latest.attemptId);
  if (latestAcceptance === "cancelled") return { status: "acceptance_cancelled", acceptanceByAttemptId };
  if (latestAcceptance === "failed" && latest.noRepairReason) return { status: "acceptance_passed", acceptanceByAttemptId };
  if (latest.requiresAcceptance === false
    && latest.outcome === "completed"
    && (latest.disposition === "finished" || latest.disposition === "reported")) {
    return { status: "no_acceptance", acceptanceByAttemptId };
  }
  const latestReviewed = [...attempts].reverse().find((attempt) => attempt.disposition === "reviewed");
  if (!latestReviewed) return { acceptanceByAttemptId };
  const reviewed = acceptanceByAttemptId.get(latestReviewed.attemptId);
  return {
    status: reviewed === "failed" ? "acceptance_failed" : "acceptance_passed",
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
  return {
    mainStatus: loopPlusMainStatus(projection, task, input.mainModelRunning === true),
    activityCopy,
    subtaskStatus(subtaskId, recordedStatus) {
      return loopPlusSubtaskStatus(projection, subtaskId, recordedStatus);
    },
    subtaskWaitingForStorage(subtaskId) {
      return projection.ok === true && projection.running.some((item) => item.subtaskId === subtaskId && item.waitingForStorage === true);
    },
    openRepairSubtaskIds: projection.ok
      ? projection.running.filter((item) => item.repairing === true && item.interrupted !== true).map((item) => item.subtaskId)
      : [],
  };
}

function reviewedAcceptance(attempt: LoopPlusTerminalAttempt, recordedStatus: string | undefined): ReviewedAcceptance | undefined {
  if (attempt.disposition !== "reviewed") return undefined;
  if (attempt.source === "normalized") return attempt.normalizedAcceptance;
  const recordedAcceptance = attempt.rawAcceptance;
  if (recordedAcceptance === "cancelled") return "cancelled";
  if (recordedAcceptance === "failed" || attempt.outcome === "failed" || attempt.outcome === "stopped") return "failed";
  if (recordedAcceptance === "passed" || attempt.outcome === "completed") return "passed";
  if (recordedStatus === "blocked") return "failed";
  return "passed";
}

function loopPlusSubtaskStatus(projection: LoopPlusPanelProjection, subtaskId: string, recordedStatus: string): string {
  if (!projection.ok) return "invalid";
  const review = projection.currentReview?.subtaskId === subtaskId
    ? projection.currentReview
    : projection.reviewQueue.find((item) => item.subtaskId === subtaskId);
  if (review) {
    if (projection.activeSplitEventId === review.eventId) return "splitting";
    if (review.waitingSplit) return "waiting_split";
    if ((projection.activity === "reviewing" || projection.activeSplitEventId) && projection.activeReviewEventIds?.includes(review.eventId)) return "reviewing";
    return "queued_review";
  }
  const running = projection.running.find((item) => item.subtaskId === subtaskId);
  if (running) {
    if (running.waitingForStorage) return "pending";
    return running.interrupted ? "waiting_continuation" : running.repairing ? "repairing" : "running";
  }
  const pending = projection.pending.find((item) => item.subtaskId === subtaskId);
  if (pending) return pending.repairing ? "waiting_repair" : "pending";
  const attempts = projection.seenAttempts.filter((item) => item.subtaskId === subtaskId);
  if (attempts.at(-1)?.splitInto?.length) return "split";
  if (attempts.at(-1)?.repairDiscarded) return "closed";
  const splitStatus = attempts.at(-1)?.splitStatus;
  if (splitStatus) return splitStatus;
  if (attempts.at(-1)?.waitingRepair) return "waiting_repair";
  return resolveLoopPlusTerminalRoster(attempts.map((item) => ({
    attemptId: item.attemptId,
    disposition: item.disposition,
    outcome: item.outcome,
    source: "normalized",
    normalizedAcceptance: item.acceptance,
    noRepairReason: item.noRepairReason,
    requiresAcceptance: item.requiresAcceptance,
  })), recordedStatus).status
    ?? (recordedStatus === "completed" ? "execution_completed"
      : recordedStatus === "blocked" ? "blocked"
      : recordedStatus === "skipped" ? "stopped"
      : "not_in_snapshot");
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
    thinkingRunning: projection.activity === "completed" ? [] : projection.running.filter((item) => item.interrupted !== true),
    thinkingMainFallback: projection.parallelReviewPhase === "running" ? "waiting" : projection.activity,
  };
}
