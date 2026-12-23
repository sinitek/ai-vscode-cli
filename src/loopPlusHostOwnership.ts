import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { describeLoopTaskLock, recordLoopTaskLockOwner, recoverExitedLoopTaskLock } from "./loopTaskIdentityLockRecovery";

export function createLoopPlusHostOwnership(directory: string, onChange?: (taskId: string, change:
  "acquired" | "recovered-exited-owner" | "released" | "marker-missing" | "marker-replaced") => void) {
  const owned = new Map<string, string>();
  const fileFor = (id: string) => {
    const encoded = Buffer.from(id, "utf8").toString("base64url") || "empty";
    const segments = encoded.match(/.{1,180}/gu) ?? ["empty"];
    const fileName = `v2-${segments.pop()}.owner`;
    return path.join(directory, ...segments, fileName);
  };

  // Older hosts can only see this filename. Both names must be claimed before executing.
  const legacyFileFor = (id: string) => path.join(directory, createHash("sha256").update(id).digest("hex") + ".owner");

  function claimPresent(file: string): boolean {
    try {
      fs.lstatSync(file);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  function hasForeignClaim(id: string): boolean {
    return !owned.has(id) && (claimPresent(fileFor(id)) || claimPresent(legacyFileFor(id)));
  }

  /** A process action needs both original local claims, not just a PID from one filename. */
  function localClaim(id: string) {
    if (owned.has(id)) return null;
    const file = fileFor(id);
    const legacy = legacyFileFor(id);
    try {
      const pid = describeLoopTaskLock(file).holderPid;
      if (!pid || pid <= 1 || pid > 0x7fffffff || pid === process.pid || describeLoopTaskLock(legacy).holderPid !== pid) return null;
      const marker = fs.readFileSync(file, "utf8");
      const owner = JSON.parse(marker);
      if (owner.pid !== pid || typeof owner.token !== "string" || !/^[a-f0-9]{32}$/u.test(owner.token)) return null;
      const isCurrent = () => {
        try {
          return !owned.has(id) && [file, legacy].every(name => fs.lstatSync(name).isFile()
            && fs.readFileSync(name, "utf8") === marker);
        } catch { return false; }
      };
      return isCurrent() ? { pid, isCurrent } : null;
    } catch { return null; }
  }

  function acquire(id: string): boolean {
    if (owned.has(id)) return true;
    const file = fileFor(id);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    const descriptor = fs.openSync(temporary, "wx", 0o600);
    const linked: string[] = [];
    let recovered = false;
    try {
      recordLoopTaskLockOwner(descriptor, true);
      const marker = fs.readFileSync(temporary, "utf8");
      if (!marker) throw new Error("无法确认 Loop+ 宿主身份。");
      for (const name of [file, legacyFileFor(id)]) {
        if (claimPresent(name)) {
          if (!recoverExitedLoopTaskLock(name)) return false;
          recovered = true;
        }
        // Exclusive creation works on Windows volumes that reject hard links. The
        // complete marker remains private until both compatibility names are held.
        const claim = fs.openSync(name, "wx", 0o600);
        linked.push(name);
        try { fs.writeFileSync(claim, marker); } finally { fs.closeSync(claim); }
      }
      owned.set(id, marker);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      try {
        // A partial acquisition is still private to this live process.
        if (!owned.has(id)) for (const name of linked) fs.unlinkSync(name);
      } finally {
        fs.closeSync(descriptor);
        fs.unlinkSync(temporary);
      }
    }
    if (recovered) onChange?.(id, "recovered-exited-owner");
    onChange?.(id, "acquired");
    return true;
  }

  function release(id: string): void {
    const marker = owned.get(id);
    if (!marker) return;
    let change: "released" | "marker-missing" | "marker-replaced" = "released";
    for (const file of [legacyFileFor(id), fileFor(id)]) {
      if (!claimPresent(file)) change = "marker-missing";
      else if (fs.readFileSync(file, "utf8") !== marker) change = "marker-replaced";
      else fs.unlinkSync(file);
    }
    owned.delete(id);
    onChange?.(id, change);
  }

  return { acquire, release, hasForeignClaim, localClaim, owns: (id: string) => owned.has(id),
    describe: (id: string) => describeLoopTaskLock(claimPresent(fileFor(id)) ? fileFor(id) : legacyFileFor(id)),
    dispose: () => { for (const id of owned.keys()) release(id); } };
}
