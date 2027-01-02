import assert = require("node:assert/strict");
import test = require("node:test");
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";
import type { ZcodeStreamHandlers } from "../../interactive/zcodeRunner";
import type { ZcodeContextUsage, ZcodeWireMessage } from "../../interactive/zcodeAppServerProtocol";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { createZcodeInteractiveTurnStrategy } = require("../../extensionHost/interactiveTurnZcode") as typeof import("../../extensionHost/interactiveTurnZcode");
const { ZcodeInteractiveRunner } = require("../../interactive/zcodeRunner") as typeof import("../../interactive/zcodeRunner");

function createReplayHarness(
  terminalType: "turn.completed" | "turn.failed" = "turn.completed",
  options: { startupUsage?: ZcodeContextUsage; uiSessionId?: string | null; promoteSession?: boolean; loopPeerMcp?: NonNullable<InteractiveTurnAttemptPort["loopPeerMcp"]> } = {},
) {
  let uiSessionId = options.uiSessionId === undefined ? "sess_ui" : options.uiSessionId;
  let handlers: ZcodeStreamHandlers = {};
  let stopCurrentTurn = () => {};
  let onStart = () => {};
  let holdPrompt = false;
  let completePrompt = () => {};
  const runnerOptions: Record<string, unknown>[] = [];
  const runEntry = { runId: "run_zcode", stopped: false };
  const runs = new Map([["tab_zcode", runEntry]]);
  const messages: Record<string, unknown>[] = [];
  const debugEvents: unknown[] = [];
  const events: ZcodeWireMessage[] = [
    { method: "session/event", params: { sessionId: "sess_test", type: "model.streaming", payload: { kind: "text_delta", delta: "已完成\n检查" } } },
    { method: "session/event", params: { sessionId: "sess_test", type: terminalType, payload: terminalType === "turn.failed" ? { message: "任务失败" } : { response: "已完成" } } },
  ];
  const settings = { model: null, thinking: null, thinkingOptions: [], modeId: "yolo" };
  const runner = {
    start: async () => {
      onStart();
      return { sessionId: "sess_test", usage: options.startupUsage ?? null };
    },
    getSettings: () => settings,
    cancelTurn: () => { handlers.onEvent?.(events[0]); },
    prompt: async (_content: string, callbacks: ZcodeStreamHandlers) => {
      handlers = callbacks;
      callbacks.onTurnStarted?.();
      for (const event of events) {
        callbacks.onEvent?.(event);
      }
      if (holdPrompt) {
        await new Promise<void>((resolve) => { completePrompt = resolve; });
      }
      if (terminalType === "turn.failed") {
        throw new Error("任务失败");
      }
      return { text: "已完成" };
    },
  };
  const managedRunners = new Map<string, unknown>();
  const port = {
    cli: "zcode",
    tabId: "tab_zcode",
    runId: "run_zcode",
    get uiSessionId() { return uiSessionId; },
    attemptPrompt: "执行任务",
    cwd: process.cwd(),
    zcodeLaunch: { agentArgs: [], env: {}, modeId: "yolo", modelRef: null, thinkingValue: null },
    loopPeerMcp: options.loopPeerMcp,
    interactiveRunnerManager: {
      getOrCreateZcodeRunner: (runnerOption: Record<string, unknown> & { sessionId: string }) => {
        runnerOptions.push(runnerOption);
        const { sessionId } = runnerOption;
        managedRunners.set(sessionId, runner);
        return runner;
      },
      waitForPendingDisposal: async () => {},
      hasZcodeRunner: (sessionId: string, candidate: unknown) => managedRunners.get(sessionId) === candidate,
      setRunner: (_cli: string, sessionId: string, candidate: unknown) => managedRunners.set(sessionId, candidate),
      detachRunner: (_cli: string, sessionId: string, candidate: unknown) => {
        if (managedRunners.get(sessionId) === candidate) managedRunners.delete(sessionId);
      },
    },
    resolveInteractiveMappedId: () => "sess_test",
    interactiveRunsByTabId: runs,
    setStopCurrentTurn: (stop: () => void) => { stopCurrentTurn = stop; },
    syncInteractiveRunEntry: () => {},
    updateSessionForNewRun: (sessionId: string) => {
      if (options.promoteSession) uiSessionId = sessionId;
    },
    sendPanelMessage: (message: Record<string, unknown>) => { messages.push(message); },
    appendDebugEvent: (event: unknown) => { debugEvents.push(event); },
    isCurrentRunActive: () => runs.get("tab_zcode")?.runId === "run_zcode" && !runEntry.stopped,
    settleInteractiveAttempt: async () => {
      runs.delete("tab_zcode");
      return "return";
    },
  } as unknown as InteractiveTurnAttemptPort;
  return {
    port,
    messages,
    debugEvents,
    runnerOptions,
    events,
    runner,
    getHandlers: () => handlers,
    setActive: (value: boolean) => { runEntry.stopped = !value; },
    duringStart: (callback: () => void) => { onStart = callback; },
    replaceRunner: () => {
      assert.ok(uiSessionId);
      managedRunners.set(uiSessionId, { ...runner });
    },
    replaceRunAndSession: () => {
      const replacementEntry = { runId: "run_replacement", stopped: false };
      runs.set("tab_zcode", replacementEntry);
      uiSessionId = "sess_replacement";
      managedRunners.set(uiSessionId, { ...runner });
      return replacementEntry;
    },
    ownsRunner: () => Boolean(uiSessionId && managedRunners.get(uiSessionId) === runner),
    usageMessages: () => messages.filter((message) => message.type === "contextTokenUsage"),
    holdPrompt: () => { holdPrompt = true; },
    completePrompt: () => completePrompt(),
    stop: () => stopCurrentTurn(),
    runEntry,
  };
}

test("ZCode peer execution starts a fresh session and becomes available only for the confirmed native turn", async () => {
  const availability: boolean[] = [];
  const peerMcp = {
    configure: () => ({}),
    isDiscovered: () => true,
    setAvailable: (value: boolean) => { availability.push(value); },
  };
  const harness = createReplayHarness("turn.completed", { loopPeerMcp: peerMcp });
  assert.equal(await createZcodeInteractiveTurnStrategy().runAttempt(harness.port), "return");
  assert.equal(harness.runnerOptions.length, 1);
  assert.equal(harness.runnerOptions[0].localSessionId, null);
  assert.equal(harness.runnerOptions[0].loopPeerMcp, peerMcp);
  assert.match(String(harness.runnerOptions[0].configFingerprint), /loop-peer/u);
  assert.deepEqual(availability, [false, true, false]);
});

test("ZCode peer execution becomes unavailable when the native turn fails", async () => {
  const availability: boolean[] = [];
  const peerMcp = {
    configure: () => ({}),
    isDiscovered: () => true,
    setAvailable: (value: boolean) => { availability.push(value); },
  };
  const harness = createReplayHarness("turn.failed", { loopPeerMcp: peerMcp });
  await assert.rejects(createZcodeInteractiveTurnStrategy().runAttempt(harness.port), /任务失败/u);
  assert.deepEqual(availability, [false, true, false]);
});

test("ZCode sends task replay events to the current tab and the same debug log stream", async () => {
  const harness = createReplayHarness();
  assert.equal(await createZcodeInteractiveTurnStrategy().runAttempt(harness.port), "return");
  const replayMessages = harness.messages.filter((message) => message.type === "rawStreamDelta");
  assert.deepEqual(replayMessages, harness.events.map((event) => ({
    type: "rawStreamDelta", tabId: "tab_zcode", stream: "event", content: `${JSON.stringify(event)}\n`,
  })));
  assert.deepEqual(harness.debugEvents, harness.events);
  assert.deepEqual(harness.usageMessages(), []);
  harness.getHandlers().onEvent?.(harness.events[0]);
  assert.equal(harness.messages.filter((message) => message.type === "rawStreamDelta").length, 2);
  assert.equal(harness.debugEvents.length, 2);
});

test("ZCode does not send replay events or debug records for an inactive run", async () => {
  const harness = createReplayHarness();
  harness.holdPrompt();
  const pending = createZcodeInteractiveTurnStrategy().runAttempt(harness.port);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const onEvent = harness.getHandlers().onEvent;
    assert.ok(onEvent);
    const messagesBefore = harness.messages.slice();
    assert.deepEqual(harness.debugEvents, harness.events);
    harness.setActive(false);
    onEvent(harness.events[0]);
    assert.deepEqual(harness.messages, messagesBefore);
    assert.deepEqual(harness.debugEvents, harness.events);
  } finally {
    harness.completePrompt();
    await pending;
  }
});

test("ZCode keeps the terminal failure in replay before propagating the runner error", async () => {
  const harness = createReplayHarness("turn.failed");
  await assert.rejects(createZcodeInteractiveTurnStrategy().runAttempt(harness.port), /任务失败/);
  const replayMessages = harness.messages.filter((message) => message.type === "rawStreamDelta");
  assert.deepEqual(replayMessages.map((message) => JSON.parse(String(message.content))), harness.events);
  assert.deepEqual(harness.debugEvents, harness.events);
});

for (const superseded of [false, true]) {
  test(`ZCode ${superseded ? "rejects a superseded run's" : "accepts only the current run's synchronous"} stop flush`, async () => {
    const harness = createReplayHarness();
    harness.holdPrompt();
    const pending = createZcodeInteractiveTurnStrategy().runAttempt(harness.port);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      harness.setActive(false);
      if (superseded) harness.runEntry.runId = "run_replacement";
      harness.stop();
      const expected = superseded ? 2 : 3;
      assert.equal(harness.debugEvents.length, expected);
      harness.getHandlers().onEvent?.(harness.events[0]);
      assert.equal(harness.debugEvents.length, expected);
      assert.equal(harness.messages.filter((message) => message.type === "rawStreamDelta").length, expected);
    } finally {
      harness.completePrompt();
      await pending;
    }
  });
}

const startupUsage = { tokensInContextWindow: 0, modelContextWindow: 120_000 };
const streamedUsage = { tokensInContextWindow: 1_234, modelContextWindow: 128_000 };
const usageMessage = (usage: ZcodeContextUsage) => ({
  type: "contextTokenUsage", tabId: "tab_zcode", ...usage, contextWindowSource: "zcode-projection",
});

for (const session of ["stable UI session", "promoted UI session", "no UI session"] as const) {
  test(`ZCode publishes startup and streamed usage for the current owner with ${session}`, async (context) => {
    const harness = createReplayHarness("turn.completed", {
      startupUsage,
      uiSessionId: session === "no UI session" ? null : session === "promoted UI session" ? "local_zcode" : "sess_ui",
      promoteSession: session === "promoted UI session",
    });
    if (session === "no UI session") {
      context.mock.method(ZcodeInteractiveRunner.prototype, "start", harness.runner.start);
      context.mock.method(ZcodeInteractiveRunner.prototype, "getSettings", harness.runner.getSettings);
      context.mock.method(ZcodeInteractiveRunner.prototype, "prompt", harness.runner.prompt);
    }
    harness.holdPrompt();
    const pending = createZcodeInteractiveTurnStrategy().runAttempt(harness.port);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(harness.usageMessages(), [usageMessage(startupUsage)]);
      harness.getHandlers().onTokenUsageUpdate!(streamedUsage);
      assert.deepEqual(harness.usageMessages(), [usageMessage(startupUsage), usageMessage(streamedUsage)]);
    } finally {
      harness.completePrompt();
      await pending;
    }
  });
}

for (const lostOwner of ["run", "runner"] as const) {
  const supersede = (harness: ReturnType<typeof createReplayHarness>) => {
    if (lostOwner === "run") harness.runEntry.runId = "run_replacement";
    else harness.replaceRunner();
  };

  test(`ZCode rejects startup usage when the ${lostOwner} is superseded during startup`, async () => {
    const harness = createReplayHarness("turn.completed", { startupUsage });
    harness.duringStart(() => supersede(harness));
    await assert.rejects(createZcodeInteractiveTurnStrategy().runAttempt(harness.port), { code: "RUNNER_DISPOSED" });
    assert.deepEqual(harness.usageMessages(), []);
    if (lostOwner === "runner") assert.equal(harness.ownsRunner(), false);
  });

  test(`ZCode rejects streamed usage when the ${lostOwner} is superseded on the same tab`, async () => {
    const harness = createReplayHarness("turn.completed", { promoteSession: true });
    harness.holdPrompt();
    const pending = createZcodeInteractiveTurnStrategy().runAttempt(harness.port);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(harness.port.uiSessionId, "sess_test");
      const replacementEntry = lostOwner === "run"
        ? harness.replaceRunAndSession()
        : (supersede(harness), harness.runEntry);
      harness.getHandlers().onTokenUsageUpdate!(streamedUsage);
      assert.deepEqual(harness.usageMessages(), []);
      if (lostOwner === "run") {
        assert.equal(harness.port.interactiveRunsByTabId.get("tab_zcode"), replacementEntry);
        assert.equal(harness.port.uiSessionId, "sess_replacement");
      } else {
        assert.equal(harness.ownsRunner(), false);
      }
    } finally {
      harness.completePrompt();
      await pending;
    }
  });
}
