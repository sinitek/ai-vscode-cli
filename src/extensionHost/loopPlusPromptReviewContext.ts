import type { LoopPlusReviewItem, LoopPlusSchedulerView } from "../loopPlusScheduler";

type ReviewView = Pick<LoopPlusSchedulerView, "currentReview" | "reviewQueue">;
type ReviewInput = {
  reportOnly?: boolean;
  acceptanceEventIds?: readonly string[];
  currentEventId: string | null;
  reportEventIds?: readonly string[];
  view: ReviewView;
};

export type LoopPlusPromptReviewContext = {
  readonly batchIds: readonly string[];
  readonly reportEventIds: readonly string[];
  readonly frozen: readonly { readonly item: Readonly<LoopPlusReviewItem>; readonly batchIndex: number }[];
};

/** One request's read-only projection; keep duplicate IDs and their original batch positions. */
export function buildLoopPlusPromptReviewContext(context: ReviewInput): LoopPlusPromptReviewContext {
  let batchIds: string[] = [];
  if (!context.reportOnly) {
    if (context.acceptanceEventIds) {
      batchIds = context.acceptanceEventIds.filter((item): item is string => typeof item === "string")
        .map(item => item.trim()).filter(item => item.length > 0);
    } else {
      const single = typeof context.currentEventId === "string" ? context.currentEventId.trim() : "";
      batchIds = single ? [single] : [];
    }
  }
  // Unlike acceptance IDs, report IDs retain their supplied whitespace.
  const reportEventIds = context.reportEventIds?.filter(id => typeof id === "string" && id.trim()) ?? [];
  const byEventId = new Map<string, LoopPlusReviewItem>();
  for (const item of [context.view.currentReview, ...context.view.reviewQueue]) {
    if (item && !byEventId.has(item.eventId)) byEventId.set(item.eventId, item);
  }
  const frozen: Array<{ item: LoopPlusReviewItem; batchIndex: number }> = [];
  batchIds.forEach((eventId, batchIndex) => {
    const item = byEventId.get(eventId);
    if (item) frozen.push({ item, batchIndex });
  });
  return { batchIds, reportEventIds, frozen };
}

/** Scheduling-only events are unnecessary for the independent decision-helper entry point. */
export function laterLoopPlusPromptReviews(
  view: ReviewView, review: LoopPlusPromptReviewContext,
): readonly LoopPlusReviewItem[] {
  const frozenIds = new Set(review.batchIds);
  return [view.currentReview, ...view.reviewQueue]
    .filter((item): item is LoopPlusReviewItem => item !== null && !frozenIds.has(item.eventId));
}
