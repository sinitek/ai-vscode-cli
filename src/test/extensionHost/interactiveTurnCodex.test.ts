import test = require("node:test");
import assert = require("node:assert/strict");
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";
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
