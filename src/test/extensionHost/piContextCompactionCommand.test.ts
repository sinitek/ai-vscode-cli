import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import test = require("node:test");
import { join } from "node:path";
import { CLI_LIST, type CliName } from "../../cli/types";
import { resolvePiProfileConfig } from "../../config/piConfig";
import type { ContextCompactionRunDeps } from "../../contextCompactionRunner";
import { PiCompactionTimeoutError, type PiContextUsage, type PiInteractiveRunner, type PiSessionStats } from "../../interactive/piRunner";
import { createPanelMessageRouter } from "../../sessionMessageRouter";
import type { PanelMessage } from "../../webview/types";
import { VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS } from "../../webview/viewContentScript/settingsAndOverlays";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { runContextCompactionWithDeps, isAutoContextCompactionCli } =
  require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
const { createPromptPanelMessageHandlers } =
  require("../../panelMessageHandlers/prompt") as typeof import("../../panelMessageHandlers/prompt");

const tabId = "tab-1";
const sessionId = "session-1";
const profileId = "profile-pi";
const cwd = fs.mkdtempSync(join(os.tmpdir(), "pi-compaction-fixture-"));
test.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
const profile = { ...resolvePiProfileConfig(JSON.stringify({
  schemaVersion: 1,
  agentDir: join(cwd, "agent"),
  sessionDir: join(cwd, "sessions"),
  model: "fixture/model",
  thinking: "medium",
})), sessionDir: join(cwd, "sessions") };
const sessionPath = join(profile.sessionDir, "native.jsonl");
fs.mkdirSync(profile.sessionDir, { recursive: true });
fs.writeFileSync(sessionPath, JSON.stringify({ type: "session", cwd, id: "session-1" }) + "\n");

function clickWebviewCompactCommand(): PanelMessage {
  const binding = VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS.match(
    /^ {6}elements\.commandCompact\.addEventListener\("click", \(\) => \{[\s\S]*?^ {6}\}\);/m,
  );
  assert.ok(binding, "the Webview binds the compact command button");
  let click: (() => void) | undefined;
  const posted: PanelMessage[] = [];
  new Function("elements", "closeCommonCommands", "vscode", binding[0])({
    commandCompact: {
      disabled: false,
      addEventListener(event: string, listener: () => void) {
        assert.equal(event, "click");
        click = listener;
      },
    },
  }, () => {}, { postMessage: (message: PanelMessage) => posted.push(message) });
  assert.ok(click);
  click();
  assert.deepEqual(posted, [{ type: "runCommonCommand", command: "compactContext" }]);
  return posted[0];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => { resolve = fulfill; });
  return { promise, resolve };
}

function createHarness(cli: "pi" | "dsh", interactiveHostAvailable: boolean, compactFailure?: Error) {
  const events: unknown[] = [];
  const outcomes: boolean[] = [];
  const calls = { create: 0, start: 0, compact: 0, stats: 0 };
  const compactRequested = deferred<void>();
  const compactAck = deferred<void>();
  const statsRequested = deferred<void>();
  const freshStats = deferred<PiSessionStats>();
  const runRevision = {};
  let activeRunId: string | undefined;
  let activeStop: (() => void) | null = null;
  const unexpectedCall = (): never => assert.fail("Unexpected compaction dependency");
  const runner: Pick<PiInteractiveRunner, "start" | "compact" | "getSessionStats" | "getContextUsage" | "abort" | "getState" | "status"> = {
    status: { kind: "ready" },
    getState: async () => ({ sessionId, sessionFile: sessionPath, thinkingLevel: "medium", isStreaming: false, isCompacting: false,
      steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", autoCompactionEnabled: false, messageCount: 4, pendingMessageCount: 0 }),
    start: async () => {
      calls.start += 1;
      return {
        sessionId: "native-session",
        sessionFile: sessionPath,
        thinkingLevel: "medium",
        isStreaming: false,
        isCompacting: false,
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
        autoCompactionEnabled: false,
        messageCount: 4,
        pendingMessageCount: 0,
      };
    },
    compact: async () => {
      calls.compact += 1;
      compactRequested.resolve();
      if (compactFailure) throw compactFailure;
      await compactAck.promise;
      events.push(["compactAck"]);
      return { compacted: true };
    },
    getSessionStats: () => {
      calls.stats += 1;
      statsRequested.resolve();
      return freshStats.promise;
    },
    getContextUsage: async (): Promise<PiContextUsage | null> => {
      calls.stats += 1;
      statsRequested.resolve();
      return (await freshStats.promise).contextUsage ?? null;
    },
    abort: unexpectedCall,
  };
  const deps: ContextCompactionRunDeps = {
    getCurrentCli: () => cli,
    getActiveConversationTabId: () => tabId,
    isInteractiveSupported: (selectedCli) => selectedCli === cli && interactiveHostAvailable,
    appendSystemMessageForCli: (...args) => { events.push(["rejected", ...args]); },
    getCurrentSessionId: (selectedCli) => selectedCli === cli ? sessionId : null,
    hasActiveProcessOrInteractiveStop: () => activeStop !== null,
    resolveInteractiveSessionForResume: async (_cli, currentSessionId) => currentSessionId,
    resolveWorkspaceCwd: () => cwd,
    getActiveConfigIdForCli: (selectedCli) => selectedCli === "pi" ? profileId : null,
    getSelectedCliModel: () => profile.model ?? null,
    getEffectiveThinkingMode: () => "medium",
    getWorkspaceInteractiveMode: () => "coding",
    applyThinkingWorkspaceFiles: () => {},
    getEffectiveCliArgs: () => [],
    getCliCommand: (selectedCli) => selectedCli,
    resolveClaudeInteractiveEntrypoint: unexpectedCall,
    logCliStartup: () => {},
    loadSessionMessages: () => [],
    createMessageId: () => "compact-run",
    beginActiveRunState: ({ runId }) => { activeRunId = runId; },
    getActiveRunId: () => activeRunId,
    getContextCompactionTabState: (id) => id === tabId
      ? { cli, sessionId, runId: activeRunId, runRevision }
      : undefined,
    setActiveInteractiveStop: (stop) => { activeStop = stop; },
    isActiveInteractiveStop: (stop) => activeStop === stop,
    appendStopMessageToStore: unexpectedCall,
    killActiveProcess: unexpectedCall,
    sendRunStatus: (status, _message, options) => { events.push(["status", status, options?.activity]); },
    appendCompletionMessage: () => {},
    persistActiveMessages: () => {},
    clearActiveRun: () => { activeRunId = undefined; },
    interactiveRunnerManager: {
      beginActiveRun: () => {},
      endActiveRun: () => {},
      getOrCreateCodexRunner: unexpectedCall,
      getOrCreateClaudeRunner: unexpectedCall,
      getOrCreateGrokRunner: unexpectedCall,
      getOrCreateKimiCodeRunner: unexpectedCall,
      hasKimiCodeRunner: unexpectedCall,
      getOrCreateZcodeRunner: unexpectedCall,
      hasZcodeRunner: unexpectedCall,
      waitForPendingDisposal: async () => {},
      setRunner: unexpectedCall,
      getPiRunner: (id) => id === sessionId ? runner as PiInteractiveRunner : null,
    },
    resolveInteractiveMappedId: (selectedCli, id) => selectedCli === "pi" && id === sessionId ? sessionPath : null,
    appendSystemMessage: (message) => { events.push(["system", message]); },
    upsertInteractiveMapping: () => {},
    sendRawStreamDelta: unexpectedCall,
    sendPanelMessage: (message) => { events.push(message); },
    updateProcessTitle: () => {},
    appendTraceMessage: unexpectedCall,
    setActiveProcess: unexpectedCall,
    appendAssistantChunk: unexpectedCall,
    adoptSessionId: unexpectedCall,
  };
  const router = createPanelMessageRouter(createPromptPanelMessageHandlers({
    isCliName: (value): value is CliName => CLI_LIST.some((candidate) => candidate === value),
    getActiveConversationTab: () => null,
    getCurrentCli: deps.getCurrentCli,
    recordPromptHistory: unexpectedCall,
    postPanelState: unexpectedCall,
    postWebviewMessage: unexpectedCall,
    appendUserMessageForCli: (...args) => { events.push(["user", ...args]); },
    getCurrentSessionId: deps.getCurrentSessionId,
    runContextCompactionCommand: async () => { outcomes.push(await runContextCompactionWithDeps(deps)); },
    openLoopGroupChatPanel: unexpectedCall,
    getActiveConversationTabId: deps.getActiveConversationTabId,
    stopRunForTab: unexpectedCall,
  }));
  return { router, events, outcomes, calls, compactRequested, compactAck, statsRequested, freshStats };
}

test("the Webview compact command drives manual Pi compaction and rejects unsupported hosts", async () => {
  const command = clickWebviewCompactCommand();
  const userInstruction = (cli: CliName) => ["user", cli, sessionId, "常用指令：压缩上下文", { merge: false }];
  const nativeUsage = (tokens: number | null, windowSize: number | null) => ({
    type: "contextTokenUsage",
    tabId,
    tokensInContextWindow: tokens,
    modelContextWindow: windowSize,
    contextWindowSource: "pi-native",
  });
  const beforeCompactAck = [
    userInstruction("pi"),
    ["status", "start", "contextCompaction"],
  ];
  const beforeFreshStats = [
    ...beforeCompactAck,
    ["compactAck"],
    nativeUsage(80, 1000),
    ["system", "Pi 当前会话上下文压缩已完成。"],
  ];
  const pi = createHarness("pi", true);
  const dispatched = pi.router.dispatch(command);
  const commandFinished = dispatched.then(() => "command finished");

  try {
    assert.equal(await Promise.race([pi.compactRequested.promise, commandFinished]), undefined);
    assert.deepEqual(pi.calls, { create: 0, start: 0, compact: 1, stats: 0 });
    assert.deepEqual(pi.events, beforeCompactAck);
    pi.compactAck.resolve();

    assert.equal(await Promise.race([pi.statsRequested.promise, commandFinished]), undefined);
    assert.deepEqual(pi.calls, { create: 0, start: 0, compact: 1, stats: 1 });
    pi.freshStats.resolve({ contextUsage: { tokens: 80, contextWindow: 1000, percent: 8 } });
    await commandFinished;
    assert.deepEqual(pi.events, [...beforeFreshStats, ["status", "end", undefined]]);
  } finally {
    pi.compactAck.resolve();
    pi.freshStats.resolve({ contextUsage: { tokens: 80, contextWindow: 1000, percent: 8 } });
    assert.equal(await dispatched, true);
  }

  assert.deepEqual(pi.outcomes, [true]);
  assert.deepEqual(pi.calls, { create: 0, start: 0, compact: 1, stats: 1 });
  assert.deepEqual(pi.events, [
    ...beforeFreshStats,
    ["status", "end", undefined],
  ]);
  assert.equal(isAutoContextCompactionCli("pi"), false);

  for (const [cli, interactiveHostAvailable] of [["pi", false], ["dsh", true]] as const) {
    const blocked = createHarness(cli, interactiveHostAvailable);
    blocked.compactAck.resolve();
    blocked.freshStats.resolve({ contextUsage: null });
    assert.equal(await blocked.router.dispatch(command), true);
    assert.deepEqual(blocked.outcomes, [false], cli);
    assert.deepEqual(blocked.calls, { create: 0, start: 0, compact: 0, stats: 0 }, cli);
    assert.deepEqual(blocked.events, [
      userInstruction(cli),
      ["rejected", cli, sessionId, "当前 CLI 不支持上下文压缩。"],
    ]);
  }
});

test("Pi compact failure and timeout report recoverable feedback", async () => {
  const command = clickWebviewCompactCommand();
  for (const [failure, expected] of [
    [new Error("provider failed"), /Pi 上下文压缩失败，可以重试/],
    [new PiCompactionTimeoutError(), /Pi 上下文压缩超时，可以重试/],
  ] as const) {
    const harness = createHarness("pi", true, failure);
    await harness.router.dispatch(command);
    assert.deepEqual(harness.outcomes, [false]);
    assert.ok(harness.events.some((event) => Array.isArray(event) && event[0] === "system" && expected.test(String(event[1]))));
    assert.deepEqual(harness.calls.compact, 1);
  }
});
