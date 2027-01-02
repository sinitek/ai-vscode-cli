import { isGrokCompletedStopReason, resolveGrokResumeSessionId } from "../interactive/grokAppServerProtocol";
import { GrokInteractiveRunner } from "../interactive/grokRunner";
import { appendLoopPeerCapabilityPrompt } from "../loopPromptBuilders";
import { LOOP_PEER_MCP_TOOL } from "../loopPeerCommunication";
import { createInteractiveTurnTracePresenter } from "./interactiveTurnTracePresenter";
import { resolveInteractiveTurnMappedSessionId, type InteractiveTurnAttemptPort, type InteractiveTurnStrategy } from "./interactiveTurnStrategy";
import { resolveGrokVibeSandboxProfile, runGrokVibeReadOnly, verifyGrokVibeDelegationSend } from "./vibeDelegationGrok";

export function createGrokInteractiveTurnStrategy(): InteractiveTurnStrategy {
  return {
    async runAttempt(port: InteractiveTurnAttemptPort) {
      const vibeGrokChild = port.vibeGrokChild;
      const uiSessionIdAtStart = port.uiSessionId;
      const runnerWasManaged = Boolean(uiSessionIdAtStart);
      const previousSessionId = uiSessionIdAtStart;
      const mappedSessionId = resolveInteractiveTurnMappedSessionId(port);
      const isLoopPlusGrokAttempt = port.grokLoopResumeSessionId !== undefined;
      const resumeSessionId = isLoopPlusGrokAttempt
        ? port.grokLoopResumeSessionId ?? null
        : resolveGrokResumeSessionId(uiSessionIdAtStart, mappedSessionId);
      const requireResume = isLoopPlusGrokAttempt && resumeSessionId !== null;
      if (vibeGrokChild && (uiSessionIdAtStart || requireResume)) {
        throw Object.assign(new Error("Grok 委派需要新的独立原生会话。"), { code: "STALE_OPTIONS" });
      }
      const grokSandbox = vibeGrokChild
        ? await resolveGrokVibeSandboxProfile(vibeGrokChild.boundary, vibeGrokChild.workspaceCwd, port.cwd)
        : undefined;
      if (vibeGrokChild && !grokSandbox) {
        throw Object.assign(new Error("Grok 当前无法核实本次委派所需的原生工作区权限。"), { code: "PERMISSION_UNAVAILABLE" });
      }
      const grokCwd = grokSandbox?.cwd ?? port.cwd ?? process.cwd();
      port.observedGrokFinalAnswer = false;
      if (vibeGrokChild?.isolatedCommand) {
        const text = await runGrokVibeReadOnly(vibeGrokChild, port);
        port.attemptHadNormalReply = true;
        port.appendAssistantChunkForTab(text);
        port.observedGrokFinalAnswer = true;
        return port.settleInteractiveAttempt("grok");
      }
      const runner = uiSessionIdAtStart
        ? port.interactiveRunnerManager.getOrCreateGrokRunner({
            sessionId: uiSessionIdAtStart,
            configFingerprint: port.configFingerprint,
            command: port.commandForRunner,
            agentArgs: port.grokAgentArgs,
            cwd: grokCwd,
            thinkingMode: port.thinkingMode,
            interactiveMode: port.interactiveMode,
            model: port.selectedModel,
            localSessionId: resumeSessionId,
            ...(grokSandbox ? { sandboxProfile: grokSandbox.profile } : {}),
            ...(!vibeGrokChild && port.grokSandboxProfile ? { sandboxProfile: port.grokSandboxProfile } : {}),
          })
        : new GrokInteractiveRunner({
            command: port.commandForRunner,
            agentArgs: port.grokAgentArgs,
            cwd: grokCwd,
            thinkingMode: port.thinkingMode,
            model: port.selectedModel,
            localSessionId: null,
            ...(grokSandbox ? { sandboxProfile: grokSandbox.profile } : {}),
            ...(!vibeGrokChild && port.grokSandboxProfile ? { sandboxProfile: port.grokSandboxProfile } : {}),
          });
      runner.setLoopPeerMcp(port.loopPeerMcp);


      let flushingGrokStop = false;
      const canEmitGrokPresentation = (): boolean => {
        const entry = port.interactiveRunsByTabId.get(port.tabId);
        return Boolean(entry && entry.runId === port.runId && (!entry.stopped || flushingGrokStop));
      };
      try {
        port.setStopCurrentTurn(() => {
          flushingGrokStop = true;
          try {
            runner.cancelTurn();
          } finally {
            flushingGrokStop = false;
          }
        });
        port.syncInteractiveRunEntry(port.stopFn);
        const started = await runner.start({ requireResume });
        if (requireResume && started.acpSessionId !== resumeSessionId) {
          throw new Error("Grok 未恢复原子任务会话，已停止本轮执行。");
        }
        if (vibeGrokChild) {
          await verifyGrokVibeDelegationSend(vibeGrokChild, runner, port.isCurrentRunActive);
        }
        port.updateSessionForNewRun(started.acpSessionId);
        const uiSessionId = port.uiSessionId;
        if (previousSessionId && previousSessionId !== uiSessionId) {
          port.interactiveRunnerManager.detachRunner("grok", previousSessionId, runner);
        }
        if (uiSessionId && !vibeGrokChild) {
          port.interactiveRunnerManager.setRunner("grok", uiSessionId, runner, port.thinkingMode, port.interactiveMode, port.selectedModel, {
            configId: port.activeConfigId,
            configFingerprint: port.configFingerprint,
            command: port.commandForRunner,
            args: port.grokAgentArgs,
            cwd: grokCwd,
          });
        }
        port.syncInteractiveRunEntry(port.stopFn);
        if (vibeGrokChild) {
          vibeGrokChild.binding.onStarted();
        }
        let grokStopReason: string | null = null;
        let grokPromptCompleted = false;
        let lastGrokActivityAt = 0;
        const tracePresenter = createInteractiveTurnTracePresenter(port, canEmitGrokPresentation);
        const attemptPrompt = started.loopPeerAvailable
          ? appendLoopPeerCapabilityPrompt(port.attemptPrompt, LOOP_PEER_MCP_TOOL)
          : port.attemptPrompt;
        await runner.prompt(attemptPrompt, {
          onRequest: port.handleStructuredHumanInteractionRequest,
          onActivity: () => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            const now = Date.now();
            if (now - lastGrokActivityAt >= 1000) {
              lastGrokActivityAt = now;
              port.sendPanelMessage({ type: "runActivity", tabId: port.tabId });
            }
          },
          onTaskListUpdate: (items) => {
            if (port.isCurrentRunActive()) {
              port.sendPanelMessage({ type: "taskListUpdate", items, tabId: port.tabId });
            }
          },
          onTokenUsageUpdate: (update) => {
            if (!port.isCurrentRunActive()) {
              const currentTab = port.getConversationTabById(port.tabId);
              const currentSessionId = port.uiSessionId;
              if (!grokPromptCompleted
                || port.interactiveRunsByTabId.has(port.tabId)
                || currentTab?.cli !== "grok"
                || !currentSessionId
                || currentTab.sessionId !== currentSessionId
                || !port.interactiveRunnerManager.hasGrokRunner(currentSessionId, runner)) {
                return;
              }
            }
            port.sendPanelMessage({
              type: "contextTokenUsage",
              tabId: port.tabId,
              tokensInContextWindow: update.tokensInContextWindow,
              modelContextWindow: update.modelContextWindow,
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
            grokStopReason = stopReason;
          },
        });
        grokPromptCompleted = port.isCurrentRunActive();
        if (port.attemptHadNormalReply && isGrokCompletedStopReason(grokStopReason)) {
          port.observedGrokFinalAnswer = true;
        }
        return await port.settleInteractiveAttempt("grok");
      } finally {
        if (!runnerWasManaged) {
          const uiSessionId = port.uiSessionId;
          const retained = Boolean(
            uiSessionId
            && port.interactiveRunnerManager.hasGrokRunner(uiSessionId, runner)
          );
          if (!retained) {
            runner.dispose();
          }
        }
      }
    },
  };
}
