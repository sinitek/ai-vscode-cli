import type { LoopPlusDecisionStatus } from "./loopPlusDecision";
import { classifyLoopPlusFailedExecutionAcceptance, type LoopPlusSchedulerView } from "./loopPlusScheduler";
import { CLONE_REVIEW_EVENT_MAX } from "./loopplusclonereview";

export type LoopPlusDecisionContractInput = {
  acceptanceEventIds: readonly string[];
  reportEventIds: readonly string[];
  reportOnly?: boolean;
  allowParallelReview?: boolean;
  view: LoopPlusSchedulerView;
  requiredRepairIds?: readonly string[];
  pendingUserMessages?: readonly string[];
  interruptedSubtaskIds?: readonly string[];
  maxConcurrency: number;
};

export type LoopPlusDecisionContract = {
  statuses: readonly LoopPlusDecisionStatus[];
  completionEligible: boolean;
  availableSlots: number;
};

function hasLaterReview(input: LoopPlusDecisionContractInput): boolean {
  const batch = new Set(input.acceptanceEventIds);
  return input.view.reviewQueue.some((item) => !batch.has(item.eventId))
    || (input.view.currentReview !== null && !batch.has(input.view.currentReview.eventId));
}

function hasLaterReport(input: LoopPlusDecisionContractInput): boolean {
  const reports = new Set(input.reportEventIds);
  return (input.view.reportQueue ?? []).some((item) => !reports.has(item.eventId));
}

function hasUnconsumedUserMessage(input: LoopPlusDecisionContractInput): boolean {
  return input.view.userMessageQueue.some((message, index) => input.pendingUserMessages?.[index] !== message);
}

function isCompletionEligible(input: LoopPlusDecisionContractInput): boolean {
  if (input.acceptanceEventIds.length > 1) return false;
  if (input.view.phase === "stopped" || input.view.phase === "completed") return false;
  if (input.view.running.length > 0 || input.view.pending.length > 0) return false;
  if (input.requiredRepairIds?.length || input.view.blockers.includes("repair_required")) return false;
  if (input.view.blockers.includes("parent_stopped") || input.view.blockers.includes("completed")) return false;
  if (hasLaterReview(input) || hasLaterReport(input) || hasUnconsumedUserMessage(input)) return false;
  const events = [input.view.currentReview, ...input.view.reviewQueue];
  if (input.view.visibleReviewCount > events.filter(Boolean).length) return false;
  return input.acceptanceEventIds.every((eventId) => {
    const matches = events.filter((event) => event?.eventId === eventId);
    if (matches.length !== 1) return false;
    const outcome = matches[0]?.outcome;
    if (outcome !== "completed" && outcome !== "unconfirmed") return false;
    return classifyLoopPlusFailedExecutionAcceptance({ stage: "ready_completion", outcome }).effect === "record";
  });
}

export function deriveLoopPlusDecisionContract(
  input: LoopPlusDecisionContractInput,
): LoopPlusDecisionContract {
  const availableSlots = Math.max(0, input.maxConcurrency - input.view.running.length);
  if (input.reportOnly) {
    return { statuses: ["wait"], completionEligible: false, availableSlots };
  }

  const statuses: LoopPlusDecisionStatus[] = [];
  if (input.acceptanceEventIds.length > 0) {
    const visible = new Set([input.view.currentReview, ...input.view.reviewQueue].map(item => item?.eventId));
    if (new Set(input.acceptanceEventIds).size !== input.acceptanceEventIds.length
      || input.acceptanceEventIds.some(id => !visible.has(id))) {
      return { statuses: ["blocked", "clarify"], completionEligible: false, availableSlots };
    }
    if (input.allowParallelReview && input.acceptanceEventIds.length <= CLONE_REVIEW_EVENT_MAX) {
      // accept remains available for an explicit withdrawal of the whole batch.
      return { statuses: ["parallel_review", "accept", "blocked", "clarify"], completionEligible: false, availableSlots };
    }
    statuses.push("accept");
  } else {
    const hasInterruptedWork = input.view.running.some(record => input.interruptedSubtaskIds?.includes(record.subtaskId));
    if ((availableSlots > 0 || hasInterruptedWork) && input.view.phase !== "stopped" && input.view.phase !== "completed") statuses.push("dispatch");
    const waitingCanAdvance = input.view.running.length > 0
      || (input.view.pending.length > 0 && !input.view.dependencyBlocks?.length);
    const reportsCanAdvance = input.reportEventIds.length > 0
      && (!input.view.dependencyBlocks?.length || input.view.visibleReviewCount > 0);
    if (!hasInterruptedWork && (waitingCanAdvance || reportsCanAdvance)) {
      statuses.push("wait");
    }
    if (input.view.running.length > 0 || input.view.pending.length > 0 || input.interruptedSubtaskIds?.length) {
      statuses.push("steer");
    }
  }
  statuses.push("blocked", "clarify");
  const completionEligible = isCompletionEligible(input);
  if (completionEligible) statuses.push("completed");
  return { statuses, completionEligible, availableSlots };
}
