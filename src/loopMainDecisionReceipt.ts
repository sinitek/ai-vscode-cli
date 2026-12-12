import { createHash, randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { visit } from "jsonc-parser";
import { isPlainObject } from "./shared/jsonObject";
import { collectJsonObjectCandidates, unwrapSingleJsonObjectText } from "./shared/jsonObjectText";
import { createDecisionReceiptDirectory, readDecisionReceiptFile, writeDecisionReceiptFile } from "./shared/decisionReceiptFile";
import { validateLoopMainDecisionText, type LoopMainDecisionValidation } from "./loopMainDecision";
import type { LoopMainDecision } from "./loopTaskStore";

const REF_FIELD = "classicDecisionReceipt";
const CALL_ID = /^[A-Za-z0-9_-]{22}$/u;
const RECEIPT_REF = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/u;
const CONTEXT_ID_FIELDS = ["blockedSubtaskIds", "resumableSubtaskIds", "controllableSubtaskIds"] as const;
const directoryPrefix = (id: string) => `sinitek-classic-decision-${id}-`;

export type ClassicDecisionContext = {
  invocationId: string;
  requireCurrentFields: true;
  subtaskMax: number;
  blockedSubtaskIds: readonly string[];
  resumableSubtaskIds: readonly string[];
  controllableSubtaskIds: readonly string[];
  startableSubtaskIds?: readonly string[];
};

type ReceiptFailureCode = keyof typeof receiptFailures;
type DecisionRejection = {
  stage: "body" | "receipt" | "decision";
  code: string;
  diagnostics: string[];
};

export type ClassicDecisionSubmission =
  | { decision: LoopMainDecision; text: string }
  | { decision: null; failure: DecisionRejection };

const receiptFailures = {
  ClassicReceiptMultipleCandidates: "发现多个决策对象或多个回执字段。请只选定并提交一份回执。",
  ClassicReceiptInvalidEnvelope: "回执外有附加文字或 JSON 无效。请逐字提交一个完整回执对象。",
  ClassicReceiptInvalidReference: "回执引用格式无效。请使用本次 build 的完整 stdout。",
  ClassicReceiptExpired: "回执来自另一调用，或本次没有启用回执。请按本次指令重新提交。",
  ClassicReceiptFileMissing: "选定回执对应的正文文件缺失。请通过 build 的完整 JSON 输出重新提交。",
  ClassicReceiptFileUnreadable: "宿主无法读取选定回执的正文文件。请通过 build 的完整 JSON 输出重新提交。",
  ClassicReceiptContentChanged: "选定回执的正文与引用摘要不一致。请通过 build 的完整 JSON 输出重新提交。",
  ClassicReceiptInvalidDecision: "回执原文未通过本次严格决策校验。请按本次上下文重新运行 build。",
  ClassicReceiptInlineMismatch: "同一回复中的完整 JSON 与选定回执内容不同，或完整 JSON 未通过校验。请重新确定并只提交一份。",
};

function reject(stage: DecisionRejection["stage"], code: string, diagnostics: string[]): ClassicDecisionSubmission {
  return { decision: null, failure: { stage, code, diagnostics } };
}

function receiptFailure(code: ReceiptFailureCode, details: string[] = []): ClassicDecisionSubmission {
  return reject("receipt", code, [`${REF_FIELD} [${code}]：${receiptFailures[code]}`, ...details]);
}

function decisionFailure(validation: LoopMainDecisionValidation): ClassicDecisionSubmission {
  const issue = validation.issue;
  return reject("decision", issue ? `${issue.code}:${issue.path}` : "InvalidDecision", validation.diagnostics);
}

export function createClassicDecisionContext(options: Omit<ClassicDecisionContext, "invocationId" | "requireCurrentFields">): ClassicDecisionContext {
  return { ...options, invocationId: Buffer.from(randomUUID().replace(/-/gu, ""), "hex").toString("base64url"), requireCurrentFields: true };
}

export function parseClassicDecisionContext(text: string): ClassicDecisionContext | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(value) || typeof value.invocationId !== "string" || !CALL_ID.test(value.invocationId)
    || value.requireCurrentFields !== true || typeof value.subtaskMax !== "number"
    || !Number.isSafeInteger(value.subtaskMax) || value.subtaskMax < 0) return null;
  const idFields = Object.prototype.hasOwnProperty.call(value, "startableSubtaskIds")
    ? [...CONTEXT_ID_FIELDS, "startableSubtaskIds"] as const : CONTEXT_ID_FIELDS;
  if (Object.keys(value).length !== 3 + idFields.length) return null;
  for (const key of idFields) {
    const ids = value[key];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id.trim())
      || new Set(ids).size !== ids.length) return null;
  }
  const context = value as ClassicDecisionContext;
  return context.resumableSubtaskIds.every(id => context.blockedSubtaskIds.includes(id))
    && (context.startableSubtaskIds?.every(id => context.controllableSubtaskIds.includes(id)) ?? true) ? context : null;
}

export function createClassicDecisionDirectory(context: ClassicDecisionContext): string {
  return createDecisionReceiptDirectory(directoryPrefix(context.invocationId));
}

export function writeClassicDecisionContextFile(directory: string, context: ClassicDecisionContext): string {
  const file = path.join(directory, "context.json");
  writeFileSync(file, JSON.stringify(context), { flag: "wx", mode: 0o600 });
  return file;
}

export function removeClassicDecisionDirectory(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

function contentDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64url");
}

export function writeClassicDecisionReceipt(directory: string, context: ClassicDecisionContext, json: string): string {
  const randomRef = Buffer.from(randomUUID().replace(/-/gu, ""), "hex").toString("base64url");
  const ref = `${randomRef}.${contentDigest(json)}`;
  writeDecisionReceiptFile(directory, directoryPrefix(context.invocationId), ref, json);
  return JSON.stringify({ [REF_FIELD]: `${context.invocationId}.${ref}` });
}

export function classicDecisionBodyFailure(unreadable: boolean): ClassicDecisionSubmission {
  const code = unreadable ? "ClassicDecisionBodyUnreadable" : "ClassicDecisionBodyMissing";
  return reject("body", code, [`decision [${code}]：${unreadable ? "宿主无法读取本次主模型正文。" : "宿主未取得本次主模型的终态正文。"}`]);
}

function readReceiptSelection(value: unknown): Record<string, unknown> | undefined {
  return isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, REF_FIELD) ? value : undefined;
}

export function inspectClassicDecisionSubmission(
  reply: string | null,
  context: ClassicDecisionContext,
  directory?: string,
): ClassicDecisionSubmission {
  if (!reply?.trim()) return classicDecisionBodyFailure(false);
  const text = unwrapSingleJsonObjectText(reply);
  let selection: Record<string, unknown> | undefined;
  let selectionCount = 0;
  let rootSelectionCount = 0;
  visit(text, {
    onObjectProperty(property, _offset, _length, _line, _column, parent) {
      if (property !== REF_FIELD) return;
      selectionCount++;
      if (parent().length === 0) rootSelectionCount++;
    },
  });
  try {
    selection = readReceiptSelection(JSON.parse(text));
  } catch {
    const candidates = collectJsonObjectCandidates(text);
    const containsReceipt = candidates.some(candidate => {
      if (!candidate.closed) return false;
      try {
        return !!readReceiptSelection(JSON.parse(candidate.text));
      } catch {
        return false;
      }
    });
    if (selectionCount || containsReceipt) return receiptFailure(candidates.length > 1 || selectionCount > 1
      ? "ClassicReceiptMultipleCandidates" : "ClassicReceiptInvalidEnvelope");
    return decisionFailure(validateLoopMainDecisionText(text, context));
  }
  if (selectionCount && (selectionCount !== 1 || rootSelectionCount !== 1)) {
    return receiptFailure(selectionCount > 1 ? "ClassicReceiptMultipleCandidates" : "ClassicReceiptInvalidEnvelope");
  }
  if (!selection) {
    const validation = validateLoopMainDecisionText(text, context);
    return validation.decision ? { decision: validation.decision, text } : decisionFailure(validation);
  }

  let selectedFields = 0;
  visit(text, { onObjectProperty(property, _offset, _length, _line, _column, parent) {
    if (property === REF_FIELD && parent().length === 0) selectedFields++;
  } });
  if (selectedFields !== 1) return receiptFailure("ClassicReceiptMultipleCandidates");
  const value = selection[REF_FIELD];
  const parsedRef = typeof value === "string" ? /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})$/u.exec(value) : null;
  if (!parsedRef) return receiptFailure("ClassicReceiptInvalidReference");
  if (parsedRef[1] !== context.invocationId || !directory) return receiptFailure("ClassicReceiptExpired");
  const ref = RECEIPT_REF.exec(parsedRef[2]);
  if (!ref) return receiptFailure("ClassicReceiptInvalidReference");
  const file = readDecisionReceiptFile(directory, parsedRef[2]);
  if ("reason" in file) return receiptFailure(file.reason === "missing" ? "ClassicReceiptFileMissing" : "ClassicReceiptFileUnreadable");
  if (contentDigest(file.text) !== ref[2]) return receiptFailure("ClassicReceiptContentChanged");
  const validation = validateLoopMainDecisionText(file.text, context);
  if (!validation.decision) return receiptFailure("ClassicReceiptInvalidDecision", validation.diagnostics);
  if (Object.keys(selection).length > 1) {
    const { [REF_FIELD]: _ref, ...inline } = selection;
    const check = validateLoopMainDecisionText(JSON.stringify(inline), context);
    if (!check.decision || !isDeepStrictEqual(check.decision, validation.decision)) {
      return receiptFailure("ClassicReceiptInlineMismatch", check.diagnostics);
    }
  }
  return { decision: validation.decision, text: file.text };
}
