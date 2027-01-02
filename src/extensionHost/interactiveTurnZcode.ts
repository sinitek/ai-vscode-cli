import { randomUUID } from "node:crypto";
import { ZcodeInteractiveRunner } from "../interactive/zcodeRunner";
import { isZcodeSessionId } from "../interactive/zcodeAppServerProtocol";
import { normalizeRawStreamContent } from "../promptRunState";
import { zcodeDelegationUnavailable } from "./zcodeDelegationTrustLaunch";
import type { ZcodeInteractiveLaunch } from "./zcodeInteractiveLaunch";
import { resolveInteractiveTurnMappedSessionId, type InteractiveTurnAttemptPort, type InteractiveTurnStrategy } from "./interactiveTurnStrategy";
import { assertVibeNativeTargetCurrent, assertVibeNativeThinkingAvailable, publishVibeDelegationNativeOptions, requestedVibeNativeThinking, verifyVibeDelegationNativeSend, type VibeNativeOptions } from "./vibeDelegationNativeOptions";

function isRealTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function createZcodeRunnerOwnershipError(): Error {
  return Object.assign(new Error("ZCode 启动期间，当前运行已失效或运行器已被替换。"), { code: "RUNNER_DISPOSED" });
}

export function createZcodeInteractiveTurnStrategy(): InteractiveTurnStrategy {
  return {
    async runAttempt(port: InteractiveTurnAttemptPort) {
      const launch = port.zcodeLaunch;
      if (!launch) {
        throw new Error("ZCode interactive launch is not prepared.");
      }
      const cwd = port.cwd ?? process.cwd();
      const uiSessionIdAtStart = port.uiSessionId;
      const previousSessionId = uiSessionIdAtStart;
      const mappedSessionId = resolveInteractiveTurnMappedSessionId(port);
      const resumeSessionId = isZcodeSessionId(mappedSessionId) ? mappedSessionId : null;
      const model = port.zcodeModelWire ?? launch.modelRef;
      const peerMcp = port.loopPeerMcp;
      const nativeTurn = port.vibeNativeTurn;
      const child = nativeTurn?.child;
      assertVibeNativeTargetCurrent(nativeTurn, !port.originalSessionId && !previousSessionId && !resumeSessionId);
      if (launch.delegation) {
        const { delegation } = launch;
        if (!child || nativeTurn.profile.cli !== "zcode" || nativeTurn.profile.workspaceKey !== delegation.workspaceKey
          || nativeTurn.profile.configId !== delegation.configId || nativeTurn.profile.profileRevision !== delegation.profileRevision
          || (child.model !== null && child.model !== delegation.model)
          || (child.thinkingMode !== null && child.thinkingMode !== delegation.thoughtLevel)
          || model !== delegation.modelWire || !port.isCurrentRunActive()) throw zcodeDelegationUnavailable();
        const runner = new ZcodeInteractiveRunner({
          command: port.commandForRunner, cwd, model, thinkingMode: delegation.thoughtLevel,
          modeId: launch.modeId, delegation,
        });
        try {
          port.setStopCurrentTurn(() => runner.cancelTurn());
          port.syncInteractiveRunEntry(port.stopFn);
          await runner.start();
          assertVibeNativeTargetCurrent(nativeTurn, port.isCurrentRunActive());
          await runner.verifyDelegationBeforeSend();
          assertVibeNativeTargetCurrent(nativeTurn, port.isCurrentRunActive());
          // The owned MCP process and its draft preview cover one source.
          // ZCode cannot attest the complete set of sources before first turn.
          throw zcodeDelegationUnavailable();
        } finally {
          await runner.dispose();
        }
      }
      const thinkingValue = child ? null : launch.thinkingValue;
      const runnerConfigFingerprint = peerMcp ? `${port.configFingerprint ?? ""}:loop-peer:${randomUUID()}` : port.configFingerprint;
      const runner = uiSessionIdAtStart
        ? port.interactiveRunnerManager.getOrCreateZcodeRunner({
          sessionId: uiSessionIdAtStart,
          configFingerprint: runnerConfigFingerprint,
          command: port.commandForRunner,
          agentArgs: launch.agentArgs,
          cwd,
          thinkingMode: port.thinkingMode,
          thinkingValue,
          interactiveMode: port.interactiveMode,
          model,
          modeId: launch.modeId,
          localSessionId: peerMcp ? null : resumeSessionId,
          env: launch.env,
          loopPeerMcp: peerMcp,
        })
        : new ZcodeInteractiveRunner({
          command: port.commandForRunner,
          agentArgs: launch.agentArgs,
          cwd,
          model,
          thinkingMode: thinkingValue,
          modeId: launch.modeId,
          localSessionId: null,
          env: launch.env,
          loopPeerMcp: peerMcp,
        });
      let flushingZcodeStop = false;

      let stopped = false;
      let cancelWait!: (ready: false) => void;
      const stoppedWhileWaiting = new Promise<false>((resolve) => { cancelWait = resolve; });
      port.setStopCurrentTurn(() => {
        stopped = true;
        cancelWait(false);
        flushingZcodeStop = true;
        try {
          runner.cancelTurn();
        } finally {
          flushingZcodeStop = false;
        }
      });
      port.syncInteractiveRunEntry(port.stopFn);
      const ready = await Promise.race([
        port.interactiveRunnerManager.waitForPendingDisposal("zcode", uiSessionIdAtStart).then(() => true),
        stoppedWhileWaiting,
      ]).catch((error) => {
        if (stopped || !port.isCurrentRunActive()) return false;
        throw error;
      });
      if (!ready || stopped || !port.isCurrentRunActive()) {
        return "return";
      }
      const assertRunAndRunnerOwnership = (): void => {
        assertVibeNativeTargetCurrent(nativeTurn, port.isCurrentRunActive());
        if (!port.isCurrentRunActive()
          || (uiSessionIdAtStart && !port.interactiveRunnerManager.hasZcodeRunner(uiSessionIdAtStart, runner))) {
          throw createZcodeRunnerOwnershipError();
        }
      };
      assertRunAndRunnerOwnership();
      const started = await runner.start();
      assertVibeNativeTargetCurrent(nativeTurn, !started.resumed);
      assertRunAndRunnerOwnership();
      if (model) {
        await runner.setModel(model, thinkingValue);
      } else if (thinkingValue && runner.getSettings().thinkingOptions.includes(thinkingValue)) {
        await runner.setThoughtLevel(thinkingValue);
      }
      const readOptions = (): VibeNativeOptions | null => {
        const current = runner.getConfirmedSettings();
        return current && {
          model: current.model, modelOptions: current.modelOptions.map((value) => ({ value, label: value })),
          thinkingMode: current.thinking, thinkingLevels: current.thinkingOptions,
          thinkingStatus: current.thinkingAdvertisement ?? "unknown", modeId: current.modeId,
        };
      };
      if (nativeTurn && child) {
        await runner.refreshConfirmedSettings();
        assertRunAndRunnerOwnership();
        const requestedThinking = requestedVibeNativeThinking(nativeTurn);
        if (requestedThinking !== null) {
          assertVibeNativeThinkingAvailable(readOptions(), requestedThinking);
          await runner.setThoughtLevel(requestedThinking);
          await runner.refreshConfirmedSettings();
        }
      } else if (nativeTurn && !runner.getConfirmedSettings()) {
        await runner.refreshConfirmedSettings().catch(() => undefined);
      }
      assertRunAndRunnerOwnership();
      const settings = runner.getSettings();
      assertRunAndRunnerOwnership();
      port.updateSessionForNewRun(started.sessionId);
      const uiSessionId = port.uiSessionId;
      if (previousSessionId && previousSessionId !== uiSessionId) {
        port.interactiveRunnerManager.detachRunner("zcode", previousSessionId, runner);
      }
      if (uiSessionId) {
        port.interactiveRunnerManager.setRunner(
          "zcode",
          uiSessionId,
          runner,
          port.thinkingMode,
          port.interactiveMode,
          settings.model,
          {
            command: port.commandForRunner,
            configFingerprint: port.configFingerprint,
            args: launch.agentArgs,
            cwd,
            localSessionId: started.sessionId,
            env: launch.env,
          },
        );
      }
      const canPublishUsage = (): boolean => port.isCurrentRunActive()
        && (!port.uiSessionId || port.interactiveRunnerManager.hasZcodeRunner(port.uiSessionId, runner));
      if (started.usage && isRealTokenCount(started.usage.tokensInContextWindow) && canPublishUsage()) {
        port.sendPanelMessage({
          type: "contextTokenUsage",
          tabId: port.tabId,
          tokensInContextWindow: started.usage.tokensInContextWindow,
          modelContextWindow: started.usage.modelContextWindow,
          contextWindowSource: "zcode-projection",
        });
      }
      port.sendPanelMessage({
        type: "zcodeThinkingOptions",
        tabId: port.tabId,
        options: runner.getSettings().thinkingOptions,
        currentValue: runner.getSettings().thinking,
        modeId: runner.getSettings().modeId,
      });
      const zcodeToolMessageIds = new Map<string, string>();
      if (nativeTurn) {
        const session = { tabId: port.tabId, sessionId: started.sessionId, freshSession: !previousSessionId && !started.resumed };
        const tab = port.getConversationTabById(port.tabId);
        const isLive = () => Boolean(tab && port.getConversationTabById(port.tabId) === tab && tab.cli === "zcode"
          && tab.sessionId === uiSessionId && uiSessionId && runner.isReusable() && runner.getSessionId() === session.sessionId
          && port.interactiveRunnerManager.hasZcodeRunner(uiSessionId, runner));
        if (child) {
          // ZCode's approval modes leave project tools and plugins outside a write sandbox.
          await verifyVibeDelegationNativeSend(nativeTurn, session,
            () => isLive() && port.isCurrentRunActive() ? readOptions() : null, undefined);
        } else if (port.isCurrentRunActive()) {
          publishVibeDelegationNativeOptions(nativeTurn, session, runner, isLive, readOptions);
        }
      }
      peerMcp?.setAvailable(false);
      let result: Awaited<ReturnType<ZcodeInteractiveRunner["prompt"]>>;
      try {
        result = await runner.prompt(port.attemptPrompt, {
          onAssistantDelta: (text) => {
            if (port.isCurrentRunActive()) {
              port.appendAssistantChunkForTab(text);
            }
          },
          onThinkingDelta: (text) => {
            if (port.isCurrentRunActive()) {
              port.appendTraceMessageForTab(text, "thinking");
            }
          },
          onTrace: (text, _kind, meta) => {
            if (port.isCurrentRunActive()) {
              let id: string | undefined;
              if (meta?.toolCallId) {
                id = zcodeToolMessageIds.get(meta.toolCallId) ?? port.createMessageId();
                zcodeToolMessageIds.set(meta.toolCallId, id);
              }
              port.appendTraceMessageForTab(text, undefined, { id, merge: false });
            }
          },
          onEvent: (event) => {
            const entry = port.interactiveRunsByTabId.get(port.tabId);
            if (!port.isCurrentRunActive() && !(flushingZcodeStop && entry?.runId === port.runId)) {
              return;
            }
            const content = normalizeRawStreamContent(event);
            port.sendPanelMessage({
              type: "rawStreamDelta",
              content: content + (content.endsWith("\n") ? "" : "\n"),
              stream: "event",
              tabId: port.tabId,
            });
            port.appendDebugEvent(event);
          },
          onTokenUsageUpdate: (usage) => {
            if (!canPublishUsage()) return;
            port.sendPanelMessage({
              type: "contextTokenUsage",
              tabId: port.tabId,
              tokensInContextWindow: usage.tokensInContextWindow,
              modelContextWindow: usage.modelContextWindow,
              contextWindowSource: "zcode-projection",
            });
          },
          onActivity: () => {
            if (port.isCurrentRunActive()) {
              port.sendPanelMessage({ type: "runActivity", tabId: port.tabId });
            }
          },
          onTurnStarted: () => {
            if (peerMcp && port.isCurrentRunActive()) peerMcp.setAvailable(true);
          },
        });
      } finally {
        peerMcp?.setAvailable(false);
      }
      if (result.text.trim()) {
        port.attemptHadNormalReply = true;
      }
      port.observedZcodeFinalAnswer = true;
      return port.settleInteractiveAttempt("zcode");
    },
  };
}
