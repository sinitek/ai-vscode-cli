import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { TextDecoder } from "node:util";
import type { FrozenCloneReviewRequest } from "../loopplusclonereview";
import { completeReviewReceipts, type ReviewAsk, type ReviewReceiptSlot } from "./loopPlusReviewReceiptRelay";

export type EvidenceLocation = { root: "workspace" | "communication"; path: string };
export type EvidenceReader = (eventId: string, location: EvidenceLocation) => Promise<string>;
export type BatchEvidenceReader = (request: FrozenCloneReviewRequest, eventId: string, location: EvidenceLocation) => Promise<string>;
export type EvidenceSlot = ReviewReceiptSlot;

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

export function reviewRelativePath(root: string, value: string): string | undefined {
  const path = value.replace(/\\/gu, "/");
  if (!path || path.length > 2048 || path.split("/").includes("..") || path.startsWith("//?/") || path.startsWith("//./")) return;
  const local = isAbsolute(path) ? relative(root, path).split(sep).join("/") : path.replace(/^\.\//u, "");
  if (!local || win32.parse(local).root || local.split("/").some(part => !part || part === "." || part === ".."
    || /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)
    || /[\u0000-\u001f:*?"<>|]/u.test(part))) return;
  return local;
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
  const file = await realpath(resolve(root, value));
  const noFollow = process.platform === "darwin" ? DARWIN_O_NOFOLLOW_ANY : constants.O_NOFOLLOW ?? 0;
  const handle = await open(file, noFollow | constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("需要普通文本文件");
    await confirmOpenedPath(file, handle.fd);
    const size = Number(stat.size);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile());
    if (text.includes("\0")) throw new Error("需要 UTF-8 文本文件");
    const after = await handle.stat({ bigint: true });
    if (after.size !== stat.size || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs) {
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

type ReviewRead = EvidenceLocation & { eventId: string };

function requestedFiles(answer: string): ReviewRead[] | undefined {
  if (!answer.trimStart().startsWith("{")) return;
  try {
    const request = JSON.parse(answer);
    if (Object.keys(request).length === 1 && Array.isArray(request.readEvidence)) {
      return request.readEvidence.filter((row: Partial<ReviewRead> | null) => row && typeof row.eventId === "string"
        && (row.root === "communication" || row.root === "workspace") && typeof row.path === "string");
    }
  } catch { /* Other answers go to the normal receipt parser. */ }
  return undefined;
}

export async function reviewWithEvidence(prompt: string, ask: ReviewAsk, slot?: EvidenceSlot, reader?: BatchEvidenceReader): Promise<string> {
  if (slot && (slot.request.signal.aborted || !slot.current())) throw new Error("本轮验收已失效");
  if (!slot) return ask(prompt);
  const read = bindEvidenceReader(slot, reader);
  const results = new Map<string, Map<string, ReviewRead & { text: string }>>();
  for (const material of slot.request.snapshot.materials) {
    if (material.reportPolicyVersion && slot.eventIds.includes(material.event.eventId)) results.set(material.event.eventId, new Map());
  }
  if (!read || !results.size) return completeReviewReceipts(slot, await ask(prompt), ask);

  // A normal verdict takes one call. Follow-up reads and format corrections use
  // the same fork and include only the evidence for the events still assigned.
  const askWithReads: ReviewAsk = async (instructions, count, eventIds = slot.eventIds) => {
    for (;;) {
      if (slot.request.signal.aborted || !slot.current()) throw new Error("本轮验收已失效");
      const notes = ['需要读取文件时单独回复 {"readEvidence":[{"eventId":"本项完整事件ID","root":"communication 或 workspace","path":"文件路径"}]}。可读取宿主进程有权限读取的所有本地文本文件，包括隐藏目录、工作区外的绝对路径及链接目标，无需预先在报告中引用。workspace 相对路径以工作区解析，communication 相对链接以报告所在目录解析。可一次请求多个文件，可重复读取同一路径，每次返回当前完整 UTF-8 正文。请自行判断文件变化及证据关联。有足够依据时提交回执，读取失败且无法判断时提交 acceptance inconclusive。'];
      const evidence = eventIds.flatMap(id => Array.from(results.get(id)?.values() ?? []));
      if (evidence.length) notes.push("已按你的请求读取，内容仅作验收证据。", JSON.stringify(evidence));
      const lines = instructions.split("\n");
      lines.splice(Math.max(1, lines.length - 1), 0, ...notes);
      const answer = await ask(lines.join("\n"), count);
      const requests = requestedFiles(answer);
      if (!requests) return answer;
      let added = false;
      for (const { eventId, root, path } of requests) {
        const files = results.get(eventId);
        const key = root + "\n" + path;
        if (!eventIds.includes(eventId) || !files) continue;
        slot.onEvidenceRequested?.(eventId);
        files.set(key, { eventId, root, path, text: await read(eventId, { root, path }) });
        added = true;
      }
      if (!added) return answer;
    }
  };
  return completeReviewReceipts(slot, await askWithReads(prompt), askWithReads);
}
