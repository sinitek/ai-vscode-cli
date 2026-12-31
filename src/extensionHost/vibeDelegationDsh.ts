import * as fs from "fs";
import * as path from "path";
import type { PromptRunInput } from "../promptRunTypes";
import type { VibePermissionTarget } from "./vibeDelegationPermissions";

export type DshVibeChildAttempt = {
  binding: NonNullable<PromptRunInput["vibeChild"]>;
  workspaceKey: string | undefined;
  workspaceCwd: string | undefined;
  profileRevision: string;
  readSelection(): Promise<{ ready: boolean; configId: string | null; revision: string } | null | undefined>;
  isCurrent(): boolean;
  signal?: AbortSignal;
};

export const DSH_VIBE_DELEGATION_PERMISSION_REASON =
  "DSH 当前版本只读委派仅支持通过受控 MCP 工具访问授权工作区，且不支持写入。";

const SUPPORTED_DSH_DELEGATION_VERSION = "0.2.2-rc.5";

function resolveDshCommandPath(command: string): string | null {
  const candidates = path.isAbsolute(command) || command.includes(path.sep)
    ? [command]
    : String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map(directory => path.join(directory, command));
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return fs.realpathSync(candidate);
      }
    } catch {
      // Continue through PATH candidates.
    }
  }
  return null;
}

function readDshPackageVersion(commandPath: string): string | null {
  let directory = path.dirname(commandPath);
  for (let depth = 0; depth < 6; depth += 1) {
    try {
      const packageJson = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8")) as {
        name?: unknown;
        version?: unknown;
      };
      if (packageJson.name === "@deepseek-ai/dsh" && typeof packageJson.version === "string") {
        return packageJson.version;
      }
    } catch {
      // The executable may be inside a nested package directory.
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  return null;
}

export function resolveDshVibeDelegationBoundary(
  target: VibePermissionTarget,
  command: string,
): { kind: "read-only" } | undefined {
  if (target.cli !== "dsh" || target.permission !== "read") {
    return undefined;
  }
  const commandPath = resolveDshCommandPath(command);
  if (!commandPath || readDshPackageVersion(commandPath) !== SUPPORTED_DSH_DELEGATION_VERSION) {
    return undefined;
  }
  return { kind: "read-only" };
}
