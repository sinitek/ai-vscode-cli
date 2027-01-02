import assert = require("node:assert/strict");
import { PassThrough } from "node:stream";
import test = require("node:test");
import { createCodexAppServerNdjsonReader } from "../../interactive/codexAppServerNdjson";
import {
  buildGrokAuthenticateParams,
  buildGrokRequestError,
  buildGrokInitializeParams,
  buildGrokSessionLoadParams,
  buildGrokSessionNewParams,
  buildGrokSessionSetModelParams,
  buildGrokReasoningConfigParams,
  GROK_CLIENT_INFO_VERSION,
  classifyGrokSessionMessage,
  extractGrokAssistantText,
  formatGrokToolTrace,
  findGrokReasoningOption,
  parseGrokJsonRpcLine,
  isGrokCompletedStopReason,
  readGrokPromptStopReason,
  readGrokSessionId,
  readGrokTurnResponseModel,
  readGrokStreamFailure,
  readGrokCompactionEvent,
  readGrokTokenUsageUpdate,
  readGrokResponseContextTokens,
  GROK_RESPONSES_STREAM_INCOMPATIBLE,
  resolveGrokReasoningEffort,
  resolveGrokResumeSessionId,
  selectGrokAuthMethod,
} from "../../interactive/grokAppServerProtocol";

test("builds Grok session model selection params", () => {
  assert.deepEqual(buildGrokSessionSetModelParams("saved-session", "grok-4.7"), {
    sessionId: "saved-session",
    modelId: "grok-4.7",
  });
});

test("reads Grok current context snapshots instead of cumulative session usage", () => {
  const params = {
    sessionId: "saved-session",
    update: {
      sessionUpdate: "session_status",
      schema_version: 1,
      session_id: "saved-session",
      context_window: {
        context_tokens: 12345,
        context_window_size: 128000,
        session_input_tokens: 900000,
        session_output_tokens: 50000,
      },
    },
  };
  for (const method of ["_x.ai/session_notification", "_x.ai/session/update"]) {
    assert.deepEqual(readGrokTokenUsageUpdate({ method, params }, "saved-session"), {
      tokensInContextWindow: 12345,
      modelContextWindow: 128000,
    });
  }
  params.update.context_window.context_tokens = 0;
  params.update.context_window.context_window_size = 0;
  assert.deepEqual(readGrokTokenUsageUpdate({ method: "_x.ai/session_notification", params }, "saved-session"), {
    tokensInContextWindow: 0,
    modelContextWindow: null,
  });
  assert.equal(readGrokTokenUsageUpdate({ method: "_x.ai/session_notification", params }, "other-session"), null);
  params.update.session_id = "other-session";
  assert.equal(readGrokTokenUsageUpdate({ method: "_x.ai/session_notification", params }, "saved-session"), null);
});

test("accepts standard ACP context usage but rejects missing or malformed Grok counts", () => {
  const message = (update: Record<string, unknown>) => ({ method: "session/update", params: { sessionId: "saved-session", update } });
  assert.deepEqual(readGrokTokenUsageUpdate(message({ sessionUpdate: "usage_update", used: 12345, size: 128000, cost: { amount: 500 } }), "saved-session"), {
    tokensInContextWindow: 12345,
    modelContextWindow: 128000,
  });
  for (const used of [undefined, null, -1, 1.5, NaN, Infinity, "123", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(readGrokTokenUsageUpdate(message({ sessionUpdate: "usage_update", used, size: 128000 }), "saved-session"), null);
  }
  for (const size of [-1, null, Infinity, "128000", 1.5]) {
    assert.equal(readGrokTokenUsageUpdate(message({ sessionUpdate: "usage_update", used: 123, size }), "saved-session"), null);
  }
  for (const update of [
    { sessionUpdate: "response_completed", usage: { input_tokens: 5000, output_tokens: 100 } },
    { sessionUpdate: "session_status", schema_version: 1, session_id: "saved-session", context_window: { session_input_tokens: 900000 } },
    { sessionUpdate: "session_status", schema_version: 2, session_id: "saved-session", context_window: { context_tokens: 5000 } },
  ]) {
    assert.equal(readGrokTokenUsageUpdate(message(update), "saved-session"), null);
  }
  assert.equal(readGrokTokenUsageUpdate({ method: "other", params: { sessionId: "saved-session", update: { sessionUpdate: "usage_update", used: 123 } } }, "saved-session"), null);
  assert.equal(readGrokTokenUsageUpdate({ method: "session/update", params: { update: { sessionUpdate: "usage_update", used: 123 } } }, "saved-session"), null);
  assert.equal(readGrokTokenUsageUpdate({ method: "session/update", params: null }, "saved-session"), null);
  assert.equal(readGrokTokenUsageUpdate(message({ sessionUpdate: "usage_update", used: 123 }), ""), null);
});

test("reads the latest Grok response context with split cache counts and native output semantics", () => {
  const params = {
    sessionId: "saved-session",
    update: {
      sessionUpdate: "response_completed",
      usage: { input_tokens: 13000, output_tokens: 20, cache_read_input_tokens: 3000, cache_creation_input_tokens: 200, reasoning_tokens: 10 },
    },
  };
  for (const method of ["session/update", "_x.ai/session_notification", "_x.ai/session/update"]) {
    assert.equal(readGrokResponseContextTokens({ method, params }, "saved-session"), 16220);
  }
  assert.equal(readGrokResponseContextTokens({ method: "session/update", params }, "other-session"), null);
  assert.equal(readGrokResponseContextTokens({ method: "other", params }, "saved-session"), null);
});

test("rejects incomplete, invalid, cumulative or foreign Grok response usage", () => {
  const message = (usage: Record<string, unknown>, sessionUpdate = "response_completed") => ({
    method: "_x.ai/session_notification",
    params: { sessionId: "saved-session", update: { sessionUpdate, usage } },
  });
  assert.equal(readGrokResponseContextTokens(message({ input_tokens: 0, output_tokens: 0 }), "saved-session"), 0);
  for (const key of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
    for (const value of [null, -1, 1.5, NaN, Infinity, "123", Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(readGrokResponseContextTokens(message({ input_tokens: 100, output_tokens: 10, [key]: value }), "saved-session"), null);
    }
  }
  for (const usage of [{}, { input_tokens: 100 }, { output_tokens: 10 }, { inputTokens: 900000, outputTokens: 50000 }, { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 }]) {
    assert.equal(readGrokResponseContextTokens(message(usage), "saved-session"), null);
  }
  assert.equal(readGrokResponseContextTokens(message({ input_tokens: 100, output_tokens: 10 }, "turn_completed"), "saved-session"), null);
  assert.equal(readGrokResponseContextTokens(message({ input_tokens: 100, output_tokens: 10 }, "turn_usage"), "saved-session"), null);
  assert.equal(readGrokResponseContextTokens(message({ input_tokens: 100, output_tokens: 10 }), ""), null);
});

test("reads native Grok compaction notifications without retaining summary content", () => {
  for (const method of ["_x.ai/session_notification", "_x.ai/session/update", "session/update"]) {
    const event = readGrokCompactionEvent({
      method,
      params: {
        sessionId: "saved-session",
        update: {
          sessionUpdate: "auto_compact_completed",
          tokens_before: 8000,
          tokens_after: 2000,
          summary_preview: "private conversation",
        },
      },
    }, "saved-session");
    assert.deepEqual(event, { status: "completed", tokensBefore: 8000, tokensAfter: 2000, error: null });
  }
});

test("filters foreign or invalid Grok compaction notifications and validates token counts", () => {
  const message = {
    method: "_x.ai/session_notification",
    params: { sessionId: "saved-session", update: { sessionUpdate: "auto_compact_completed" } },
  };
  assert.equal(readGrokCompactionEvent(message, "other-session"), null);
  assert.equal(readGrokCompactionEvent({ ...message, method: "other" }, "saved-session"), null);
  assert.equal(readGrokCompactionEvent({ method: "session/update", params: null }, "saved-session"), null);
  assert.equal(readGrokCompactionEvent({ method: "session/update", params: { update: { sessionUpdate: "toString" } } }, "saved-session"), null);
  for (const [sessionUpdate, status] of [
    ["auto_compact_started", "started"],
    ["auto_compact_failed", "failed"],
    ["auto_compact_cancelled", "cancelled"],
  ]) {
    assert.deepEqual(readGrokCompactionEvent({
      ...message,
      params: { ...message.params, update: { sessionUpdate, tokens_before: -1, tokens_after: "2000", error: "provider failure" } },
    }, "saved-session"), { status, tokensBefore: null, tokensAfter: null, error: "provider failure" });
  }
});

test("reports unsupported Responses events without exposing arbitrary RPC data", () => {
  for (const streamFailure of [null, "serialization error: unknown variant `response.metadata`"] as const) {
    const error = buildGrokRequestError({
      code: -32603, message: "Internal error",
      data: streamFailure ? undefined : "serialization error: unknown variant `response.metadata`",
    }, streamFailure, "gpt-6.1-sol");
    assert.equal((error as Error & { code: string }).code, GROK_RESPONSES_STREAM_INCOMPATIBLE);
    assert.match(error.message, /gpt-6.1-sol.*response.metadata/);
    assert.match(error.message, /chat_completions/);
  }
  assert.equal(buildGrokRequestError({ message: "Network error", data: "private diagnostic" }).message, "Network error");
  assert.equal(buildGrokRequestError({ message: "Internal error", data: {} }).message, "Internal error");
});

test("reads only failed Grok retry-state diagnostics", () => {
  const failure = { sessionUpdate: "retry_state", type: "failed", message: "serialization error" };
  assert.equal(readGrokStreamFailure({ method: "_x.ai/session/update", params: { update: failure } }), "serialization error");
  assert.equal(readGrokStreamFailure({ method: "session/update", params: { update: { ...failure, type: "retrying" } } }), null);
  assert.equal(readGrokStreamFailure({ method: "other", params: { update: failure } }), null);
  assert.equal(readGrokStreamFailure({ method: "session/update", params: {} }), null);
});

test("parses a Grok session update and keeps line separators inside strings", async () => {
  const stdout = new PassThrough();
  const reader = createCodexAppServerNdjsonReader(stdout);
  const pending = reader.lines[Symbol.asyncIterator]().next();
  const text = `line\u2028break`;
  stdout.end(`${JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  })}\n`);
  const line = (await pending).value as string;
  const parsed = parseGrokJsonRpcLine(line);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    return;
  }
  assert.equal(extractGrokAssistantText(parsed.message), text);
  assert.equal(classifyGrokSessionMessage(parsed.message).type, "assistant_text");
  const completion = parseGrokJsonRpcLine(JSON.stringify({
    jsonrpc: "2.0",
    id: 4,
    result: { stopReason: "end_turn", text: "not body" },
  }));
  assert.equal(completion.ok, true);
  if (!completion.ok) {
    return;
  }
  assert.equal(extractGrokAssistantText(completion.message), "");
  assert.equal(readGrokPromptStopReason(completion.message), "end_turn");
  const initialize = buildGrokInitializeParams();
  assert.equal(initialize.protocolVersion, 1);
  const clientInfo = initialize.clientInfo as { name?: string; version?: string };
  assert.equal(clientInfo.name, "sinitek-cli-tools");
  assert.equal(clientInfo.version, GROK_CLIENT_INFO_VERSION);
  assert.equal(typeof clientInfo.version, "string");
  assert.notEqual(clientInfo.version, "");
  const capabilities = initialize.clientCapabilities as { terminal?: boolean; fs?: { readTextFile?: boolean } };
  assert.equal(capabilities.terminal, false);
  assert.equal(capabilities.fs?.readTextFile, false);
  assert.deepEqual((initialize.clientCapabilities as Record<string, unknown>)._meta, { "x.ai/statusLine": true });
  assert.deepEqual(buildGrokSessionNewParams("/tmp/grok"), {
    cwd: "/tmp/grok",
    mcpServers: [],
    _meta: { yoloMode: true },
  });
  const peerServer = { name: "sinitek_loop_peer", type: "http" as const, url: "http://127.0.0.1:43123/v1/peer/mcp",
    headers: [{ name: "Authorization", value: `Bearer ${"x".repeat(43)}` }] };
  assert.deepEqual(buildGrokSessionNewParams("/tmp/grok", [peerServer]), {
    cwd: "/tmp/grok", mcpServers: [peerServer], _meta: { yoloMode: true },
  });
  assert.deepEqual(buildGrokSessionLoadParams("grok-session", "/tmp/grok", [peerServer]), {
    sessionId: "grok-session", cwd: "/tmp/grok", mcpServers: [peerServer], _meta: { yoloMode: true },
  });
  const auth = buildGrokAuthenticateParams("cached_token");
  assert.deepEqual(auth, { methodId: "cached_token", _meta: { headless: true } });
  assert.equal(JSON.stringify(auth).includes("secret-value"), false);
  reader.close();
});

test("preserves Grok assistant and thinking text across chunk boundaries", () => {
  const chunk = (sessionUpdate: string, content: unknown) => classifyGrokSessionMessage({
    method: "session/update",
    params: { update: { sessionUpdate, content } },
  });
  const readText = (sessionUpdate: string, text: string) => {
    const event = chunk(sessionUpdate, { type: "text", text });
    if (event.type === "assistant_text" || event.type === "thinking") {
      return event.text;
    }
    return "";
  };
  const samples = [
    { name: "inter-word space", text: "Hello world", splits: [["Hello world"], ["Hello", " ", "world"], ["Hello ", "world"]] },
    { name: "blank lines", text: "first\n\nsecond", splits: [["first\n\nsecond"], ["first", "\n\n", "second"], ["first", "\n", "\n", "second"]] },
    { name: "code indent", text: "def f():\n    return 1", splits: [["def f():\n    return 1"], ["def f():", "\n", "    ", "return 1"], ["def f():\n", "    ", "return 1"]] },
    { name: "tab", text: "a\tb", splits: [["a\tb"], ["a", "\t", "b"]] },
    { name: "consecutive blank lines", text: "line\n\n\nnext", splits: [["line\n\n\nnext"], ["line", "\n\n\n", "next"], ["line", "\n", "\n", "\n", "next"]] },
    { name: "trailing space", text: "Hello ", splits: [["Hello "], ["Hello", " "], ["Hell", "o "]] },
    { name: "repeated words", text: "haha", splits: [["haha"], ["ha", "ha"], ["h", "a", "h", "a"]] },
    { name: "spaced thinking token", text: " think ", splits: [[" think "], [" ", "think", " "]] },
  ];
  for (const sessionUpdate of ["agent_message_chunk", "agent_thought_chunk"] as const) {
    const expectedType = sessionUpdate === "agent_message_chunk" ? "assistant_text" : "thinking";
    for (const sample of samples) {
      assert.deepEqual(chunk(sessionUpdate, { type: "text", text: sample.text }), {
        type: expectedType,
        text: sample.text,
      }, `${sessionUpdate} whole ${sample.name}`);
      for (const parts of sample.splits) {
        assert.equal(parts.map((part) => readText(sessionUpdate, part)).join(""), sample.text, `${sessionUpdate} split ${sample.name}`);
      }
    }
    for (const blank of [" ", "   ", "\n", "\n\n", "\t", " \t "]) {
      assert.deepEqual(chunk(sessionUpdate, { type: "text", text: blank }), {
        type: expectedType,
        text: blank,
      });
    }
    assert.deepEqual(chunk(sessionUpdate, { type: "text", text: "" }), { type: "ignored" });
    assert.deepEqual(chunk(sessionUpdate, { type: "image", data: "image-data" }), { type: "ignored" });
    assert.deepEqual(chunk(sessionUpdate, null), { type: "ignored" });
    assert.deepEqual(chunk(sessionUpdate, { type: "text", text: 1 }), { type: "ignored" });
    assert.deepEqual(chunk(sessionUpdate, { type: "text" }), { type: "ignored" });
  }
  assert.deepEqual(chunk("agent_message_chunk", [
    { type: "text", text: "a" },
    { type: "text", text: " " },
    { type: "image", data: "skip" },
    { type: "text", text: "\n" },
    { type: "text", text: "b" },
  ]), { type: "assistant_text", text: "a \nb" });
  assert.deepEqual(chunk("agent_thought_chunk", [
    { type: "text", text: " " },
    { type: "text", text: "\n" },
  ]), { type: "thinking", text: " \n" });
  assert.deepEqual(chunk("agent_message_chunk", [
    { type: "text", text: "" },
    { type: "image", data: "skip" },
  ]), { type: "ignored" });
});

test("selects grok.com when that is the only advertised auth method", () => {
  const selected = selectGrokAuthMethod(["grok.com"], {});
  assert.deepEqual(selected, { ok: true, methodId: "grok.com" });
  const preferred = selectGrokAuthMethod(["grok.com", "xai.api_key"], { XAI_API_KEY: "present" });
  assert.deepEqual(preferred, { ok: true, methodId: "xai.api_key" });
  assert.equal(JSON.stringify(buildGrokAuthenticateParams("grok.com")).includes("present"), false);
});

test("rejects empty Grok protocol input", () => {
  const parsed = parseGrokJsonRpcLine(" \n");
  assert.deepEqual(parsed, { ok: false, reason: "empty", error: "空 Grok 消息。" });
  const auth = selectGrokAuthMethod([], { XAI_API_KEY: "present" });
  assert.equal(auth.ok, false);
  if (auth.ok) {
    return;
  }
  assert.equal(auth.reason, "empty");
});

test("fails closed for invalid JSON, missing auth methods, and unlisted reasoning", () => {
  const parsed = parseGrokJsonRpcLine("{");
  assert.equal(parsed.ok, false);
  if (parsed.ok) {
    return;
  }
  assert.equal(parsed.reason, "invalid");
  const auth = selectGrokAuthMethod(["password"], { XAI_API_KEY: "present" });
  assert.equal(auth.ok, false);
  if (auth.ok) {
    return;
  }
  assert.equal(auth.reason, "unavailable");
  assert.match(auth.error, /grok login/);
  assert.match(auth.error, /XAI_API_KEY/);
  const option = findGrokReasoningOption({
    configOptions: [{ id: "reasoning_effort", options: ["low", "high"] }],
  });
  assert.equal(resolveGrokReasoningEffort("ultra", option), null);
  assert.equal(resolveGrokReasoningEffort("on", option), null);
  assert.equal(resolveGrokReasoningEffort("off", null), null);
  const params = buildGrokReasoningConfigParams("session-1", "max");
  assert.deepEqual(params, {
    sessionId: "session-1",
    configId: "reasoning_effort",
    value: "max",
  });
  assert.notEqual(params.value, "ultra");
});

test("reads official session config options and sends a scalar reasoning value", () => {
  const option = findGrokReasoningOption({
    configOptions: [{
      id: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: "low",
      options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
    }],
  });
  assert.deepEqual(option, { id: "reasoning_effort", allowed: ["low", "high"] });
  assert.equal(resolveGrokReasoningEffort("high", option), "high");
  assert.equal(resolveGrokReasoningEffort("xhigh", option), null);
  assert.deepEqual(buildGrokReasoningConfigParams("session-1", "high"), {
    sessionId: "session-1",
    configId: "reasoning_effort",
    value: "high",
  });
});


test("resumes only a real Grok session and treats end_turn as completion", () => {
  assert.equal(resolveGrokResumeSessionId("local_1_abc", null), null);
  assert.equal(resolveGrokResumeSessionId("local_1_abc", "01a1450f-97a8-7882-a51c-b39c6d30a180"), "01a1450f-97a8-7882-a51c-b39c6d30a180");
  assert.equal(resolveGrokResumeSessionId("01a1450f-97a8-7882-a51c-b39c6d30a180", null), "01a1450f-97a8-7882-a51c-b39c6d30a180");
  assert.equal(isGrokCompletedStopReason("end_turn"), true);
  assert.equal(isGrokCompletedStopReason(null), true);
  assert.equal(isGrokCompletedStopReason("cancelled"), false);
  assert.equal(isGrokCompletedStopReason("refusal"), false);
});


test("reads a Grok session id from session/load _meta", () => {
  assert.equal(readGrokSessionId({
    models: { currentModelId: "grok-4.7" },
    _meta: {
      sessionId: "01a14527-e90f-7980-9af5-d9db3333ee4d",
      "x.ai/sessionDetail": { sessionId: "01a14527-e90f-7980-9af5-d9db3333ee4d" },
    },
  }), "01a14527-e90f-7980-9af5-d9db3333ee4d");
});

function grokUpdate(update: Record<string, unknown>) {
  return classifyGrokSessionMessage({
    method: "session/update",
    params: { update },
  });
}

function formatUpdateTrace(update: Record<string, unknown>): string {
  const event = grokUpdate(update);
  assert.ok(event.type === "tool" || event.type === "tool_update");
  if (event.type !== "tool" && event.type !== "tool_update") {
    return "";
  }
  return formatGrokToolTrace(event);
}

function firstTraceLine(update: Record<string, unknown>): string {
  return formatUpdateTrace(update).split("\n")[0] ?? "";
}

test("names a Grok tool result from output type instead of the call id", () => {
  const callId = "call-2d87b215-0a75-404f-815a-686594e3def5-84";
  const event = grokUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    status: "completed",
    rawOutput: { type: "ReadFile", path: "a.ts" },
  });
  assert.equal(event.type, "tool_update");
  if (event.type !== "tool_update") {
    return;
  }
  const trace = formatGrokToolTrace(event);
  assert.equal(trace.split("\n")[0], "tool result: ReadFile");
  assert.equal(trace.includes(callId), false);
  assert.match(trace, /^tool result: ReadFile\nstatus: completed\noutput:\n/);
  assert.match(trace, /"type": "ReadFile"/);
  assert.match(trace, /"path": "a\.ts"/);

  assert.equal(firstTraceLine({
    sessionUpdate: "tool_call",
    title: "bash",
    toolCallId: callId,
    status: "in_progress",
    rawInput: { command: "pwd" },
    rawOutput: { type: "ReadFile", path: "a.ts" },
  }), "tool: bash");

  const fallback = formatUpdateTrace({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    status: "completed",
  });
  assert.equal(fallback.split("\n")[0], "tool result: tool");
  assert.equal(fallback.includes(callId), false);

  assert.equal(firstTraceLine({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    rawOutput: "{\"type\":\"ReadFile\",\"path\":\"a.ts\"}",
  }), "tool result: ReadFile");
  assert.equal(firstTraceLine({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    content: [{ type: "text", text: "hello" }, { type: "image" }, { type: "ReadFile", path: "a.ts" }],
  }), "tool result: ReadFile");
  assert.equal(firstTraceLine({
    sessionUpdate: "tool_call",
    kind: "bash",
    title: "ReadFile",
    rawOutput: { type: "grep" },
  }), "tool: bash");
  assert.equal(firstTraceLine({
    sessionUpdate: "tool_call_update",
    title: "2d87b215-0a75-404f-815a-686594e3def5",
    rawOutput: { type: "ReadFile" },
  }), "tool result: ReadFile");
  assert.equal(firstTraceLine({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    rawOutput: "{",
  }), "tool result: tool");
});


test("uses native tool metadata and TodoWrite variants before generic ACP kinds", () => {
  for (const update of [
    { kind: "think", title: "Updating plan", _meta: { "x.ai/tool": { name: "todo_write", kind: "think" } } },
    { kind: "think", title: "Updating plan", rawInput: { variant: "TodoWrite", todos: [] } },
    { kind: "think", title: "Updating plan", rawOutput: { type: "Todo", TodosUpdated: { todos: [] } } },
  ]) {
    assert.match(firstTraceLine({ sessionUpdate: "tool_call_update", ...update }), /^tool result: (todo_write|TodoWrite|Todo)$/);
  }
  assert.equal(firstTraceLine({ sessionUpdate: "tool_call", kind: "execute", title: "run_terminal_command" }), "tool: run_terminal_command");
});

test("binds the response model to a single observed provider on the selected main session", () => {
  const meta = { sessionId: "main", modelId: "wire", usage: { modelUsage: { "canonical-model": {} } } };
  const read = (fields: object) => readGrokTurnResponseModel({ _meta: { ...meta, ...fields } }, "main", "wire");
  assert.equal(read({}), "canonical-model");
  assert.equal(read({ sessionId: "other" }), null);
  assert.equal(read({ modelId: "switched" }), null);
  assert.equal(read({ modelId: undefined }), undefined);
  assert.equal(read({ usage: { modelUsage: { one: {}, two: {} } } }), null);
  assert.equal(read({ usage: {} }), "wire");
});
