import test = require("node:test");
import assert = require("node:assert/strict");
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";
import type { CodexInteractiveRunner, CodexStreamHandlers } from "../../interactive/codexRunner";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const { createCodexInteractiveTurnStrategy } = require("../../extensionHost/interactiveTurnCodex") as typeof import("../../extensionHost/interactiveTurnCodex");

test("recovered Loop+ main turns use the tab session to keep their Codex runner registered", async () => {
  const originalThreadTurn = {
    threadId: "native-main-thread",
    codexConfigEvidence: { identity: "verified", provider: "openai" },
    preparePrompt: () => ({ prompt: "resume", commit: () => undefined, afterSend: () => undefined }),
  };
  const calls: string[] = [];
  const runner = {
    runStreamed: async (_prompt: string, _handlers: unknown, _observation: unknown, original: unknown) => {
      assert.equal(original, originalThreadTurn);
      calls.push("run");
    },
    stopAndRebuild: () => undefined,
    dispose: () => calls.push("dispose"),
    getThreadId: () => "native-main-thread",
  };
  const manager = {
    getOrCreateCodexRunner: (options: { sessionId: string; threadId: string; configFingerprint: string }) => {
      assert.equal(options.sessionId, "main-session");
      assert.equal(options.threadId, "native-main-thread");
      assert.equal(options.configFingerprint, "current-config");
      calls.push("managed");
      return runner;
    },
  };
  const port = {
    originalCodexThreadTurn: originalThreadTurn,
    loopPlusMain: { recovery: { threadId: "native-main-thread", canSend: () => true, afterSend: () => undefined } },
    cli: "codex", tabId: "main-tab", runId: "run", attemptPrompt: "resume", command: "codex", commandForRunner: "codex",
    args: [], grokAgentArgs: [], dshModelWire: null, dshLaunch: null, kimiModelWire: null, kimiLaunch: null,
    zcodeModelWire: null, zcodeLaunch: null, cwd: "/workspace", thinkingMode: "medium", interactiveMode: "coding",
    selectedModel: "gpt-6.2-sol-jw", activeConfigId: "main-config", configFingerprint: "current-config",
    claudeEntrypoint: undefined, isolateProjectInstructions: undefined, originalSessionId: "main-session", uiSessionId: null,
    stopFn: () => undefined, interactiveRunnerManager: manager, interactiveRunsByTabId: new Map(),
    attemptHadNormalReply: false, claudeSawAssistantText: false, claudeToolAfterAssistantText: false, claudeResultFailed: false,
    claudeSawSuccessfulResult: false, claudeSawEndTurn: false, observedCodexFinalAnswer: false,
    observedCodexPrimaryTurnCompleted: false, observedClaudeFinalAnswer: false, observedGrokFinalAnswer: false,
    observedDshFinalAnswer: false, observedKimiFinalAnswer: false, observedZcodeFinalAnswer: false,
    settleInteractiveAttempt: async () => "return" as const,
    appendAssistantChunkForTab: () => undefined, appendTraceMessageForTab: () => undefined, appendDebugStdout: () => undefined,
    appendTraceLog: () => undefined, appendDebugEvent: () => undefined, appendSystemMessageForTab: () => undefined,
    sendPanelMessage: () => undefined, updateSessionForNewRun: () => undefined, syncInteractiveRunEntry: () => undefined,
    isCurrentRunActive: () => true, setStopCurrentTurn: () => undefined, updateProcessTitle: () => undefined,
    updateSubagentProgress: () => undefined, handleStructuredHumanInteractionRequest: async () => null,
    canHandleStructuredHumanInteractionRequest: () => false, resolveInteractiveMappedId: () => "native-main-thread",
    resolveCodexInteractiveSelection: () => ({ configId: "main-config", model: "gpt-6.2-sol-jw" }),
    getConversationTabById: () => ({ cli: "codex", sessionId: "main-session" }), createMessageId: () => "message",
    logInfo: () => undefined, t: (key: string) => key,
  } as unknown as InteractiveTurnAttemptPort;

  await createCodexInteractiveTurnStrategy().runAttempt(port);
  assert.deepEqual(calls, ["managed", "run"]);
});

test("Codex Vibe commits the new native ID only after authorized dispatch", async t => {
  for (const change of ["none", "tab-during-check", "model", "effort", "existing-session"] as const) {
    await t.test(change, async () => {
      const tab = { cli: "codex" as const, sessionId: change === "existing-session" ? "parent-thread" : null as string | null };
      let activeTab = tab;
      const calls: string[] = [];
      const port = {
        vibeCodexChild: {
          async beforeSend(effective: { nativeSessionId?: string }) {
            assert.equal(tab.sessionId, null);
            assert.equal(effective.nativeSessionId, "new-thread");
            calls.push("authorize");
            if (change === "tab-during-check") activeTab = { ...tab };
          },
          onSent() { assert.equal(tab.sessionId, "new-thread"); calls.push("sent"); },
        },
        cli: "codex", tabId: "child-tab", runId: "child-run", attemptPrompt: "子任务正文",
        activeConfigId: "active-profile", selectedModel: "selected-model", thinkingMode: "off", uiSessionId: null,
        interactiveRunnerManager: { getOrCreateCodexRunner: () => assert.fail("不应复用共享 runner") },
        getConversationTabById: () => activeTab,
        resolveInteractiveMappedId: () => null,
        resolveCodexInteractiveSelection: () => null,
        updateProcessTitle: () => undefined,
        updateSessionForNewRun: (id: string) => { tab.sessionId = id; calls.push("adopt"); },
        syncInteractiveRunEntry: () => undefined,
        isCurrentRunActive: () => true,
        canHandleStructuredHumanInteractionRequest: () => false,
        setStopCurrentTurn: () => undefined,
        setPromptAppender: (append: unknown) => assert.equal(append, undefined),
        settleInteractiveAttempt: async () => "return" as const,
        logInfo: () => undefined,
      } as unknown as InteractiveTurnAttemptPort;
      const strategy = createCodexInteractiveTurnStrategy(options => {
        assert.equal(options.threadId, null);
        assert.equal(options.model, "selected-model");
        return {
          async runStreamed(prompt: string, handlers: CodexStreamHandlers) {
            assert.equal(prompt, "子任务正文");
            handlers.onThreadId("new-thread");
            assert.equal(calls.length, 0);
            await options.vibeChild!.beforeSend({
              model: change === "model" ? "other-model" : "selected-model",
              thinkingMode: change === "effort" ? "low" : "off",
            });
            calls.push("dispatch");
            options.vibeChild!.onSent();
          },
          getThreadId: () => "new-thread",
          disposeVibeChild: async () => { calls.push("dispose"); },
        } as unknown as CodexInteractiveRunner;
      });

      if (change === "none") {
        assert.equal(await strategy.runAttempt(port), "return");
        assert.deepEqual(calls, ["authorize", "dispatch", "adopt", "sent", "dispose"]);
      } else {
        const code = change === "model" || change === "effort" ? "INVALID_OPTION" : "STALE_OPTIONS";
        await assert.rejects(strategy.runAttempt(port), { code });
        assert.equal(tab.sessionId, change === "existing-session" ? "parent-thread" : null);
        assert.ok(!calls.includes("dispatch"));
      }
    });
  }
});
