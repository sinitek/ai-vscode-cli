import {
  isKimiCompletedStopReason,
  readKimiCompactionUpdate,
  resolveKimiHostResumeId,
} from "../interactive/kimiAppServerProtocol";
import { KimiInteractiveRunner } from "../interactive/kimiRunner";
import { appendKimiLoopPeerCapabilityPrompt } from "../interactive/kimiLoopPeer";
import type { KimiInteractiveLaunch } from "./kimiInteractiveLaunch";
import { createInteractiveTurnTracePresenter } from "./interactiveTurnTracePresenter";
import { resolveInteractiveTurnMappedSessionId, type InteractiveTurnAttemptPort, type InteractiveTurnStrategy } from "./interactiveTurnStrategy";
import { assertVibeNativeTargetCurrent, assertVibeNativeThinkingAvailable, publishVibeDelegationNativeOptions, requestedVibeNativeThinking, verifyVibeDelegationNativeSend, type VibeNativeOptions } from "./vibeDelegationNativeOptions";

function isRealTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function createKimiCodeInteractiveTurnStrategy(): InteractiveTurnStrategy {
  return {
    async runAttempt(port: InteractiveTurnAttemptPort) {
      const launch = port.kimiLaunch;
      if (!launch) {
        throw new Error("Kimi Code interactive launch is not prepared.");
      }
      const cwd = port.cwd ?? process.cwd();
      const uiSessionIdAtStart = port.uiSessionId;
      const runnerWasManaged = Boolean(uiSessionIdAtStart);
      const previousSessionId = uiSessionIdAtStart;
      const mappedSessionId = resolveInteractiveTurnMappedSessionId(port);
      const resumeSessionId = resolveKimiHostResumeId(uiSessionIdAtStart, mappedSessionId);
      const confirmedSessionId = { value: resumeSessionId };
      const requireResume = resumeSessionId !== null;
      port.observedKimiFinalAnswer = false;
      const model = port.kimiModelWire ?? launch.modelAlias;
      const nativeTurn = port.vibeNativeTurn;
      const child = nativeTurn?.child;
      assertVibeNativeTargetCurrent(nativeTurn, !port.originalSessionId && !previousSessionId && !requireResume);
      const thinkingValue = child ? null : launch.thinkingValue;
      const loopPeerMcp = child ? undefined : port.loopPeerMcp;
      const runner = uiSessionIdAtStart
        ? port.interactiveRunnerManager.getOrCreateKimiCodeRunner({
          sessionId: uiSessionIdAtStart,
          configFingerprint: port.configFingerprint,
          command: port.commandForRunner,
          agentArgs: launch.agentArgs,
          cwd,
          thinkingMode: port.thinkingMode,
          thinkingValue,
          interactiveMode: port.interactiveMode,
          model,
          modeId: launch.modeId,
          localSessionId: resumeSessionId,
          env: launch.env,
        })
        : new KimiInteractiveRunner({
          command: port.commandForRunner,
          agentArgs: launch.agentArgs,
          cwd,
          model,
          thinkingMode: thinkingValue,
          modeId: launch.modeId,
          localSessionId: null,
          env: launch.env,
        });


      let flushingKimiStop = false;
      let kimiPromptCompleted = false;
      const canEmitKimiPresentation = (): boolean => {
        const entry = port.interactiveRunsByTabId.get(port.tabId);
        return Boolean(entry && entry.runId === port.runId && (!entry.stopped || flushingKimiStop));
      };
      const canEmitKimiSettledNotification = (): boolean => {
        const entry = port.interactiveRunsByTabId.get(port.tabId);
        if (entry && entry.runId !== port.runId) {
          return false;
        }
        const currentTab = port.getConversationTabById(port.tabId);
        return currentTab?.cli === "kimi-code"
          && currentTab.sessionId === port.uiSessionId
          && Boolean(confirmedSessionId.value)
          && port.interactiveRunnerManager.hasKimiCodeRunner(confirmedSessionId.value as string, runner);
      };
      try {
        port.setStopCurrentTurn(() => {
          flushingKimiStop = true;
          try {
            runner.cancelTurn();
          } finally {
            flushingKimiStop = false;
          }
        });
        port.syncInteractiveRunEntry(port.stopFn);
        const started = await runner.start({ requireResume, loopPeerMcp });
        assertVibeNativeTargetCurrent(nativeTurn, !started.resumed && port.isCurrentRunActive());
        if (model) {
          await runner.setModel(model);
        }
        const readOptions = (): VibeNativeOptions => {
          const current = runner.getConfigSnapshot();
          return {
            model: current.model, modelOptions: current.modelOptions.map((value) => ({ value, label: value })),
            thinkingMode: current.thinking, thinkingLevels: current.thinkingOptions,
            thinkingStatus: runner.getThinkingAdvertisement(), modeId: current.modeId,
          };
        };
        const requestedThinking = nativeTurn && child ? requestedVibeNativeThinking(nativeTurn) : thinkingValue;
        assertVibeNativeTargetCurrent(nativeTurn, port.isCurrentRunActive());
        if (requestedThinking !== null) {
          if (child) {
            assertVibeNativeThinkingAvailable(readOptions(), requestedThinking);
            await runner.setThinkingMode(requestedThinking);
          } else if (runner.getConfigSnapshot().thinkingOptions.includes(requestedThinking)) {
            await runner.setThinkingMode(requestedThinking);
          }
        }
        assertVibeNativeTargetCurrent(nativeTurn, port.isCurrentRunActive());
        port.updateSessionForNewRun(started.acpSessionId);
        confirmedSessionId.value = started.acpSessionId;
        const uiSessionId = port.uiSessionId;
        if (previousSessionId && previousSessionId !== uiSessionId) {
          port.interactiveRunnerManager.detachRunner("kimi-code", previousSessionId, runner);
        }
        const snapshot = runner.getConfigSnapshot();
        if (uiSessionId) {
          port.interactiveRunnerManager.setRunner(
            "kimi-code",
            uiSessionId,
            runner,
            confirmedThinkingMode(snapshot.thinking, port.thinkingMode),
            port.interactiveMode,
            snapshot.model,
            {
              command: port.commandForRunner,
              configFingerprint: port.configFingerprint,
              args: launch.agentArgs,
              cwd,
              // Remember the ACP id so the next turn reuses this process.
              localSessionId: started.acpSessionId,
              env: launch.env,
            },
          );
        }
        port.syncInteractiveRunEntry(port.stopFn);
        if (port.isCurrentRunActive()) {
          port.sendPanelMessage({
            type: "kimiThinkingOptions",
            tabId: port.tabId,
            options: snapshot.thinkingOptions,
            currentValue: snapshot.thinking,
            modeId: snapshot.modeId,
          });
        }
        let kimiStopReason: string | null = null;
        let lastKimiActivityAt = 0;
        const loopPeerAvailable = loopPeerMcp?.isDiscovered() === true && port.isCurrentRunActive();
        loopPeerMcp?.setAvailable(loopPeerAvailable);
        const tracePresenter = createInteractiveTurnTracePresenter(port, canEmitKimiPresentation);
        if (nativeTurn) {
          const session = { tabId: port.tabId, sessionId: started.acpSessionId, freshSession: !previousSessionId && !started.resumed };
          const tab = port.getConversationTabById(port.tabId);
          const isLive = () => Boolean(tab && port.getConversationTabById(port.tabId) === tab && tab.cli === "kimi-code"
            && tab.sessionId === uiSessionId && uiSessionId && runner.isReusable()
            && runner.getSessionInfo()?.acpSessionId === session.sessionId
            && port.interactiveRunnerManager.hasKimiCodeRunner(uiSessionId, runner));
          if (child) {
            // ACP request handlers see approval requests, while Kimi's own policy can allow writes.
            await verifyVibeDelegationNativeSend(nativeTurn, session,
              () => isLive() && port.isCurrentRunActive() ? readOptions() : null, undefined);
          } else if (port.isCurrentRunActive()) {
            publishVibeDelegationNativeOptions(nativeTurn, session, runner, isLive, readOptions);
          }
        }
        const promptPromise = runner.prompt(
          loopPeerAvailable ? appendKimiLoopPeerCapabilityPrompt(port.attemptPrompt) : port.attemptPrompt,
          {
          onRequest: async () => null,
          onTaskListUpdate: (items) => {
            if (canEmitKimiPresentation()) {
              port.sendPanelMessage({ type: "taskListUpdate", items, tabId: port.tabId });
            }
          },
          onActivity: () => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            if (loopPeerAvailable) port.setPromptAppenderReady?.(true);
            const now = Date.now();
            if (now - lastKimiActivityAt >= 1000) {
              lastKimiActivityAt = now;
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
              if (!kimiPromptCompleted
                || port.interactiveRunsByTabId.has(port.tabId)
                || currentTab?.cli !== "kimi-code"
                || !currentSessionId
                || currentTab.sessionId !== currentSessionId
                || !port.interactiveRunnerManager.hasKimiCodeRunner(currentSessionId, runner)) {
                return;
              }
            }
            port.sendPanelMessage({
              type: "contextTokenUsage",
              tabId: port.tabId,
              tokensInContextWindow: update.tokensInContextWindow,
              modelContextWindow: update.modelContextWindow,
              // ACP 的 usage_update.size 来自模型目录里配置声明的 max_context_size，
              // 是配置真值而不是适配器 fallback（DSH 的 adapter-fallback 语义不变）。
              contextWindowSource: "kimi-config-window",
            });
          },
          onAssistantDelta: (chunk) => {
            if (!port.isCurrentRunActive() || !chunk) {
              return;
            }
            const compaction = readKimiCompactionUpdate(chunk);
            if (compaction) {
              port.sendPanelMessage({ type: "kimiCompactionUpdate", tabId: port.tabId, status: compaction.status });
              port.appendTraceMessageForTab(chunk, "normal", { merge: false });
              port.appendTraceLog(chunk);
              return;
            }
            if (chunk.trim()) {
              port.attemptHadNormalReply = true;
            }
            port.appendAssistantChunkForTab(chunk);
            port.appendDebugStdout(chunk);
          },
          onCompactionUpdate: (update) => {
            if (canEmitKimiPresentation() || canEmitKimiSettledNotification()) {
              port.sendPanelMessage({ type: "kimiCompactionUpdate", tabId: port.tabId, status: update.status });
              port.appendTraceMessageForTab(update.text, "normal", { merge: false });
              port.appendTraceLog(update.text);
            }
          },
          onTrace: tracePresenter.onTrace,
          onEvent: tracePresenter.onEvent,
          onModeUpdate: (modeId) => {
            if (!canEmitKimiPresentation()) {
              return;
            }
            port.sendPanelMessage({ type: "kimiModeUpdate", tabId: port.tabId, modeId });
          },
          onComplete: ({ stopReason }) => {
            port.setPromptAppenderReady?.(false);
            if (!port.isCurrentRunActive()) {
              return;
            }
            kimiStopReason = stopReason;
          },
          },
        );
        if (loopPeerAvailable) {
          port.setPromptAppender?.(async (prompt, imagePaths, onAccepted, verifyBeforeSend) => {
            if (!port.isCurrentRunActive() || !runner.isReusable()) {
              throw new Error("Kimi Code 当前回合已结束，成员提醒未送达。");
            }
            if (imagePaths.length > 0) {
              throw new Error("Kimi Code 成员提醒只支持文本，当前消息未送达。");
            }
            verifyBeforeSend?.();
            if (!await runner.steer(prompt)) {
              throw new Error("Kimi Code 未确认将成员提醒注入当前回合。");
            }
            onAccepted();
          });
        }
        try {
          await promptPromise;
        } finally {
          port.setPromptAppender?.(undefined);
          port.setPromptAppenderReady?.(false);
          loopPeerMcp?.setAvailable(false);
        }
        kimiPromptCompleted = port.isCurrentRunActive();
        if (port.attemptHadNormalReply && isKimiCompletedStopReason(kimiStopReason)) {
          port.observedKimiFinalAnswer = true;
        }
        return await port.settleInteractiveAttempt("kimi-code");
      } finally {
        if (!runnerWasManaged) {
          const uiSessionId = port.uiSessionId;
          const retained = Boolean(
            uiSessionId
            && port.interactiveRunnerManager.hasKimiCodeRunner(uiSessionId, runner)
          );
          if (!retained) {
            runner.dispose();
          }
        }
      }
    },
  };
}

function confirmedThinkingMode(
  confirmed: string | null,
  requested: InteractiveTurnAttemptPort["thinkingMode"],
): InteractiveTurnAttemptPort["thinkingMode"] {
  if (confirmed && confirmed !== "off") {
    return confirmed as InteractiveTurnAttemptPort["thinkingMode"];
  }
  return requested;
}
