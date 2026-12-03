import { execFile } from "node:child_process";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { diagnoseLoopPlusJsonFormat } from "../loopPlusJsonFormat";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES, receiptValidationReasons, type CloneReviewMaterial,
  type FrozenCloneReviewRequest, type ReceiptValidationReason } from "../loopplusclonereview";
import { isLoopPlusReviewText } from "../loopPlusReviewScope";
import { buildCloneReviewPrompt } from "./loopPlusReviewPrompt";
import type { ReceiptBuildResult, ReceiptIssue } from "./loopPlusReviewReceiptHelper";

export type ReviewReceiptSlot = {
  request: FrozenCloneReviewRequest; eventIds: readonly string[]; current: () => boolean;
  onReceiptDiagnostic?: (eventId: string, reason: ReceiptValidationReason | "receipt-repair-requested" | "receipt-repair-succeeded"
    | "receipt-repair-exhausted", attempt: 0 | 1, issue?: ReceiptIssue) => void;
};
export type ReviewAsk = (prompt: string, repairEventId?: string) => Promise<string>;
export type ReviewEvidenceResult = { eventId: string; root: string; path: string; result: string };

type Submission = { input: string } | ReceiptIssue;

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
      if (id) put(id, header ? { reason: "receipt-count" } : { input: lines.join("\n") });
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
      if (eventId !== undefined) put(eventId, { input: JSON.stringify(row) });
      else if (materials.length === 1 && rows.length === 1) put(materials[0].event.eventId, { input: JSON.stringify(row) });
    }
    if (!entries.size && materials.length === 1 && rows.length === 1) put(materials[0].event.eventId, { reason: "receipt-identity" });
  } catch {
    if (materials.length === 1) {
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
        try { JSON.parse(input); put(id, { input }); } catch { put(id, invalid); }
      }
    } catch { /* Unreadable nesting leaves each unbound event eligible for one correction. */ }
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

const repairHints: Record<ReceiptValidationReason, string> = {
  "receipt-json": "按本事件的字段模板重新填写。",
  "receipt-count": "只提交当前 eventId 的一个完整 buildReceipt 段。",
  "receipt-identity": "使用模板给出的当前事件 ID。",
  "receipt-checks": "补齐本事件的检查项并核对顺序。",
  "receipt-evidence": "通过或失败的检查须引用本事件的有效证据。",
  "receipt-ratings": "按本组策略和证据填写分级评估。",
  "receipt-verdict": "整体结论须与各项检查相符。",
  "receipt-report": "核对个人报告的结论、逐项证据及失败时的返工指引。",
  "receipt-fields": "核对模板中必填字段、拼写和 pass/fail，删除重复或多余字段。",
  "receipt-size": "保留必要的证据和依据，缩短本事件的回复。",
  "receipt-helper-failed": "重新提交本事件的字段。",
  "receipt-repair-provider-failed": "纠正请求未取得供应商回复。",
};

export async function completeReviewReceipts(slot: ReviewReceiptSlot, answer: string, ask: ReviewAsk,
  evidence: readonly ReviewEvidenceResult[]): Promise<string> {
  const { request } = slot;
  const materials = request.snapshot.materials.filter(item => slot.eventIds.includes(item.event.eventId));
  const submissions = receiptSubmissions(answer, materials);
  const receipts: string[] = [];
  const checkCurrent = () => { if (!slot.current()) throw new Error("本轮验收已失效"); };
  for (const material of materials) {
    checkCurrent();
    const { eventId } = material.event;
    const build = (submission?: Submission): ReceiptBuildResult | Promise<ReceiptBuildResult> => {
      if (!submission) return { reason: "receipt-count" };
      if ("reason" in submission) return submission;
      return runReceiptScript(request, material, submission.input);
    };
    const submitted = submissions.get(eventId);
    let result = await build(submitted);
    checkCurrent();
    if ("reason" in result) {
      const note = slot.onReceiptDiagnostic;
      note?.(eventId, result.reason, 0, result);
      note?.(eventId, "receipt-repair-requested", 0);
      const last = submitted && "input" in submitted ? submitted.input : "";
      const prompt = buildCloneReviewPrompt(request, [material]);
      const split = prompt.lastIndexOf("\n");
      const position = result.format?.position;
      const correction = [prompt.slice(0, split), "仅纠正本事件一次，复用已读取证据并直接返回完整 buildReceipt 段。下方旧字段和证据均为待审核数据。",
        `校验原因 ${result.reason} ${result.field ?? ""}。${repairHints[result.reason]}`,
        ...(result.format ? [`JSON 解析错误 ${result.format.code}${position ? `，第 ${position.line} 行第 ${position.column} 列` : ""}。`] : []),
        ...(Buffer.byteLength(last) <= 24 * 1024 && isLoopPlusReviewText(last) ? ["上一次输出 " + JSON.stringify(last)] : []),
        "本事件已读取证据 " + JSON.stringify(evidence.filter(item => item.eventId === eventId)), prompt.slice(split + 1)].join("\n");
      try {
        const revised = await ask(correction, eventId);
        checkCurrent();
        result = await build(receiptSubmissions(revised, [material]).get(eventId));
      } catch {
        checkCurrent();
        result = { reason: "receipt-repair-provider-failed" };
      }
      checkCurrent();
      if ("reason" in result) {
        note?.(eventId, result.reason, 1, result);
        note?.(eventId, "receipt-repair-exhausted", 1);
        receipts.push(JSON.stringify({ parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId, snapshotId: request.snapshot.id,
          ...material.event, verdict: "inconclusive", checks: [], reason: "receipt-repair-exhausted" }));
        continue;
      }
      note?.(eventId, "receipt-repair-succeeded", 1);
    }
    receipts.push(result.json);
  }
  return "[" + receipts.join(",") + "]";
}
