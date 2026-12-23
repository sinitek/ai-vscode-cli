import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { createLoopPlusHostOwnership } from "../loopPlusHostOwnership";
import type { LoopTaskRecord } from "../loopTaskStore";

type Ownership = Pick<ReturnType<typeof createLoopPlusHostOwnership>, "hasForeignClaim" | "acquire" | "release" | "localClaim">;

const EXIT_WAIT_MS = 30_000;
export const loopOwnerFailureReasons = [
  "owner_task_changed", "owner_changed", "owner_unverified", "owner_active",
  "owner_exit_cancelled", "owner_exit_failed", "owner_exit_timeout",
] as const;

export class LoopOwnerRecoveryError extends Error {
  constructor(readonly reason: typeof loopOwnerFailureReasons[number], message: string) {
    super(message);
  }
}

// Only the original, detached macOS VS Code extension host can offer a graceful
// exit. A live PID, elapsed time or a stale task record alone proves nothing.
export function detachedMacExtensionHost(pid: number, label: string, createdAt: number): string | null {
  if (process.platform !== "darwin" || !process.getuid || !Number.isSafeInteger(pid) || pid <= 1 || pid > 0x7fffffff || pid === process.pid
    || !process.execPath.endsWith(" Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)")) return null;
  const options = { encoding: "utf8" as const, timeout: 1000, maxBuffer: 512 * 1024,
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" } };
  try {
    // macOS truncates comm. Node sets the full process.title in argv.
    const row = execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "uid=,ppid=,lstart=,args="], options).trim();
    const match = /^(\d+)\s+1\s+(\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4})\s+(.+)$/u.exec(row);
    if (!match || Number(match[1]) !== process.getuid() || match[3] !== label
      || !(Date.parse(match[2] + " UTC") <= createdAt)) return null;
    const executable = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-d", "txt", "-Fn"], options)
      .split("\n").find(line => line.startsWith("n"));
    return executable === "n" + process.execPath ? row : null;
  } catch { return null; }
}

export async function recoverLoopOwner(
  task: LoopTaskRecord,
  ownership: Ownership,
  isCurrent: () => boolean,
  label: string,
  confirmExit: (message: string) => Promise<boolean>,
): Promise<void> {
  type Owner = NonNullable<ReturnType<Ownership["localClaim"]>>;
  const changed = () => new LoopOwnerRecoveryError("owner_changed", "原宿主或执行权已变化，请刷新群聊后重试。");
  const released = (expected?: Owner) => {
    if (!isCurrent()) throw new LoopOwnerRecoveryError("owner_task_changed", "任务状态或执行权已变化，请刷新群聊后重试。");
    if (!ownership.hasForeignClaim(task.id)) return true;
    if (!expected || expected.isCurrent()) return false;
    // The original markers may have disappeared between reads. A replacement
    // must never inherit a confirmation granted to the previous host.
    if (ownership.hasForeignClaim(task.id)) throw changed();
    return true;
  };
  const probe = (expected?: Owner) => {
    if (released(expected)) return true;
    // Reuse the normal exited-owner checks, including the legacy filename.
    // The actual run takes its own exclusive claim after restoring the session.
    if (!ownership.acquire(task.id)) return false;
    ownership.release(task.id);
    return true;
  };
  if (probe()) return;
  const owner = ownership.localClaim(task.id);
  if (!owner) {
    if (released()) return;
    throw new LoopOwnerRecoveryError("owner_unverified", "无法核实原宿主的执行权。请检查原 VS Code 窗口，确认任务已停止后重试。");
  }
  const waitForRelease = async (timeoutMs: number) => {
    const deadline = performance.now() + timeoutMs;
    let interval = 250;
    do {
      await delay(Math.min(interval, Math.max(0, deadline - performance.now())));
      if (probe(owner)) return true;
      interval = Math.min(interval * 2, 1000);
    } while (performance.now() < deadline);
    return false;
  };
  // Let a closing window finish without asking the user to intervene.
  if (await waitForRelease(1000)) return;
  const identity = task.sessionId && detachedMacExtensionHost(owner.pid, label, task.createdAt);
  if (probe(owner)) return;
  if (!identity) throw new LoopOwnerRecoveryError("owner_active", `原扩展宿主（PID ${owner.pid}）仍占用任务。请在原窗口继续，或退出原宿主后重试。`);
  const confirmed = await confirmExit(`原 VS Code 窗口已退出，残留的扩展宿主（PID ${owner.pid}）仍占用此任务。请求它退出会中断该宿主中的其他任务和扩展。确认没有需要保留的工作后再继续。插件将等待最多 ${EXIT_WAIT_MS / 1000} 秒，取得执行权后自动续跑。`);
  if (!confirmed) throw new LoopOwnerRecoveryError("owner_exit_cancelled", "已取消续跑，任务进度已保留。");
  if (probe(owner)) return;
  if (detachedMacExtensionHost(owner.pid, label, task.createdAt) !== identity) {
    // ps/lsof may have seen the old host disappear since the last probe.
    if (probe(owner)) return;
    throw changed();
  }
  if (released(owner)) return;
  try {
    process.kill(owner.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw new LoopOwnerRecoveryError("owner_exit_failed", "无法请求原宿主退出，请检查进程后重试。");
    }
  }
  if (await waitForRelease(EXIT_WAIT_MS)) return;
  throw new LoopOwnerRecoveryError("owner_exit_timeout", `原扩展宿主（PID ${owner.pid}）尚未释放执行权。为避免重复执行，请确认退出后重试。`);
}
