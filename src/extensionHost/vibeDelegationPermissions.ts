import { isAbsolute, relative, sep } from "node:path";
import type { CliName } from "../cli/types";
import type { VibeGrant } from "../vibeDelegationProtocol";
import type { VibeFailure, VibeRuntimeDeps, VibeTurn } from "../vibeDelegationRuntime";

/** Roots are canonical paths obtained by the host or the native sandbox. */
export type VibeWriteBoundary =
  | { kind: "read-only" }
  | { kind: "workspace-write"; writableRoots: readonly string[] }
  | { kind: "unrestricted" };

export type VibeChildBoundary = Exclude<VibeWriteBoundary, { kind: "unrestricted" }>;

export type VibePermissionTarget = {
  cli: CliName;
  configId: string;
  workspaceKey: string;
  permission: VibeGrant["permission"];
  taskWriteRoots?: readonly string[];
};

export type VibeTargetPermissionContext = VibePermissionTarget & {
  /** Maximum write boundary allowed by the workspace, parent turn and grant. */
  ceiling: VibeWriteBoundary;
};

export type VibeDelegationPermissionDeps = {
  getWorkspaceKey(): string;
  getWorkspaceBoundary(workspaceKey: string): VibeWriteBoundary | undefined;
  getParentBoundary(turn: VibeTurn): VibeWriteBoundary | undefined;
  /** Return the plan this launch route can enforce, using the ceiling if it can restrict writable roots. */
  getTargetBoundary(target: VibeTargetPermissionContext): VibeChildBoundary | undefined;
};

function isWithinRoot(root: string, candidate: string): boolean {
  const suffix = relative(root, candidate);
  return suffix === "" || (suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
}

function hasValidRoots(boundary: VibeChildBoundary): boolean {
  return boundary.kind === "read-only"
    || (boundary.kind === "workspace-write" && boundary.writableRoots.length > 0
      && boundary.writableRoots.every(root => isAbsolute(root)));
}

function validBoundary(boundary: VibeWriteBoundary): boolean {
  return boundary.kind === "unrestricted" || hasValidRoots(boundary);
}

export function intersectVibeWriteBoundaries(first: VibeWriteBoundary, second: VibeWriteBoundary): VibeWriteBoundary | undefined {
  if (!validBoundary(first) || !validBoundary(second)) return undefined;
  if (first.kind === "unrestricted") return second;
  if (second.kind === "unrestricted") return first;
  if (first.kind === "read-only" || second.kind === "read-only") return { kind: "read-only" };

  const roots = new Set<string>();
  for (const root of first.writableRoots) {
    for (const other of second.writableRoots) {
      if (isWithinRoot(root, other)) roots.add(other);
      else if (isWithinRoot(other, root)) roots.add(root);
    }
  }
  return roots.size ? { kind: "workspace-write", writableRoots: [...roots] } : { kind: "read-only" };
}

export function coversVibeChildBoundary(ceiling: VibeWriteBoundary, boundary: VibeChildBoundary): boolean {
  if (!validBoundary(ceiling) || !hasValidRoots(boundary)) return false;
  if (ceiling.kind === "unrestricted" || boundary.kind === "read-only") return true;
  return ceiling.kind === "workspace-write" && hasValidRoots(ceiling)
    && boundary.writableRoots.every(candidate => ceiling.writableRoots.some(root => isWithinRoot(root, candidate)));
}

export function resolveVibeChildBoundary(
  deps: VibeDelegationPermissionDeps,
  target: VibePermissionTarget,
  turn?: VibeTurn,
): { boundary: VibeChildBoundary } | { error: VibeFailure } {
  if (target.workspaceKey !== deps.getWorkspaceKey() || (turn && target.workspaceKey !== turn.workspaceKey)) {
    return { error: { code: "STALE_OPTIONS", message: "委派工作区已变化，请重新发起委派。" } };
  }
  const workspace = deps.getWorkspaceBoundary(target.workspaceKey);
  if (!workspace || !validBoundary(workspace) || (target.permission === "write" && workspace.kind === "unrestricted")) {
    return { error: { code: "PERMISSION_UNAVAILABLE", message: "无法确认当前工作区允许的文件写入范围。" } };
  }
  const parent = turn ? deps.getParentBoundary(turn) : undefined;
  const requiresParent = target.permission === "write" || target.cli === "pi";
  if ((turn && (turn.signal.aborted || !parent || !validBoundary(parent))) || (!turn && requiresParent)) {
    return { error: { code: "NOT_AUTHORIZED", message: "无法确认当前父轮次的实际权限。" } };
  }
  const allowed = parent ? intersectVibeWriteBoundaries(workspace, parent) : workspace;
  if (!allowed || (target.permission === "write" && allowed.kind === "read-only")) {
    return { error: { code: "NOT_AUTHORIZED", message: "父轮次与工作区之间没有共同允许的写入范围。" } };
  }
  if (target.permission === "write" && (!target.taskWriteRoots?.length
    || target.taskWriteRoots.some(root => !isAbsolute(root)))) {
    return { error: { code: "NOT_AUTHORIZED", message: "写入任务没有可核验的本轮授权目录范围。" } };
  }
  const scoped = target.permission === "write"
    ? intersectVibeWriteBoundaries(allowed, { kind: "workspace-write", writableRoots: target.taskWriteRoots! })
    : { kind: "read-only" as const };
  if (!scoped || (target.permission === "write" && scoped.kind === "read-only")) {
    return { error: { code: "NOT_AUTHORIZED", message: "任务目录超出父轮次与工作区共同允许的写入范围。" } };
  }
  const ceiling = scoped;
  const boundary = deps.getTargetBoundary({ ...target, ceiling });
  const required = target.permission === "read" ? "read-only" : "workspace-write";
  if (!boundary || boundary.kind !== required || !coversVibeChildBoundary(workspace, boundary)) {
    return { error: { code: "PERMISSION_UNAVAILABLE", message: "目标 CLI 当前无法强制执行本次委派所需的工作区读写权限。" } };
  }
  if (!coversVibeChildBoundary(ceiling, boundary)) {
    return { error: { code: "NOT_AUTHORIZED", message: "目标 CLI 的写入范围超出父轮次与工作区共同允许的范围。" } };
  }
  if (boundary.kind === "workspace-write") {
    return { boundary: { kind: boundary.kind, writableRoots: [...boundary.writableRoots] } };
  }
  return { boundary };
}

export function createVibeDelegationPermissionCheck(
  deps: VibeDelegationPermissionDeps,
): VibeRuntimeDeps["checkPermission"] {
  return (cli, turn, grant, run) => {
    if (grant.targets !== "auto" && !grant.targets.includes(cli)) {
      return { code: "NOT_AUTHORIZED", message: "本轮授权未包含目标 CLI。" };
    }
    const resolved = resolveVibeChildBoundary(deps, {
      cli, configId: run.configId, workspaceKey: run.workspaceKey, permission: grant.permission,
      taskWriteRoots: grant.taskWriteRoots,
    }, turn);
    return "error" in resolved ? resolved.error : undefined;
  };
}
