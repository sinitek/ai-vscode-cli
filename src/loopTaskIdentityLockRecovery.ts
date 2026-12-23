import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "child_process";
import { createHash, randomBytes } from "crypto";
import { currentProcessStartIdentity, isReusedProcessId } from "./shared/fileLock";

let localHostScope: string | undefined;
let linuxScopeForBoot: ((bootId: string) => string) | undefined;

export function configureLoopTaskLockHost(machineId: string | undefined): void {
  localHostScope = undefined;
  linuxScopeForBoot = undefined;
  if (!machineId?.trim()) return;
  try {
    const host = [machineId, os.hostname(), process.platform];
    const scope = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    if (process.platform === "linux") {
      const namespace = fs.readlinkSync("/proc/self/ns/pid");
      linuxScopeForBoot = bootId => scope([...host, namespace, bootId]);
      localHostScope = linuxScopeForBoot(fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim());
    } else localHostScope = scope(host);
  } catch { return; }
}

export function recordLoopTaskLockOwner(fd: number, executionOwner = false): void {
  if (localHostScope) fs.writeFileSync(fd, JSON.stringify({
    version: 1, host: localHostScope, pid: process.pid, token: randomBytes(16).toString("hex"),
    ...(executionOwner ? { processStart: currentProcessStartIdentity() } : {}),
  }));
}

function readLock(lockFile: string) {
  const stat = fs.lstatSync(lockFile);
  if (!stat.isFile() || stat.size === 0 || stat.size > 1024) return null;
  return { stat, bytes: fs.readFileSync(lockFile, "utf8") };
}

function sameEmptyLock(left: fs.Stats, right: fs.Stats): boolean {
  return left.isFile() && right.isFile() && !left.isSymbolicLink() && !right.isSymbolicLink()
    && left.size === 0 && right.size === 0 && left.dev === right.dev && left.ino === right.ino
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function localMacFileSystem(lockFile: string): boolean {
  const df = spawnSync("/bin/df", ["-P", lockFile], { encoding: "utf8", timeout: 1500, maxBuffer: 64 * 1024 });
  if (df.error || df.status !== 0 || df.stderr?.trim()) return false;
  const rows = df.stdout.trim().split("\n");
  const source = rows.at(-1)?.trim().split(/\s+/u)[0];
  if (!source?.startsWith("/dev/")) return false;
  const mounts = spawnSync("/sbin/mount", [], { encoding: "utf8", timeout: 1500, maxBuffer: 256 * 1024 });
  if (mounts.error || mounts.status !== 0 || mounts.stderr?.trim()) return false;
  return mounts.stdout.split("\n").some((line) => {
    if (!line.startsWith(`${source} on `)) return false;
    const optionsStart = line.lastIndexOf(" (");
    if (optionsStart < 0 || !line.endsWith(")")) return false;
    return line.slice(optionsStart + 2, -1).split(", ").includes("local");
  });
}

function decodeMountInfoPath(value: string): string {
  return value.replace(/\\(040|011|012|134)/gu, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

function localLinuxFileSystem(lockFile: string): boolean {
  let target: string;
  let mountInfo: string;
  try {
    target = fs.realpathSync(lockFile);
    mountInfo = fs.readFileSync("/proc/self/mountinfo", "utf8");
  } catch { return false; }
  const localTypes = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "vfat", "msdos", "ntfs3", "tmpfs", "ramfs", "overlay"]);
  let best: { mountPoint: string; fileSystem: string } | undefined;
  for (const line of mountInfo.split("\n")) {
    const separator = line.indexOf(" - ");
    if (separator < 0) continue;
    const before = line.slice(0, separator).split(" ");
    const after = line.slice(separator + 3).split(" ");
    const mountPoint = decodeMountInfoPath(before[4] || "");
    if (!mountPoint || (target !== mountPoint && !target.startsWith(`${mountPoint}${path.sep}`))) continue;
    if (!best || mountPoint.length > best.mountPoint.length) best = { mountPoint, fileSystem: after[0] || "" };
  }
  return Boolean(best && localTypes.has(best.fileSystem));
}

function windowsPowerShell(command: string, timeoutMs = 5000) {
  const encoded = Buffer.from(command, "utf16le").toString("base64");
  return spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024,
  });
}

function localWindowsFileSystem(lockFile: string): boolean {
  const encodedPath = Buffer.from(lockFile, "utf16le").toString("base64");
  const command = `$ErrorActionPreference='Stop'; $p=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedPath}')); `
    + "$root=[IO.Path]::GetPathRoot($p); $drive=New-Object IO.DriveInfo($root); "
    + "if ($drive.DriveType -eq [IO.DriveType]::Fixed -and @('NTFS','ReFS') -contains $drive.DriveFormat) { exit 0 } else { exit 1 }";
  const result = windowsPowerShell(command);
  return !result.error && result.status === 0 && !result.stderr?.trim() && !result.stdout?.trim();
}

function localFileSystem(lockFile: string): boolean {
  if (process.platform === "darwin") return localMacFileSystem(lockFile);
  if (process.platform === "linux") return localLinuxFileSystem(lockFile);
  if (process.platform === "win32") return localWindowsFileSystem(lockFile);
  return false;
}

function windowsOpenFileProcessIds(file: string): number[] | null {
  const encodedPath = Buffer.from(file, "utf16le").toString("base64");
  const source = String.raw`using System;
using System.Linq;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
[StructLayout(LayoutKind.Sequential)] public struct RM_UNIQUE_PROCESS { public int dwProcessId; public FILETIME ProcessStartTime; }
public enum RM_APP_TYPE { Unknown=0, MainWindow=1, OtherWindow=2, Service=3, Explorer=4, Console=5, Critical=1000 }
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct RM_PROCESS_INFO { public RM_UNIQUE_PROCESS Process; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string strAppName; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string strServiceShortName; public RM_APP_TYPE ApplicationType; public uint AppStatus; public uint TSSessionId; [MarshalAs(UnmanagedType.Bool)] public bool bRestartable; }
public static class SinitekRestartManager {
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint handle, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint handle, uint fileCount, string[] files, uint appCount, RM_UNIQUE_PROCESS[] apps, uint serviceCount, string[] services);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmGetList(uint handle, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] apps, out uint rebootReasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint handle);
  public static uint[] Users(string path) {
    uint handle;
    int result = RmStartSession(out handle, 0, new StringBuilder(Guid.NewGuid().ToString("N")));
    if (result != 0) throw new Exception("RmStartSession");
    try {
      result = RmRegisterResources(handle, 1, new[] { path }, 0, null, 0, null);
      if (result != 0) throw new Exception("RmRegisterResources");
      uint needed, count = 0, rebootReasons;
      result = RmGetList(handle, out needed, ref count, null, out rebootReasons);
      if (result == 0 && needed == 0) return Array.Empty<uint>();
      if (result != 234) throw new Exception("RmGetList");
      var processes = new RM_PROCESS_INFO[needed];
      count = needed;
      result = RmGetList(handle, out needed, ref count, processes, out rebootReasons);
      if (result != 0) throw new Exception("RmGetList");
      return processes.Take((int)count).Select(process => (uint)process.Process.dwProcessId).Distinct().ToArray();
    } finally { RmEndSession(handle); }
  }
}`;
  const command = `$ErrorActionPreference='Stop'; $p=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedPath}')); `
    + `$source=@'\n${source}\n'@; Add-Type -TypeDefinition $source -ErrorAction Stop | Out-Null; `
    + "$pids=[SinitekRestartManager]::Users($p); @{pids=@($pids)} | ConvertTo-Json -Compress -Depth 2";
  const result = windowsPowerShell(command);
  if (result.error || result.status !== 0 || result.stderr?.trim()) return null;
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { pids?: unknown };
    const values = Array.isArray(parsed.pids) ? parsed.pids : typeof parsed.pids === "number" ? [parsed.pids] : [];
    if (values.some((pid) => !Number.isSafeInteger(pid) || (pid as number) <= 0)) return null;
    return [...new Set(values as number[])];
  } catch { return null; }
}

function openFileProcessIds(file: string): number[] | null {
  if (process.platform === "win32") return windowsOpenFileProcessIds(file);
  const command = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
  const result = spawnSync(command, ["-nP", "-t", "--", file], {
    encoding: "utf8", timeout: 1500, maxBuffer: 64 * 1024,
  });
  if (result.error || result.signal || result.stderr?.trim()) return null;
  const lines = result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  if (result.status === 1 && lines.length === 0) return [];
  if (result.status !== 0 || lines.some((line) => !/^\d+$/u.test(line))) return null;
  return [...new Set(lines.map(Number))];
}

function lockStat(lockFile: string): fs.Stats | null {
  try {
    const stat = fs.lstatSync(lockFile);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size === 0 ? stat : null;
  } catch { return null; }
}

function emptyLockRecoveryClaimFile(lockFile: string, stat: fs.Stats): string {
  const identity = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
  const suffix = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  return `${lockFile}.${suffix}.empty-recovery`;
}

function releaseRecoveryClaim(file: string, descriptor: number, identity: fs.Stats): void {
  try {
    const current = fs.lstatSync(file);
    if (current.isFile() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino) {
      fs.unlinkSync(file);
    }
  } catch { /* Preserve an unknown replacement. */ }
  try { fs.closeSync(descriptor); } catch { /* Already closed. */ }
}

function recoverUnownedEmptyLoopTaskLock(lockFile: string, original: fs.Stats): boolean {
  if (!localFileSystem(lockFile)) return false;
  const claimFile = emptyLockRecoveryClaimFile(lockFile, original);
  let claimDescriptor: number;
  try {
    claimDescriptor = fs.openSync(claimFile, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
    // Recover only a prior recovery claimant whose descriptor is no longer open.
    let previousDescriptor: number;
    let previousIdentity: fs.Stats;
    try {
      previousIdentity = fs.lstatSync(claimFile);
      if (!previousIdentity.isFile() || previousIdentity.isSymbolicLink()) return false;
      previousDescriptor = fs.openSync(claimFile, "r");
    } catch { return false; }
    try {
      const claimHolders = openFileProcessIds(claimFile);
      const currentLock = lockStat(lockFile);
      if (!claimHolders || claimHolders.some((pid) => pid !== process.pid)
        || !currentLock || !sameEmptyLock(original, currentLock)) return false;
      const claimNow = fs.lstatSync(claimFile);
      if (!claimNow.isFile() || claimNow.isSymbolicLink() || claimNow.dev !== previousIdentity.dev || claimNow.ino !== previousIdentity.ino) return false;
      fs.unlinkSync(claimFile);
    } catch { return false; }
    finally { try { fs.closeSync(previousDescriptor); } catch { /* Closed by the OS. */ } }
    try { claimDescriptor = fs.openSync(claimFile, "wx", 0o600); }
    catch { return false; }
  }

  const claimIdentity = fs.fstatSync(claimDescriptor);
  try {
    recordLoopTaskLockOwner(claimDescriptor);
    // Exclusive creation already establishes the claimant. Probing this file's open handles here
    // would make simultaneous recovery callers see each other and all refuse the original lock.
    const currentClaim = fs.lstatSync(claimFile);
    if (!currentClaim.isFile() || currentClaim.isSymbolicLink()
      || currentClaim.dev !== claimIdentity.dev || currentClaim.ino !== claimIdentity.ino) return false;
    const lockHolders = openFileProcessIds(lockFile);
    if (!lockHolders || lockHolders.length > 0) return false;
    const current = lockStat(lockFile);
    if (!current || !sameEmptyLock(original, current)) return false;
    // A second sample closes the race with a legacy writer opening the file while
    // the first process scan was running. Supported writers use exclusive creation.
    const finalHolders = openFileProcessIds(lockFile);
    if (!finalHolders || finalHolders.length > 0) return false;
    const final = lockStat(lockFile);
    if (!final || !sameEmptyLock(original, final)) return false;
    fs.unlinkSync(lockFile);
    return true;
  } catch { return false; }
  finally { releaseRecoveryClaim(claimFile, claimDescriptor, claimIdentity); }
}

export function recoverExitedLoopTaskLock(lockFile: string): boolean {
  if (!localHostScope) return false;
  try {
    let original = readLock(lockFile);
    if (!original) {
      const empty = lockStat(lockFile);
      return empty ? recoverUnownedEmptyLoopTaskLock(lockFile, empty) : false;
    }
    const marker = JSON.parse(original.bytes);
    if (marker?.version !== 1 || typeof marker.token !== "string" || !/^[a-f0-9]{32}$/u.test(marker.token)
      || !Number.isSafeInteger(marker.pid) || marker.pid <= 0 || marker.pid > 0x7fffffff) return false;
    const executionOwner = lockFile.endsWith(".owner");
    const processStart = typeof marker.processStart === "string" ? marker.processStart : undefined;
    if (marker.host !== localHostScope) {
      // Reconstruct the prior Linux scope using this machine and namespace.
      // A boot change retires every process, even if its number is in use again.
      const bootId = typeof marker.processStart === "string"
        && /^linux:([a-f0-9-]{36}):pid:\[\d+\]:\d+$/u.exec(marker.processStart)?.[1];
      if (!executionOwner || !processStart || !linuxScopeForBoot || !bootId || linuxScopeForBoot(bootId) !== marker.host) return false;
    } else {
      try {
        process.kill(marker.pid, 0);
        if (!executionOwner || !processStart || !isReusedProcessId(marker.pid, processStart)) return false;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false; }
    }

    const claim = `${lockFile}.${marker.token}.recover`;
    fs.mkdirSync(claim, { mode: 0o700 });
    try {
      const current = readLock(lockFile);
      if (!current || current.bytes !== original.bytes || current.stat.dev !== original.stat.dev || current.stat.ino !== original.stat.ino) return false;
      fs.unlinkSync(lockFile);
      return true;
    } finally { fs.rmdirSync(claim); }
  } catch { return false; }
}

export function describeLoopTaskLock(lockFile: string): { lockAgeMs?: number; holderPid?: number } {
  try {
    const lock = readLock(lockFile);
    if (!lock) return {};
    const age = { lockAgeMs: Math.max(0, Date.now() - Math.trunc(lock.stat.mtimeMs)) };
    try {
      const marker = JSON.parse(lock.bytes);
      if (localHostScope && marker?.version === 1 && marker.host === localHostScope && Number.isSafeInteger(marker.pid) && marker.pid > 0) {
        return { ...age, holderPid: marker.pid };
      }
    } catch {}
    return age;
  } catch { return {}; }
}
