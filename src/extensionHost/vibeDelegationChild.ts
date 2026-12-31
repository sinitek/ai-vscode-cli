import type { CliName } from "../cli/types";
import { buildConversationExecutionProfile } from "../conversationTabConfiguration";
import type { PromptRunInput } from "../promptRunTypes";
import type { VibeChildRepromptInput, VibeFinal, VibeResolvedRun, VibeRuntimeDeps, VibeTurn } from "../vibeDelegationRuntime";
import {
  coversVibeChildBoundary,
  createVibeDelegationPermissionCheck,
  resolveVibeChildBoundary,
  type VibeChildBoundary,
  type VibeDelegationPermissionDeps,
  type VibePermissionTarget,
} from "./vibeDelegationPermissions";

export type { VibeChildBoundary } from "./vibeDelegationPermissions";

type ChildTab = {
  readonly id: string;
  readonly cli: CliName;
  readonly sessionId: string | null;
  readonly sessionIdByCli: Partial<Record<CliName, string>>;
};

/** Evidence from the prepared native session and its effective execution policy. */
export type VibeChildSendBinding = {
  cli: CliName;
  workspaceKey: string;
  configId: string;
  freshSession: true;
  sessionVerified: boolean;
  nativeSessionId?: string;
  model: string | null;
  thinkingMode: string | null;
  thinkingLevels?: readonly string[];
  thinkingStatus?: import("../vibeDelegationTypes").VibeNativeThinkingStatus;
  modeId?: string | null;
  boundary: VibeChildBoundary;
};

export type VibeChildPromptInput = PromptRunInput & {
  vibeChild: NonNullable<PromptRunInput["vibeChild"]> & {
    workspaceKey: string;
    boundary: VibeChildBoundary;
    requiresSessionVerification: boolean;
    recheckGrant(): Promise<void>;
    verifyBeforeSend(actual?: VibeChildSendBinding): Promise<void>;
  };
};

type VibeChildAppendBinding = Omit<VibeChildSendBinding, "freshSession"> & { nativeSessionId: string };

/** False means the native append path did not send. A rejected send must not be retried automatically. */
export type VibeChildNativeAppender = (prompt: string, verify: (actual: VibeChildAppendBinding) => Promise<void>) => Promise<boolean>;

export type VibeDelegationChildExecutorDeps<Tab extends ChildTab = ChildTab> = VibeDelegationPermissionDeps & {
  createTabId(): string;
  /** Register a fresh empty Tab, without changing the active Tab or CLI. */
  openTab(input: VibePermissionTarget & { tabId: string }): Tab;
  getTab(tabId: string): Tab | null | undefined;
  runPrompt(input: VibeChildPromptInput, options: {
    targetTabId: string;
    performanceMode: "vibe";
    signal: AbortSignal;
    isAborted(): boolean;
  }): Promise<void>;
  /** Clear only this idle Tab's session binding after the previous run has drained. */
  resetTabSession?(tab: Tab, expectedSessionId: string | null): void;
  stopTab(tab: Tab): void | Promise<void>;
  /** Confirm native execution has drained and release resources owned by this Tab. */
  releaseTab(tab: Tab, options: { keepTab: boolean; stopped: boolean }): void | Promise<void>;
};

export type VibeDelegationChildExecutor = Pick<VibeRuntimeDeps, "stopChild" | "checkPermission"> & {
  repromptChild: NonNullable<VibeRuntimeDeps["repromptChild"]>;
  tryAppendChild(turn: VibeTurn, taskId: string, tabId: string, input: VibeChildRepromptInput): Promise<boolean>;
  closeChild(turn: VibeTurn, taskId: string, tabId: string): Promise<void>;
  prepareChild(cli: CliName, turn?: VibeTurn, taskId?: string): ReturnType<VibeRuntimeDeps["prepareChild"]>;
};

class VibeChildError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function validationFailure(error: unknown, fallback = "暂时无法复核本次委派的目标设置。"): VibeChildError {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  switch (code) {
    case "NOT_AUTHORIZED": return new VibeChildError(code, "本轮委派已撤销或权限已变化。");
    case "STALE_OPTIONS": return new VibeChildError(code, "目标激活配置或原生选项已变化，请重新查询。");
    case "PROVIDER_MODEL_MISMATCH": return new VibeChildError(code, "服务回报的模型与所选模型不符，请核对模型映射。");
    case "INVALID_OPTION": return new VibeChildError(code, "目标选项已不可用，请重新选择。");
    case "PERMISSION_UNAVAILABLE": return new VibeChildError(code, "目标 CLI 当前无法强制执行本次委派所需的读写权限。");
    case "TARGET_UNAVAILABLE": return new VibeChildError(code, "目标 CLI 当前无法启动。");
    default: return new VibeChildError("CHILD_RUN_FAILED", fallback);
  }
}

export function createVibeDelegationChildExecutor<Tab extends ChildTab>(
  deps: VibeDelegationChildExecutorDeps<Tab>,
): VibeDelegationChildExecutor {
  type Binding = {
    turn: VibeTurn;
    taskId?: string;
    run: VibeResolvedRun;
    revision: string;
    target: VibePermissionTarget;
    boundary: VibeChildBoundary;
    sessionId: string | null;
    prompts: string[];
    appending: boolean;
    releaseFailed: boolean;
    closing?: boolean;
  };
  const bindings = new WeakMap<Tab, Binding>();
  const active = new Map<string, {
    stop(): void;
    drained: Promise<void>;
    isAppendReady(): boolean;
    nativeSessionId?: string;
    append?: VibeChildNativeAppender;
  }>();
  type RunInput = Parameters<ReturnType<VibeRuntimeDeps["prepareChild"]>["run"]>[0];
  const invalidTarget = () => new VibeChildError("INVALID_CHILD_TARGET", "无法确认委派任务与独立标签的绑定。");
  const ownsTab = (tab: Tab, tabId: string, cli: CliName) => tab.id === tabId && tab.cli === cli && deps.getTab(tabId) === tab;
  const readBinding = (turn: VibeTurn, taskId: string, tabId: string) => {
    const tab = deps.getTab(tabId);
    const binding = tab && bindings.get(tab);
    if (!tab || !binding || binding.turn !== turn || !taskId || binding.taskId !== taskId
      || !ownsTab(tab, tabId, binding.target.cli) || deps.getWorkspaceKey() !== binding.target.workspaceKey) {
      throw invalidTarget();
    }
    return { tab, binding };
  };

  const execute = async (
    cli: CliName, tabId: string, turn: VibeTurn | undefined,
    { signal, run, request, scope, siblingWriteConflict, recheckGrant, verifyBeforeSend, onWaitingUser, onStarted, onDiscardingTab }: RunInput,
    taskId?: string,
    existing?: { tab: Tab; binding: Binding },
  ): Promise<VibeFinal | undefined> => {
    if (signal.aborted) return { status: "stopped", sessionId: null };
    if (scope.targets !== "auto" && !scope.targets.includes(cli)) {
      throw new VibeChildError("NOT_AUTHORIZED", "本轮授权未包含目标 CLI。");
    }
    const target = {
      cli,
      workspaceKey: run.workspaceKey,
      configId: run.configId,
      permission: scope.permission,
      taskWriteRoots: scope.taskWriteRoots && [...scope.taskWriteRoots],
    };
    const model = run.model ?? request.model ?? null;
    const thinkingMode = run.thinkingMode ?? request.thinkingMode ?? null;
    if ((request.model !== undefined && request.model !== model)
      || (request.thinkingMode !== undefined && request.thinkingMode !== thinkingMode)) {
      throw new VibeChildError("STALE_OPTIONS", "目标 CLI 的有效模型或思考力度已变化。");
    }
    const planned = resolveVibeChildBoundary(deps, target, turn);
    if ("error" in planned) throw planned.error;

    const previousSessionId = existing?.binding.sessionId;
    const abort = new AbortController();
    let tab: Tab | undefined = existing?.tab;
    let binding = existing?.binding;
    let confirmed = false;
    let verificationAttempted = false;
    let started = false;
    let nativeSessionId: string | undefined;
    let final: VibeFinal | undefined;
    let stopPending: Promise<void> | undefined;
    let invocationOpen = true;
    let invoking = false;
    const modelPrompt = binding?.prompts.length
      ? ["继续同一项委派任务。此前指令按收到的顺序列在下面。", ...binding.prompts,
        "请结合以上指令和工作区现状，执行本次补充指令。", request.prompt].join("\n\n")
      : request.prompt;
    const isOwned = (candidate: Tab) => ownsTab(candidate, tabId, cli);
    const stop = (): void => {
      abort.abort();
      const current = tab;
      if (invoking && current && !stopPending && isOwned(current)) {
        // A stop error still leaves releaseTab responsible for confirmation.
        stopPending = Promise.resolve().then(() => {
          if (isOwned(current)) return deps.stopTab(current);
        }).catch(() => undefined);
      }
    };
    const isAborted = () => signal.aborted || turn?.signal.aborted === true || abort.signal.aborted
      || deps.getWorkspaceKey() !== run.workspaceKey || Boolean(tab && !isOwned(tab));
    const assertCurrent = () => {
      if (!invocationOpen || isAborted()) throw new VibeChildError("NOT_AUTHORIZED", "委派已停止，或目标工作区和标签已变化。");
    };
    let resolveDrain!: () => void;
    const drained = new Promise<void>(resolve => { resolveDrain = resolve; });
    const invocation: NonNullable<ReturnType<typeof active.get>> = {
      stop,
      drained,
      isAppendReady: () => invocationOpen && started && !final && !isAborted(),
    };
    active.set(tabId, invocation);
    signal.addEventListener("abort", stop, { once: true });
    try {
      assertCurrent();
      if (existing) {
        // Authorization can change while the previous invocation drains.
        await recheckGrant().catch(error => { throw validationFailure(error); });
        assertCurrent();
        if (existing.tab.sessionId !== existing.binding.sessionId || !deps.resetTabSession) throw invalidTarget();
        deps.resetTabSession(existing.tab, existing.binding.sessionId);
      } else {
        tab = deps.openTab({ ...target, tabId });
      }
      if (!tab) throw invalidTarget();
      if (tab.id !== tabId || !isOwned(tab) || tab.sessionId !== null || Object.values(tab.sessionIdByCli).some(Boolean)) {
        throw new VibeChildError("INVALID_CHILD_TARGET", "目标标签没有绑定到一份新的独立会话。");
      }
      if (turn && !binding) {
        binding = {
          turn, taskId, run: { ...run }, revision: request.revision, target, boundary: planned.boundary,
          sessionId: null, prompts: [], appending: false, releaseFailed: false,
        };
        bindings.set(tab, binding);
      }
      assertCurrent();
      invoking = true;
      await deps.runPrompt({
        displayPrompt: request.prompt,
        modelPrompt,
        contextTags: [],
        executionProfile: buildConversationExecutionProfile(run.configId, model, thinkingMode ?? undefined,
          cli === "opencode" ? thinkingMode ?? undefined : undefined),
        model: model ?? undefined,
        thinkingModeOverride: thinkingMode ?? undefined,
        skipLongTermMemoryPersist: true,
        cliCommandRepairAttempted: true,
        throwOnError: true,
        vibeChild: {
          workspaceKey: run.workspaceKey,
          configId: run.configId,
          profileRevision: run.profileRevision,
          permission: scope.permission,
          writeScope: { writeFiles: request.writeFiles, conflictGroup: request.conflictGroup },
          siblingWriteConflict,
          boundary: planned.boundary,
          requiresSessionVerification: run.requiresSessionVerification,
          registerAppend: append => {
            if (invocationOpen && cli === "pi") invocation.append = append;
          },
          async recheckGrant() {
            assertCurrent();
            await recheckGrant().catch(error => { throw validationFailure(error); });
            assertCurrent();
          },
          async verifyBeforeSend(actual?: VibeChildSendBinding) {
            assertCurrent();
            if (verificationAttempted) throw new VibeChildError("DUPLICATE_CHILD_SEND", "委派提示词已经通过一次发送检查。");
            verificationAttempted = true;
            await verifyBeforeSend().catch(error => { throw validationFailure(error); });
            assertCurrent();
            if (!actual?.freshSession || actual.cli !== cli || actual.workspaceKey !== run.workspaceKey
              || actual.configId !== run.configId || ((run.requiresSessionVerification || existing || cli === "pi") && !actual.sessionVerified)
              || (cli === "pi" && (!actual.nativeSessionId || actual.nativeSessionId !== tab?.sessionId))) {
              throw new VibeChildError("STALE_OPTIONS", "无法确认目标激活配置和独立原生会话。");
            }
            const nativeCli = cli === "kimi-code" || cli === "zcode" || cli === "pi";
            const actualThinking = cli === "pi" && thinkingMode === "ultra" ? "max" : thinkingMode;
            if ((model !== null && actual.model !== model) || (nativeCli
              ? actualThinking !== null && (actual.thinkingMode !== actualThinking
                || actual.thinkingStatus !== "ready" || !actual.thinkingLevels?.includes(actualThinking))
              : thinkingMode !== null && actual.thinkingMode !== thinkingMode)) {
              throw new VibeChildError("INVALID_OPTION", "目标会话未应用已选模型或思考力度。");
            }
            const refreshed = resolveVibeChildBoundary(deps, target, turn);
            if ("error" in refreshed) throw validationFailure(refreshed.error);
            if (!actual.boundary || actual.boundary.kind !== planned.boundary.kind
              || (binding && !coversVibeChildBoundary(binding.boundary, actual.boundary))
              || !coversVibeChildBoundary(planned.boundary, actual.boundary)
              || !coversVibeChildBoundary(refreshed.boundary, actual.boundary)) {
              throw new VibeChildError("PERMISSION_UNAVAILABLE", "目标会话的实际文件写入限制无法覆盖本次授权要求。");
            }
            if (existing && (!actual.nativeSessionId || actual.nativeSessionId === previousSessionId)) {
              throw new VibeChildError("INVALID_CHILD_TARGET", "补充指令缺少新的独立原生会话身份。");
            }
            nativeSessionId = actual.nativeSessionId;
            invocation.nativeSessionId = nativeSessionId;
            confirmed = true;
          },
          onStarted() {
            if (!invocationOpen) return;
            if (!confirmed) {
              stop();
              throw new VibeChildError("INVALID_CHILD_TARGET", "目标 CLI 在通过发送检查之前启动。");
            }
            if (!started && !isAborted()) {
              started = true;
              binding?.prompts.push(request.prompt);
              onStarted();
            }
          },
          onWaitingUser(question) {
            if (invocationOpen && started && !final && !isAborted()) onWaitingUser(question);
          },
        },
        onVibeFinal(value) {
          if (invocationOpen && started && !final && !isAborted()) final = value;
        },
      }, { targetTabId: tabId, performanceMode: "vibe", signal: abort.signal, isAborted });

      if (isAborted()) return { status: "stopped", sessionId: tab.sessionId };
      if (final?.status === "end" && (!final.sessionId || final.sessionId !== tab.sessionId
        || (nativeSessionId && nativeSessionId !== final.sessionId))) {
        throw new VibeChildError("INVALID_CHILD_TARGET", "目标 CLI 的最终回复与独立会话不一致。");
      }
      return final;
    } catch (error) {
      if (error instanceof VibeChildError) throw error;
      if (error && typeof error === "object" && "code" in error && error.code === "CHILD_RELEASE_FAILED") {
        if (binding) binding.releaseFailed = true;
        throw new VibeChildError(error.code, "无法确认目标 CLI 已结束并释放运行资源。");
      }
      if (isAborted()) return { status: "stopped", sessionId: tab?.sessionId ?? null };
      throw validationFailure(error, "目标 CLI 执行失败，请查看子会话。");
    } finally {
      invocationOpen = false;
      signal.removeEventListener("abort", stop);
      try {
        const stopped = isAborted() || final?.status === "stopped";
        if (stopped) stop();
        await stopPending;
        if (tab?.id === tabId && (!existing || invoking)) {
          const keepTab = started || Boolean(existing || binding?.releaseFailed);
          if (!keepTab && isOwned(tab)) onDiscardingTab?.();
          await deps.releaseTab(tab, { keepTab, stopped });
          if (binding && isOwned(tab)) binding.sessionId = tab.sessionId;
        }
      } catch {
        if (binding) binding.releaseFailed = true;
        throw new VibeChildError("CHILD_RELEASE_FAILED", "无法确认目标 CLI 已结束并释放运行资源。");
      } finally {
        active.delete(tabId);
        resolveDrain();
      }
    }
  };

  const prepareChild: VibeDelegationChildExecutor["prepareChild"] = (cli, turn, taskId) => {
    const tabId = deps.createTabId();
    let used = false;
    return {
      tabId,
      async run(input) {
        if (used || input.request.cli !== cli || !tabId || active.has(tabId) || deps.getTab(tabId)) throw invalidTarget();
        used = true;
        return execute(cli, tabId, turn, input, taskId);
      },
    };
  };

  const verifyControl = (tab: Tab, binding: Binding, input: VibeChildRepromptInput) => {
    const { run, request, scope } = input;
    if (!request.prompt.trim() || request.prompt.length > 16000 || request.cli !== tab.cli
      || request.revision !== binding.revision || run.workspaceKey !== binding.run.workspaceKey
      || run.configId !== binding.run.configId || run.profileRevision !== binding.run.profileRevision
      || run.requiresSessionVerification !== binding.run.requiresSessionVerification
      || run.model !== binding.run.model || run.thinkingMode !== binding.run.thinkingMode
      || (request.model !== undefined && request.model !== binding.run.model)
      || (request.thinkingMode !== undefined && request.thinkingMode !== binding.run.thinkingMode)
      || scope.permission !== binding.target.permission) {
      throw new VibeChildError("STALE_OPTIONS", "补充指令的目标档案、选项或权限已变化。");
    }
    if (binding.closing || binding.releaseFailed || binding.turn.signal.aborted || input.signal.aborted) {
      throw invalidTarget();
    }
    if (scope.targets !== "auto" && !scope.targets.includes(tab.cli)) {
      throw new VibeChildError("NOT_AUTHORIZED", "本轮授权未包含目标 CLI。");
    }
    const proposed = resolveVibeChildBoundary(deps, { ...binding.target, taskWriteRoots: scope.taskWriteRoots }, binding.turn);
    if ("error" in proposed) throw proposed.error;
    if (!coversVibeChildBoundary(binding.boundary, proposed.boundary)) {
      throw new VibeChildError("NOT_AUTHORIZED", "补充指令超出原任务的权限范围。");
    }
    return proposed.boundary;
  };

  const tryAppendChild = async (turn: VibeTurn, taskId: string, tabId: string, input: VibeChildRepromptInput) => {
    const { tab, binding } = readBinding(turn, taskId, tabId);
    if (binding.appending) throw invalidTarget();
    verifyControl(tab, binding, input);
    const invocation = active.get(tabId);
    if (!invocation || tab.cli !== "pi") return false;
    if (!invocation.isAppendReady()) throw invalidTarget();
    const append = invocation.append;
    if (!append) return false;
    binding.appending = true;
    try {
      const sessionId = tab.sessionId;
      let verified = false;
      const sent = await append(input.request.prompt, async actual => {
        await input.verifyBeforeSend().catch(error => { throw validationFailure(error); });
        const boundary = verifyControl(tab, binding, input);
        if (active.get(tabId) !== invocation || !invocation.isAppendReady() || invocation.append !== append || !ownsTab(tab, tabId, "pi")
          || !sessionId || sessionId !== invocation.nativeSessionId || sessionId !== tab.sessionId || actual.nativeSessionId !== sessionId
          || actual.cli !== tab.cli || actual.configId !== binding.run.configId
          || actual.workspaceKey !== binding.run.workspaceKey || !actual.sessionVerified) throw invalidTarget();
        const thinking = binding.run.thinkingMode === "ultra" ? "max" : binding.run.thinkingMode;
        if ((binding.run.model != null && actual.model !== binding.run.model)
          || (thinking != null && (actual.thinkingMode !== thinking || actual.thinkingStatus !== "ready"
            || !actual.thinkingLevels?.includes(thinking)))) {
          throw new VibeChildError("INVALID_OPTION", "目标会话未应用原任务的模型或思考力度。");
        }
        if (actual.boundary?.kind !== "read-only" || !coversVibeChildBoundary(boundary, actual.boundary)) {
          throw new VibeChildError("PERMISSION_UNAVAILABLE", "无法确认目标会话仍在本次授权的只读范围内。");
        }
        verified = true;
      });
      if (sent && !verified) throw invalidTarget();
      if (sent) binding.prompts.push(input.request.prompt);
      return sent;
    } finally {
      binding.appending = false;
    }
  };

  const repromptChild = async (turn: VibeTurn, taskId: string, tabId: string, input: VibeChildRepromptInput) => {
    const existing = readBinding(turn, taskId, tabId);
    const { tab, binding } = existing;
    if (!deps.resetTabSession) throw new VibeChildError("CONTROL_UNAVAILABLE", "当前宿主无法安全续派此标签。");
    if (binding.appending || active.has(tabId) || tab.sessionId !== binding.sessionId) throw invalidTarget();
    verifyControl(tab, binding, input);
    // execute reserves the Tab synchronously through release. Once started, this attempt can accept native appends.
    return execute(tab.cli, tabId, turn, input, taskId, existing);
  };

  const closeChild = async (turn: VibeTurn, taskId: string, tabId: string) => {
    if (!deps.getTab(tabId)) return;
    const { tab, binding } = readBinding(turn, taskId, tabId);
    if (binding.closing) throw invalidTarget();
    binding.closing = true;
    try {
      const invocation = active.get(tabId);
      invocation?.stop();
      if (invocation) await invocation.drained;
      if (binding.releaseFailed) throw new VibeChildError("CHILD_RELEASE_FAILED", "无法确认子任务资源已释放。");
      if (!ownsTab(tab, tabId, binding.target.cli)) return;
      if (active.has(tabId) || tab.sessionId !== binding.sessionId) throw invalidTarget();
      try {
        await deps.releaseTab(tab, { keepTab: false, stopped: false });
      } catch {
        throw new VibeChildError("CHILD_RELEASE_FAILED", "无法释放子任务资源并关闭对应标签。");
      }
      if (ownsTab(tab, tabId, binding.target.cli)) {
        throw new VibeChildError("CHILD_RELEASE_FAILED", "子任务标签仍然存在。");
      }
    } finally {
      binding.closing = false;
    }
  };

  return {
    prepareChild,
    tryAppendChild,
    repromptChild,
    closeChild,
    stopChild: tabId => active.get(tabId)?.stop(),
    checkPermission: createVibeDelegationPermissionCheck(deps),
  };
}
