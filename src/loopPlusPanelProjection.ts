import { matchesRunningSubtaskTab, type RunningSubtaskTab } from "./loopSubtaskActivity";
import { resolveLoopSchedulingMode, type LoopTaskRecord } from "./loopTaskStore";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler, type LoopPlusExecutionRecord, type LoopPlusReviewItem, type LoopPlusSchedulerPhase } from "./loopPlusScheduler";
import { collectUnplannedRepairSplits, collectLoopPlusRepairRounds, collectLoopPlusSplitReviewIds } from "./loopPlusRepairAnalysis";
import type { CloneReviewPhase } from "./loopplusclonereview";
import { getLoopSubtaskDisplayTitle } from "./loopConversationPresentation";
import { resolveLoopPlusReviewedAcceptance } from "./loopPlusDisplayPhase";
import type { LoopPlusPanelProjection, LoopRouteCapabilityHold } from "./webview/loopGroupChatPanelTypes";

export function projectLoopPlusPanel(
  task: Pick<LoopTaskRecord, "schedulingMode" | "loopPlus" | "status" | "runtimeInterrupted" | "loopPlusMainPhase"> & {
    subTasks?: LoopTaskRecord["subTasks"];
  },
  activeReviewEventIds: readonly string[] = [],
  mainModelRunning = false,
  localExecutionInactive = false,
  parallelReviewPhase?: CloneReviewPhase,
  activeSplitEventId?: string,
  waitingSplitEventIds: readonly string[] = [],
  runningTabs?: readonly RunningSubtaskTab[],
): LoopPlusPanelProjection | null {
  if (resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven") {
    return null;
  }
  if (task.loopPlus === undefined || task.loopPlus === null) {
    return invalidLoopPlusProjection("missing");
  }
  try {
    const routeCapabilityHold = readLoopRouteCapabilityHold((task.loopPlus as Record<string, unknown>).routeCapabilityHold);
    const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    const snapshot = scheduler.snapshot();
    const view = scheduler.wait().view;
    const { repairRoundByAttempt, repairRoundsBySubtask } = collectLoopPlusRepairRounds(snapshot.seenAttempts);
    const reviewItems = view.currentReview ? [view.currentReview, ...view.reviewQueue] : view.reviewQueue;
    const queuedSplits = collectLoopPlusSplitReviewIds(reviewItems, snapshot.seenAttempts);
    for (const eventId of waitingSplitEventIds) queuedSplits.add(eventId);
    const splitObligations = new Set(collectUnplannedRepairSplits(snapshot.seenAttempts).map(item => item.attemptId));
    const projectReview = (item: LoopPlusReviewItem) => {
      const repairRound = repairRoundByAttempt.get(item.attemptId);
      return {
        ...copyLoopPlusReviewItem(item),
        ...(queuedSplits.has(item.eventId) ? { waitingSplit: true as const } : {}),
        ...(repairRound !== undefined ? { repairRound } : {}),
      };
    };
    const currentReview = view.currentReview ? projectReview(view.currentReview) : null;
    const reviewQueue = view.reviewQueue.map(projectReview);
    const currentReviewCount = currentReview ? 1 : 0;
    const reviewQueueCount = reviewQueue.length;
    if (view.visibleReviewCount !== currentReviewCount + reviewQueueCount) {
      return invalidLoopPlusProjection("visibleReviewCount");
    }
    const queuedIds = [currentReview?.eventId, ...reviewQueue.map((item) => item.eventId)].filter((id): id is string => Boolean(id));
    const splitting = !localExecutionInactive && task.status === "running" && activeSplitEventId && (queuedIds.includes(activeSplitEventId) || snapshot.seenAttempts.some(item =>
        splitObligations.has(item.attemptId) && buildLoopPlusFinishEventId(item.subtaskId, item.attemptId) === activeSplitEventId));
    const distinctActiveIds = new Set(activeReviewEventIds);
    const activeBatchMatches = !localExecutionInactive && activeReviewEventIds.length > 0
      && distinctActiveIds.size === activeReviewEventIds.length
      && activeReviewEventIds.every((id) => queuedIds.includes(id));
    const activeIds = activeBatchMatches && parallelReviewPhase !== "preparing" ? [...activeReviewEventIds] : [];
    const runtimeInterrupted = task.status === "stopped"
      && task.runtimeInterrupted === true
      && !snapshot.completed
      && !snapshot.parentStopped;
    let activity = runtimeInterrupted ? "paused" : loopPlusActivityForPhase(view.phase, task.status);
    if (activity === "reviewing" && activeIds.length === 0) activity = "review_pending";
    if (localExecutionInactive && task.status === "running" && !snapshot.completed && !snapshot.parentStopped) {
      activity = "paused";
    }
    if (!localExecutionInactive && mainModelRunning && (activity === "idle" || activity === "waiting" || activity === "review_pending")) {
      activity = "running";
    }
    const subtaskById = new Map<string, {
      first: LoopTaskRecord["subTasks"][number];
      lastIndex: number;
      hasBlocked: boolean;
    }>();
    task.subTasks?.forEach((subtask, index) => {
      const existing = subtaskById.get(subtask.id);
      if (existing) {
        existing.lastIndex = index;
        existing.hasBlocked ||= subtask.status === "blocked";
      } else {
        subtaskById.set(subtask.id, { first: subtask, lastIndex: index, hasBlocked: subtask.status === "blocked" });
      }
    });
    const running = view.running.map((item) => {
      const subtaskEntry = subtaskById.get(item.subtaskId);
      const subtask = subtaskEntry?.first;
      const reservation = subtask?.launchReservation;
      const waitingForStorage = reservation?.attemptId === item.attemptId && reservation.state === "waiting";
      const interrupted = localExecutionInactive
        || subtaskEntry?.hasBlocked === true;
      const waitingForTab = runningTabs && !interrupted && !matchesRunningSubtaskTab(runningTabs, item.subtaskId, item.attemptId);
      return {
        ...copyLoopPlusExecutionItem(item),
        ...(waitingForTab ? { waitingForTab: true } : {}),
        ...(waitingForStorage ? { waitingForStorage: true } : {}),
        ...(interrupted ? { interrupted: true } : {}),
        ...(!interrupted && !waitingForStorage && repairRoundByAttempt.has(item.attemptId) ? { repairing: true } : {}),
      };
    });
    const blockingLabelsByAttempt = new Map<string, string[]>();
    if (view.dependencyBlocks?.length) {
      for (const { attemptId, dependencyId } of view.dependencyBlocks) {
        const index = subtaskById.get(dependencyId)?.lastIndex;
        const label = index === undefined ? `任务 ID ${dependencyId}` : getLoopSubtaskDisplayTitle(index, { title: "" });
        const labels = blockingLabelsByAttempt.get(attemptId);
        if (labels) labels.push(label);
        else blockingLabelsByAttempt.set(attemptId, [label]);
      }
    }
    return {
      ok: true,
      schedulingMode: "event_driven",
      activity: splitting || isLoopPlusDecomposing(task, activity, view, snapshot) ? "decomposing" : activity,
      phase: view.phase,
      wakePending: snapshot.wakePending,
      ...(routeCapabilityHold ? { routeCapabilityHold } : {}),
      currentReview,
      reviewQueue,
      activeReviewEventIds: activeIds,
      ...(splitting ? { activeSplitEventId } : {}),
      ...(parallelReviewPhase ? { parallelReviewPhase } : {}),
      currentReviewCount,
      reviewQueueCount,
      visibleReviewCount: view.visibleReviewCount,
      running,
      pending: view.pending.map((item) => {
        const blockingDependencyLabels = blockingLabelsByAttempt.get(item.attemptId);
        return {
          ...copyLoopPlusExecutionItem(item),
          ...(repairRoundByAttempt.has(item.attemptId) ? { repairing: true } : {}),
          ...(blockingDependencyLabels ? { blockingDependencyLabels } : {}),
        };
      }),
      runningCount: running.filter(item => !item.interrupted && !item.waitingForStorage && !item.waitingForTab).length,
      pendingCount: view.pending.length + running.filter(item => item.waitingForStorage || item.waitingForTab).length,
      ...(repairRoundsBySubtask.size ? { repairRoundsBySubtask: Object.fromEntries(repairRoundsBySubtask) } : {}),
      seenAttempts: snapshot.seenAttempts.map((item) => {
        const recordedStatus = subtaskById.get(item.subtaskId)?.first.status;
        const acceptance = resolveLoopPlusReviewedAcceptance({
          attemptId: item.attemptId,
          disposition: item.disposition,
          outcome: item.outcome,
          source: "raw",
          rawAcceptance: item.acceptance,
          noRepairReason: item.noRepairReason,
          requiresAcceptance: item.requiresAcceptance,
        }, recordedStatus);
        const awaitingSplit = item.repairRequired && (item.repairParts || splitObligations.has(item.attemptId));
        const splitStatus = splitting && buildLoopPlusFinishEventId(item.subtaskId, item.attemptId) === activeSplitEventId
          ? "splitting" as const : "waiting_split" as const;
        return {
          subtaskId: item.subtaskId,
          attemptId: item.attemptId,
          acceptanceEventId: buildLoopPlusFinishEventId(item.subtaskId, item.attemptId),
          ...(item.parallelReviewed ? { parallelReviewed: true as const } : {}),
          ...(item.splitInto ? { splitInto: item.splitInto.slice() } : {}),
          ...(item.requiresAcceptance !== undefined ? { requiresAcceptance: item.requiresAcceptance } : {}),
          disposition: item.disposition,
          ...(item.repairDiscardReason ? { repairDiscarded: true as const } : {}),
          ...(awaitingSplit ? { splitStatus } : {}),
          ...(item.repairRequired && !awaitingSplit ? { waitingRepair: true as const } : {}),
          ...(item.acceptanceReason ? { acceptanceReason: item.acceptanceReason } : {}),
          ...(item.noRepairReason ? { noRepairReason: item.noRepairReason } : {}),
          ...(item.replacesAttemptId ? { replacesAttemptId: item.replacesAttemptId } : {}),
          ...(item.acceptance ? { recordedAcceptance: item.acceptance } : {}),
          ...(item.outcome ? { outcome: item.outcome } : {}),
          ...(item.disposition === "reviewed" && acceptance ? { acceptance } : {}),
        };
      }),
    };
  } catch (error) {
    const reason = error instanceof Error && error.message.trim() ? error.message.trim() : "invalid";
    return invalidLoopPlusProjection(reason);
  }
}

export function readLoopRouteCapabilityHold(value: unknown): LoopRouteCapabilityHold | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const hold = value as Record<string, unknown>;
  if (hold.reason !== "awaiting_route_change") return undefined;
  for (const field of ["code", "routeFingerprint", "sourceAttemptId"] as const) {
    if (typeof hold[field] !== "string" || hold[field].trim().length === 0) return undefined;
  }
  return { reason: "awaiting_route_change" };
}

function invalidLoopPlusProjection(error: string): LoopPlusPanelProjection {
  return {
    ok: false,
    schedulingMode: "event_driven",
    activity: "invalid",
    phase: "invalid",
    error,
  };
}

function loopPlusActivityForPhase(
  phase: LoopPlusSchedulerPhase,
  parentStatus: string,
): Extract<LoopPlusPanelProjection, { ok: true }>["activity"] {
  switch (phase) {
    case "stopped":
      return "stopped";
    case "completed":
      return "completed";
    case "waiting":
      return isLoopPlusDisplayPaused(parentStatus) ? "paused" : "waiting";
    case "review_ready":
      return isLoopPlusDisplayPaused(parentStatus) ? "paused" : "review_pending";
    case "reviewing":
      return isLoopPlusDisplayPaused(parentStatus) ? "paused" : "reviewing";
    case "idle":
      return isLoopPlusDisplayPaused(parentStatus) ? "paused" : "idle";
    default: {
      const unexpected: never = phase;
      throw new Error(`Unexpected Loop+ phase: ${unexpected}`);
    }
  }
}

function isLoopPlusDecomposing(
  task: { status: string; loopPlusMainPhase?: string; subTasks?: readonly unknown[] },
  activity: string,
  view: { running: readonly unknown[]; pending: readonly unknown[]; visibleReviewCount: number },
  snapshot: { seenAttempts: readonly unknown[] },
): boolean {
  return task.loopPlusMainPhase === "decomposing"
    && task.status === "running"
    && activity === "running"
    && view.running.length === 0
    && view.pending.length === 0
    && view.visibleReviewCount === 0
    && snapshot.seenAttempts.length === 0
    && (task.subTasks?.length ?? 0) === 0;
}

function isLoopPlusDisplayPaused(status: string): boolean {
  return status === "needs-review" || status === "error";
}

function copyLoopPlusReviewItem(item: LoopPlusReviewItem): Extract<LoopPlusPanelProjection, { ok: true }>["reviewQueue"][number] {
  return {
    eventId: item.eventId,
    subtaskId: item.subtaskId,
    attemptId: item.attemptId,
    outcome: item.outcome,
    detail: item.detail,
  };
}

function copyLoopPlusExecutionItem(
  item: LoopPlusExecutionRecord,
): Extract<LoopPlusPanelProjection, { ok: true }>["running"][number] {
  return {
    subtaskId: item.subtaskId,
    attemptId: item.attemptId,
    title: item.title,
    state: item.state,
  };
}

