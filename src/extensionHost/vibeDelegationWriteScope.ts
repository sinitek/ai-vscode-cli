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

/** Derive an automatic write scope from explicit user intent and the trusted workspace. */
export function resolveAutomaticVibeWriteScope(
  deps: Pick<VibeWriteScopeDeps, "isTrusted" | "resolveWorkspaceRoot">,
  turn: VibeTurn,
  parentBoundary?: VibeWriteBoundary,
): string[] | undefined {
  if (!deps.isTrusted()) return undefined;

  const workspaceRoot = resolveDirectory(deps.resolveWorkspaceRoot(turn.workspaceKey) ?? "");
  if (!workspaceRoot) return undefined;
  if (!parentBoundary) return undefined;
  if (parentBoundary.kind === "unrestricted") return [workspaceRoot];
  if (parentBoundary.kind !== "workspace-write" || parentBoundary.writableRoots.length === 0) return undefined;

  const roots = parentBoundary.writableRoots.map(root => path.isAbsolute(root) ? resolveDirectory(root) : undefined);
  if (roots.some(root => !root)) return undefined;
  const intersectedRoots = (roots as string[]).flatMap(root => {
    if (isWithinRoot(workspaceRoot, root)) return [root];
    if (isWithinRoot(root, workspaceRoot)) return [workspaceRoot];
    return [];
  });
  const uniqueRoots = [...new Set(intersectedRoots)];
  return uniqueRoots.length ? uniqueRoots : undefined;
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
