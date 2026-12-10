import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectJsonObjectCandidates } from "./shared/jsonObjectText";

const DIRECTORY_PREFIX = "sinitek-loop-plus-decision-";
const RECEIPT_FIELD = "loopPlusDecisionRef";

export type LoopPlusDecisionSubmission =
  | { kind: "inline"; decisionText: string }
  | { kind: "receipt"; receiptText: string }
  | { kind: "mixed"; decisionText: string; receiptText: string }
  | { kind: "invalid"; reason: "multiple_candidates" | "invalid_reference" | "missing" | "unreadable" };

export function createLoopPlusDecisionDirectory(): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), DIRECTORY_PREFIX));
}

/** Only the host creates the directory. A late helper cannot recreate a finished invocation. */
export function writeLoopPlusDecisionReceipt(directory: string, json: string): string {
  if (!path.isAbsolute(directory) || !path.basename(directory).startsWith(DIRECTORY_PREFIX)
    || !fs.lstatSync(directory).isDirectory()) throw new Error("本轮决策回执目录无效。");
  const ref = randomBytes(16).toString("base64url");
  const temporary = path.join(directory, randomUUID() + ".tmp");
  try {
    fs.writeFileSync(temporary, json, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, path.join(directory, ref + ".json"));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return JSON.stringify({ [RECEIPT_FIELD]: ref });
}

/** undefined is an inline reply, null is an explicitly submitted but invalid receipt. */
export function readLoopPlusDecisionReceipt(directory: string | undefined, reply: string | null): string | null | undefined {
  const submission = inspectLoopPlusDecisionSubmission(directory, reply);
  if (submission.kind === "inline") return undefined;
  if (submission.kind === "invalid" || submission.kind === "mixed") return null;
  return submission.receiptText;
}

/** Inspect the host invocation's single reply while preserving the legacy pure-receipt API. */
export function inspectLoopPlusDecisionSubmission(directory: string | undefined, reply: string | null): LoopPlusDecisionSubmission {
  if (!reply?.includes('"' + RECEIPT_FIELD + '"')) return { kind: "inline", decisionText: reply ?? "" };
  const candidates = collectJsonObjectCandidates(reply, { allowComments: true });
  const matches: Array<{ value: Record<string, unknown> }> = [];
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate.text);
      if (value && typeof value === "object" && !Array.isArray(value)
        && Object.prototype.hasOwnProperty.call(value, RECEIPT_FIELD)) {
        matches.push({ value: value as Record<string, unknown> });
      }
    } catch {
      // The decision parser will report malformed JSON when there is no usable receipt object.
    }
  }
  if (matches.length === 0) return { kind: "inline", decisionText: reply };
  if (candidates.length !== 1 || matches.length !== 1) return { kind: "invalid", reason: "multiple_candidates" };

  const { value } = matches[0];
  const ref = value[RECEIPT_FIELD];
  if (typeof ref !== "string" || !/^[A-Za-z0-9_-]{22}$/u.test(ref)) {
    return { kind: "invalid", reason: "invalid_reference" };
  }
  if (!directory) return { kind: "invalid", reason: "missing" };

  let receiptText: string;
  try {
    const file = path.join(directory, ref + ".json");
    if (!fs.lstatSync(file).isFile()) return { kind: "invalid", reason: "unreadable" };
    receiptText = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { kind: "invalid", reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" };
  }

  if (Object.keys(value).length === 1) return { kind: "receipt", receiptText };
  const decision = { ...value };
  delete decision[RECEIPT_FIELD];
  return { kind: "mixed", decisionText: JSON.stringify(decision), receiptText };
}
