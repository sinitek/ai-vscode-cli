import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { describeLoopTaskLock, recordLoopTaskLockOwner, recoverExitedLoopTaskLock } from "./loopTaskIdentityLockRecovery";

export function createLoopPlusHostOwnership(directory: string, onChange?: (taskId: string, change:
  "acquired" | "recovered-exited-owner" | "released" | "marker-missing" | "marker-replaced") => void) {
  const owned = new Map<string, string>();
  const fileFor = (id: string) => path.join(directory, createHash("sha256").update(id).digest("hex") + ".owner");

  function hasForeignClaim(id: string): boolean {
    if (owned.has(id)) return false;
    try {
      fs.lstatSync(fileFor(id));
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  function acquire(id: string): boolean {
    if (owned.has(id)) return true;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = fileFor(id);
    if (fs.existsSync(file)) {
      if (!recoverExitedLoopTaskLock(file)) return false;
      onChange?.(id, "recovered-exited-owner");
    }
    const temporary = `${file}.${randomUUID()}.tmp`;
    const descriptor = fs.openSync(temporary, "wx", 0o600);
    try {
      recordLoopTaskLockOwner(descriptor);
      const marker = fs.readFileSync(temporary, "utf8");
      if (!marker) throw new Error("无法确认 Loop+ 宿主身份。");
      fs.linkSync(temporary, file);
      owned.set(id, marker);
      onChange?.(id, "acquired");
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      fs.closeSync(descriptor);
      fs.unlinkSync(temporary);
    }
  }

  function release(id: string): void {
    const marker = owned.get(id);
    if (!marker) return;
    const file = fileFor(id);
    const change = !fs.existsSync(file) ? "marker-missing" : fs.readFileSync(file, "utf8") === marker ? "released" : "marker-replaced";
    if (change === "released") fs.unlinkSync(file);
    owned.delete(id);
    onChange?.(id, change);
  }

  return { acquire, release, hasForeignClaim, owns: (id: string) => owned.has(id),
    describe: (id: string) => describeLoopTaskLock(fileFor(id)),
    dispose: () => { for (const id of owned.keys()) release(id); } };
}
