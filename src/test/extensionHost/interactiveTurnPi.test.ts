import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { test } from "node:test";
import { createPiInteractiveTurnStrategy } from "../../extensionHost/interactiveTurnPi";
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";

for (const ready of [true, false]) {
  test(`Pi 成员工具${ready ? "已确认" : "不可用"}时沿用原生会话，回合结算前撤销通道`, async context => {
    const nativeSessionId = "pi-native";
    const sessionPath = resolve("pi-native.jsonl");
    const state = { sessionId: nativeSessionId, sessionFile: sessionPath, thinkingLevel: "off" };
    const steps: string[] = [];
    const peer = { connect: context.mock.fn() };
    const runner = {
      status: { kind: "new" },
      start: async () => state,
      getState: async () => state,
      getAvailableModels: async () => [],
      getContextUsage: async () => null,
      setAutoCompaction: async () => undefined,
      onEvent: () => () => undefined,
      beginLoopPeerTurn: (sessionId: string, isCurrent: () => boolean) => {
        assert.equal(sessionId, nativeSessionId);
        assert.equal(isCurrent(), true);
        return ready;
      },
      endLoopPeerTurn: () => { steps.push("撤销"); },
      prompt: async (text: string) => {
        steps.push("执行");
        assert.equal(text, ready ? "原始任务" : "原始任务\n\n当前回合无法使用成员通信和静默业务进度。");
        return { disposition: "started" };
      },
    };
    const port = {
      cli: "pi", tabId: "pi-tab", runId: "peer-run", attemptPrompt: "原始任务",
      loopPeerPi: peer, piProfile: { globalRulesFingerprint: "rules" }, piSession: { sessionPath },
      uiSessionId: nativeSessionId, args: ["--tools", "read"], configFingerprint: "profile",
      interactiveRunnerManager: {
        waitForPendingDisposal: async () => undefined,
        getOrCreatePiRunner: (options: Record<string, unknown>) => {
          assert.equal(options.sessionPath, sessionPath);
          assert.deepEqual(options.args, ["--tools", "read"]);
          assert.equal(options.loopPeerPi, peer);
          assert.notEqual(options.configFingerprint, JSON.stringify(["profile", "rules"]));
          return runner;
        },
        hasPiRunner: () => true, setRunner: () => undefined,
      },
      interactiveRunsByTabId: new Map([["pi-tab", { runId: "peer-run" }]]),
      getConversationTabById: () => ({ cli: "pi", sessionId: nativeSessionId }),
      isCurrentRunActive: () => true, setStopCurrentTurn: () => undefined, syncInteractiveRunEntry: () => undefined,
      upsertInteractiveMapping: () => undefined, sendPanelMessage: () => undefined,
      settleInteractiveAttempt: async () => { steps.push("结算"); return "return"; },
    } as unknown as InteractiveTurnAttemptPort;
    assert.equal(await createPiInteractiveTurnStrategy().runAttempt(port), "return");
    assert.deepEqual(steps, ["执行", "撤销", "结算"]);
  });
}

for (const drift of ["native file", "host mapping"] as const) {
  test(`Pi Vibe continuation refuses a changed ${drift} before submitting the tool receipt`, async (context) => {
    const original = resolve("original.jsonl");
    const replacement = resolve("replacement.jsonl");
    let mapped = original;
    const prompt = context.mock.fn(async () => ({ disposition: "started" }));
    const updateSessionForNewRun = context.mock.fn();
    const upsertInteractiveMapping = context.mock.fn();
    const runner = {
      status: { kind: "ready" },
      getState: async () => ({ sessionId: "native-id", sessionFile: drift === "native file" ? replacement : original }),
      getAvailableModels: async () => [],
      getContextUsage: async () => { mapped = replacement; return null; },
      setAutoCompaction: async () => undefined,
      onEvent: () => () => undefined,
      prompt,
    };
    const port = {
      tabId: "pi-tab", runId: "vibe-run", attemptPrompt: "tool receipt",
      piProfile: { globalRulesFingerprint: "rules" }, piSession: { sessionPath: original },
      piContinuationSessionPath: original, uiSessionId: "native-id", args: [],
      interactiveRunnerManager: {
        waitForPendingDisposal: async () => undefined, getOrCreatePiRunner: () => runner,
        hasPiRunner: () => true, setRunner: () => undefined,
      },
      interactiveRunsByTabId: new Map([["pi-tab", { runId: "vibe-run" }]]),
      getConversationTabById: () => ({ cli: "pi", sessionId: "native-id" }),
      isCurrentRunActive: () => true, setStopCurrentTurn: () => undefined, syncInteractiveRunEntry: () => undefined,
      resolveInteractiveMappedId: () => mapped, updateSessionForNewRun, upsertInteractiveMapping,
      sendPanelMessage: () => undefined,
    } as unknown as InteractiveTurnAttemptPort;

    await assert.rejects(createPiInteractiveTurnStrategy().runAttempt(port), /原 Pi 会话或映射已变化/);
    assert.equal(prompt.mock.callCount(), 0);
    assert.equal(updateSessionForNewRun.mock.callCount(), 0);
    assert.equal(upsertInteractiveMapping.mock.callCount(), 0);
  });
}

test("Pi turn delivers its final answer after compaction failure, ignores stale stats, and routes queued appends through follow_up", async () => {
  const events: Record<string, unknown>[] = [];
  const debugEvents: string[] = [];
  const appended: string[] = [];
  const traces: Array<{ content: string; options?: Record<string, unknown> }> = [];
  const assistantChunks: Array<{ content: string; kind?: string; options?: Record<string, unknown> }> = [];
  const activity: Record<string, unknown>[] = [];
  let eventListener: ((event: Record<string, unknown>) => void) | undefined;
  let append: ((prompt: string, imagePaths: string[], onAccepted: () => void) => Promise<void>) | undefined;
  let accepted = false;
  let pendingMessageCount = 1;
  const runnerOptions: Record<string, unknown>[] = [];
  const registrations: Array<{ id: string; options: Record<string, unknown> }> = [];
  const mappedFiles: string[] = [];
  let resolvePrompt!: () => void;
  let active = true;
  let sessionId = "local-session";
  let statsRequests = 0;
  let finishCompactionStats!: (value: { tokens: null; contextWindow: number; percent: null }) => void;
  const launch = [] as string[];
  const selectedModel = { provider: "gateway", id: "team/model" };
  let appliedModel: typeof selectedModel | undefined;
  let thinkingLevel = "medium";
  let sessionFile: string | undefined;
  const runner = {
    status: { kind: "new" },
    start: async () => ({ sessionId: "native-session", thinkingLevel: "medium" }),
    getState: async () => ({ sessionId, sessionFile, model: appliedModel, thinkingLevel, isStreaming: true, isCompacting: false,
      steeringMode: "all", followUpMode: "all", autoCompactionEnabled: true, messageCount: 1, pendingMessageCount }),
    getAvailableModels: async () => [selectedModel],
    setModel: async (value: typeof selectedModel) => { appliedModel = value; launch.push("set model"); },
    setThinkingLevel: async (level: string) => { thinkingLevel = level; launch.push(level); },
    setAutoCompaction: async (enabled: boolean) => { assert.equal(enabled, true); },
    getSessionStats: async () => ({ contextUsage: null }),
    getContextUsage: async () => {
      statsRequests += 1;
      if (statsRequests === 1) return null;
      if (statsRequests === 2) {
        return new Promise<{ tokens: null; contextWindow: number; percent: null }>((resolve) => { finishCompactionStats = resolve; });
      }
      if (statsRequests === 4) throw new Error("stats unavailable");
      return { tokens: 1200, contextWindow: 32000, percent: 3.75 };
    },
    onEvent: (listener: (event: Record<string, unknown>) => void) => { eventListener = listener; return () => { eventListener = undefined; }; },
    prompt: async () => new Promise<void>((resolve) => { resolvePrompt = resolve; launch.push("prompt"); }),
    followUp: async (prompt: string) => { appended.push(`follow_up:${prompt}`); return "queued"; },
    steer: async (prompt: string) => { appended.push(`steer:${prompt}`); return "handled"; },
    abort: async () => undefined,
  };
  const manager = {
    getOrCreatePiRunner: (options: Record<string, unknown>) => { runnerOptions.push(options); return runner; },
    waitForPendingDisposal: async () => undefined,
    hasPiRunner: (_id: string | null, candidate: unknown) => candidate === runner,
    detachRunner: () => undefined,
    setRunner: (_cli: string, id: string, _runner: unknown, _thinking: string, _mode: string, _model: null, options: Record<string, unknown>) => {
      sessionId = id;
      registrations.push({ id, options });
    },
  };
  const runEntry = { runId: "run-1", sessionId, configId: "profile-1" };
  const port = {
    cli: "pi", tabId: "tab-1", runId: "run-1", attemptPrompt: "hello", commandForRunner: "pi", command: "pi", args: [],
    grokAgentArgs: [], dshModelWire: null, dshLaunch: null, kimiModelWire: null, kimiLaunch: null, zcodeModelWire: null,
    zcodeLaunch: null, piProfile: { agentDir: "/profile/agent", sessionDir: "/profile/sessions", globalRulesFingerprint: "rules-1" },
    piSession: { sessionPath: null },
    piSelection: { model: "gateway/team/model", thinking: "minimal", applied: () => launch.push("applied") },
    piEnvOverrides: { PI_CODING_AGENT_DIR: "/profile/agent" }, cwd: "/workspace",
    thinkingMode: "medium", interactiveMode: "coding", selectedModel: null, activeConfigId: "profile-1",
    configFingerprint: "fingerprint-1", claudeEntrypoint: undefined, isolateProjectInstructions: false,
    originalSessionId: null, get uiSessionId() { return sessionId; }, stopFn: () => undefined,
    interactiveRunnerManager: manager, interactiveRunsByTabId: new Map([["tab-1", runEntry]]), autoCompactionEnabled: true,
    attemptHadNormalReply: false, claudeSawAssistantText: false, claudeToolAfterAssistantText: false, claudeResultFailed: false,
    claudeSawSuccessfulResult: false, claudeSawEndTurn: false, observedCodexFinalAnswer: false, observedCodexPrimaryTurnCompleted: false,
    observedClaudeFinalAnswer: false, observedGrokFinalAnswer: false, observedDshFinalAnswer: false, observedKimiFinalAnswer: false,
    observedZcodeFinalAnswer: false, observedPiFinalAnswer: false,
    settleInteractiveAttempt: async () => "return", appendAssistantChunkForTab: (text: string, kind?: string, options?: Record<string, unknown>) => {
      appended.push(`assistant:${text}`);
      assistantChunks.push({ content: text, kind, options });
    },
    appendTraceMessageForTab: (content: string, _kind?: string, options?: Record<string, unknown>) => traces.push({ content, options }),
    appendDebugStdout: () => undefined, appendTraceLog: () => undefined,
    appendDebugEvent: (event: string) => debugEvents.push(event), appendSystemMessageForTab: () => undefined,
    sendPanelMessage: (message: Record<string, unknown>) => { events.push(message); }, updateSessionForNewRun: (id: string) => { sessionId = id; runEntry.sessionId = id; },
    syncInteractiveRunEntry: () => undefined, isCurrentRunActive: () => active, setStopCurrentTurn: () => undefined,
    setPromptAppender: (next?: typeof append) => { append = next; }, setPromptAppenderReady: (ready: boolean) => { events.push({ type: "appendReady", ready }); },
    updateProcessTitle: () => undefined, updateSubagentProgress: () => undefined, handleStructuredHumanInteractionRequest: async () => null,
    canHandleStructuredHumanInteractionRequest: () => false, resolveInteractiveMappedId: () => "/other-profile/native.jsonl",
    upsertInteractiveMapping: (_cli: string, id: string, file: string) => { assert.equal(id, "native-session"); mappedFiles.push(file); },
    resolveCodexInteractiveSelection: () => null, getConversationTabById: () => ({ cli: "pi", sessionId }), createMessageId: () => "message",
    logInfo: () => undefined, t: (key: string) => key,
  } as unknown as InteractiveTurnAttemptPort;
  const strategy = createPiInteractiveTurnStrategy();
  const pending = strategy.runAttempt(port);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(append);
  assert.deepEqual(launch, ["set model", "minimal", "applied", "prompt"]);
  assert.equal(events.find((event) => event.type === "piSessionOptions")?.currentThinking, "minimal");
  assert.equal(runnerOptions[0].sessionPath, null);
  assert.deepEqual(runnerOptions[0].args, [], "new Pi sessions use the native session created by RPC startup");
  assert.equal((runnerOptions[0].env as NodeJS.ProcessEnv).PI_CODING_AGENT_DIR, "/profile/agent");
  assert.deepEqual(JSON.parse(String(runnerOptions[0].configFingerprint)), ["fingerprint-1", "rules-1"]);
  assert.deepEqual(registrations[0].options.args, []);
  assert.equal(registrations[0].options.configFingerprint, runnerOptions[0].configFingerprint);
  assert.equal(registrations[0].options.localSessionId, null);
  eventListener?.({ type: "agent_start" });
  assert.ok(events.findIndex((event) => event.type === "piSessionOptions") < events.findIndex((event) => event.type === "appendReady" && event.ready === true));
  await append!("extra", [], () => { accepted = true; });
  assert.equal(accepted, true);
  pendingMessageCount = 0;
  await append!("live steer", [], () => { accepted = true; });
  assert.equal(accepted, true);
  assert.deepEqual(appended, ["follow_up:extra", "steer:live steer"]);
  assert.equal(statsRequests, 1);
  eventListener?.({ type: "message_start", message: { role: "assistant" } });
  eventListener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
  eventListener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "" } });
  assert.equal(assistantChunks.length, 0);
  eventListener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 1, delta: "Reasoning det" } });
  eventListener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 1, content: "Reasoning detail" } });
  eventListener?.({ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", delta: "partial arguments" } });
  eventListener?.({ type: "message_update", assistantMessageEvent: { type: "toolcall_end",
    toolCall: { id: "call-1", name: "bash", arguments: { command: "echo token=private-value" } } } });
  eventListener?.({ type: "tool_execution_start", toolCallId: "call-1", toolName: "bash",
    args: { command: "echo token=private-value" } });
  eventListener?.({ type: "tool_execution_update", toolCallId: "call-1", partialResult: { content: ["partial result"] } });
  eventListener?.({ type: "tool_execution_end", toolCallId: "call-1", toolName: "bash",
    result: { content: ["final result"] }, isError: false, durationMs: 34 });
  eventListener?.({ type: "tool_execution_start", toolCallId: "call-2", toolName: "read", args: { path: "example.txt" } });
  eventListener?.({ type: "tool_execution_end", toolCallId: "call-2", toolName: "read",
    result: { content: [{ type: "text", text: "file contents" }], structuredContent: "file contents" }, isError: false });
  eventListener?.({ type: "message_start", message: { role: "assistant" } });
  eventListener?.({ type: "message_update", usage: { totalTokens: 2 },
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello back" } });
  eventListener?.({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "private URL" });
  eventListener?.({ type: "auto_retry_end", attempt: 1, success: true });
  eventListener?.({ type: "compaction_end", reason: "manual", aborted: false,
    result: { tokensBefore: 1000, estimatedTokensAfter: 200, summary: "duplicated context" } });
  assert.equal(statsRequests, 2, "successful native compaction requests an intermediate usage refresh");
  eventListener?.({ type: "compaction_end", reason: "threshold", aborted: false, errorMessage: "synthetic compaction failure",
    result: { tokensBefore: 1000, estimatedTokensAfter: 200, summary: "duplicated context" } });
  assert.equal(statsRequests, 2, "failed native compaction does not request an intermediate usage refresh");
  eventListener?.({ type: "message_end", message: { role: "assistant", stopReason: "stop",
    content: [{ type: "thinking", thinking: "Reasoning detail" }, { type: "text", text: "hello back" }] } });
  const contextSnapshots = () => events.filter((event) => event.type === "contextTokenUsage");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(contextSnapshots().map((event) => event.tokensInContextWindow), [null, 1200],
    "successful native compaction keeps its usage refresh while the failed event adds none");
  assert.deepEqual(contextSnapshots().at(-1), {
    type: "contextTokenUsage", tabId: "tab-1", tokensInContextWindow: 1200,
    modelContextWindow: 32000, contextWindowSource: "pi-native",
  });
  finishCompactionStats({ tokens: null, contextWindow: 32000, percent: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(contextSnapshots().length, 2, "迟到的压缩快照不覆盖最新用量");
  eventListener?.({ type: "agent_end" });
  eventListener?.({ type: "agent_settled" });
  sessionFile = "/profile/sessions/native.jsonl";
  resolvePrompt();
  await pending;
  assert.equal(registrations.length, 2);
  assert.equal(registrations[1].id, "native-session");
  assert.equal(registrations[1].options.configFingerprint, runnerOptions[0].configFingerprint);
  assert.equal(registrations[1].options.localSessionId, sessionFile);
  assert.deepEqual(mappedFiles, [sessionFile]);
  assert.deepEqual(contextSnapshots().map((event) => event.tokensInContextWindow), [null, 1200, null]);
  assert.deepEqual(appended, ["follow_up:extra", "steer:live steer", "assistant:Reasoning det", "assistant:Reasoning detail", "assistant:hello back"]);
  assert.equal(port.attemptHadNormalReply, true, "a completed Pi assistant body remains available to the current Loop main call after compaction failure");
  assert.equal(port.observedPiFinalAnswer, true);
  assert.deepEqual(assistantChunks.at(-1), {
    content: "hello back", kind: undefined, options: undefined,
  });
  assert.deepEqual(assistantChunks.slice(0, 2).map(({ content, kind, options }) => ({ content, kind, options })), [
    { content: "Reasoning det", kind: "thinking", options: { reasoningItemId: "pi:1:1" } },
    { content: "Reasoning detail", kind: "thinking", options: { reasoningItemId: "pi:1:1", assistantItemSnapshot: true } },
  ]);
  assert.deepEqual(traces, [
    { content: "exec echo token=[redacted]", options: { id: "pi-tool:call-1", merge: false } },
    { content: "exec echo token=[redacted]\nstatus: completed\nduration: 34 ms",
      options: { id: "pi-tool:call-1", merge: false } },
    { content: 'tool: read\nInput:\n{\n  "path": "example.txt"\n}', options: { id: "pi-tool:call-2", merge: false } },
    { content: 'tool: read\nInput:\n{\n  "path": "example.txt"\n}\nstatus: completed', options: { id: "pi-tool:call-2", merge: false } },
  ]);
  const replay = events.filter((event) => event.type === "rawStreamDelta").map((event) => String(event.content).trim());
  assert.deepEqual(replay, debugEvents);
  const records = replay.map((line) => JSON.parse(line));
  assert.deepEqual(records.map((record) => record.type), [
    "agent_start", "tool_execution_end", "tool_execution_end", "auto_retry_start", "auto_retry_end",
    "compaction_end", "compaction_end", "message_end", "agent_settled",
  ]);
  assert.deepEqual(records[1].args, { command: "echo token=[redacted]" });
  assert.deepEqual(records[1].result, { content: ["final result"] });
  assert.deepEqual(records[2], { type: "tool_execution_end", toolCallId: "call-2", toolName: "read",
    args: { path: "example.txt" }, isError: false, result: { outputOmitted: true } });
  assert.equal(records[5].estimatedTokensAfter, 200);
  assert.equal(records[6].reason, "threshold");
  assert.deepEqual(records[7].message.content, [{ type: "text", text: "hello back" }]);
  assert.ok(!replay.join("\n").includes("private URL"));
  assert.ok(!replay.join("\n").includes("private-value"));
  active = false;
});

test("Pi turn does not start a replacement runner when the previous process release is unconfirmed", async () => {
  let waits = 0;
  let getOrCreateCalls = 0;
  let started = false;
  let prompted = false;
  const runner = {
    start: async () => { started = true; return { sessionId: "native" }; },
    prompt: async () => { prompted = true; },
  };
  const manager = {
    waitForPendingDisposal: async () => {
      waits += 1;
      if (waits === 2) throw new Error("previous Pi process release unconfirmed");
    },
    getOrCreatePiRunner: () => { getOrCreateCalls += 1; return runner; },
  };
  const port = {
    piProfile: { globalRulesFingerprint: "rules" },
    uiSessionId: "same-session",
    piSession: null,
    args: [],
    runId: "run-1",
    commandForRunner: "pi",
    cwd: "/workspace",
    thinkingMode: "medium",
    interactiveMode: "coding",
    selectedModel: null,
    piEnvOverrides: null,
    interactiveRunnerManager: manager,
  } as unknown as InteractiveTurnAttemptPort;

  await assert.rejects(createPiInteractiveTurnStrategy().runAttempt(port), /release unconfirmed/);
  assert.equal(waits, 2, "recheck the disposal barrier after replacing an unhealthy runner");
  assert.equal(getOrCreateCalls, 1);
  assert.equal(started, false, "do not open the resumed native session while its predecessor may still run");
  assert.equal(prompted, false, "never send the prompt without confirmed predecessor exit");
});

test("Pi turn hides fabricated model and thinking options when no model is authenticated", async () => {
  let eventListener: ((event: Record<string, unknown>) => void) | undefined;
  const messages: Record<string, unknown>[] = [];
  let finish!: () => void;
  let sessionId = "native";
  const runner = {
    status: { kind: "ready" },
    start: async () => ({ sessionId, thinkingLevel: "off" }),
    getState: async () => ({ sessionId, thinkingLevel: "off", isStreaming: true, isCompacting: false,
      steeringMode: "all", followUpMode: "all", autoCompactionEnabled: false, messageCount: 0, pendingMessageCount: 0 }),
    getAvailableModels: async () => [],
    setAutoCompaction: async () => undefined, getSessionStats: async () => ({ contextUsage: null }), getContextUsage: async () => null,
    onEvent: (listener: (event: Record<string, unknown>) => void) => { eventListener = listener; return () => undefined; },
    prompt: async () => new Promise<void>((resolve) => { finish = resolve; }), abort: async () => undefined,
  };
  const manager = { getOrCreatePiRunner: () => runner, waitForPendingDisposal: async () => undefined,
    hasPiRunner: () => true, detachRunner: () => undefined, setRunner: () => undefined };
  const entry = { runId: "r", sessionId, configId: null };
  const port = {
    cli: "pi", tabId: "t", runId: "r", attemptPrompt: "hello", command: "pi", commandForRunner: "pi", args: [], grokAgentArgs: [],
    dshModelWire: null, dshLaunch: null, kimiModelWire: null, kimiLaunch: null, zcodeModelWire: null, zcodeLaunch: null,
    piProfile: { agentDir: "/agent", sessionDir: "/sessions" }, cwd: "/", thinkingMode: "off", interactiveMode: "coding",
    selectedModel: null, activeConfigId: null, originalSessionId: null, get uiSessionId() { return sessionId; }, stopFn: () => undefined,
    interactiveRunnerManager: manager, interactiveRunsByTabId: new Map([["t", entry]]), autoCompactionEnabled: false,
    attemptHadNormalReply: false, claudeSawAssistantText: false, claudeToolAfterAssistantText: false, claudeResultFailed: false,
    claudeSawSuccessfulResult: false, claudeSawEndTurn: false, observedCodexFinalAnswer: false, observedCodexPrimaryTurnCompleted: false,
    observedClaudeFinalAnswer: false, observedGrokFinalAnswer: false, observedDshFinalAnswer: false, observedKimiFinalAnswer: false,
    observedZcodeFinalAnswer: false, observedPiFinalAnswer: false, settleInteractiveAttempt: async () => "return",
    appendAssistantChunkForTab: () => undefined, appendTraceMessageForTab: () => undefined, appendDebugStdout: () => undefined,
    appendTraceLog: () => undefined, appendDebugEvent: () => undefined, appendSystemMessageForTab: () => undefined,
    sendPanelMessage: (message: Record<string, unknown>) => messages.push(message), updateSessionForNewRun: () => undefined,
    syncInteractiveRunEntry: () => undefined, isCurrentRunActive: () => true, setStopCurrentTurn: () => undefined,
    setPromptAppender: () => undefined, setPromptAppenderReady: () => undefined, updateProcessTitle: () => undefined,
    updateSubagentProgress: () => undefined, handleStructuredHumanInteractionRequest: async () => null,
    canHandleStructuredHumanInteractionRequest: () => false, resolveInteractiveMappedId: () => null, upsertInteractiveMapping: () => undefined,
    resolveCodexInteractiveSelection: () => null, getConversationTabById: () => ({ cli: "pi", sessionId }), createMessageId: () => "m",
    logInfo: () => undefined, t: (key: string) => key,
  } as unknown as InteractiveTurnAttemptPort;
  const pending = createPiInteractiveTurnStrategy().runAttempt(port);
  await new Promise((resolve) => setImmediate(resolve));
  const options = messages.find((message) => message.type === "piSessionOptions");
  assert.deepEqual(options?.models, []);
  assert.deepEqual(options?.thinkingLevels, []);
  eventListener?.({ type: "agent_start" });
  eventListener?.({ type: "agent_end" });
  eventListener?.({ type: "agent_settled" });
  finish();
  await pending;
});
