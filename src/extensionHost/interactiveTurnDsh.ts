import * as path from "path";
import { randomUUID } from "node:crypto";
import { isDshCompletedStopReason, resolveDshHostResumeId } from "../interactive/dshAppServerProtocol";
import { DshInteractiveRunner } from "../interactive/dshRunner";
import { DSH_REASONING_OPTIONS } from "../cli/dshConfigModels";
import { createLoopSubtaskExecutionRoot, LOOP_SUBTASK_SAME_VOLUME_TEMP_DIR_NAME } from "../loopSubtaskExecutionRoot";
import { persistDshSessionHome, type DshInteractiveLaunch } from "./dshInteractiveLaunch";
import { createInteractiveTurnTracePresenter } from "./interactiveTurnTracePresenter";
import { resolveInteractiveTurnMappedSessionId, type InteractiveTurnAttemptPort, type InteractiveTurnStrategy } from "./interactiveTurnStrategy";
import {
  DSH_VIBE_DELEGATION_PERMISSION_REASON,
  resolveDshVibeDelegationBoundary,
} from "./vibeDelegationDsh";

const HIDDEN_DSH_REASONING_VALUES = new Set(["off"]);

export function resolveDshLoopWorkspaceCwd(isolatedHome: string, workspaceCwd: string): string {
  if (process.platform === "win32"
    && path.parse(path.resolve(isolatedHome)).root.toLowerCase()
      !== path.parse(path.resolve(workspaceCwd)).root.toLowerCase()) {
    return path.join(workspaceCwd, LOOP_SUBTASK_SAME_VOLUME_TEMP_DIR_NAME, `dsh-${path.basename(isolatedHome)}`);
  }
  return path.join(isolatedHome, "loop-workspace");
}

function visibleDshReasoningOptions(options: readonly string[]): string[] {
  return options.filter((option) =>
    !HIDDEN_DSH_REASONING_VALUES.has(option)
    && (DSH_REASONING_OPTIONS as readonly string[]).includes(option),
  );
}

function confirmedThinkingMode(
  reasoningEffort: string | null,
  requested: InteractiveTurnAttemptPort["thinkingMode"],
): InteractiveTurnAttemptPort["thinkingMode"] {
  if (reasoningEffort && (DSH_REASONING_OPTIONS as readonly string[]).includes(reasoningEffort)) {
    return reasoningEffort as InteractiveTurnAttemptPort["thinkingMode"];
  }
  return requested;
}

function isRealTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function createDshInteractiveTurnStrategy(): InteractiveTurnStrategy {
  return {
    async runAttempt(port) {
      const child = port.vibeDshChild;
      if (child) {
        const { binding, workspaceKey, workspaceCwd } = child;
        await assertDshDelegationProfileCurrent(child);
        const boundary = binding.permission === "read" && workspaceKey && workspaceCwd
          ? resolveDshVibeDelegationBoundary({
            cli: "dsh",
            workspaceKey,
            configId: binding.configId,
            permission: binding.permission,
          }, port.commandForRunner)
          : undefined;
        if (!child.isCurrent() || child.signal?.aborted || !workspaceKey || !workspaceCwd
          || binding.workspaceKey !== workspaceKey || binding.boundary.kind !== "read-only"
          || !boundary || !port.dshModelWire || port.uiSessionId) {
          throw Object.assign(new Error(DSH_VIBE_DELEGATION_PERMISSION_REASON), { code: "PERMISSION_UNAVAILABLE" });
        }
      }
      const launch = port.dshLaunch;
      const modelWire = port.dshModelWire;
      if (!launch || !modelWire) {
        throw new Error("DSH interactive launch is not prepared.");
      }
      const executionRoot = !child && port.isolateProjectInstructions
        ? createLoopSubtaskExecutionRoot(port.cwd ?? process.cwd(), {
          persistentCwd: resolveDshLoopWorkspaceCwd(launch.isolatedHome, port.workspaceCwd ?? port.cwd ?? process.cwd()),
        })
        : null;
      try {
        if (executionRoot) {
          port.logInfo("dsh-loop-execution-root", { cwd: executionRoot.cwd, attemptCwd: port.cwd });
        }
        return await runDshAttempt(
          port,
          launch,
          modelWire,
          child?.workspaceCwd ?? executionRoot?.cwd ?? port.cwd ?? process.cwd(),
        );
      } finally {
        executionRoot?.dispose();
      }
    },
  };
}

async function runDshAttempt(
  port: InteractiveTurnAttemptPort,
  launch: Pick<DshInteractiveLaunch, "agentArgs" | "env" | "isolatedHome">,
  modelWire: string,
  dshCwd: string,
) {
  const vibeChild = port.vibeDshChild;
  const uiSessionIdAtStart = port.uiSessionId;
  const runnerWasManaged = Boolean(uiSessionIdAtStart);
  const previousSessionId = uiSessionIdAtStart;
  const mappedSessionId = resolveInteractiveTurnMappedSessionId(port);
  const resumeSessionId = resolveDshHostResumeId(uiSessionIdAtStart, mappedSessionId);
  const requireResume = resumeSessionId !== null;
  port.observedDshFinalAnswer = false;
  const runnerOptions = {
    command: port.commandForRunner,
    agentArgs: launch.agentArgs,
    cwd: dshCwd,
    thinkingMode: port.thinkingMode,
    interactiveMode: port.interactiveMode,
    model: modelWire,
    localSessionId: resumeSessionId,
    env: launch.env,
    delegatedReadOnlyWorkspace: vibeChild?.workspaceCwd,
    loopPeerMcp: port.loopPeerMcp,
    configFingerprint: port.loopPeerMcp
      ? `${port.configFingerprint ?? ""}:loop-peer:${randomUUID()}`
      : port.configFingerprint,
  };
  const runner = uiSessionIdAtStart
    ? port.interactiveRunnerManager.getOrCreateDshRunner({
      sessionId: uiSessionIdAtStart,
      ...runnerOptions,
    })
    : new DshInteractiveRunner({
      ...runnerOptions,
      localSessionId: null,
    });


  let flushingDshStop = false;
  const canEmitDshPresentation = (): boolean => {
    const entry = port.interactiveRunsByTabId.get(port.tabId);
    return Boolean(entry && entry.runId === port.runId && (!entry.stopped || flushingDshStop));
  };
  try {
    port.setStopCurrentTurn(() => {
      flushingDshStop = true;
      try {
        runner.cancelTurn();
      } finally {
        flushingDshStop = false;
      }
    });
    port.syncInteractiveRunEntry(port.stopFn);
    const started = await runner.start({ requireResume }).catch((error: unknown) => {
      if (port.isolateProjectInstructions && requireResume
        && error instanceof Error && error.message.includes("session cwd does not match")) {
        throw new Error("DSH 旧会话的执行目录与当前隔离目录不一致，无法安全续接。请重新派发不复用旧会话的新子任务；未创建替代会话。");
      }
      throw error;
    });
    runner.confirmLoopPeerAvailability();
    if (vibeChild) await assertDshDelegationProfileCurrent(vibeChild);
    try {
      await persistDshSessionHome(launch, started.acpSessionId);
    } catch (error) {
      port.logInfo("dsh-session-home-bind-failed", {
        sessionId: started.acpSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    port.updateSessionForNewRun(started.acpSessionId);
    const uiSessionId = port.uiSessionId;
    if (previousSessionId && previousSessionId !== uiSessionId) {
      port.interactiveRunnerManager.detachRunner("dsh", previousSessionId, runner);
    }
    await applyAdvertisedDshConfig(port, runner, modelWire);
    if (vibeChild) {
      await assertDshDelegationProfileCurrent(vibeChild);
      const confirmed = runner.getConfigSnapshot();
      if (!vibeChild.isCurrent() || vibeChild.signal?.aborted || started.resumed
        || !started.acpSessionId || confirmed.model !== modelWire
        || confirmed.reasoningEffort !== port.thinkingMode) {
        throw Object.assign(new Error(DSH_VIBE_DELEGATION_PERMISSION_REASON), { code: "PERMISSION_UNAVAILABLE" });
      }
      await vibeChild.binding.verifyBeforeSend({
        cli: "dsh",
        workspaceKey: vibeChild.workspaceKey ?? "",
        configId: vibeChild.binding.configId,
        freshSession: true,
        sessionVerified: true,
        nativeSessionId: started.acpSessionId,
        model: port.selectedModel,
        thinkingMode: confirmed.reasoningEffort,
        boundary: { kind: "read-only" },
      });
    }
    if (uiSessionId) {
      const confirmed = runner.getConfigSnapshot();
      port.interactiveRunnerManager.setRunner(
        "dsh",
        uiSessionId,
        runner,
        confirmedThinkingMode(confirmed.reasoningEffort, port.thinkingMode),
        port.interactiveMode,
        confirmed.model,
        {
          command: port.commandForRunner,
          configFingerprint: port.configFingerprint,
          args: launch.agentArgs,
          cwd: dshCwd,
          // Remember the ACP id, not the pre-start local_ id, so the next
          // turn reuses this process instead of opening an empty home.
          localSessionId: started.acpSessionId,
          env: launch.env,
        },
      );
    }
    port.syncInteractiveRunEntry(port.stopFn);
    let dshStopReason: string | null = null;
    let dshPromptCompleted = false;
    let lastDshActivityAt = 0;
    const tracePresenter = createInteractiveTurnTracePresenter(port, canEmitDshPresentation);
    if (vibeChild) await assertDshDelegationProfileCurrent(vibeChild);
    await runner.prompt(port.attemptPrompt, {
      onPromptSent: () => vibeChild?.binding.onStarted(),
      onRequest: async () => null,
      onTaskListUpdate: (items) => {
        if (canEmitDshPresentation()) {
          port.sendPanelMessage({ type: "taskListUpdate", items, tabId: port.tabId });
        }
      },
      onActivity: () => {
        if (!port.isCurrentRunActive()) {
          return;
        }
        const now = Date.now();
        if (now - lastDshActivityAt >= 1000) {
          lastDshActivityAt = now;
          port.sendPanelMessage({ type: "runActivity", tabId: port.tabId });
        }
      },
      onTokenUsageUpdate: (update) => {
        if (!isRealTokenCount(update.tokensInContextWindow) || !isRealTokenCount(update.modelContextWindow)) {
          return;
        }
        if (!port.isCurrentRunActive()) {
          const currentTab = port.getConversationTabById(port.tabId);
          const currentSessionId = port.uiSessionId;
          if (!dshPromptCompleted
            || port.interactiveRunsByTabId.has(port.tabId)
            || currentTab?.cli !== "dsh"
            || !currentSessionId
            || currentTab.sessionId !== currentSessionId
            || !port.interactiveRunnerManager.hasDshRunner(currentSessionId, runner)) {
            return;
          }
        }
        port.sendPanelMessage({
          type: "contextTokenUsage",
          tabId: port.tabId,
          tokensInContextWindow: update.tokensInContextWindow,
          modelContextWindow: update.modelContextWindow,
          contextWindowSource: "adapter-fallback",
        });
      },
      onAssistantDelta: (chunk) => {
        if (!port.isCurrentRunActive() || !chunk) {
          return;
        }
        if (chunk.trim()) {
          port.attemptHadNormalReply = true;
        }
        port.appendAssistantChunkForTab(chunk);
        port.appendDebugStdout(chunk);
      },
      onTrace: tracePresenter.onTrace,
      onEvent: tracePresenter.onEvent,
      onComplete: ({ stopReason }) => {
        if (!port.isCurrentRunActive()) {
          return;
        }
        dshStopReason = stopReason;
      },
    });
    dshPromptCompleted = port.isCurrentRunActive();
    if (port.attemptHadNormalReply && isDshCompletedStopReason(dshStopReason)) {
      port.observedDshFinalAnswer = true;
    }
    return await port.settleInteractiveAttempt("dsh");
  } finally {
    if (vibeChild) {
      await runner.disposeAndWait().catch(() => {
        throw Object.assign(new Error("无法确认 DSH 委派进程已退出。"), { code: "CHILD_RELEASE_FAILED" });
      });
    } else if (!runnerWasManaged) {
      const uiSessionId = port.uiSessionId;
      const retained = Boolean(
        uiSessionId
        && port.interactiveRunnerManager.hasDshRunner(uiSessionId, runner)
      );
      if (!retained) {
        runner.dispose();
      }
    }
  }
}

async function assertDshDelegationProfileCurrent(child: NonNullable<InteractiveTurnAttemptPort["vibeDshChild"]>): Promise<void> {
  const selection = await child.readSelection();
  if (!selection?.ready || selection.configId !== child.binding.configId || selection.revision !== child.profileRevision) {
    throw Object.assign(new Error("DSH 委派目标档案已变化，正文未发送。"), { code: "STALE_OPTIONS" });
  }
}

async function applyAdvertisedDshConfig(
  port: InteractiveTurnAttemptPort,
  runner: DshInteractiveRunner,
  modelWire: string,
): Promise<void> {
  const before = runner.getConfigSnapshot();
  if (before.model !== modelWire) {
    await runner.setModel(modelWire);
  }
  let snapshot = runner.getConfigSnapshot();
  const requested = port.thinkingMode;
  let applicationStatus: "already-current" | "applied" | "not-advertised" = "already-current";
  const requestedWireValue = snapshot.reasoningOptions.includes(requested) ? requested : null;
  if (snapshot.reasoningOptions.length === 0 || !snapshot.reasoningOptions.includes(requested)) {
    if (snapshot.reasoningOptions.length > 0 && requested !== snapshot.reasoningEffort) {
      port.appendSystemMessageForTab(port.t("dsh.reasoningUnavailable"));
    }
    if (requested !== snapshot.reasoningEffort) {
      applicationStatus = "not-advertised";
    }
  } else if (snapshot.reasoningEffort !== requested) {
    applicationStatus = "applied";
    try {
      await runner.setThinkingMode(requested);
      snapshot = runner.getConfigSnapshot();
    } catch (error) {
      port.logInfo("dsh-reasoning-effort-apply-failed", {
        configId: "reasoning_effort",
        requestedValue: requestedWireValue,
        advertisedValues: visibleDshReasoningOptions(snapshot.reasoningOptions),
        currentValue: snapshot.reasoningEffort,
        errorCode: error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code ?? "unknown")
          : error instanceof Error ? error.name : "unknown",
      });
      throw error;
    }
  }
  port.logInfo("dsh-reasoning-effort", {
    configId: "reasoning_effort",
    requestedValue: requested,
    wireValue: applicationStatus === "applied" ? requestedWireValue : null,
    advertisedValues: visibleDshReasoningOptions(snapshot.reasoningOptions),
    previousValue: before.reasoningEffort,
    confirmedValue: snapshot.reasoningEffort,
    status: applicationStatus,
  });
  if (port.isCurrentRunActive()) {
    port.sendPanelMessage({
      type: "dshReasoningOptions",
      tabId: port.tabId,
      options: visibleDshReasoningOptions(snapshot.reasoningOptions),
      currentValue: snapshot.reasoningEffort,
    });
  }
}
