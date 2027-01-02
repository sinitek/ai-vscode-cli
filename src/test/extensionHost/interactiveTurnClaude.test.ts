import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import { ClaudeInteractiveRunner, type ClaudeStreamHandlers } from "../../interactive/claudeRunner";
import type { ClaudeLoopPeerLaunch } from "../../interactive/claudeLoopPeer";
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";

installVscodeMock();

const { createClaudeInteractiveTurnStrategy } = require("../../extensionHost/interactiveTurnClaude") as typeof import("../../extensionHost/interactiveTurnClaude");

function createHarness(interactiveMode: "coding" | "plan" = "coding") {
  const prompts: string[] = [];
  const runners: ClaudeInteractiveRunner[] = [];
  let managedRunnerCalls = 0;
  let registeredRunnerCalls = 0;
  let disposed = 0;
  let availableFalseCalls = 0;
  const peer: ClaudeLoopPeerLaunch = {
    execute: () => ({ ok: true, result: { op: "list", peers: [] } }),
    isCurrent: () => true,
    setAvailable: available => { if (!available) availableFalseCalls += 1; },
    subscribeInboxWake: () => () => {},
    markInboxWakeDelivered: () => {},
  };
  const originalRunStreamed = ClaudeInteractiveRunner.prototype.runStreamed;
  const originalDisposeAndWait = ClaudeInteractiveRunner.prototype.disposeAndWait;
  ClaudeInteractiveRunner.prototype.runStreamed = async function (prompt: string, _handlers: ClaudeStreamHandlers) {
    prompts.push(prompt);
    runners.push(this);
  };
  ClaudeInteractiveRunner.prototype.disposeAndWait = async function () {
    disposed += 1;
    this.dispose();
  };
  const managedRunner = new ClaudeInteractiveRunner({
    command: "claude", args: [], thinkingMode: "medium", interactiveMode,
    sessionId: "cli-session",
  });
  const tab = { cli: "claude", sessionId: "ui-session" as string | null };
  const port = {
    cli: "claude", tabId: "tab-claude", runId: "run-1", uiSessionId: "ui-session", args: [],
    attemptPrompt: "完成子任务工作。", interactiveMode,
    interactiveRunsByTabId: new Map(),
    interactiveRunnerManager: {
      getOrCreateClaudeRunner: () => { managedRunnerCalls += 1; return managedRunner; },
      setRunner: () => { registeredRunnerCalls += 1; },
    },
    resolveInteractiveMappedId: () => "cli-session",
    isCurrentRunActive: () => true,
    getConversationTabById: (tabId: string) => tabId === "tab-claude" ? tab : null,
    setStopCurrentTurn: () => {}, syncInteractiveRunEntry: () => {},
    sendPanelMessage: () => {}, settleInteractiveAttempt: async () => "return",
    updateProcessTitle: () => {}, updateSessionForNewRun: () => {}, logInfo: () => {},
    claudeLoopPeer: peer,
  } as unknown as InteractiveTurnAttemptPort;
  return {
    port,
    prompts,
    runners,
    peer,
    restore: () => {
      ClaudeInteractiveRunner.prototype.runStreamed = originalRunStreamed;
      ClaudeInteractiveRunner.prototype.disposeAndWait = originalDisposeAndWait;
    },
    stats: () => ({ managedRunnerCalls, registeredRunnerCalls, disposed, availableFalseCalls }),
  };
}

test("uses an isolated resumed Claude runner and adds only the peer capability prompt", async () => {
  const harness = createHarness();
  try {
    await createClaudeInteractiveTurnStrategy().runAttempt(harness.port);
    assert.equal(harness.prompts.length, 1);
    assert.match(harness.prompts[0], /mcp__sinitek_loop_peer__exchange/u);
    assert.match(harness.prompts[0], /在开始工作、跨阶段和提交报告前/u);
    assert.equal((harness.runners[0] as unknown as { options: { sessionId: string | null; loopPeer?: ClaudeLoopPeerLaunch } }).options.sessionId, "cli-session");
    assert.equal((harness.runners[0] as unknown as { options: { loopPeer?: ClaudeLoopPeerLaunch } }).options.loopPeer, harness.peer);
    assert.deepEqual(harness.stats(), { managedRunnerCalls: 0, registeredRunnerCalls: 0, disposed: 1, availableFalseCalls: 0 });
  } finally {
    harness.restore();
  }
});

test("preserves plan permissions by withholding the peer tool", async () => {
  const harness = createHarness("plan");
  try {
    await createClaudeInteractiveTurnStrategy().runAttempt(harness.port);
    assert.doesNotMatch(harness.prompts[0], /mcp__sinitek_loop_peer__exchange/u);
    assert.equal((harness.runners[0] as unknown as { options: { loopPeer?: ClaudeLoopPeerLaunch } }).options.loopPeer, undefined);
    assert.deepEqual(harness.stats(), { managedRunnerCalls: 1, registeredRunnerCalls: 0, disposed: 0, availableFalseCalls: 1 });
  } finally {
    harness.restore();
  }
});
