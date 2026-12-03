import { cloneReviewDefinitions, CLONE_REVIEW_OUTPUT_MAX_BYTES, receiptValidationReasons,
  type FrozenCloneReviewRequest, type CloneReviewMaterial, type CloneReviewReceipt, type CloneReviewRating, type CloneReviewVerdict } from "../loopplusclonereview";
import { readLoopPlusPersonalReview } from "../loopPlusDecision";
import { getLoopPlusAdditionalAcceptanceCriteria, type LoopPlusAcceptancePolicyVersion } from "../loopPlusAcceptancePolicy";
import { isLoopPlusReviewText } from "../loopPlusReviewScope";

const MAX_FINDING_LENGTH = 160;

export type ReceiptContext = Pick<FrozenCloneReviewRequest, "parentTaskId" | "reviewRunId" | "acceptancePolicyVersion"> & {
  readonly snapshot: { readonly id: string };
};

function parseRatings(raw: unknown, groupId: string, evidenceIds: readonly string[], verdict: CloneReviewVerdict,
  version: LoopPlusAcceptancePolicyVersion) {
  const definitions = cloneReviewDefinitions(groupId, version);
  if (!Array.isArray(raw) || !definitions.length || raw.length > definitions.length) return;
  const assessed = new Map<string, boolean>();
  const ratings: CloneReviewRating[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 4) return;
    const [result, evidenceId, finding, ids] = entry;
    if ((result !== "pass" && result !== "fail") || !evidenceIds.includes(evidenceId) || evidenceId === "version"
      || typeof finding !== "string" || finding.length > MAX_FINDING_LENGTH || !isLoopPlusReviewText(finding)
      || !Array.isArray(ids) || !ids.length || ids.length > definitions.length) return;
    for (const id of ids) {
      if (assessed.has(id) || !definitions.some(def => def.id === id)) return;
      assessed.set(id, result === "pass");
    }
    ratings.push(Object.freeze({ passed: result === "pass", evidenceId, finding: finding.trim(), ids: Object.freeze([...ids]) }));
  }
  const high = definitions.filter(def => def.priority === "high");
  const derived = high.some(({ id }) => assessed.get(id) === false) ? "fail"
    : high.every(({ id }) => assessed.get(id) === true) ? "pass" : "inconclusive";
  return derived === verdict ? Object.freeze(ratings) : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isVerdict(value: unknown): value is CloneReviewVerdict {
  return value === "pass" || value === "fail" || value === "inconclusive";
}

export function parseCloneReviewReceipts(
  request: ReceiptContext, materials: readonly CloneReviewMaterial[], output: string,
  onDuplicate?: () => void, onInvalid?: (reason: typeof receiptValidationReasons[number]) => void,
): readonly CloneReviewReceipt[] | undefined {
  if (Buffer.byteLength(output) > CLONE_REVIEW_OUTPUT_MAX_BYTES) {
    return undefined;
  }
  const invalid = (reason: typeof receiptValidationReasons[number]) => { onInvalid?.(reason); return undefined; };
  let decoded: unknown;
  try {
    decoded = JSON.parse(output);
  } catch {
    return invalid("receipt-json");
  }
  if (!Array.isArray(decoded) || decoded.length !== materials.length) {
    if (onDuplicate && Array.isArray(decoded) && materials.some(({ event }) => decoded.filter((entry) =>
      entry?.eventId === event.eventId && entry.attemptId === event.attemptId && entry.subtaskId === event.subtaskId
      && entry.parentTaskId === request.parentTaskId && entry.reviewRunId === request.reviewRunId
      && entry.snapshotId === request.snapshot.id).length > 1)) onDuplicate();
    return invalid("receipt-count");
  }
  const receipts: CloneReviewReceipt[] = [];
  for (const [index, rawReceipt] of decoded.entries()) {
    const receipt = record(rawReceipt);
    const { event, criteria, evidence } = materials[index];
    if (!receipt || receipt.parentTaskId !== request.parentTaskId || receipt.reviewRunId !== request.reviewRunId
      || receipt.snapshotId !== request.snapshot.id || receipt.eventId !== event.eventId
      || receipt.subtaskId !== event.subtaskId || receipt.attemptId !== event.attemptId) return invalid("receipt-identity");
    const material = materials[index];
    if (material.reportPolicyVersion) {
      const report = readLoopPlusPersonalReview(receipt.report, event.eventId, material.reportPolicyVersion,
        material.criteria.filter(({ id }) => getLoopPlusAdditionalAcceptanceCriteria(id, material.reportPolicyVersion).length).map(({ id }) => id),
        material.priorAcceptanceFailures);
      if (!report) return invalid("receipt-report");
      const narrative = [report.reason, report.repairGuidance, ...Object.values(report.repairAnalysis ?? {}),
        ...report.checks!.flatMap(check => [check.detail, ...(check.criteria ?? []).map(criterion => criterion.detail)]),
        ...(report.acceptancePlanResults ?? []).flatMap(item => [item.reason, ...(item.criteria ?? []).map(criterion => criterion.detail)])];
      if (narrative.some(text => text !== undefined && !isLoopPlusReviewText(text))) return invalid("receipt-report");
      receipts.push({ ...event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
        snapshotId: request.snapshot.id, verdict: report.acceptance === "passed" ? "pass" : "fail", checks: [], report });
      continue;
    }
    if (!Array.isArray(receipt.checks) || receipt.checks.length !== criteria.length) return invalid("receipt-checks");
    const evidenceIds = new Set(evidence.map(({ id }) => id));
    const checks: CloneReviewReceipt["checks"][number][] = [];
    for (const [checkIndex, rawCheck] of receipt.checks.entries()) {
      const check = record(rawCheck);
      if (!check || check.criterionId !== criteria[checkIndex].id || !isVerdict(check.verdict)) return invalid("receipt-checks");
      if (!Array.isArray(check.evidenceIds) || check.evidenceIds.length > evidenceIds.size
        || new Set(check.evidenceIds).size !== check.evidenceIds.length
        || !check.evidenceIds.every((id) => evidenceIds.has(id))
        || (check.verdict !== "inconclusive" && check.evidenceIds.length === 0)) {
        return invalid("receipt-evidence");
      }
      const finding = typeof check.finding === "string" && check.finding.length <= MAX_FINDING_LENGTH
        && isLoopPlusReviewText(check.finding) ? check.finding.trim() : undefined;
      const ratings = check.ratings === undefined ? undefined
        : parseRatings(check.ratings, criteria[checkIndex].id, check.evidenceIds as string[], check.verdict, request.acceptancePolicyVersion ?? 2);
      if (check.ratings !== undefined && !ratings) return invalid("receipt-ratings");
      checks.push(Object.freeze({ ...(ratings ? { ratings } : {}), criterionId: criteria[checkIndex].id, verdict: check.verdict,
        evidenceIds: Object.freeze([...check.evidenceIds] as string[]), ...(finding ? { finding } : {}) }));
    }
    const verdict = checks.some((check) => check.verdict === "fail") ? "fail"
      : checks.every((check) => check.verdict === "pass") ? "pass" : "inconclusive";
    if (receipt.verdict !== verdict) {
      return invalid("receipt-verdict");
    }
    receipts.push(Object.freeze({ ...event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
      snapshotId: request.snapshot.id, verdict, checks: Object.freeze(checks) }));
  }
  return Object.freeze(receipts);
}
