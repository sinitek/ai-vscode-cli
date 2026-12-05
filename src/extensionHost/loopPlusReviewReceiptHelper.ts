/** Fixed Node entry point invoked by the reviewer relay. Stdin carries frozen context and one event's fields. */
import { diagnoseLoopPlusJsonFormat, type LoopPlusDecisionFormatDiagnostic } from "../loopPlusJsonFormat";
import { readFileSync } from "node:fs";
import { readReportFields, type ReceiptFieldProblem } from "./loopPlusReviewReceiptFields";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES, type CloneReviewMaterial,
  type CloneReviewReceipt, type ReceiptValidationReason } from "../loopplusclonereview";
import { parseCloneReviewReceipts, type ReceiptContext } from "./loopPlusReviewReceipts";

export type ReceiptIssue = { reason: ReceiptValidationReason; field?: string; fieldProblem?: ReceiptFieldProblem;
  evidenceGaps?: readonly string[]; format?: LoopPlusDecisionFormatDiagnostic };
export type ReceiptBuildResult = { json: string } | ReceiptIssue;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// The runner validates the wire form independently. Preserve tuple ratings and the original repair steps
// so this second validation neither loses legacy ratings nor expands the same repair analysis twice.
function receiptWire(receipt: CloneReviewReceipt, material: CloneReviewMaterial, rawReport: unknown) {
  if (receipt.report) {
    const report = { ...receipt.report };
    if (report.repairAnalysis && record(rawReport)) report.repairGuidance = rawReport.repairGuidance as string;
    if ((material.reportPolicyVersion ?? 0) >= 3) {
      return { ...receipt, report: { ...report,
        checks: report.checks?.map(({ name, criteria }) => ({ name, criteria })),
        acceptancePlanResults: report.acceptancePlanResults?.map(({ key, criteria }) => ({ key, criteria })) } };
    }
    return { ...receipt, report };
  }
  return { ...receipt, checks: receipt.checks.map(check => ({ ...check, ratings: check.ratings?.map(rating =>
    [rating.passed ? "pass" : "fail", rating.evidenceId, rating.finding, rating.ids]) })) };
}

export function buildCloneReviewReceipt(context: ReceiptContext, material: CloneReviewMaterial, input: string): ReceiptBuildResult {
  let fields: unknown;
  const start = input.trimStart()[0];
  if (material.reportPolicyVersion && start !== "{" && start !== "[") {
    const result = readReportFields(material, input);
    if ("reason" in result && result.reason) return result;
    fields = result;
  } else {
    try { fields = JSON.parse(input); } catch {
      return { reason: "receipt-json", format: diagnoseLoopPlusJsonFormat(input, "InvalidJson", true) };
    }
    if (Array.isArray(fields)) {
      if (fields.length !== 1) return { reason: "receipt-count" };
      fields = fields[0];
    }
  }
  if (!record(fields)) return { reason: "receipt-json" };
  const identity = { parentTaskId: context.parentTaskId, reviewRunId: context.reviewRunId, snapshotId: context.snapshot.id, ...material.event };
  for (const [key, value] of Object.entries(identity)) {
    if (key in fields && fields[key] !== value) return { reason: "receipt-identity", field: key };
  }
  const rawReport = fields.report ?? fields;
  if (material.reportPolicyVersion && record(rawReport) && "reviewEventId" in rawReport && rawReport.reviewEventId !== identity.eventId) {
    return { reason: "receipt-identity", field: "reviewEventId" };
  }
  if (material.reportPolicyVersion && record(rawReport) && rawReport.acceptance === "inconclusive" && typeof rawReport.reason === "string" && rawReport.reason.trim()) {
    return { reason: "receipt-evidence" };
  }
  if (material.reportPolicyVersion && record(rawReport) && typeof rawReport.evidenceScope === "string") {
    const cited = /^(reported-source-\d+)\s+(\S[^\r\n]*)$/u.exec(rawReport.evidenceScope.trim());
    const source = cited && material.evidence.find(item => item.id === cited[1]);
    if (source && cited && typeof rawReport.reason === "string" && rawReport.reason.trim()) {
      rawReport.reason += "\n证据范围：" + source.text.split("\n", 1)[0] + "。" + cited[2];
    }
    delete rawReport.evidenceScope;
  }
  const candidate = material.reportPolicyVersion && record(rawReport)
    ? { ...identity, report: { ...rawReport, reviewEventId: identity.eventId } }
    : { ...identity, verdict: fields.verdict, checks: fields.checks };
  let reason: ReceiptValidationReason = "receipt-size";
  const receipt = parseCloneReviewReceipts(context, [material], JSON.stringify([candidate]), undefined, code => { reason = code; })?.[0];
  if (!receipt) return { reason };
  const json = JSON.stringify(receiptWire(receipt, material, rawReport));
  return Buffer.byteLength(json) + 2 <= CLONE_REVIEW_OUTPUT_MAX_BYTES ? { json } : { reason: "receipt-size" };
}

if (require.main === module) {
  try {
    if (process.argv[2] !== "build") throw new Error();
    const { context, material, input } = JSON.parse(readFileSync(0, "utf8"));
    process.stdout.write(JSON.stringify(buildCloneReviewReceipt(context, material, input)));
  } catch {
    process.exitCode = 1;
  }
}
