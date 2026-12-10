import { execFile } from "node:child_process";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { diagnoseLoopPlusJsonFormat } from "../loopPlusJsonFormat";
import { buildCloneReviewPrompt } from "./loopPlusReviewPrompt";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES, receiptValidationReasons, type CloneReviewEvent, type CloneReviewMaterial,
  type FrozenCloneReviewRequest, type ReceiptValidationReason } from "../loopplusclonereview";
import type { ReceiptBuildResult, ReceiptIssue } from "./loopPlusReviewReceiptHelper";

export type ReviewReceiptSlot = {
  request: FrozenCloneReviewRequest; eventIds: readonly string[]; current: () => boolean;
  onEvidenceRequested?: (eventId: string) => void;
  onCheckingReceipt?: (event: CloneReviewEvent) => void;
  onReceiptDiagnostic?: (eventId: string, reason: ReceiptValidationReason | "receipt-repair-requested" | "receipt-repair-succeeded" | "receipt-repair-exhausted",
    attempt: 0 | 1, issue?: ReceiptIssue) => void;
};
export type ReviewAsk = (prompt: string, reportCount?: number, eventIds?: readonly string[]) => Promise<string>;
type Submission = { input: string; bound?: boolean } | ReceiptIssue;

function receiptIssueFeedback(issue: ReceiptIssue): string {
  const reasonText: Record<ReceiptIssue["reason"], string> = {
    "receipt-json": "回执内容无法解析。检查未闭合的引号、括号、逗号或字段行，并按下方字段模板重新填写。",
    "receipt-count": "该事件缺少唯一回执，或回执重复。只提交一个与本 eventId 对应的完整回执段。",
    "receipt-identity": "回执身份与冻结事件不一致。使用提示中给出的精确 eventId，不要改写 attempt 或任务身份。",
    "receipt-checks": "检查项数量、顺序或 criterionId 不符合冻结清单。逐项按提示模板填写。",
    "receipt-evidence": "当前证据不足以形成可核验结论。请在 reason 中说明具体缺失的证据。",
    "receipt-ratings": "分级条件、证据引用或 pass/fail 评级不符合策略。核对每项可用的 policy id 与 evidence id。",
    "receipt-verdict": "总 verdict 与 checks 中的逐项结论不一致。按逐项结果重新计算总 verdict。",
    "receipt-report": "正式个人报告缺少必需内容或字段类型不符合报告契约。根据下方字段反馈修正完整报告。",
    "receipt-fields": "字段行缺失、重复或格式错误。按下方模板原样保留字段名，每个字段只填写一行。",
    "receipt-size": "回执超过大小限制。精简 reason、证据描述或发现文字，保留可复核事实。",
    "receipt-helper-failed": "固定回执 helper 未能运行，宿主无法校验回执。",
    "receipt-repair-provider-failed": "补正请求未能得到 reviewer 响应。",
  };
  const fieldText: Record<NonNullable<ReceiptIssue["fieldProblem"]>, string> = {
    "missing-field": "缺少此必填字段，请按模板补上。",
    "invalid-verdict": "值必须是允许的 pass/failed/fail 结论之一。",
    "missing-detail": "字段已有名称但内容为空，请填写实际理由或证据。",
    "invalid-reference": "引用的事件或证据身份无效，请改用事件材料中的精确 ID。",
  };
  const detail = issue.fieldProblem === "invalid-verdict" && issue.field === "acceptance"
    ? "值必须是 passed、failed 或 inconclusive。"
    : issue.fieldProblem ? fieldText[issue.fieldProblem] : reasonText[issue.reason];
  const field = issue.field ? `字段 ${issue.field}：` : "";
  const position = issue.format?.position
    ? ` JSON 错误位置为第 ${issue.format.position.line} 行、第 ${issue.format.position.column} 列，解析原因是 ${issue.format.code}。`
    : issue.format ? ` JSON 解析原因是 ${issue.format.code}。` : "";
  return `${field}${detail}${position}`;
}

function receiptSubmissions(answer: string, materials: readonly CloneReviewMaterial[]): Map<string, Submission> {
  const entries = new Map<string, Submission>();
  const expected = new Set(materials.map(({ event }) => event.eventId));
  const put = (id: unknown, submission: Submission) => {
    if (typeof id === "string" && expected.has(id)) entries.set(id, entries.has(id) ? { reason: "receipt-count" } : submission);
  };
  let framed = false, id: string | undefined, lines: string[] = [];
  for (const line of answer.split(/\r?\n/u)) {
    const header = /^buildReceipt(?:\s+(\S+))?\s*$/u.exec(line.trim());
    if (header || line.trim() === "endReceipt") {
      if (id) put(id, header ? { reason: "receipt-count" } : { input: lines.join("\n"), bound: true });
      framed = true;
      id = header?.[1];
      lines = [];
    } else if (id) {
      lines.push(line);
    }
  }
  if (id) put(id, { reason: "receipt-count" });
  if (framed) return entries;

  // Earlier reviewers can return JSON. Bind each legacy row by its declared identity, never by array position.
  try {
    const decoded: unknown = JSON.parse(answer);
    const rows = Array.isArray(decoded) ? decoded : [decoded];
    for (const row of rows) {
      const eventId = row?.eventId ?? row?.report?.reviewEventId ?? row?.reviewEventId;
      if (eventId !== undefined) put(eventId, { input: JSON.stringify(row), bound: true });
      else if (materials.length === 1 && rows.length === 1) put(materials[0].event.eventId, { input: JSON.stringify(row) });
    }
    if (!entries.size && materials.length === 1 && rows.length === 1) put(materials[0].event.eventId, { reason: "receipt-identity" });
  } catch {
    if (materials.length === 1) {
      // A singleton malformed draft can be diagnosed in its slot, but it never becomes
      // an explicit event binding. Any corrected receipt must identify the frozen event.
      put(materials[0].event.eventId, { input: answer });
      return entries;
    }
    const format = diagnoseLoopPlusJsonFormat(answer, "InvalidJson", true);
    const invalid: ReceiptIssue = { reason: "receipt-json", format };
    // The tolerant tree locates legacy rows. Only a strict parse of the original slice can supply fields.
    try {
      const tree = answer.trimStart().startsWith("[") && parseTree(answer);
      if (tree && tree.type === "array") for (const row of tree.children ?? []) {
        if (row.type !== "object") continue;
        const id = findNodeAtLocation(row, ["eventId"])?.value ?? findNodeAtLocation(row, ["report", "reviewEventId"])?.value
          ?? findNodeAtLocation(row, ["reviewEventId"])?.value;
        if (!expected.has(id)) continue;
        const input = answer.slice(row.offset, row.offset + row.length);
        try { JSON.parse(input); put(id, { input, bound: true }); } catch { put(id, invalid); }
      }
    } catch { /* Unreadable nesting leaves each unbound event eligible for independent fallback. */ }
    for (const id of expected) if (!entries.has(id)) put(id, invalid);
  }
  return entries;
}

async function runReceiptScript(request: FrozenCloneReviewRequest, material: CloneReviewMaterial, input: string): Promise<ReceiptBuildResult> {
  const context = { parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
    snapshot: { id: request.snapshot.id }, acceptancePolicyVersion: request.acceptancePolicyVersion };
  return new Promise<ReceiptBuildResult>(resolve => {
    const failed = () => resolve({ reason: "receipt-helper-failed" });
    const child = execFile(process.execPath, [require.resolve("./loopPlusReviewReceiptHelper"), "build"], {
      encoding: "utf8", maxBuffer: 3 * CLONE_REVIEW_OUTPUT_MAX_BYTES, timeout: 10_000, windowsHide: true, signal: request.signal,
      env: { ELECTRON_RUN_AS_NODE: "1", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    }, (error, stdout) => {
      if (error) return failed();
      try {
        const output = JSON.parse(stdout);
        if (typeof output?.json === "string" || receiptValidationReasons.includes(output?.reason)) return resolve(output);
      } catch { /* Child diagnostics never include the reviewer text. */ }
      failed();
    });
    child.stdin!.on("error", failed);
    child.stdin!.end(JSON.stringify({ context, material, input }));
  }).catch(() => ({ reason: "receipt-helper-failed" as const }));
}

async function buildSubmission(request: FrozenCloneReviewRequest, material: CloneReviewMaterial, submission?: Submission): Promise<ReceiptBuildResult> {
  if (!submission) return { reason: "receipt-count" };
  if ("reason" in submission) return submission;
  const result = await runReceiptScript(request, material, submission.input);
  if ("reason" in result && result.reason === "receipt-evidence" && material.reportPolicyVersion) {
    return { ...result, evidenceGaps: ["reviewer-inconclusive", ...material.evidence.filter(item =>
      item.id.includes("unavailable") || item.id === "reported-source-limit").map(item => item.id)] };
  }
  return result;
}

export async function completeReviewReceipts(slot: ReviewReceiptSlot, answer: string, correct?: ReviewAsk): Promise<string> {
  const { request } = slot;
  const checkCurrent = () => { if (request.signal.aborted || !slot.current()) throw new Error("本轮验收已失效"); };
  checkCurrent();
  const materials = request.snapshot.materials.filter(item => slot.eventIds.includes(item.event.eventId));
  if (materials.length !== slot.eventIds.length || new Set(materials.map(item => item.event.eventId)).size !== materials.length
    || materials.some(({ event }) => !request.events.some(bound => bound.eventId === event.eventId
      && bound.attemptId === event.attemptId && bound.subtaskId === event.subtaskId))) throw new Error("本轮验收已失效");
  const submissions = receiptSubmissions(answer, materials);
  const receipts = new Map<string, string>();
  const corrections: { material: CloneReviewMaterial; issue: ReceiptIssue; draft?: string }[] = [];
  const note = slot.onReceiptDiagnostic;
  const fallback = (event: CloneReviewEvent, reason: ReceiptValidationReason | "receipt-repair-exhausted") => {
    receipts.set(event.eventId, JSON.stringify({ parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
      snapshotId: request.snapshot.id, ...event, verdict: "inconclusive", checks: [], reason }));
  };
  for (const material of materials) {
    checkCurrent();
    slot.onCheckingReceipt?.(material.event);
    const { eventId } = material.event;
    const submitted = submissions.get(eventId);
    const result = await buildSubmission(request, material, submitted);
    checkCurrent();
    if ("json" in result) {
      receipts.set(eventId, result.json);
      continue;
    }
    note?.(eventId, result.reason, 0, result);
    if (correct && material.reportPolicyVersion && result.reason !== "receipt-evidence"
      && result.reason !== "receipt-helper-failed" && result.reason !== "receipt-repair-provider-failed") {
      corrections.push({ material, issue: result, draft: submitted && "input" in submitted ? submitted.input : undefined });
    } else {
      fallback(material.event, result.reason);
    }
  }
  if (correct && corrections.length) {
    checkCurrent();
    const affected = corrections.map(item => item.material);
    const problems = corrections.map(({ material, issue, draft }) => ({
      eventId: material.event.eventId, ...issue,
      feedback: receiptIssueFeedback(issue),
      ...(draft !== undefined && Buffer.byteLength(draft) <= 16 * 1024 && { previousReceipt: draft }),
    }));
    const prompt = [
      "本轮补正验收回执。固定 helper 已拒绝有问题的草稿，草稿不会作为结论使用。结合校验反馈、事件材料和已取得的读取结果，为列出的每个 eventId 重新提交完整 buildReceipt 段。需要补充证据时继续按路径读取当前文件。没有 previousReceipt 表示该事件缺少可识别的回执，请从头填写。",
      JSON.stringify(problems),
      "请只提交模板字段，不要手写 JSON。每个问题都包含字段、校验原因以及可用时的 JSON 行列。修正字段值或补齐字段后，保留模板要求的全部字段。",
      buildCloneReviewPrompt(request, affected),
    ].join("\n");
    for (const { event } of affected) note?.(event.eventId, "receipt-repair-requested", 1);
    let revised: Map<string, Submission> | undefined;
    try {
      revised = receiptSubmissions(await correct(prompt, affected.length, affected.map(item => item.event.eventId)), affected);
    } catch {
      checkCurrent();
    }
    for (const material of affected) {
      checkCurrent();
      const { eventId } = material.event;
      const submission = revised?.get(eventId);
      // Corrections must explicitly identify their event, including singleton replies.
      const result = !revised ? { reason: "receipt-repair-provider-failed" as const }
        : submission && "input" in submission && !submission.bound ? { reason: "receipt-identity" as const }
        : await buildSubmission(request, material, submission);
      checkCurrent();
      if ("json" in result) {
        receipts.set(eventId, result.json);
        note?.(eventId, "receipt-repair-succeeded", 1);
      } else {
        note?.(eventId, result.reason, 1, result);
        if (result.reason === "receipt-evidence") fallback(material.event, result.reason);
        else {
          note?.(eventId, "receipt-repair-exhausted", 1);
          fallback(material.event, "receipt-repair-exhausted");
        }
      }
    }
  }
  checkCurrent();
  return "[" + materials.map(({ event }) => receipts.get(event.eventId)).join(",") + "]";
}
