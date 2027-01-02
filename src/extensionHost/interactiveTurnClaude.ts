import {
  ClaudeInteractiveRunner,
  isClaudeEndTurnStop,
  isClaudeFailedFinalResult,
  isClaudeSuccessfulFinalResult,
  isClaudeToolUseStop,
} from "../interactive/claudeRunner";
import { getErrorInfo, type ErrorInfo } from "../promptRetry";
import { normalizeRawStreamContent } from "../promptRunState";
import { isLocalSessionId } from "../interactive/sessionHistoryRepair";
import { LOOP_PEER_MCP_NAME, LOOP_PEER_MCP_TOOL } from "../loopPeerCommunication";
import { appendLoopPeerCapabilityPrompt } from "../loopPromptBuilders";
import type { ClaudeLoopPeerLaunch } from "../interactive/claudeLoopPeer";
import { resolveInteractiveTurnMappedSessionId, type InteractiveTurnAttemptPort, type InteractiveTurnStrategy } from "./interactiveTurnStrategy";
import { verifyClaudeVibeDelegationSend, createClaudeVibePermissionPolicy, type ClaudeVibeDelegationTurn } from "./vibeDelegationClaude";

function isClaudeSessionNotFoundErrorInfo(info: ErrorInfo): boolean {
  const combined = `${String(info.code ?? "")} ${String(info.message ?? "")}`.toLowerCase();
  return combined.includes("claude_session_not_found")
    || combined.includes("no conversation found with session id:");
}

export function createClaudeInteractiveTurnStrategy(): InteractiveTurnStrategy {
  return {
    async runAttempt(port: InteractiveTurnAttemptPort) {
      const claudePort = port as InteractiveTurnAttemptPort & {
        vibeClaudeTurn?: ClaudeVibeDelegationTurn;
        claudeLoopPeer?: ClaudeLoopPeerLaunch;
      };
      const vibeClaudeTurn = claudePort.vibeClaudeTurn;
      const vibeChild = vibeClaudeTurn?.child;
      const requestedLoopPeer = claudePort.claudeLoopPeer;
      const loopPeer = requestedLoopPeer && !vibeChild && port.interactiveMode !== "plan" ? requestedLoopPeer : undefined;
      if (requestedLoopPeer && !loopPeer) requestedLoopPeer.setAvailable(false);
      const vibePolicy = vibeClaudeTurn && vibeClaudeTurn.getBoundary()
        ? createClaudeVibePermissionPolicy(vibeClaudeTurn.getBoundary()!, port.cwd ?? process.cwd()) : undefined;
      if (vibeChild && !vibePolicy) {
        throw Object.assign(new Error("Claude 委派缺少可核实的原生权限边界。"), { code: "PERMISSION_UNAVAILABLE" });
      }
      const uiSessionIdAtStart = port.uiSessionId;
      const mappedSessionId = resolveInteractiveTurnMappedSessionId(port);
      const runnerWasManaged = Boolean(uiSessionIdAtStart && !loopPeer);
      let runner = uiSessionIdAtStart && !loopPeer
        ? port.interactiveRunnerManager.getOrCreateClaudeRunner({
            sessionId: uiSessionIdAtStart,
            configFingerprint: port.configFingerprint,
            mappedSessionId,
            command: port.commandForRunner,
            args: port.args,
            cwd: port.cwd ?? undefined,
            thinkingMode: port.thinkingMode,
            interactiveMode: port.interactiveMode,
            model: port.selectedModel,
            entrypoint: port.claudeEntrypoint,
            isolateProjectInstructions: port.isolateProjectInstructions,
          })
        : new ClaudeInteractiveRunner({
            command: port.commandForRunner,
            args: port.args,
            cwd: port.cwd ?? undefined,
            thinkingMode: port.thinkingMode,
            interactiveMode: port.interactiveMode,
            model: port.selectedModel,
            entrypoint: port.claudeEntrypoint,
            sessionId: loopPeer ? mappedSessionId : null,
            isolateProjectInstructions: port.isolateProjectInstructions,
            vibeChild: vibePolicy,
            loopPeer,
          });

      let vibeStarted = false;
      const runStreamHandlers = {
        onPromptSent: () => {
          if (vibeClaudeTurn && vibeChild && !vibeStarted) {
            vibeStarted = true;
            vibeChild.onStarted?.();
          }
        },
        onAssistantDelta: (chunk: string) => {
          if (!port.isCurrentRunActive()) {
            return;
          }
          if (chunk.trim().length > 0) {
            port.attemptHadNormalReply = true;
            port.claudeSawAssistantText = true;
            port.claudeToolAfterAssistantText = false;
          }
          port.appendAssistantChunkForTab(chunk);
          port.appendDebugStdout(chunk);
        },
        onTrace: (content: string, kind?: "thinking" | "normal" | "tool-use", meta?: { merge?: boolean }) => {
          if (!port.isCurrentRunActive()) {
            return;
          }
          if (kind === "tool-use") {
            port.claudeToolAfterAssistantText = true;
            port.claudeSawEndTurn = false;
          }
          if (content.trim().length > 0 && kind !== "thinking") {
            port.attemptHadNormalReply = true;
          }
          port.appendTraceMessageForTab(content, kind, {
            ...meta,
            forceTraceBubble: kind === "thinking",
          });
          port.appendTraceLog(content);
        },
        onEvent: (event: unknown) => {
          if (!port.isCurrentRunActive()) {
            return;
          }
          if (isClaudeFailedFinalResult(event)) {
            port.claudeResultFailed = true;
          }
          if (isClaudeSuccessfulFinalResult(event)) {
            port.claudeSawSuccessfulResult = true;
          }
          if (isClaudeEndTurnStop(event)) {
            port.claudeSawEndTurn = true;
          }
          if (isClaudeToolUseStop(event)) {
            port.claudeToolAfterAssistantText = true;
            port.claudeSawEndTurn = false;
          }
          port.sendPanelMessage({ type: "rawStreamDelta", content: normalizeRawStreamContent(event) + (String(normalizeRawStreamContent(event)).endsWith("\n") ? "" : "\n"), stream: "event", tabId: port.tabId });
          port.appendDebugEvent(event);
        },
        onTaskListUpdate: (items: { text: string; done: boolean }[]) => {
          if (!port.isCurrentRunActive()) {
            return;
          }
          port.sendPanelMessage({ type: "taskListUpdate", items, tabId: port.tabId });
        },
        onSessionId: (newSessionId: string) => {
          port.updateProcessTitle(port.cli, newSessionId);
          port.updateSessionForNewRun(newSessionId);
          const uiSessionId = port.uiSessionId;
          const mappedSessionId = uiSessionId ? port.resolveInteractiveMappedId("claude", uiSessionId) : null;
          void port.logInfo("runPrompt-interactive-claude-session", {
            cli: port.cli,
            sessionId: uiSessionId,
            newSessionId,
            originalSessionId: port.originalSessionId,
            tabId: port.tabId,
            callbackSessionIsLocal: newSessionId.startsWith("local_"),
            uiSessionIsLocal: uiSessionId?.startsWith("local_") === true,
            uiSessionMatchesCallback: uiSessionId === newSessionId,
            mappedSessionMatchesCallback: mappedSessionId === newSessionId,
            tabSessionMatchesUi: port.getConversationTabById(port.tabId)?.sessionId === uiSessionId,
          });
          retainClaudeRunner();
          port.syncInteractiveRunEntry();
        },
      };

      const retainClaudeRunner = (): void => {
        if (loopPeer) return;
        const uiSessionId = port.uiSessionId;
        if (!uiSessionId) {
          return;
        }
        port.interactiveRunnerManager.setRunner("claude", uiSessionId, runner, port.thinkingMode, port.interactiveMode, port.selectedModel, {
          command: port.commandForRunner,
          configFingerprint: port.configFingerprint,
          args: port.args,
          cwd: port.cwd ?? undefined,
          entrypoint: port.claudeEntrypoint,
          isolateProjectInstructions: port.isolateProjectInstructions === true,
        });
      };

      const runClaudeTurn = async (): Promise<void> => {
        const turnRunner = runner;
        let acceptingEvents = true;
        let boundUiSessionId = port.uiSessionId;
        let boundTabSessionId = port.getConversationTabById(port.tabId)?.sessionId;
        const isBound = (): boolean => {
          const tab = port.getConversationTabById(port.tabId);
          const bindingMatchesSnapshot = tab?.sessionId === boundTabSessionId
            && port.uiSessionId === boundUiSessionId;
          const currentTabSessionId = tab?.sessionId;
          const activeRun = port.interactiveRunsByTabId.get(port.tabId);
          const isLocalDraftPromotion = boundUiSessionId === null
            && boundTabSessionId === null
            && typeof currentTabSessionId === "string"
            && isLocalSessionId(currentTabSessionId)
            && port.uiSessionId === currentTabSessionId
            && activeRun?.runId === port.runId
            && activeRun.sessionId === currentTabSessionId;
          return acceptingEvents
            && runner === turnRunner
            && port.isCurrentRunActive()
            && Boolean(tab && (tab.cli === undefined || tab.cli === "claude"))
            && (bindingMatchesSnapshot || isLocalDraftPromotion);
        };
        try {
          const attemptPrompt = loopPeer
            ? appendLoopPeerCapabilityPrompt(port.attemptPrompt, `mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`)
            : port.attemptPrompt;
          await turnRunner.runStreamed(attemptPrompt, {
            ...runStreamHandlers,
            onSessionId: (sessionId) => {
              if (!isBound()) {
                return;
              }
              runStreamHandlers.onSessionId(sessionId);
              boundUiSessionId = port.uiSessionId;
              boundTabSessionId = port.getConversationTabById(port.tabId)?.sessionId;
            },
            onTokenUsageUpdate: (update) => {
              if (!isBound() || !boundUiSessionId || port.getConversationTabById(port.tabId)?.cli !== "claude"
                || turnRunner.getSessionId() !== update.sessionId
                || (port.resolveInteractiveMappedId("claude", boundUiSessionId) ?? boundUiSessionId) !== update.sessionId) {
                return;
              }
              port.sendPanelMessage({
                type: "contextTokenUsage",
                tabId: port.tabId,
                tokensInContextWindow: update.tokensInContextWindow,
                modelContextWindow: update.modelContextWindow,
                ...(update.contextWindowSource ? { contextWindowSource: update.contextWindowSource } : {}),
              });
            },
          });
        } finally {
          acceptingEvents = false;
        }
      };

      try {
        port.setStopCurrentTurn(() => runner.stopAndRebuild());
        port.syncInteractiveRunEntry(port.stopFn);
        if (vibeClaudeTurn && vibeChild) {
          const prepared = await runner.prepareVibeChildSession();
          await verifyClaudeVibeDelegationSend(vibeClaudeTurn, runner, {
            sessionId: prepared.sessionId,
            freshSession: true,
          });
        }
        try {
          await runClaudeTurn();
        } catch (error) {
          const info = getErrorInfo(error);
          const uiSessionId = port.uiSessionId;
          if (!vibeChild && uiSessionId && isClaudeSessionNotFoundErrorInfo(info)) {
            port.appendSystemMessageForTab(port.t("claude.sessionResetRetry"));
            void port.logInfo("runPrompt-interactive-claude-session-reset-retry", {
              cli: port.cli,
              sessionId: uiSessionId,
              mappedSessionId,
              error: info.message,
              errorCode: info.code,
              tabId: port.tabId,
            });
            runner.dispose();
            runner = new ClaudeInteractiveRunner({
              command: port.commandForRunner,
              args: port.args,
              cwd: port.cwd ?? undefined,
              thinkingMode: port.thinkingMode,
              interactiveMode: port.interactiveMode,
              model: port.selectedModel,
              entrypoint: port.claudeEntrypoint,
              sessionId: null,
              isolateProjectInstructions: port.isolateProjectInstructions,
              vibeChild: vibePolicy,
              loopPeer,
            });
            retainClaudeRunner();
            port.setStopCurrentTurn(() => runner.stopAndRebuild());
            port.syncInteractiveRunEntry(port.stopFn);
            port.claudeSawAssistantText = false;
            port.claudeToolAfterAssistantText = false;
            port.claudeResultFailed = false;
            port.claudeSawSuccessfulResult = false;
            port.claudeSawEndTurn = false;
            await runClaudeTurn();
          } else {
            throw error;
          }
        }
        if (
          !port.claudeResultFailed
          && port.claudeSawAssistantText
          && !port.claudeToolAfterAssistantText
          && (port.claudeSawSuccessfulResult || port.claudeSawEndTurn)
        ) {
          port.observedClaudeFinalAnswer = true;
        }
        return await port.settleInteractiveAttempt("claude");
      } finally {
        if (loopPeer) {
          await runner.disposeAndWait();
        } else if (vibeChild) {
          await runner.disposeAndWait().catch(() => {
            throw Object.assign(new Error("无法确认 Claude 委派进程已退出。"), { code: "CHILD_RELEASE_FAILED" });
          });
        } else if (!runnerWasManaged) {
          const sessionId = runner.getSessionId();
          const retained = Boolean(
            sessionId
            && port.interactiveRunnerManager.hasClaudeRunner?.(sessionId, runner)
          );
          if (!retained) {
            runner.dispose();
          }
        }
      }
    },
  };
}
