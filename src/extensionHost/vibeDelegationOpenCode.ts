import * as path from "node:path";
import type { VibeChildSendBinding } from "./vibeDelegationChild";
import type { VibeChildBoundary } from "./vibeDelegationPermissions";

/**
 * OpenCode session rules cover native permission checks but resolve paths
 * lexically. A workspace symlink can therefore expose a path outside the
 * delegated boundary without emitting `permission.asked`.
 */
export type OpenCodeVibeEndpoint = "managed-server" | "configured-attach" | "unavailable";

export type OpenCodeVibeSendExpectation = {
  workspaceKey: string;
  configId: string;
  model: string | null;
  thinkingMode: string | null;
  boundary: VibeChildBoundary;
};

export type OpenCodePermissionDecision =
  | { ok: true }
  | { ok: false; reason: string };

function fail(message: string): Error {
  return Object.assign(new Error(message), { code: "PERMISSION_UNAVAILABLE" });
}

function normalizePath(value: string): string {
  return path.resolve(value);
}

function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function normalizePattern(pattern: string): string | null {
  const value = pattern.trim();
  if (!value || value === "*") return null;
  // OpenCode may report a recursive suffix for a directory permission. Keep
  // the check conservative and remove only that suffix before realpath check.
  const withoutRecursiveSuffix = value.replace(/[\\/]\*\*\/?$/u, "");
  if (/[?\[\]]/u.test(withoutRecursiveSuffix)) return null;
  const firstGlob = withoutRecursiveSuffix.search(/[*!]/u);
  return firstGlob >= 0 ? withoutRecursiveSuffix.slice(0, firstGlob).replace(/[\\/]$/u, "") : withoutRecursiveSuffix;
}

function normalizedPatternsWithin(root: string, patterns: readonly string[]): string[] | null {
  if (patterns.length === 0) return null;
  const normalized = patterns.map(pattern => {
    const value = normalizePattern(pattern);
    return value === null ? null : normalizePath(value);
  });
  if (normalized.some(value => value === null)) return null;
  const candidates = normalized as string[];
  return candidates.every(candidate => isPathWithin(root, candidate)) ? candidates : null;
}

function patternsWithin(root: string, patterns: readonly string[]): boolean {
  return normalizedPatternsWithin(root, patterns) !== null;
}

function patternsWithinRoots(roots: readonly string[], patterns: readonly string[]): boolean {
  const normalizedPatterns = patterns.map(normalizePattern);
  if (normalizedPatterns.length === 0 || normalizedPatterns.some(value => value === null)) return false;
  const candidates = normalizedPatterns as string[];
  return candidates.every(candidate => roots.some(root => isPathWithin(normalizePath(root), normalizePath(candidate))));
}

/**
 * Evaluate one native OpenCode permission request. Returning `ok: false`
 * causes the managed adapter to reject the request instead of approving a
 * broader operation. Unknown permission names are rejected conservatively.
 */
export function evaluateOpenCodePermission(input: {
  cwd: string;
  permission: string;
  patterns: readonly string[];
  boundary: VibeChildBoundary;
}): OpenCodePermissionDecision {
  const root = normalizePath(input.cwd);
  if (!patternsWithin(root, input.patterns)) {
    return { ok: false, reason: "OpenCode 权限请求超出本次委派工作区范围。" };
  }
  if (input.permission === "read") return { ok: true };
  if (input.boundary.kind !== "workspace-write") {
    return { ok: false, reason: "只读委派拒绝 OpenCode 的写入权限请求。" };
  }
  if (input.permission !== "edit" && input.permission !== "write") {
    return { ok: false, reason: `OpenCode 委派不支持原生权限 ${input.permission}。` };
  }
  if (!patternsWithinRoots(input.boundary.writableRoots, input.patterns)) {
    return { ok: false, reason: "OpenCode 写入请求没有落在已授权的 writableRoots 中。" };
  }
  return { ok: true };
}

export function assertOpenCodeVibeEndpoint(endpoint: OpenCodeVibeEndpoint): void {
  if (endpoint !== "managed-server") {
    throw fail("OpenCode 委派需要 managed server 权限通道，当前运行端点无法证明读写边界。");
  }
  throw fail("OpenCode session 路径规则不解析工作区内符号链接，无法排除区外文件被读取。");
}

/**
 * Verify the native values immediately before the managed message POST. The
 * caller must supply values read from the prepared runtime and newly-created
 * OpenCode session, never values echoed from the delegation form.
 */
export function verifyOpenCodeVibeSend(
  expected: OpenCodeVibeSendExpectation,
  actual: VibeChildSendBinding,
): void {
  if (actual.cli !== "opencode") throw fail("委派目标 CLI 不是 OpenCode。");
  if (actual.workspaceKey !== expected.workspaceKey || actual.configId !== expected.configId) {
    throw Object.assign(new Error("OpenCode 委派目标激活档案或工作区已变化。"), { code: "STALE_OPTIONS" });
  }
  if (!actual.freshSession || !actual.sessionVerified) {
    throw Object.assign(new Error("OpenCode 委派尚未确认独立原生会话。"), { code: "STALE_OPTIONS" });
  }
  if (actual.model !== expected.model || actual.thinkingMode !== expected.thinkingMode) {
    throw Object.assign(new Error("OpenCode 委派目标的有效模型或 variant 已变化。"), { code: "INVALID_OPTION" });
  }
  if (JSON.stringify(actual.boundary) !== JSON.stringify(expected.boundary)) {
    throw fail("OpenCode 委派的原生权限边界与已授权范围不一致。");
  }
}

