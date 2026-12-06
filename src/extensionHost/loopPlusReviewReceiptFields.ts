import { getLoopPlusDefaultAcceptanceCheckNames } from "../loopPlusAcceptancePlan";
import { usesLoopPlusAcceptanceCriteria } from "../loopPlusAcceptancePolicy";
import { requiresLoopPlusRepairAnalysis } from "../loopPlusRepairAnalysis";
import { cloneReviewDefinitions, type CloneReviewMaterial } from "../loopplusclonereview";

function reportGroups(material: CloneReviewMaterial) {
  return material.criteria.map(({ id }) => ({
    id, name: getLoopPlusDefaultAcceptanceCheckNames(material.reportPolicyVersion).find(name => name.replace(/ /gu, "-") === id),
    criteria: usesLoopPlusAcceptanceCriteria(material.reportPolicyVersion) ? cloneReviewDefinitions(id, material.reportPolicyVersion) : [],
  }));
}

const analysisKeys = ["requirementGap", "failedApproach", "verification"] as const;
export type ReceiptFieldProblem = "missing-field" | "invalid-verdict" | "missing-detail" | "invalid-reference";

export function receiptFieldsTemplate(material: CloneReviewMaterial): string {
  const header = "buildReceipt " + material.event.eventId;
  if (!material.reportPolicyVersion) return [header, '{"verdict":"…","checks":[…]}'].join("\n");
  const lines = [header, "acceptance <passed 或 failed>", "reason <本项验收依据>"];
  for (const group of reportGroups(material)) {
    if (material.reportPolicyVersion < 3) lines.push(group.id + " <pass 或 fail> <本组证据>");
    for (const { id } of group.criteria) lines.push(group.id + "/" + id + " <pass 或 fail> <本条证据>");
  }
  lines.push("repairGuidance <仅 failed 时填写修改步骤和复验方法>");
  if (requiresLoopPlusRepairAnalysis(material.priorAcceptanceFailures)) {
    lines.push(...analysisKeys.map(key => key + " <仅 failed 时填写对应分析>"));
  }
  return lines.join("\n");
}

// Only the first whitespace separates a key from its value. Evidence may contain literal quotes, backslashes or JSON.
export function readReportFields(material: CloneReviewMaterial, lines: string) {
  const values = new Map<string, string>();
  const invalid = (field: string, fieldProblem?: ReceiptFieldProblem) => ({ reason: "receipt-fields" as const, field,
    ...(fieldProblem && { fieldProblem }) });
  for (const line of lines.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const match = /^(\S+)(?:\s+(.+))?$/u.exec(line.trim());
    if (!match || values.has(match[1])) return invalid("fields");
    values.set(match[1], match[2]?.trim() ?? "");
  }
  const take = (key: string) => {
    const value = values.get(key);
    values.delete(key);
    return value;
  };
  const assessment = (key: string) => {
    const value = take(key);
    if (value === undefined) return invalid(key, "missing-field");
    const match = /^(pass(?:ed)?|fail(?:ed)?)(?:\s+(.+))?$/iu.exec(value);
    if (!match) return invalid(key, "invalid-verdict");
    if (!match[2]) return invalid(key, "missing-detail");
    return { passed: match[1].toLowerCase().startsWith("pass"), detail: match[2] };
  };
  const acceptance = take("acceptance"), reason = take("reason");
  if (acceptance !== "passed" && acceptance !== "failed" && acceptance !== "inconclusive") return invalid("acceptance", "invalid-verdict");
  if (!reason) return invalid("reason", reason === undefined ? "missing-field" : "missing-detail");
  if (acceptance === "inconclusive") return { reason: "receipt-evidence" as const };
  const checks = [], acceptancePlanResults = [];
  for (const group of reportGroups(material)) {
    const summary = (material.reportPolicyVersion ?? 0) < 3 ? assessment(group.id) : undefined;
    if (summary && "reason" in summary) return summary;
    const criteria = [];
    for (const { id, priority } of group.criteria) {
      const key = group.id + "/" + id;
      const result = assessment(key);
      if ("reason" in result) return result;
      criteria.push({ id, priority, ...result });
    }
    const graded = criteria.length ? { criteria } : {};
    if (group.name) checks.push({ name: group.name, ...summary, ...graded });
    else acceptancePlanResults.push({ key: group.id, ...(summary && { passed: summary.passed, reason: summary.detail }), ...graded });
  }
  const report: Record<string, unknown> = { acceptance, reason, checks, acceptancePlanResults };
  // Older reviewers may still include their optional file citation.
  if (values.has("evidenceScope")) report.evidenceScope = take("evidenceScope");
  if (acceptance === "failed") {
    const guidance = take("repairGuidance");
    if (!guidance) return invalid("repairGuidance", guidance === undefined ? "missing-field" : "missing-detail");
    report.repairGuidance = guidance;
    if (requiresLoopPlusRepairAnalysis(material.priorAcceptanceFailures) || analysisKeys.some(key => values.has(key))) {
      const analysis: Record<string, string> = {};
      for (const key of analysisKeys) {
        const value = take(key);
        if (!value) return invalid(key, value === undefined ? "missing-field" : "missing-detail");
        analysis[key] = value;
      }
      report.repairAnalysis = analysis;
    }
  }
  return values.size ? invalid("fields") : { report };
}
