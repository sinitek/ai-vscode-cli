import { randomUUID } from "node:crypto";
import type { CliName } from "../cli/types";
import { toPiNativeThinkingLevel } from "../config/piConfig";
import type { VibeDelegationNativeEvidence, VibeDelegationNativeCli, VibeNativeThinkingStatus } from "../vibeDelegationTypes";
import type { VibeChildBoundary } from "./vibeDelegationPermissions";
import type { VibeChildSendBinding } from "./vibeDelegationChild";

type NativeProfile = {
  cli: VibeDelegationNativeCli;
  workspaceKey: string;
  configId: string;
  profileRevision: string;
};

type NativeConfigSelection = { ready: boolean; configId: string | null; revision: string };

export type VibeNativeOptions = {
  model: string | null;
  modelOptions: readonly { value: string; label: string }[];
  thinkingMode: string | null;
  thinkingLevels: readonly string[];
  thinkingStatus: VibeNativeThinkingStatus;
  modeId?: string | null;
};

export type VibeDelegationNativeTurn = {
  profile: NativeProfile;
  isCurrent(): boolean;
  readSelection(): Promise<NativeConfigSelection | null | undefined>;
  child?: {
    model: string | null;
    thinkingMode: string | null;
    verifyBeforeSend(actual: VibeDelegationNativeEvidence & VibeChildSendBinding): Promise<void>;
    registerAppend?: (append?: import("./vibeDelegationChild").VibeChildNativeAppender) => void;
  };
};

type NativeSession = { tabId: string; sessionId: string; freshSession: boolean };
type NativeSessionReader = () => VibeNativeOptions | null;
type NativeSessionEntry = Pick<NativeSession, "tabId" | "sessionId"> & {
  profile: NativeProfile;
  generation: string;
  runner: object;
  isLive(): boolean;
  read: NativeSessionReader;
};
const entries = new Map<string, NativeSessionEntry>();

export function isVibeDelegationNativeCli(cli: CliName): cli is VibeDelegationNativeCli {
  return cli === "kimi-code" || cli === "zcode" || cli === "pi";
}

function isProfileCurrent(profile: NativeProfile, shared: NativeConfigSelection | null | undefined): boolean {
  return shared?.ready === true && shared.configId === profile.configId && shared.revision === profile.profileRevision;
}

export async function captureVibeDelegationNativeTurn(input: {
  cli: CliName;
  workspaceKey: string;
  configId: string | null;
  readSelection(cli: VibeDelegationNativeCli): Promise<NativeConfigSelection | null | undefined>;
  isCurrent(): boolean;
  child?: VibeDelegationNativeTurn["child"];
}): Promise<VibeDelegationNativeTurn | undefined> {
  const { cli, workspaceKey, configId, isCurrent, child } = input;
  if (!isVibeDelegationNativeCli(cli)) return undefined;
  const readSelection = () => input.readSelection(cli);
  const shared = await readSelection();
  if (!shared?.ready || !configId || shared.configId !== configId || !isCurrent()) {
    if (child) throw nativeFailure("STALE_OPTIONS", "无法确认委派目标的激活档案。");
    return undefined;
  }
  return {
    profile: { cli, workspaceKey, configId, profileRevision: shared.revision }, isCurrent, readSelection,
    child,
  };
}

export function publishVibeDelegationNativeOptions(
  turn: VibeDelegationNativeTurn | undefined,
  session: NativeSession,
  runner: object,
  isLive: () => boolean,
  read: NativeSessionReader,
): void {
  if (!turn || turn.child || !session.tabId || !session.sessionId || !turn.isCurrent() || !isLive() || !read()) return;
  const previous = entries.get(session.tabId);
  const generation = previous?.runner === runner && previous.sessionId === session.sessionId
    ? previous.generation : randomUUID();
  const entry: NativeSessionEntry = {
    tabId: session.tabId, sessionId: session.sessionId, profile: turn.profile, generation,
    runner, isLive: () => turn.isCurrent() && isLive(), read,
  };
  entries.delete(session.tabId);
  entries.set(session.tabId, entry);
}

export function readVibeDelegationNativeOptions(profile: {
  cli: VibeDelegationNativeCli;
  workspaceKey: string;
  configId: string | null;
  profileRevision: string | null;
}, model: string | null) {
  for (const entry of [...entries.values()].reverse()) {
    if (!entry.isLive()) {
      entries.delete(entry.tabId);
      continue;
    }
    if (entry.profile.cli !== profile.cli || entry.profile.workspaceKey !== profile.workspaceKey
      || entry.profile.configId !== profile.configId || entry.profile.profileRevision !== profile.profileRevision) continue;
    const snapshot = entry.read();
    if (!snapshot || (model !== null && snapshot.model !== model)) continue;
    return { snapshot, sessionRevision: JSON.stringify([entry.tabId, entry.sessionId, entry.generation]) };
  }
  return null;
}

function nativeFailure(code: "STALE_OPTIONS" | "INVALID_OPTION" | "PERMISSION_UNAVAILABLE", message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function getVibeDelegationNativePermissionReason(cli: VibeDelegationNativeCli): string {
  switch (cli) {
    case "kimi-code": return "Kimi Code 的 ACP 审批和计划模式无法强制本次委派的工作区读写限制。";
    case "zcode": return "ZCode 的原生审批模式无法约束项目工具和插件的工作区写入范围。";
    case "pi": return "Pi 委派缺少独立新会话的受控只读边界证据；写入委派当前不可用。";
  }
}

export function requestedVibeNativeThinking(turn: VibeDelegationNativeTurn): string | null {
  const requested = turn.child?.thinkingMode;
  return requested && turn.profile.cli === "pi" ? toPiNativeThinkingLevel(requested) : requested ?? null;
}

export function assertVibeNativeTargetCurrent(turn: VibeDelegationNativeTurn | undefined, independent: boolean): void {
  if (turn?.child && (!independent || !turn.isCurrent())) {
    throw nativeFailure("STALE_OPTIONS", "委派需要当前标签下独立的新原生会话。");
  }
}

export function assertVibeNativeThinkingAvailable(options: VibeNativeOptions | null, requested: string): void {
  if (options?.thinkingStatus !== "ready" || !options.thinkingLevels.includes(requested)) {
    throw nativeFailure("INVALID_OPTION", "目标会话未公告所选思考力度。");
  }
}

export async function verifyVibeDelegationNativeSend(
  turn: VibeDelegationNativeTurn,
  session: NativeSession,
  read: NativeSessionReader,
  actualBoundary: VibeChildBoundary | undefined,
): Promise<void> {
  const { child, profile } = turn;
  if (!child) return;
  const stale = () => nativeFailure("STALE_OPTIONS", "委派目标的档案或独立原生会话已变化。");
  if (!session.freshSession || !session.tabId || !session.sessionId
    || !isProfileCurrent(profile, await turn.readSelection()) || !turn.isCurrent()) throw stale();
  const options = read();
  if (!options) throw stale();
  if (child.model !== null && options.model !== child.model) {
    throw nativeFailure("INVALID_OPTION", "目标会话未应用所选模型。");
  }
  const requestedThinking = requestedVibeNativeThinking(turn);
  if (requestedThinking !== null) {
    assertVibeNativeThinkingAvailable(options, requestedThinking);
    if (options.thinkingMode !== requestedThinking) {
      throw nativeFailure("INVALID_OPTION", "目标会话未应用所选思考力度。");
    }
  }
  if (!actualBoundary || (profile.cli === "pi" && actualBoundary.kind !== "read-only")) {
    throw nativeFailure("PERMISSION_UNAVAILABLE", getVibeDelegationNativePermissionReason(profile.cli));
  }
  const snapshot = JSON.stringify(options);
  await child.verifyBeforeSend({
    ...profile,
    ...session,
    freshSession: true,
    nativeSessionId: session.sessionId,
    model: options.model,
    thinkingMode: options.thinkingMode,
    thinkingLevels: [...options.thinkingLevels],
    thinkingStatus: options.thinkingStatus,
    modeId: options.modeId ?? null,
    boundary: actualBoundary,
    sessionVerified: true,
  });
  if (!isProfileCurrent(profile, await turn.readSelection()) || !turn.isCurrent()
    || JSON.stringify(read()) !== snapshot) throw stale();
}
