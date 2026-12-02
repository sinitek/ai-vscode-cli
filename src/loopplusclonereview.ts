import type { CliName, ThinkingMode } from "./cli/types";

export function supportsLoopPlusCloneReview(cli: CliName): boolean {
  return cli === "codex" || cli === "grok";
}

export const CLONE_REVIEW_SESSION_MAX = 3;
export const CLONE_REVIEW_EVENTS_PER_SESSION = 3;
export const CLONE_REVIEW_EVENT_MAX = CLONE_REVIEW_SESSION_MAX * CLONE_REVIEW_EVENTS_PER_SESSION;
export const CLONE_REVIEW_OUTPUT_MAX_BYTES = 16 * 1024;
export const CLONE_REVIEW_TIME_MAX_MS = 120_000;
const MATERIAL_MAX_BYTES = 192 * 1024;
const MAX_CRITERIA = 24;
const MAX_EVIDENCE = 48;

export type CloneReviewPhase = "preparing" | "running" | "verifying" | "main-verdict" | "fallback";

export type CloneReviewRoute = Readonly<{
  cli: CliName;
  configDigest: string;
  model: string;
  thinking: ThinkingMode;
  mainSessionId: string;
}>;

export type CloneReviewEvent = Readonly<{
  eventId: string;
  subtaskId: string;
  attemptId: string;
}>;

export type CloneReviewMaterial = Readonly<{
  event: CloneReviewEvent;
  criteria: readonly Readonly<{ id: string; text: string }>[];
  evidence: readonly Readonly<{ id: string; kind: "delivery" | "source" | "test"; text: string }>[];
}>;

export type CloneReviewRequest = Readonly<{
  parentTaskId: string;
  reviewRunId: string;
  expiresAt: number;
  route: CloneReviewRoute;
  events: readonly CloneReviewEvent[];
  snapshot?: Readonly<{ id: string; materials: readonly CloneReviewMaterial[] }>;
  signal: AbortSignal;
}>;

export type FrozenCloneReviewRequest = Omit<CloneReviewRequest, "snapshot"> & {
  readonly snapshot: NonNullable<CloneReviewRequest["snapshot"]>;
};

export type CloneReviewVerdict = "pass" | "fail" | "inconclusive";

export type CloneReviewBindingDiagnosticReason = "binding-expired" | "binding-refresh-failed" | "identity-changed"
  | "launch-unverified" | "provider-unavailable" | "main-tab-busy" | "session-unavailable"
  | "runner-unavailable" | "task-inactive" | "task-read-unavailable" | "identity-lock-present" | "identity-mismatch"
  | "compaction-finished" | "compaction-cancelled" | "compaction-timeout";

export type CloneReviewReceipt = CloneReviewEvent & Readonly<{
  parentTaskId: string;
  reviewRunId: string;
  snapshotId: string;
  verdict: CloneReviewVerdict;
  checks: readonly Readonly<{
    criterionId: string;
    verdict: CloneReviewVerdict;
    evidenceIds: readonly string[];
  }>[];
}>;

export function isCloneReviewId(value: unknown): value is string {
  return typeof value === "string" && /^[^\s\u0000-\u001f\u007f]{1,256}$/u.test(value);
}

function sameEvent(left: CloneReviewEvent, right: CloneReviewEvent): boolean {
  return left.eventId === right.eventId && left.subtaskId === right.subtaskId && left.attemptId === right.attemptId;
}

export function freezeCloneReviewRequest(request: CloneReviewRequest): FrozenCloneReviewRequest | undefined {
  const { parentTaskId, reviewRunId, expiresAt, route, events, snapshot, signal } = request;
  if (!snapshot || !isCloneReviewId(snapshot.id) || !isCloneReviewId(parentTaskId) || !isCloneReviewId(reviewRunId)
    || !Number.isSafeInteger(expiresAt) || !isCloneReviewId(route.model) || !isCloneReviewId(route.mainSessionId)
    || !/^[0-9a-f]{64}$/u.test(route.configDigest)
    || !["off", "on", "low", "medium", "high", "xhigh", "ultra", "max"].includes(route.thinking)
    || events.length < 1 || events.length > CLONE_REVIEW_EVENT_MAX || snapshot.materials.length !== events.length
    || new Set(events.map(({ eventId }) => eventId)).size !== events.length
    || events.some(({ eventId, subtaskId, attemptId }) => ![eventId, subtaskId, attemptId].every(isCloneReviewId))) {
    return undefined;
  }
  const frozenEvents = Object.freeze(events.map(({ eventId, subtaskId, attemptId }) => Object.freeze({ eventId, subtaskId, attemptId })));
  const materials: CloneReviewMaterial[] = [];
  for (const group of assignCloneReviewMaterials(snapshot.materials)) {
    let remainingBytes = MATERIAL_MAX_BYTES;
    const acceptText = (text: string): boolean => {
      if (typeof text !== "string" || text.length > remainingBytes || !text.trim()) {
        return false;
      }
      remainingBytes -= Buffer.byteLength(text);
      return remainingBytes >= 0;
    };
    for (const material of group) {
      const index = materials.length;
      if (!sameEvent(material.event, frozenEvents[index])
        || !material.criteria.length || material.criteria.length > MAX_CRITERIA
        || !material.evidence.length || material.evidence.length > MAX_EVIDENCE
        || new Set(material.criteria.map(({ id }) => id)).size !== material.criteria.length
        || new Set(material.evidence.map(({ id }) => id)).size !== material.evidence.length
        || material.criteria.some(({ id, text }) => !isCloneReviewId(id) || !acceptText(text))
        || material.evidence.some(({ id, kind, text }) => !isCloneReviewId(id)
          || !["delivery", "source", "test"].includes(kind) || !acceptText(text))) {
        return undefined;
      }
      materials.push(Object.freeze({
        event: frozenEvents[index],
        criteria: Object.freeze(material.criteria.map(({ id, text }) => Object.freeze({ id, text }))),
        evidence: Object.freeze(material.evidence.map(({ id, kind, text }) => Object.freeze({ id, kind, text }))),
      }));
    }
  }
  return Object.freeze({
    parentTaskId, reviewRunId, expiresAt, events: frozenEvents, signal,
    route: Object.freeze({ cli: route.cli, configDigest: route.configDigest, model: route.model,
      thinking: route.thinking, mainSessionId: route.mainSessionId }),
    snapshot: Object.freeze({ id: snapshot.id, materials: Object.freeze(materials) }),
  });
}

export function assignCloneReviewMaterials<T>(materials: readonly T[]): readonly (readonly T[])[] {
  if (materials.length > CLONE_REVIEW_EVENT_MAX) {
    throw new RangeError("Invalid clone review event count");
  }
  const assignments = [];
  let offset = 0;
  for (let slots = Math.min(materials.length, CLONE_REVIEW_SESSION_MAX); slots > 0; slots--) {
    const size = Math.ceil((materials.length - offset) / slots);
    assignments.push(Object.freeze(materials.slice(offset, offset + size)));
    offset += size;
  }
  return Object.freeze(assignments);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isVerdict(value: unknown): value is CloneReviewVerdict {
  return value === "pass" || value === "fail" || value === "inconclusive";
}

export function parseCloneReviewReceipts(
  request: FrozenCloneReviewRequest, materials: readonly CloneReviewMaterial[], output: string,
  onDuplicate?: () => void,
): readonly CloneReviewReceipt[] | undefined {
  if (Buffer.byteLength(output) > CLONE_REVIEW_OUTPUT_MAX_BYTES) {
    return undefined;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!Array.isArray(decoded) || decoded.length !== materials.length) {
    if (onDuplicate && Array.isArray(decoded) && materials.some(({ event }) => decoded.filter((entry) =>
      entry?.eventId === event.eventId && entry.attemptId === event.attemptId && entry.subtaskId === event.subtaskId
      && entry.parentTaskId === request.parentTaskId && entry.reviewRunId === request.reviewRunId
      && entry.snapshotId === request.snapshot.id).length > 1)) onDuplicate();
    return undefined;
  }
  const receipts: CloneReviewReceipt[] = [];
  for (const [index, rawReceipt] of decoded.entries()) {
    const receipt = record(rawReceipt);
    const { event, criteria, evidence } = materials[index];
    if (!receipt || receipt.parentTaskId !== request.parentTaskId || receipt.reviewRunId !== request.reviewRunId
      || receipt.snapshotId !== request.snapshot.id || receipt.eventId !== event.eventId
      || receipt.subtaskId !== event.subtaskId || receipt.attemptId !== event.attemptId
      || !Array.isArray(receipt.checks) || receipt.checks.length !== criteria.length) {
      return undefined;
    }
    const evidenceIds = new Set(evidence.map(({ id }) => id));
    const checks: CloneReviewReceipt["checks"][number][] = [];
    for (const [checkIndex, rawCheck] of receipt.checks.entries()) {
      const check = record(rawCheck);
      if (!check || check.criterionId !== criteria[checkIndex].id || !isVerdict(check.verdict)
        || !Array.isArray(check.evidenceIds) || check.evidenceIds.length > evidenceIds.size
        || new Set(check.evidenceIds).size !== check.evidenceIds.length
        || !check.evidenceIds.every((id) => evidenceIds.has(id))
        || (check.verdict !== "inconclusive" && check.evidenceIds.length === 0)) {
        return undefined;
      }
      checks.push(Object.freeze({ criterionId: criteria[checkIndex].id, verdict: check.verdict,
        evidenceIds: Object.freeze([...check.evidenceIds] as string[]) }));
    }
    const verdict = checks.some((check) => check.verdict === "fail") ? "fail"
      : checks.every((check) => check.verdict === "pass") ? "pass" : "inconclusive";
    if (receipt.verdict !== verdict) {
      return undefined;
    }
    receipts.push(Object.freeze({ ...event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
      snapshotId: request.snapshot.id, verdict, checks: Object.freeze(checks) }));
  }
  return Object.freeze(receipts);
}
