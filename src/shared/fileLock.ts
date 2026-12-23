import * as childProcess from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { randomBytes } from "crypto";
import { performance } from "perf_hooks";

const LOCK_TIMEOUT_MS = 1500;
const LOCK_POLL_INTERVAL_MS = 25;
const LOCK_RECOVERY_CHECK_INTERVAL_MS = 250;
const PROCESS_QUERY_TIMEOUT_MS = 500;
const PROCESS_QUERY_RETRY_MS = 5000;
const MAX_LOCK_BYTES = 1024;
const MAX_RECOVERY_CLAIMS = 32;
const LOCK_VERSION = 1;

type LockOwner = {
  version: 1;
  host: string;
  pid: number;
  processStart: string | null;
  token: string;
};

let cachedCurrentProcessStart: { platform: NodeJS.Platform; identity: string | null; retryAt: number } | undefined;

function queryTimeout(deadline: number): number {
  return Math.floor(Math.min(PROCESS_QUERY_TIMEOUT_MS, deadline - performance.now()));
}

function processStartIdentity(pid: number, timeoutMs: number): string | null {
  if (timeoutMs <= 0) return null;
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/u);
      const bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      const namespace = fs.readlinkSync(`/proc/${pid}/ns/pid`);
      const startTicks = fields[19];
      return startTicks && bootId ? `linux:${bootId}:${namespace}:${startTicks}` : null;
    }
    if (process.platform === "darwin") {
      const started = childProcess.execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
        timeout: timeoutMs, killSignal: "SIGKILL",
      }).trim();
      return started ? `darwin:${started}` : null;
    }
    if (process.platform === "win32") {
      const script = `$ErrorActionPreference = 'Stop'; [Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks`;
      const powershell = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const started = childProcess.execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: timeoutMs, killSignal: "SIGKILL",
      }).trim();
      return /^\d+$/u.test(started) ? `win32:${started}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function currentProcessStartIdentity(timeoutMs = PROCESS_QUERY_TIMEOUT_MS): string | null {
  if (cachedCurrentProcessStart?.platform !== process.platform || performance.now() >= cachedCurrentProcessStart.retryAt) {
    const identity = processStartIdentity(process.pid, timeoutMs);
    const validIdentity = identity && isValidProcessStartIdentity(identity) ? identity : null;
    cachedCurrentProcessStart = {
      platform: process.platform,
      identity: validIdentity,
      retryAt: validIdentity ? Infinity : performance.now() + PROCESS_QUERY_RETRY_MS,
    };
  }
  return cachedCurrentProcessStart.identity;
}

function currentOwner(timeoutMs: number): LockOwner {
  return {
    version: LOCK_VERSION,
    host: `${process.platform}:${os.hostname()}`,
    pid: process.pid,
    processStart: currentProcessStartIdentity(timeoutMs),
    token: randomBytes(16).toString("hex"),
  };
}

function isValidProcessStartIdentity(value: string): boolean {
  if (process.platform === "linux") return /^linux:[^:]+:pid:\[\d+\]:\d+$/u.test(value);
  if (process.platform === "darwin") return /^darwin:\w{3} \w{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/u.test(value);
  if (process.platform === "win32") return /^win32:\d+$/u.test(value);
  return false;
}

type RecoverableLockOwner = LockOwner & { processStart: string };

/** Call only after verifying the marker belongs to this machine and PID namespace. */
export function isReusedProcessId(pid: number, recorded: unknown): boolean {
  if (typeof recorded !== "string" || !isValidProcessStartIdentity(recorded)) return false;
  const actual = pid === process.pid ? currentProcessStartIdentity() : processStartIdentity(pid, PROCESS_QUERY_TIMEOUT_MS);
  if (!actual || !isValidProcessStartIdentity(actual)) return false;
  if (process.platform === "linux" && actual.slice(0, actual.lastIndexOf(":")) !== recorded.slice(0, recorded.lastIndexOf(":"))) return false;
  return actual !== recorded;
}

function parseOwner(bytes: string): RecoverableLockOwner | null {
  try {
    const value = JSON.parse(bytes) as Partial<LockOwner>;
    if (value.version !== LOCK_VERSION || typeof value.host !== "string" || !value.host
      || !Number.isSafeInteger(value.pid) || (value.pid ?? 0) <= 0 || (value.pid ?? 0) > 0x7fffffff
      || typeof value.processStart !== "string" || !isValidProcessStartIdentity(value.processStart)
      || typeof value.token !== "string" || !/^[a-f0-9]{32}$/u.test(value.token)) return null;
    return value as RecoverableLockOwner;
  } catch {
    return null;
  }
}

function readLock(lockPath: string): { stat: fs.BigIntStats; bytes: string } | null {
  try {
    const stat = fs.lstatSync(lockPath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0n || stat.size > BigInt(MAX_LOCK_BYTES)) return null;
    return { stat, bytes: fs.readFileSync(lockPath, "utf8") };
  } catch {
    return null;
  }
}

function processHasOwnerIdentity(owner: RecoverableLockOwner, local: RecoverableLockOwner, deadline: number): boolean | null {
  if (owner.host !== local.host || performance.now() >= deadline) return null;
  if (process.platform === "linux"
    && owner.processStart.slice(0, owner.processStart.lastIndexOf(":")) !== local.processStart.slice(0, local.processStart.lastIndexOf(":"))) return null;
  if (owner.pid === local.pid) return owner.processStart === local.processStart;
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    return null;
  }
  const start = processStartIdentity(owner.pid, queryTimeout(deadline));
  return start && isValidProcessStartIdentity(start) ? start === owner.processStart : null;
}

function discardOwnerFile(lockPath: string, expected: { stat: fs.BigIntStats; bytes: string }): boolean {
  const current = readLock(lockPath);
  if (!current || current.bytes !== expected.bytes || current.stat.dev !== expected.stat.dev || current.stat.ino !== expected.stat.ino) return false;
  try {
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  }
}

function writeOwnerFile(file: string, descriptor: number, bytes: string): fs.BigIntStats {
  let identity: fs.BigIntStats | undefined;
  try {
    identity = fs.fstatSync(descriptor, { bigint: true });
    fs.writeFileSync(descriptor, bytes);
    return identity;
  } catch (error) {
    try {
      fs.closeSync(descriptor);
      const current = fs.lstatSync(file, { bigint: true });
      if (identity && current.isFile() && current.dev === identity.dev && current.ino === identity.ino) fs.unlinkSync(file);
    } catch { /* Preserve the original failure and any unverified path. */ }
    throw error;
  }
}

function acquireRecoveryClaim(lockPath: string, lockOwner: RecoverableLockOwner, claimant: RecoverableLockOwner, deadline: number):
  { paths: Set<string>; ownedPath: string; stat: fs.BigIntStats; bytes: string } | null {
  const rootPath = `${lockPath}.${lockOwner.token}.recover`;
  let claimPath = rootPath;
  const visited = new Set<string>();

  for (let attempt = 0; attempt < MAX_RECOVERY_CLAIMS; attempt += 1) {
    if (visited.has(claimPath) || performance.now() >= deadline) return null;
    visited.add(claimPath);
    let descriptor: number;
    try {
      descriptor = fs.openSync(claimPath, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
      const previous = readLock(claimPath);
      const previousOwner = previous ? parseOwner(previous.bytes) : null;
      if (!previousOwner || processHasOwnerIdentity(previousOwner, claimant, deadline) !== false) return null;
      // Stale claims are immutable. Contenders for a generation race on the
      // same child path, whose exclusive create selects only one next owner.
      claimPath = `${rootPath}.${previousOwner.token}`;
      continue;
    }

    const bytes = JSON.stringify(claimant);
    const stat = writeOwnerFile(claimPath, descriptor, bytes);
    fs.closeSync(descriptor);
    return { paths: visited, ownedPath: claimPath, stat, bytes };
  }
  return null;
}

function reclaimExitedLock(lockPath: string, claimant: RecoverableLockOwner, deadline: number): boolean {
  const original = readLock(lockPath);
  if (!original) return false;
  const owner = parseOwner(original.bytes);
  if (!owner || processHasOwnerIdentity(owner, claimant, deadline) !== false) return false;
  const claim = acquireRecoveryClaim(lockPath, owner, claimant, deadline);
  if (!claim) return false;
  if (!discardOwnerFile(lockPath, original)) {
    // Only the live claimant may release its own generation after it stops
    // trying to delete the original. Exited generations are never replaced.
    discardOwnerFile(claim.ownedPath, claim);
    return false;
  }

  // Once the original token is retired, delayed contenders can only operate
  // on that retired generation. Its claim chain is no longer a writer gate.
  for (const file of claim.paths) {
    try { fs.unlinkSync(file); } catch { /* The original lock is already gone. */ }
  }
  return true;
}

function acquireFileLockSync(lockPath: string): { descriptor: number; identity: fs.BigIntStats; bytes: string } {
  const deadline = performance.now() + LOCK_TIMEOUT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const owner = currentOwner(queryTimeout(deadline));
  const claimant = owner.processStart ? { ...owner, processStart: owner.processStart } : null;
  let nextRecoveryCheckAt = 0;
  let descriptor: number;
  while (true) {
    try {
      descriptor = fs.openSync(lockPath, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (claimant && performance.now() >= nextRecoveryCheckAt) {
        if (reclaimExitedLock(lockPath, claimant, deadline)) continue;
        nextRecoveryCheckAt = performance.now() + LOCK_RECOVERY_CHECK_INTERVAL_MS;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw error;
      Atomics.wait(pause, 0, 0, Math.min(LOCK_POLL_INTERVAL_MS, remaining));
      if (performance.now() >= deadline) throw error;
    }
  }
  const bytes = JSON.stringify(owner);
  const identity = writeOwnerFile(lockPath, descriptor, bytes);
  return { descriptor, identity, bytes };
}

export function withFileLockSync<T>(lockPath: string, replacementMessage: string, action: () => T): T {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const { descriptor, identity, bytes } = acquireFileLockSync(lockPath);
  try {
    return action();
  } finally {
    fs.closeSync(descriptor);
    const current = fs.lstatSync(lockPath, { bigint: true });
    if (!current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino
      || fs.readFileSync(lockPath, "utf8") !== bytes) {
      throw new Error(replacementMessage);
    }
    fs.unlinkSync(lockPath);
  }
}
