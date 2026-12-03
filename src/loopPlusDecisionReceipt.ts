import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectJsonObjectCandidates } from "./shared/jsonObjectText";

const DIRECTORY_PREFIX = "sinitek-loop-plus-decision-";
const RECEIPT_FIELD = "loopPlusDecisionRef";

export function createLoopPlusDecisionDirectory(): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), DIRECTORY_PREFIX));
}

function decisionRef(directory: string, json: string): string {
  return createHash("sha256").update(path.basename(directory)).update("\0").update(json).digest("hex").slice(0, 24);
}

/** Only the host creates the directory. A late helper cannot recreate a finished invocation. */
export function writeLoopPlusDecisionReceipt(directory: string, json: string): string {
  if (!path.isAbsolute(directory) || !path.basename(directory).startsWith(DIRECTORY_PREFIX)
    || !fs.lstatSync(directory).isDirectory()) throw new Error("本轮决策回执目录无效。");
  const ref = decisionRef(directory, json);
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
  if (!reply?.includes('"' + RECEIPT_FIELD + '"')) return undefined;
  const candidates = collectJsonObjectCandidates(reply, { allowComments: true });
  for (const candidate of candidates) {
    let value;
    try { value = JSON.parse(candidate.text); } catch { continue; }
    if (!value || !Object.prototype.hasOwnProperty.call(value, RECEIPT_FIELD)) continue;
    const ref = value[RECEIPT_FIELD];
    if (!directory || candidates.length !== 1 || Object.keys(value).length !== 1
      || typeof ref !== "string" || !/^[a-f0-9]{24}$/.test(ref)) return null;
    try {
      const file = path.join(directory, ref + ".json");
      if (!fs.lstatSync(file).isFile()) return null;
      const json = fs.readFileSync(file, "utf8");
      return decisionRef(directory, json) === ref ? json : null;
    } catch {
      return null;
    }
  }
  return undefined;
}
