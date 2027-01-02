import type { CliName, ThinkingMode } from "./cli/types";
import { isLoopPlusReviewText, safeDeclaredReviewPath, type LocalReviewFile } from "./loopPlusReviewScope";

import { deriveLoopPlusAcceptanceItemPassed, getLoopPlusAdditionalAcceptanceCriteria, getLoopPlusDefaultAcceptanceCriteria,
  isLoopPlusAcceptancePolicyVersion, type LoopPlusAcceptancePolicyVersion, type LoopPlusAcceptanceCriterionResult } from "./loopPlusAcceptancePolicy";
import {
  getLoopPlusDefaultAcceptanceCheckNames,
  CLONE_REVIEW_SESSION_MAX,
  CLONE_REVIEW_EVENT_MAX,
} from "./loopPlusSchedulerRules";
export { CLONE_REVIEW_SESSION_MAX, CLONE_REVIEW_EVENTS_PER_SESSION, CLONE_REVIEW_EVENT_MAX } from "./loopPlusSchedulerRules";
import type { LoopPlusAcceptReview } from "./loopPlusDecision";
import type { LoopTaskReadUnavailableReason } from "./loopTaskStore";

export function cloneReviewDefinitions(groupId: string, version?: LoopPlusAcceptancePolicyVersion) {
  const name = getLoopPlusDefaultAcceptanceCheckNames(version).find(name => name.replace(/ /gu, "-") === groupId);
  return name ? getLoopPlusDefaultAcceptanceCriteria(name, version) : getLoopPlusAdditionalAcceptanceCriteria(groupId, version);
}

export function supportsLoopPlusCloneReview(cli: CliName): boolean {
  return cli === "codex" || cli === "grok" || cli === "pi";
}

// A slot can return three complete, graded personal reports.
export const CLONE_REVIEW_OUTPUT_MAX_BYTES = 96 * 1024;
export const CLONE_REVIEW_READY_TIMEOUT_MS = 5 * 60_000;
export const CLONE_REVIEW_TIME_MAX_MS = 60 * 60_000;
export const CLONE_REVIEW_READY_PROMPT = "并行验收连接握手。请严格只回复：已就绪";
export const CLONE_REVIEW_READY_RESPONSE = "已就绪";
const MATERIAL_MAX_BYTES = 192 * 1024;
const MAX_CRITERIA = 24;
const MAX_EVIDENCE = 48;

export type CloneReviewPhase = "preparing" | "running" | "verifying" | "main-verdict" | "fallback";

/** False invalidates the batch binding. File drift belongs to the events that used the file. */
export type CloneReviewMaterialVersion = boolean | Readonly<{ staleEventIds: readonly string[] }>;

export type CloneReviewProgress = Readonly<{
  deliveries: number;
  slots: number;
  started: number;
  startedEventIds: readonly string[];
  batches?: number;
  activeSlots?: number;
  waitingSlots?: number;
  waitingForCommit?: boolean;
  fallback: readonly { eventIds: readonly string[]; reason: import("./extensionHost/loopplusclonereviewdiagnostics").ReviewDiagnosticReason }[];
}>;

export function isCloneReviewInProgress(phase?: CloneReviewPhase): boolean {
  return phase === "preparing" || phase === "running" || phase === "verifying";
}

export type CloneReviewRoute = Readonly<{
  cli: CliName;
  configId: string;
  model: string;
  thinking: ThinkingMode;
  mainSessionId: string;
}>;

export type CloneReviewEvent = Readonly<{
  eventId: string;
  subtaskId: string;
  attemptId: string;
}>;

export type CloneReviewSource = Readonly<{
  id: string;
  kind: "delivery" | "source" | "test";
  file?: LocalReviewFile;
}>;

export type CloneReviewMaterial = Readonly<{
  event: CloneReviewEvent;
  reportPolicyVersion?: LoopPlusAcceptancePolicyVersion;
  priorAcceptanceFailures?: number;
  criteria: readonly Readonly<{ id: string; text: string }>[];
  evidence: readonly (CloneReviewSource & Readonly<{ text: string }>)[];
}>;

export type CloneReviewRequest = Readonly<{
  parentTaskId: string;
  reviewRunId: string;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  /** A null deadline binds a Codex batch to its owning cancellation signal. */
  expiresAt: number | null;
  route: CloneReviewRoute;
  events: readonly CloneReviewEvent[];
  snapshot?: Readonly<{ id: string; materials: readonly CloneReviewMaterial[] }>;
  signal: AbortSignal;
}>;

export type FrozenCloneReviewRequest = Omit<CloneReviewRequest, "snapshot"> & {
  readonly snapshot: NonNullable<CloneReviewRequest["snapshot"]>;
};

export type CloneReviewVerdict = "pass" | "fail" | "inconclusive";

export type CloneReviewBindingDiagnosticReason = "binding-refresh-failed" | "binding-refreshed"
  | "binding-refresh-timeout" | "binding-refresh-cancelled" | "identity-changed"
  | "unverified-cli" | "unverified-route" | "launch-unverified" | "provider-unavailable" | "main-tab-busy" | "session-unavailable"
  | "runner-unavailable" | "runner-replaced" | "binding-context-missing" | "thread-mismatch"
  | "disabled" | "host-deactivating" | "permit-workspace-changed" | "permit-parent-changed"
  | "permit-tab-changed" | "permit-session-changed" | "route-changed"
  | "task-inactive" | "task-read-unavailable" | Exclude<LoopTaskReadUnavailableReason, "unknown"> | "identity-mismatch"
  | "compaction-finished" | "compaction-cancelled" | "compaction-timeout";

export function isRetryableCloneReviewProbe(reason: CloneReviewBindingDiagnosticReason | undefined): boolean {
  return reason === "provider-unavailable" || reason === "binding-refresh-timeout";
}

export type CloneReviewReceipt = CloneReviewEvent & Readonly<{
  parentTaskId: string;
  reviewRunId: string;
  snapshotId: string;
  verdict: CloneReviewVerdict;
  report?: LoopPlusAcceptReview;
  checks: readonly Readonly<{
    criterionId: string;
    verdict: CloneReviewVerdict;
    evidenceIds: readonly string[];
    finding?: string;
    ratings?: readonly CloneReviewRating[];
  }>[];
}>;

export type CloneReviewRating = Readonly<{
  passed: boolean; evidenceId: string; finding: string; ids: readonly string[];
}>;

/** Convert only evidenced outcomes. Omitted observations stay explicitly unverified in the personal report. */
export function reviewFromCloneReceipt(
  receipt: Pick<CloneReviewReceipt, "eventId" | "checks">, selectedKeys: readonly string[], sources: readonly CloneReviewSource[],
  version: LoopPlusAcceptancePolicyVersion = 2,
): LoopPlusAcceptReview | undefined {
  const groups = new Map(receipt.checks.map(check => [check.criterionId, check]));
  const checks: NonNullable<LoopPlusAcceptReview["checks"]> = [];
  const acceptancePlanResults: NonNullable<LoopPlusAcceptReview["acceptancePlanResults"]> = [];
  const failures = new Set<string>();
  let complete = true;
  let deliveryReviewed = false;
  for (const name of [...getLoopPlusDefaultAcceptanceCheckNames(version), ...selectedKeys]) {
    const groupId = name.replace(/ /gu, "-");
    const group = groups.get(groupId);
    if (!group) return;
    groups.delete(groupId);
    const criteria: LoopPlusAcceptanceCriterionResult[] = [];
    for (const { id, priority } of cloneReviewDefinitions(groupId, version)) {
      const rating = group.ratings?.find(item => item.ids.includes(id));
      const source = rating && sources.find(item => item.id === rating.evidenceId);
      const detail = rating && source ? `${rating.finding}（${source.file?.path ?? source.id}）` : "冻结材料未确认此项";
      criteria.push({ id, priority, passed: !!source && rating?.passed === true, detail });
      if (rating?.passed && (source?.kind === "delivery" || source?.kind === "source")) deliveryReviewed = true;
      if (!source && priority === "high") complete = false;
      if (rating && source && !rating.passed && priority === "high") failures.add(detail);
    }
    const passed = deriveLoopPlusAcceptanceItemPassed(criteria);
    const detail = [...new Set(criteria.map(item => item.detail))].join("；");
    if (selectedKeys.includes(name)) acceptancePlanResults.push({ key: name, passed, reason: detail, criteria });
    else checks.push({ name, passed, detail, criteria });
  }
  // Supplementary file-specific probes can reveal a conflict with an otherwise passing policy review.
  if (!failures.size && (!complete || !deliveryReviewed || [...groups.values()].some(group => group.verdict !== "pass"))) return;
  const reason = [...failures].join("；") || "并行验收已核实全部高优先级要求。";
  return { reviewEventId: receipt.eventId, acceptance: failures.size ? "failed" : "passed", reason, checks, acceptancePlanResults,
    ...(failures.size ? { repairGuidance: `修复以下已确认的问题，并逐项复验：${reason}` } : {}) };
}

export function isCloneReviewId(value: unknown): value is string {
  return typeof value === "string" && /^[^\s\u0000-\u001f\u007f]{1,256}$/u.test(value);
}

export function sameCloneReviewEvent(left: CloneReviewEvent, right: CloneReviewEvent): boolean {
  return left.eventId === right.eventId && left.subtaskId === right.subtaskId && left.attemptId === right.attemptId;
}

export function freezeCloneReviewRequest(request: CloneReviewRequest): FrozenCloneReviewRequest | undefined {
  const { parentTaskId, reviewRunId, expiresAt, route, events, snapshot, signal, acceptancePolicyVersion } = request;
  if (acceptancePolicyVersion !== undefined && !isLoopPlusAcceptancePolicyVersion(acceptancePolicyVersion)) return;
  if (!snapshot || !isCloneReviewId(snapshot.id) || !isCloneReviewId(parentTaskId) || !isCloneReviewId(reviewRunId)
    || (expiresAt === null ? route.cli !== "codex" : !Number.isSafeInteger(expiresAt)) || !isCloneReviewId(route.model) || !isCloneReviewId(route.mainSessionId)
    || !isCloneReviewId(route.configId)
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
      if (material.reportPolicyVersion !== undefined && (!isLoopPlusAcceptancePolicyVersion(material.reportPolicyVersion)
        || acceptancePolicyVersion !== undefined && acceptancePolicyVersion !== material.reportPolicyVersion)
        || material.priorAcceptanceFailures !== undefined && (!Number.isSafeInteger(material.priorAcceptanceFailures) || material.priorAcceptanceFailures < 0)
        || !sameCloneReviewEvent(material.event, frozenEvents[index])
        || !material.criteria.length || material.criteria.length > MAX_CRITERIA
        || !material.evidence.length || material.evidence.length > MAX_EVIDENCE
        || new Set(material.criteria.map(({ id }) => id)).size !== material.criteria.length
        || new Set(material.evidence.map(({ id }) => id)).size !== material.evidence.length
        || material.criteria.some(({ id, text }) => !isCloneReviewId(id) || !acceptText(text))
        || material.evidence.some(({ id, kind, text, file }) => !isCloneReviewId(id)
          || !["delivery", "source", "test"].includes(kind) || !acceptText(text)
          || file !== undefined && !safeDeclaredReviewPath(file.path))) {
        return undefined;
      }
      materials.push(Object.freeze({
        event: frozenEvents[index],
        ...(material.reportPolicyVersion ? { reportPolicyVersion: material.reportPolicyVersion } : {}),
        ...(material.priorAcceptanceFailures ? { priorAcceptanceFailures: material.priorAcceptanceFailures } : {}),
        criteria: Object.freeze(material.criteria.map(({ id, text }) => Object.freeze({ id, text }))),
        evidence: Object.freeze(material.evidence.map(({ id, kind, text, file }) => Object.freeze({
          id, kind, text, ...(file ? { file: Object.freeze({ path: file.path, check: file.check }) } : {}),
        }))),
      }));
    }
  }
  return Object.freeze({
    parentTaskId, reviewRunId, expiresAt, events: frozenEvents, signal,
    ...(acceptancePolicyVersion === undefined ? {} : { acceptancePolicyVersion }),
    route: Object.freeze({ cli: route.cli, configId: route.configId, model: route.model,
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

export const receiptValidationReasons = ["receipt-json", "receipt-count", "receipt-identity", "receipt-checks",
  "receipt-evidence", "receipt-ratings", "receipt-verdict", "receipt-report", "receipt-fields", "receipt-size",
  "receipt-helper-failed", "receipt-repair-provider-failed"] as const;
export type ReceiptValidationReason = typeof receiptValidationReasons[number];
