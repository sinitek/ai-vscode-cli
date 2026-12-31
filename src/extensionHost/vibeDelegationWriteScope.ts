import * as fs from "node:fs";
import * as path from "node:path";
import type { VibeTurn } from "../vibeDelegationRuntime";
import type { VibeWriteBoundary } from "./vibeDelegationPermissions";

export type VibeWriteScopeDeps = {
  isTrusted(): boolean;
  resolveWorkspaceRoot(workspaceKey: string): string | undefined;
  getParentBoundary(turn: VibeTurn): VibeWriteBoundary | undefined;
};

function isWithinRoot(root: string, candidate: string): boolean {
  const relativePath = path.relative(root, candidate);
  return relativePath === ""
    || (relativePath !== ".." && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
}

function resolveDirectory(candidate: string): string | undefined {
  try {
    const canonical = fs.realpathSync.native(candidate);
    return fs.statSync(canonical).isDirectory() ? canonical : undefined;
  } catch {
    return undefined;
  }
}

/** The host rejects absolute user input, then rechecks its own canonical absolute roots. */
export function resolveVibeDelegationWriteScope(
  deps: VibeWriteScopeDeps,
  turn: VibeTurn,
  roots: readonly string[],
): string[] | undefined {
  if (!deps.isTrusted() || roots.length === 0) return undefined;

  const workspaceRoot = resolveDirectory(deps.resolveWorkspaceRoot(turn.workspaceKey) ?? "");
  const parentBoundary = deps.getParentBoundary(turn);
  if (!workspaceRoot || parentBoundary?.kind !== "workspace-write" || parentBoundary.writableRoots.length === 0) {
    return undefined;
  }

  const parentRoots = parentBoundary.writableRoots.map(resolveDirectory);
  if (parentRoots.some(root => !root || !isWithinRoot(workspaceRoot, root))) return undefined;

  const resolvedRoots: string[] = [];
  for (const requestedRoot of roots) {
    if (!requestedRoot || requestedRoot !== requestedRoot.trim()) return undefined;

    const candidatePath = path.isAbsolute(requestedRoot) || /^[A-Za-z]:[\\/]/u.test(requestedRoot)
      ? requestedRoot
      : path.resolve(workspaceRoot, requestedRoot);
    const candidate = resolveDirectory(candidatePath);
    if (!candidate || candidate === workspaceRoot || !isWithinRoot(workspaceRoot, candidate)
      || !parentRoots.some(parentRoot => parentRoot !== undefined && isWithinRoot(parentRoot, candidate))) return undefined;
    if (!resolvedRoots.some(existing => existing === candidate)) resolvedRoots.push(candidate);
  }

  return resolvedRoots;
}
