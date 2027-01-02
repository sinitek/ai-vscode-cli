import { createHash, randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { lstatSync, rmSync, writeFileSync } from "node:fs";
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
};

type ClassicReceiptEnvelopeShape =
  | "extra_text"
  | "malformed_json"
  | "multiple_candidates"
  | "invalid_reference"
  | "receipt_unavailable"
  | "decision_invalid";

type DecisionRejection = {
  stage: "body" | "decision";
  code: string;
  diagnostics: string[];
} | {
  stage: "receipt";
  code: keyof typeof receiptFailureShapes | "ClassicReceiptInvalidEnvelope";
  diagnostics: string[];
  envelopeShape: ClassicReceiptEnvelopeShape;
  candidateCount: number;
};

export type ClassicDecisionSubmission =
  | { decision: LoopMainDecision; text: string }
  | { decision: null; failure: DecisionRejection };

const receiptFailureShapes = {
  ClassicReceiptMultipleCandidates: "multiple_candidates",
  ClassicReceiptInvalidReference: "invalid_reference",
  ClassicReceiptExpired: "invalid_reference",
  ClassicReceiptFileMissing: "receipt_unavailable",
  ClassicReceiptFileUnreadable: "receipt_unavailable",
  ClassicReceiptContentChanged: "invalid_reference",
  ClassicReceiptInvalidDecision: "decision_invalid",
  ClassicReceiptInlineMismatch: "decision_invalid",
} as const;

const receiptDiagnostics: Record<ClassicReceiptEnvelopeShape, string> = {
  extra_text: "回执对象或其围栏之外有附加文字。请保留原决策，用本次纠错调用的 build 生成回执，逐字提交单个 stdout 对象。",
  malformed_json: "回执对象不完整或 JSON 语法无效。请用本次上下文重建一次决策并通过 build。",
  multiple_candidates: "发现多个决策对象或多个回执字段。请只提交一份当前调用的 build 结果。",
  invalid_reference: "回执的根级字段、引用、调用身份或文件摘要无效。请使用本次上下文重新运行 build。",
  receipt_unavailable: "回执正文文件缺失或不可读。请使用本次上下文重新运行 build。",
  decision_invalid: "回执正文未通过本次严格决策校验，或内联决策与正文不一致。请检查决策字段并重新运行 build。",
};

function reject(stage: "body" | "decision", code: string, diagnostics: string[]): ClassicDecisionSubmission {
  return { decision: null, failure: { stage, code, diagnostics } };
}

function rejectReceipt(
  code: Extract<DecisionRejection, { stage: "receipt" }>["code"],
  envelopeShape: ClassicReceiptEnvelopeShape,
  candidateCount: number,
  details: string[] = [],
): ClassicDecisionSubmission {
  return { decision: null, failure: {
    stage: "receipt", code, envelopeShape, candidateCount,
    diagnostics: [`${REF_FIELD} [${code}/${envelopeShape}]：${receiptDiagnostics[envelopeShape]}`, ...details],
  } };
}

function receiptFailure(code: keyof typeof receiptFailureShapes, candidateCount = 1, details?: string[]): ClassicDecisionSubmission {
  return rejectReceipt(code, receiptFailureShapes[code], candidateCount, details);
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
    || !Number.isSafeInteger(value.subtaskMax) || value.subtaskMax < 0
    || Object.keys(value).length !== 3 + CONTEXT_ID_FIELDS.length) return null;
  for (const key of CONTEXT_ID_FIELDS) {
    const ids = value[key];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id.trim())
      || new Set(ids).size !== ids.length) return null;
  }
  const context = value as ClassicDecisionContext;
  return context.resumableSubtaskIds.every(id => context.blockedSubtaskIds.includes(id)) ? context : null;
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

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function countReceiptFields(text: string): number {
  let count = 0;
  visit(text, { onObjectProperty(property) {
    if (property === REF_FIELD) count++;
  } });
  return count;
}

function hasRootReceipt(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, REF_FIELD);
}

function diagnoseInvalidReceiptEnvelope(text: string): ClassicDecisionSubmission | undefined {
  const candidates = collectJsonObjectCandidates(text);
  const receiptFieldCount = candidates.reduce((count, candidate) => count + countReceiptFields(candidate.text), 0);
  if (!receiptFieldCount) return undefined;
  if (candidates.length > 1 || receiptFieldCount > 1) {
    return receiptFailure("ClassicReceiptMultipleCandidates", candidates.length);
  }
  const candidate = candidates[0];
  const value = candidate.closed ? readJson(candidate.text) : undefined;
  const shape = value === undefined ? "malformed_json" : hasRootReceipt(value) ? "extra_text" : "invalid_reference";
  return rejectReceipt("ClassicReceiptInvalidEnvelope", shape, 1);
}

export function inspectClassicDecisionSubmission(
  reply: string | null,
  context: ClassicDecisionContext,
  directory?: string,
): ClassicDecisionSubmission {
  if (!reply?.trim()) return classicDecisionBodyFailure(false);
  const text = unwrapSingleJsonObjectText(reply);
  const selection = readJson(text);
  if (selection === undefined) {
    return diagnoseInvalidReceiptEnvelope(text) ?? decisionFailure(validateLoopMainDecisionText(text, context));
  }
  const selectionCount = countReceiptFields(text);
  if (selectionCount > 1) return receiptFailure("ClassicReceiptMultipleCandidates");
  if (!hasRootReceipt(selection)) {
    if (selectionCount) return rejectReceipt("ClassicReceiptInvalidEnvelope", "invalid_reference", 1);
    const validation = validateLoopMainDecisionText(text, context);
    return validation.decision ? { decision: validation.decision, text } : decisionFailure(validation);
  }
  const value = selection[REF_FIELD];
  const parsedRef = typeof value === "string" ? /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})$/u.exec(value) : null;
  if (!parsedRef) return receiptFailure("ClassicReceiptInvalidReference");
  if (parsedRef[1] !== context.invocationId) return receiptFailure("ClassicReceiptExpired");
  if (!directory) return rejectReceipt("ClassicReceiptExpired", "receipt_unavailable", 1);
  if (!path.isAbsolute(directory) || !path.basename(directory).startsWith(directoryPrefix(context.invocationId))) {
    return receiptFailure("ClassicReceiptInvalidReference");
  }
  try {
    if (!lstatSync(directory).isDirectory()) return receiptFailure("ClassicReceiptFileUnreadable");
  } catch (error) {
    return receiptFailure((error as NodeJS.ErrnoException).code === "ENOENT" ? "ClassicReceiptFileMissing" : "ClassicReceiptFileUnreadable");
  }
  const ref = RECEIPT_REF.exec(parsedRef[2]);
  if (!ref) return receiptFailure("ClassicReceiptInvalidReference");
  const file = readDecisionReceiptFile(directory, parsedRef[2]);
  if ("reason" in file) return receiptFailure(file.reason === "missing" ? "ClassicReceiptFileMissing" : "ClassicReceiptFileUnreadable");
  if (contentDigest(file.text) !== ref[2]) return receiptFailure("ClassicReceiptContentChanged");
  const validation = validateLoopMainDecisionText(file.text, context);
  if (!validation.decision) return receiptFailure("ClassicReceiptInvalidDecision", 1, validation.diagnostics);
  if (Object.keys(selection).length > 1) {
    const { [REF_FIELD]: _ref, ...inline } = selection;
    const check = validateLoopMainDecisionText(JSON.stringify(inline), context);
    if (!check.decision || !isDeepStrictEqual(check.decision, validation.decision)) {
      return receiptFailure("ClassicReceiptInlineMismatch", 1, check.diagnostics);
    }
  }
  return { decision: validation.decision, text: file.text };
}
