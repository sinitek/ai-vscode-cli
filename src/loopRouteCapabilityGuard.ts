import type { LoopSubtaskFailure } from "./loopSubtaskFailure";

export type LoopRouteCapabilityBlock = Readonly<{
  code: string;
  routeFingerprint: string;
  sourceAttemptId: string;
  hitCount: number;
}>;

type RouteCapabilityFailure = Pick<LoopSubtaskFailure, "code" | "category" | "retryDisposition" | "routeFingerprint">;
type RouteCapabilityCandidate = Partial<Pick<LoopSubtaskFailure, "code" | "routeFingerprint">>;

export type LoopRouteCapabilityDecision =
  | { allowed: true }
  | { allowed: false; reason: "route_capability_blocked"; code: string; routeFingerprint: string; sourceAttemptId: string };

/** Records a failure in the caller's parent task history. */
export function recordLoopRouteCapabilityFailure(
  blocks: readonly LoopRouteCapabilityBlock[] | undefined,
  failure: RouteCapabilityFailure | undefined,
  sourceAttemptId: string,
): readonly LoopRouteCapabilityBlock[] {
  const history = blocks ?? [];
  const routeFingerprint = failure?.routeFingerprint;
  if (
    failure?.retryDisposition !== "route_change_required" ||
    failure.category === "unknown" ||
    failure.category === "transient_transport" ||
    !routeFingerprint?.trim()
  ) {
    return history;
  }

  const { code } = failure;
  const index = history.findIndex(block => block.code === code && block.routeFingerprint === routeFingerprint);
  if (index === -1) {
    return [...history, { code, routeFingerprint, sourceAttemptId, hitCount: 1 }];
  }

  return history.map((block, position) => position === index ? { ...block, hitCount: block.hitCount + 1 } : block);
}

export function checkLoopRouteCapability(
  blocks: readonly LoopRouteCapabilityBlock[] | undefined,
  candidate: RouteCapabilityCandidate,
): LoopRouteCapabilityDecision {
  if (candidate.code === undefined || !candidate.routeFingerprint?.trim()) return { allowed: true };
  const match = blocks?.find(block => block.code === candidate.code && block.routeFingerprint === candidate.routeFingerprint);
  if (!match) return { allowed: true };

  const { code, routeFingerprint, sourceAttemptId } = match;
  return { allowed: false, reason: "route_capability_blocked", code, routeFingerprint, sourceAttemptId };
}
