import { normalizeRawStreamContent } from "../promptRunState";
import { extractTaskListItemsFromForwardedCodexEvent } from "../interactive/codexAppServerProtocol";
import { CodexInteractiveRunner, type CodexRunnerOptions, type CodexStreamHandlers } from "../interactive/codexRunner";
import { isCodexRetryProgressTraceKind, mapCodexReasoningEffort } from "../interactive/codexRunnerRuntime";
import { decideCodexThreadForSelection, normalizeCodexRunSelection } from "../interactive/codexThreadSelection";
import { isLocalSessionId } from "../interactive/sessionHistoryRepair";
import type { InteractiveTurnAttemptPort, InteractiveTurnStrategy } from "./interactiveTurnStrategy";

export function createCodexInteractiveTurnStrategy(
  createRunner: (options: CodexRunnerOptions) => CodexInteractiveRunner = options => new CodexInteractiveRunner(options),
): InteractiveTurnStrategy {
  return {
    async runAttempt(port: InteractiveTurnAttemptPort) {
      const uiSessionIdAtStart = port.uiSessionId;
      const currentTab = port.getConversationTabById(port.tabId);
      const tabSessionId = currentTab?.cli === port.cli && typeof currentTab.sessionId === "string"
        && currentTab.sessionId.trim() ? currentTab.sessionId : null;
      const sessionIdAtStart = tabSessionId ?? uiSessionIdAtStart;
      const originalThreadTurn = port.originalCodexThreadTurn;
      const mappedThreadId = sessionIdAtStart
        ? port.resolveInteractiveMappedId(port.cli, sessionIdAtStart)
        : null;
      const nextSelection = normalizeCodexRunSelection({
        configId: port.activeConfigId,
        model: port.selectedModel,
      });
      const child = port.vibeCodexChild;
      const peerMcp = child || originalThreadTurn || port.loopPlusMain || port.loopPlusReviewBinding ? undefined : port.loopPeerMcp;
      if (child && (!currentTab || currentTab.cli !== "codex" || !nextSelection.configId || originalThreadTurn
        || port.loopPlusMain || port.loopPlusReviewBinding || mappedThreadId
        || (sessionIdAtStart && !isLocalSessionId(sessionIdAtStart)))) {
        throw Object.assign(new Error("Codex 委派需要绑定当前档案的新子会话。"), { code: "STALE_OPTIONS" });
      }
      const threadDecision = originalThreadTurn ? {
        threadId: originalThreadTurn.threadId, freezePrevious: null, startedFreshForSelectionChange: false,
      } : decideCodexThreadForSelection({
        mappedThreadId,
        previousSelection: sessionIdAtStart
          ? port.interactiveRunnerManager.getCodexRunnerSelection(sessionIdAtStart)
            ?? port.resolveCodexInteractiveSelection(sessionIdAtStart)
          : null,
        nextSelection,
      });
      const recovery = port.loopPlusMain?.recovery;
      if (recovery && threadDecision.threadId !== recovery.threadId) return "return";
      if (threadDecision.startedFreshForSelectionChange) {
        void port.logInfo("runPrompt-interactive-codex-selection-new-thread", {
          cli: port.cli,
          sessionId: sessionIdAtStart,
          configFingerprint: port.configFingerprint,
          previousThreadId: mappedThreadId,
          configId: nextSelection.configId,
          model: nextSelection.model,
          tabId: port.tabId,
        });
      }
      // A recovered ordinary Loop+ main turn is still the owner of the native
      // thread used for review binding. Keep its runner registered after the
      // turn so a reviewer can verify that same connection across main turns.
      const runnerWasManaged = !child && !peerMcp && Boolean(sessionIdAtStart && (!originalThreadTurn || port.loopPlusMain || port.loopPlusReviewBinding));
      let childThreadId: string | null = null;
      const runner: CodexInteractiveRunner = runnerWasManaged && sessionIdAtStart
        ? port.interactiveRunnerManager.getOrCreateCodexRunner({
            sessionId: sessionIdAtStart,
            configFingerprint: port.configFingerprint,
            threadId: threadDecision.threadId,
            command: port.command,
            args: port.args,
            cwd: port.cwd ?? undefined,
            thinkingMode: port.thinkingMode,
            interactiveMode: port.interactiveMode,
            model: nextSelection.model,
            configId: nextSelection.configId,
          })
        : createRunner({
            configFingerprint: port.configFingerprint,
            command: port.command,
            args: port.args,
            cwd: port.cwd ?? undefined,
            thinkingMode: port.thinkingMode,
            interactiveMode: port.interactiveMode,
            model: nextSelection.model,
            threadId: child ? null : peerMcp ? threadDecision.threadId : originalThreadTurn?.threadId ?? null,
            loopPeerMcp: peerMcp,
            vibeChild: child && {
              beforeSend: async (effective) => {
                const assertThreadBinding = () => {
                  if (!port.isCurrentRunActive() || !childThreadId || runner.getThreadId() !== childThreadId
                    || port.getConversationTabById(port.tabId) !== currentTab || currentTab?.cli !== "codex"
                    || (currentTab.sessionId ?? null) !== tabSessionId) {
                    throw Object.assign(new Error("Codex 委派子会话已变化，任务正文未发送。"), { code: "STALE_OPTIONS" });
                  }
                  return childThreadId;
                };
                const nativeSessionId = assertThreadBinding();
                const thinkingMode = port.thinkingMode === "off" ? "off" : mapCodexReasoningEffort(port.thinkingMode);
                if (!effective.model.trim() || (nextSelection.model && effective.model !== nextSelection.model)
                  || effective.thinkingMode !== thinkingMode) {
                  throw Object.assign(new Error("Codex 子会话的实际模型或思考力度与本次选择不一致。"), { code: "INVALID_OPTION" });
                }
                const evidence = { ...effective, nativeSessionId };
                await child.beforeSend(evidence);
                assertThreadBinding();
              },
              onSent: () => {
                if (childThreadId) adoptThread(childThreadId);
                child.onSent();
              },
            },
          });

      const adoptThread = (threadId: string): void => {
        port.updateProcessTitle(port.cli, threadId);
        port.updateSessionForNewRun(threadId, {
          freezePrevious: threadDecision.freezePrevious,
          codexSelection: nextSelection,
        });
        const currentTabSessionId = port.getConversationTabById(port.tabId)?.sessionId;
        const uiSessionId = typeof currentTabSessionId === "string" && currentTabSessionId.trim()
          ? currentTabSessionId : port.uiSessionId;
        void port.logInfo("runPrompt-interactive-codex-thread", {
          cli: port.cli,
          sessionId: uiSessionId,
          threadId,
          replacedThreadId: threadDecision.freezePrevious,
          configId: nextSelection.configId,
          model: nextSelection.model,
          originalSessionId: port.originalSessionId,
          tabId: port.tabId,
        });
        if (uiSessionId && !child && !peerMcp) {
          port.interactiveRunnerManager.setRunner("codex", uiSessionId, runner, port.thinkingMode, port.interactiveMode, nextSelection.model, {
            configId: nextSelection.configId,
            command: port.command,
            configFingerprint: port.configFingerprint,
            args: port.args,
            cwd: port.cwd ?? undefined,
          });
        }
        port.syncInteractiveRunEntry();
      };

      try {
        port.setStopCurrentTurn(() => runner.stopAndRebuild());
        if (!child) port.setPromptAppender?.((prompt, imagePaths, onAccepted, verifyBeforeSend) =>
          runner.steer(prompt, imagePaths, onAccepted, verifyBeforeSend));
        port.syncInteractiveRunEntry(port.stopFn);
        const handlers: CodexStreamHandlers = {
          loopPlusMain: port.loopPlusMain,
          loopPlusReviewBinding: port.loopPlusReviewBinding,
          onAssistantDelta: (chunk, meta) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            if (meta?.kind === "thinking") {
              port.appendAssistantChunkForTab(chunk, "thinking", {
                reasoningItemId: meta.reasoningItemId,
              });
              port.appendDebugStdout(chunk);
              return;
            }
            if (chunk.trim().length > 0) {
              port.attemptHadNormalReply = true;
            }
            port.appendAssistantChunkForTab(chunk, undefined, {
              codexFinalAnswer: meta?.codexFinalAnswer === true,
              assistantItemId: meta?.assistantItemId,
              assistantItemIdentity: meta?.assistantItemIdentity,
              assistantItemSnapshot: meta?.assistantItemSnapshot,
            });
            if (meta?.codexFinalAnswer === true) {
              port.setPromptAppenderReady?.(false);
              port.observedCodexFinalAnswer = true;
            }
            port.appendDebugStdout(chunk);
          },
          onSubagentUpdate: (update) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            port.updateSubagentProgress({
              provider: "codex",
              id: update.threadId,
              agentName: update.agentName,
              status: update.status,
              delta: update.delta,
              error: update.error,
            });
          },
          onTrace: (content, kind, meta) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            if (content.trim().length > 0 && isCodexRetryProgressTraceKind(kind)) {
              port.attemptHadNormalReply = true;
            }
            port.appendTraceMessageForTab(content, kind === "thinking" ? "thinking" : undefined, meta);
            port.appendTraceLog(content);
          },
          onEvent: (event) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            port.sendPanelMessage({ type: "rawStreamDelta", content: normalizeRawStreamContent(event) + (String(normalizeRawStreamContent(event)).endsWith("\n") ? "" : "\n"), stream: "event", tabId: port.tabId });
            const eventTaskListItems = extractTaskListItemsFromForwardedCodexEvent(event, runner.getThreadId());
            if (eventTaskListItems.length) {
              port.sendPanelMessage({ type: "taskListUpdate", items: eventTaskListItems, tabId: port.tabId });
            }
            port.appendDebugEvent(event);
          },
          onTurnCompleted: () => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            port.setPromptAppenderReady?.(false);
            port.observedCodexPrimaryTurnCompleted = true;
          },
          onTurnStarted: () => {
            if (!child && port.isCurrentRunActive()) port.setPromptAppenderReady?.(true);
          },
          onTaskListUpdate: (items) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            port.sendPanelMessage({ type: "taskListUpdate", items, tabId: port.tabId });
          },
          onTokenUsageUpdate: (update) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            port.sendPanelMessage({
              type: "contextTokenUsage",
              tabId: port.tabId,
              tokensInContextWindow: update.tokensInContextWindow,
              modelContextWindow: update.modelContextWindow,
            });
          },
          onRequest: port.handleStructuredHumanInteractionRequest,
          requestUserInputEnabled: port.canHandleStructuredHumanInteractionRequest(),
          onThreadId: (threadId) => {
            if (!port.isCurrentRunActive()) {
              return;
            }
            if (child) {
              // Keep the draft Tab identity stable until native admission.
              childThreadId ??= threadId;
              return;
            }
            adoptThread(threadId);
          },
        };
        await runner.runStreamed(port.attemptPrompt, handlers, undefined, originalThreadTurn);
        return await port.settleInteractiveAttempt("codex");
      } finally {
        port.setPromptAppender?.();
        if (port.vibeCodexChild) {
          await runner.disposeVibeChild();
        } else if (peerMcp) {
          runner.dispose();
        } else if (!runnerWasManaged) {
          const localRunner = runner as CodexInteractiveRunner;
          const threadId = localRunner.getThreadId();
          const currentTabSessionId = port.getConversationTabById(port.tabId)?.sessionId;
          const registeredSessionId = typeof currentTabSessionId === "string" && currentTabSessionId.trim()
            ? currentTabSessionId : port.uiSessionId;
          if (originalThreadTurn || !threadId || !registeredSessionId
            || !port.interactiveRunnerManager.hasCodexRunner(registeredSessionId, localRunner)) {
            localRunner.dispose();
          }
        }
      }
    },
  };
}
