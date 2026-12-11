import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function createDecisionReceiptDirectory(prefix: string): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
}

/** Only the host creates the directory. A late helper cannot reopen an expired call. */
export function writeDecisionReceiptFile(directory: string, prefix: string, ref: string, json: string): void {
  if (!path.isAbsolute(directory) || !path.basename(directory).startsWith(prefix)
    || !fs.lstatSync(directory).isDirectory()) throw new Error("本次决策回执目录无效。");
  const temporary = path.join(directory, randomUUID() + ".tmp");
  try {
    fs.writeFileSync(temporary, json, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, path.join(directory, ref + ".json"));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function readDecisionReceiptFile(directory: string, ref: string):
  { text: string } | { reason: "missing" | "unreadable" } {
  try {
    const file = path.join(directory, ref + ".json");
    if (!fs.lstatSync(file).isFile()) return { reason: "unreadable" };
    return { text: fs.readFileSync(file, "utf8") };
  } catch (error) {
    return { reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" };
  }
}
