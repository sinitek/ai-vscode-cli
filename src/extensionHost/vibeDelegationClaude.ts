import type { VibeChildSendBinding } from "./vibeDelegationChild";
import type { VibeChildBoundary } from "./vibeDelegationPermissions";
import type { ClaudeInteractiveRunner, ClaudeVibePermissionPolicy } from "../interactive/claudeRunner";

type ClaudeConfigSelection = { ready: boolean; configId: string | null; revision: string };

export type ClaudeVibeDelegationTurn = {
  profile: {
    cli: "claude";
    workspaceKey: string;
    configId: string;
    profileRevision: string;
  };
  isCurrent(): boolean;
  readSelection(): Promise<ClaudeConfigSelection | null | undefined>;
  getBoundary(): VibeChildBoundary | undefined;
  child?: {
    model: string | null;
    thinkingMode: string | null;
    verifyBeforeSend(actual: VibeChildSendBinding): Promise<void>;
    onStarted?(): void;
  };
};

export function createClaudeVibePermissionPolicy(boundary: VibeChildBoundary, workspaceRoot?: string): ClaudeVibePermissionPolicy {
  if (boundary.kind === "workspace-write") {
    return { kind: boundary.kind, writableRoots: [...boundary.writableRoots], ...(workspaceRoot ? { workspaceRoot } : {}) };
  }
  return { kind: "read-only", ...(workspaceRoot ? { workspaceRoot } : {}) };
}

function isCurrentProfile(turn: ClaudeVibeDelegationTurn, selection: ClaudeConfigSelection | null | undefined): boolean {
  return selection?.ready === true
    && selection.configId === turn.profile.configId
    && selection.revision === turn.profile.profileRevision
    && turn.isCurrent();
}

function hasSameWritableRoots(first: readonly string[] | undefined, second: readonly string[] | undefined): boolean {
  if (!first || !second || first.length !== second.length) return false;
  return first.every(root => second.includes(root));
}

/** Verify Claude's newly prepared SDK session immediately before prompt delivery. */
export async function verifyClaudeVibeDelegationSend(
  turn: ClaudeVibeDelegationTurn,
  runner: ClaudeInteractiveRunner,
  session: { sessionId: string; freshSession: true },
): Promise<void> {
  if (!turn.child) return;
  const identityError = runner.getVibeChildSessionIdentityError();
  if (identityError) {
    throw Object.assign(new Error("Claude 委派 SDK 会话身份无法核实。"), { code: "PERMISSION_UNAVAILABLE", cause: identityError });
  }
  if (!session.sessionId || session.freshSession !== true || !isCurrentProfile(turn, await turn.readSelection())) {
    throw Object.assign(new Error("Claude 委派目标档案或工作区已变化。"), { code: "STALE_OPTIONS" });
  }
  const boundary = turn.getBoundary();
  if (!boundary) {
    throw Object.assign(new Error("Claude 委派缺少可核实的原生权限边界。"), { code: "PERMISSION_UNAVAILABLE" });
  }
  const policy = createClaudeVibePermissionPolicy(boundary);
  const appliedPolicy = runner.getVibeChildPermissionPolicy();
  if (!appliedPolicy || appliedPolicy.kind !== policy.kind
    || (policy.kind === "workspace-write" && !hasSameWritableRoots(policy.writableRoots, appliedPolicy.writableRoots))) {
    throw Object.assign(new Error("Claude 委派目标会话未应用已核实的原生权限边界。"), { code: "PERMISSION_UNAVAILABLE" });
  }
  const requestedThinking = turn.child.thinkingMode;
  const actual: VibeChildSendBinding = {
    cli: "claude",
    workspaceKey: turn.profile.workspaceKey,
    configId: turn.profile.configId,
    freshSession: true,
    sessionVerified: true,
    nativeSessionId: session.sessionId,
    model: runner.getConfiguredModel(),
    thinkingMode: runner.getConfiguredThinkingMode(),
    boundary,
  };
  if ((turn.child.model !== null && actual.model !== turn.child.model)
    || (requestedThinking !== null && actual.thinkingMode !== requestedThinking)
    || policy.kind !== boundary.kind) {
    throw Object.assign(new Error("Claude 委派目标会话未应用已选模型或思考力度。"), { code: "INVALID_OPTION" });
  }
  await turn.child.verifyBeforeSend(actual);
  if (runner.getVibeChildSessionIdentityError()) {
    throw Object.assign(new Error("Claude 委派 SDK 会话身份无法核实。"), { code: "PERMISSION_UNAVAILABLE" });
  }
  if (!isCurrentProfile(turn, await turn.readSelection())) {
    throw Object.assign(new Error("Claude 委派目标档案在发送前已变化。"), { code: "STALE_OPTIONS" });
  }
}

