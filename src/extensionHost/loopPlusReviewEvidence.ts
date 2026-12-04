import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import { TextDecoder } from "node:util";
import { isLoopPlusReviewText } from "../loopPlusReviewScope";
import type { FrozenCloneReviewRequest } from "../loopplusclonereview";
import { completeReviewReceipts, type ReviewReceiptSlot } from "./loopPlusReviewReceiptRelay";

export type EvidenceLocation = { root: "workspace" | "communication"; path: string };
export type EvidenceReader = (eventId: string, location: EvidenceLocation) => Promise<string>;
export type BatchEvidenceReader = (request: FrozenCloneReviewRequest, eventId: string, location: EvidenceLocation) => Promise<string>;
export type EvidenceSlot = ReviewReceiptSlot;
type ReviewAsk = (prompt: string) => Promise<string>;

export function bindEvidenceReader(slot?: EvidenceSlot, reader?: BatchEvidenceReader): EvidenceReader | undefined {
  if (!slot || !reader) return;
  return async (eventId, location) => {
    if (slot.request.signal.aborted || !slot.current()) throw new Error("本轮验收已失效");
    if (!slot.eventIds.includes(eventId)) return "该事件不属于本次验收。";
    const text = await reader(slot.request, eventId, location);
    if (slot.request.signal.aborted || !slot.current()) throw new Error("本轮验收已失效");
    return text;
  };
}

const MAX_TEXT_BYTES = 24 * 1024;
const privatePart = /(?:^|[._-])(?:env|secrets?|credentials?|auth|node_modules)(?:$|[._-])|\.(?:key|pem|p12|pfx|kdbx)$/iu;

export function reviewRelativePath(root: string, value: string): string | undefined {
  const path = value.replace(/\\/gu, "/");
  if (!path || path.length > 2048 || path.split("/").includes("..") || path.startsWith("//?/") || path.startsWith("//./")) return;
  const local = isAbsolute(path) ? relative(root, path).split(sep).join("/") : path.replace(/^\.\//u, "");
  const parts = local.split("/");
  if (!local || win32.parse(local).root || local.split("/").some(part => !part || part === "." || part === ".."
    || (part.startsWith(".") && part !== ".tmp" && part !== ".gitignore"
      && !(part.toLowerCase() === ".ch" && parts[1]?.toLowerCase() === "docs" && parts[0] === part))
    || privatePart.test(part) || /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)
    || /[\u0000-\u001f:*?"<>|]/u.test(part))) return;
  return local;
}

async function reviewFilePath(root: string, value: string) {
  const path = reviewRelativePath(root, value);
  if (!path) throw new Error("文件路径不可读取");
  const file = join(await realpath(dirname(root)), basename(root), path);
  if (relative(file, await realpath(file)) !== "") throw new Error("文件路径不可读取");
  return file;
}

// Darwin's O_NOFOLLOW_ANY checks every component in the kernel's open operation.
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;

// Standard input is a duplicate of the already-open file handle. The fixed probe
// only queries its final path. The expected name is data, never PowerShell code.
const windowsHandleProbe = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class ReviewFile {
  [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  public static extern uint GetFinalPathNameByHandleW(IntPtr file, StringBuilder name, uint size, uint flags);
}
'@
$name = New-Object System.Text.StringBuilder 32768
$n = [ReviewFile]::GetFinalPathNameByHandleW([ReviewFile]::GetStdHandle(-10), $name, 32768, 0)
if ($n -eq 0 -or $n -ge 32768 -or $name.ToString() -cne $env:REVIEW_EXPECTED_FILE) { exit 1 }
exit 0
`;

async function confirmOpenedPath(file: string, fd: number): Promise<void> {
  if (process.platform === "darwin") return;
  if (process.platform === "linux" && await readlink(`/proc/self/fd/${fd}`) === file) return;
  if (process.platform === "win32" && process.env.SystemRoot) {
    const executable = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const matched = await new Promise<boolean>((resolve) => {
      const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-Command", windowsHandleProbe], {
        stdio: [fd, "ignore", "ignore"], windowsHide: true, timeout: 5000,
        env: { ...process.env, REVIEW_EXPECTED_FILE: win32.toNamespacedPath(file) },
      });
      child.once("error", () => resolve(false));
      child.once("close", code => resolve(code === 0));
    });
    if (matched) return;
  }
  throw new Error("文件路径不可读取");
}

export async function readWorkspaceEvidence(root: string, value: string) {
  const file = await reviewFilePath(root, value);
  const noFollow = process.platform === "darwin" ? DARWIN_O_NOFOLLOW_ANY : constants.O_NOFOLLOW ?? 0;
  const handle = await open(file, noFollow | constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("需要独立文本文件");
    await confirmOpenedPath(file, handle.fd);
    const size = Number(stat.size);
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length);
      for (let offset = 0; offset < length;) {
        const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
        if (!bytesRead) throw new Error("文件已变化");
        offset += bytesRead;
      }
      let start = 0;
      if (position > 0) while (start < 3 && (buffer[start] & 0xc0) === 0x80) start++;
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(start), { stream: position + length < size });
    };
    const half = MAX_TEXT_BYTES / 2;
    const text = size <= MAX_TEXT_BYTES ? await read(0, size)
      : await read(0, half) + "\n（文件过长，中段已省略）\n" + await read(size - half, half);
    if (!isLoopPlusReviewText(text)) throw new Error("文件不可用");
    const after = await handle.stat({ bigint: true });
    if (after.size !== stat.size || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs || after.nlink !== 1n) {
      throw new Error("文件已变化");
    }
    return Object.freeze({ text, size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, dev: stat.dev, ino: stat.ino });
  } finally { await handle.close(); }
}

export async function readCommunicationReport(root: string, value: string): Promise<string> {
  return readReviewFile(root, value);
}

export async function readReviewFile(root: string, value: string): Promise<string> {
  return (await readWorkspaceEvidence(root, value)).text;
}

export async function reviewWithEvidence(prompt: string, ask: ReviewAsk, slot?: EvidenceSlot): Promise<string> {
  const finish = (answer: string) => slot ? completeReviewReceipts(slot, answer) : answer;
  if (slot && (slot.request.signal.aborted || !slot.current())) throw new Error("本轮验收已失效");
  return finish(await ask(prompt));
}
