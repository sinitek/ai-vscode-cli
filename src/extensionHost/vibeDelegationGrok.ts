import { realpath } from "node:fs/promises";
import * as path from "node:path";
import type { GrokSandboxProfile } from "../cli/config";
import { mapThinkingModeToGrokEffort } from "../cli/types";
import type { GrokInteractiveRunner } from "../interactive/grokRunner";
import type { VibeChildBoundary } from "./vibeDelegationPermissions";

export type GrokVibeSandboxProfile = GrokSandboxProfile;

export type GrokVibeChildAttempt = {
  isolatedCommand?: string;
  binding: NonNullable<import("../promptRunTypes").PromptRunInput["vibeChild"]>;
  workspaceKey: string;
  workspaceCwd: string;
  boundary: VibeChildBoundary;
  model: string | null;
  thinkingMode: string | null;
  profileRevision: string;
  readSelection(): Promise<{ ready: boolean; configId: string | null; revision: string } | null | undefined>;
  isCurrent(): boolean;
  signal?: AbortSignal;
};

function failure(code: "PERMISSION_UNAVAILABLE" | "STALE_OPTIONS" | "INVALID_OPTION", message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * Prepare the requested Grok launch profile and exact workspace root.
 * This launch plan does not prove that Grok enforces the runtime boundary.
 */
export async function resolveGrokVibeSandboxProfile(
  boundary: VibeChildBoundary,
  workspaceCwd: string,
  requestedCwd?: string,
): Promise<{ profile: GrokVibeSandboxProfile; cwd: string } | undefined> {
  let cwd: string;
  try {
    cwd = await realpath(workspaceCwd);
  } catch {
    return undefined;
  }
  if (requestedCwd) {
    try {
      if (await realpath(requestedCwd) !== cwd) return undefined;
    } catch {
      return undefined;
    }
  }
  if (boundary.kind === "read-only") return { profile: "read-only", cwd };
  if (boundary.kind !== "workspace-write" || boundary.writableRoots.length === 0) return undefined;
  try {
    const roots = await Promise.all(boundary.writableRoots.map(root => realpath(root)));
    return roots.length === 1 && roots[0] === cwd ? { profile: "workspace", cwd } : undefined;
  } catch {
    return undefined;
  }
}

function assertCurrent(turn: GrokVibeChildAttempt, portCurrent: () => boolean): void {
  if (turn.signal?.aborted || !turn.isCurrent() || !portCurrent()) {
    throw failure("STALE_OPTIONS", "Grok 委派已停止或目标工作区、档案已变化。");
  }
}

async function assertActiveProfile(turn: GrokVibeChildAttempt): Promise<void> {
  const selection = await turn.readSelection();
  if (selection?.ready !== true || selection.configId !== turn.binding.configId
    || selection.revision !== turn.profileRevision) {
    throw failure("STALE_OPTIONS", "Grok 激活档案或档案内容已变化。");
  }
}

/**
 * Verify the fresh Grok ACP session immediately before the delegated prompt is
 * sent. Grok's current ACP response has no session-level sandbox evidence, so
 * launch arguments and cwd cannot authorize a delegated send.
 */
export async function verifyGrokVibeDelegationSend(
  turn: GrokVibeChildAttempt,
  runner: GrokInteractiveRunner,
  portCurrent: () => boolean,
): Promise<void> {
  assertCurrent(turn, portCurrent);
  if (turn.binding.workspaceKey !== turn.workspaceKey || !turn.binding.configId) {
    throw failure("STALE_OPTIONS", "Grok 委派目标工作区或激活档案已变化。");
  }
  await assertActiveProfile(turn);
  const expectedLaunch = await resolveGrokVibeSandboxProfile(turn.boundary, turn.workspaceCwd);
  if (!expectedLaunch) {
    throw failure("PERMISSION_UNAVAILABLE", "Grok 当前无法核实本次委派所需的原生工作区权限。");
  }
  const evidence = runner.readSessionEvidence();
  if (!evidence || !evidence.sandboxLaunch || evidence.sandboxLaunch.profile !== expectedLaunch.profile
    || evidence.sandboxLaunch.cwd !== expectedLaunch.cwd || !evidence.sandboxLaunch.acpHandshakeComplete
    || !evidence.sandboxLaunch.command || evidence.resumed
    || evidence.retainedLocalSessionId !== null || !evidence.acpSessionId) {
    throw failure("STALE_OPTIONS", "Grok 未创建可核实的独立原生会话或沙箱配置。");
  }
  if (!turn.model || evidence.model !== turn.model) {
    throw failure("INVALID_OPTION", "Grok 原生会话未确认所选模型。");
  }
  const requestedEffort = mapThinkingModeToGrokEffort(turn.thinkingMode);
  if (!requestedEffort || evidence.thinkingMode !== requestedEffort) {
    throw failure("INVALID_OPTION", "Grok 原生会话未确认所选思考力度。");
  }
  if (turn.binding.boundary.kind !== turn.boundary.kind
    || (turn.boundary.kind === "workspace-write" && turn.binding.boundary.kind === "workspace-write"
      && JSON.stringify(turn.binding.boundary.writableRoots) !== JSON.stringify(turn.boundary.writableRoots))) {
    throw failure("PERMISSION_UNAVAILABLE", "Grok 委派的原生权限范围与已批准范围不一致。");
  }
  throw failure(
    "PERMISSION_UNAVAILABLE",
    "Grok ACP 未提供当前会话原生沙箱的生效证据。现有启动配置与握手无法核实工作区读写范围。",
  );
}

/** Authorize only the isolated text transport. ACP still requires sandbox evidence. */
export async function runGrokVibeReadOnly(
  turn: GrokVibeChildAttempt,
  port: import("./interactiveTurnStrategy").InteractiveTurnAttemptPort,
): Promise<string> {
  const { binding, model, thinkingMode, isolatedCommand } = turn;
  if (binding.permission !== "read" || turn.boundary.kind !== "read-only" || binding.boundary.kind !== "read-only"
    || !isolatedCommand || binding.workspaceKey !== turn.workspaceKey || !binding.configId) {
    throw failure("PERMISSION_UNAVAILABLE", "Grok 只支持只读模型委派。");
  }
  const effort = mapThinkingModeToGrokEffort(thinkingMode);
  if (!model || !effort || port.selectedModel !== model || port.activeConfigId !== binding.configId) {
    throw failure("INVALID_OPTION", "Grok 委派无法确认所选模型或思考力度。");
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  port.setStopCurrentTurn(abort);
  port.syncInteractiveRunEntry(port.stopFn);
  turn.signal?.addEventListener("abort", abort, { once: true });
  try {
    assertCurrent(turn, port.isCurrentRunActive);
    await assertActiveProfile(turn);
    const { runVibeGrokModelTurn } = await import("./vibeGrokModelTurn");
    const text = await runVibeGrokModelTurn({
      executable: isolatedCommand, model, effort, signal: controller.signal, prompt: port.attemptPrompt,
      async beforeSend(sessionId) {
        assertCurrent(turn, port.isCurrentRunActive);
        await assertActiveProfile(turn);
        assertCurrent(turn, port.isCurrentRunActive);
        port.updateSessionForNewRun(sessionId);
        if (port.uiSessionId !== sessionId) throw failure("STALE_OPTIONS", "Grok 会话未绑定当前子标签。");
        await binding.verifyBeforeSend({ cli: "grok", configId: binding.configId, workspaceKey: turn.workspaceKey,
          model, thinkingMode, freshSession: true, sessionVerified: true, nativeSessionId: sessionId, boundary: turn.boundary });
        assertCurrent(turn, port.isCurrentRunActive);
        controller.signal.throwIfAborted();
        binding.onStarted();
      },
    });
    assertCurrent(turn, port.isCurrentRunActive);
    return text;
  } finally {
    turn.signal?.removeEventListener("abort", abort);
  }
}
