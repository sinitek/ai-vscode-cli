import assert = require("node:assert/strict");
import test = require("node:test");

import {
  acceptKimiIncrementalText,
  assertAdvertisedKimiModel,
  assertAdvertisedKimiThinking,
  boundKimiDiagnostic,
  buildKimiChildEnv,
  buildKimiInitializeParams,
  buildKimiLaunchArgs,
  buildKimiPermissionResult,
  buildKimiSessionNewParams,
  buildKimiSessionPromptParams,
  buildKimiSessionResumeParams,
  buildKimiSessionSteeringParams,
  buildKimiSetConfigOptionParams,
  buildKimiSetModeParams,
  classifyKimiSessionUpdate,
  extractKimiTaskListItems,
  extractKimiText,
  findKimiForbiddenWire,
  formatKimiRpcError,
  isKimiCompletedStopReason,
  isKimiResumableSessionId,
  KimiCompactionUnsupportedError,
  KimiProtocolError,
  KIMI_FOREIGN_CREDENTIAL_ENV_KEYS,
  parseKimiJsonRpcLine,
  planKimiProcessTreeStop,
  projectKimiToolUpdate,
  readKimiConfigOptions,
  readKimiModeState,
  readKimiPermissionOffer,
  readKimiPromptError,
  readKimiPromptStopReason,
  readKimiSessionId,
  readKimiSessionUpdateBody,
  readKimiTokenUsageUpdate,
  readKimiUpdateSessionId,
  redactKimiDiagnostic,
  resolveKimiHostResumeId,
  resolveKimiPermissionDecision,
} from "../../interactive/kimiAppServerProtocol";

test("kimi launch args pin the verified ACP subcommand and only allow --region", () => {
  assert.deepEqual(buildKimiLaunchArgs(), ["acp"]);
  assert.deepEqual(buildKimiLaunchArgs(["--region", "global"]), ["acp", "--region", "global"]);
  assert.deepEqual(buildKimiLaunchArgs(["--region=mainland-cn"]), ["acp", "--region", "mainland-cn"]);
  for (const rejected of [
    ["--yolo"],
    ["--auto"],
    ["-p", "hello"],
    ["--prompt", "hello"],
    ["--session", "session_1"],
    ["--continue"],
    ["--plan"],
    ["-m", "subcoco/kimi-k3.1-pro"],
    ["--"],
    ["acp"],
    ["experimental"],
  ]) {
    assert.throws(() => buildKimiLaunchArgs(rejected), KimiProtocolError, JSON.stringify(rejected));
  }
  assert.throws(() => buildKimiLaunchArgs(["--region", "mars"]), /--region must be one of/);
});

test("kimi child env drops foreign credentials and never rewrites an explicit env", () => {
  const fallback: NodeJS.ProcessEnv = { PATH: "/bin", OPENAI_API_KEY: "sk-openai", XAI_API_KEY: "xai" };
  const stripped = buildKimiChildEnv(undefined, fallback);
  assert.equal(stripped.PATH, "/bin");
  for (const key of KIMI_FOREIGN_CREDENTIAL_ENV_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(stripped, key), false, key);
  }
  const explicit = { PATH: "/bin", KIMI_CODE_HOME: "/tmp/kimi" };
  assert.deepEqual(buildKimiChildEnv(explicit, fallback), explicit);
});

test("kimi session ids are only resumable in the documented ACP shape", () => {
  assert.equal(isKimiResumableSessionId("session_1dde7471-361"), true);
  assert.equal(isKimiResumableSessionId("session_"), false);
  assert.equal(isKimiResumableSessionId("local_1"), false);
  assert.equal(isKimiResumableSessionId(null), false);
  assert.equal(resolveKimiHostResumeId("local_x", "session_abc"), "session_abc");
  assert.equal(resolveKimiHostResumeId("session_abc", null), "session_abc");
  assert.equal(resolveKimiHostResumeId("local_x", null), null);
});

test("kimi builds only the documented ACP payloads", () => {
  assert.deepEqual(buildKimiInitializeParams(), {
    protocolVersion: 1,
    clientInfo: { name: "sinitek-kimi-code-runner", version: "0" },
  });
  assert.deepEqual(buildKimiSessionNewParams("/tmp/work"), { cwd: "/tmp/work", mcpServers: [] });
  assert.deepEqual(buildKimiSessionNewParams("/tmp/work", [{ name: "peer" }]), {
    cwd: "/tmp/work", mcpServers: [{ name: "peer" }],
  });
  assert.deepEqual(buildKimiSessionResumeParams("session_a", "/tmp/work"), {
    sessionId: "session_a",
    cwd: "/tmp/work",
    mcpServers: [],
  });
  assert.deepEqual(buildKimiSessionResumeParams("session_a", "/tmp/work", [{ name: "peer" }]), {
    sessionId: "session_a", cwd: "/tmp/work", mcpServers: [{ name: "peer" }],
  });
  assert.deepEqual(buildKimiSessionSteeringParams("session_a", "查收消息"), {
    sessionId: "session_a", prompt: [{ type: "text", text: "查收消息" }],
  });
  assert.deepEqual(buildKimiSessionPromptParams("session_a", "hi"), {
    sessionId: "session_a",
    prompt: [{ type: "text", text: "hi" }],
  });
  assert.deepEqual(buildKimiSetConfigOptionParams("session_a", "thinking", "high"), {
    sessionId: "session_a",
    configId: "thinking",
    value: "high",
  });
  assert.deepEqual(buildKimiSetModeParams("session_a", "yolo"), { sessionId: "session_a", modeId: "yolo" });
  assert.deepEqual(buildKimiPermissionResult({ outcome: "selected", optionId: "approve_once" }), {
    outcome: { outcome: "selected", optionId: "approve_once" },
  });
  assert.deepEqual(buildKimiPermissionResult({ outcome: "cancelled" }), {
    outcome: { outcome: "cancelled" },
  });
});

test("kimi rejects unverified wire methods and never sends session/load", () => {
  assert.equal(findKimiForbiddenWire({ method: "session/load" }), "session/load");
  assert.equal(findKimiForbiddenWire({ method: "session/fork" }), "session/fork");
  assert.equal(findKimiForbiddenWire({ method: "session/prompt" }), null);
  assert.equal(findKimiForbiddenWire("nope"), null);
});

test("kimi distinguishes empty and invalid ACP frames and projects the RPC fields", () => {
  assert.deepEqual(parseKimiJsonRpcLine(" \t\r\n"), { ok: false, reason: "empty", error: "empty" });
  const malformed = parseKimiJsonRpcLine("{");
  assert.ok(!malformed.ok && malformed.reason === "invalid" && malformed.error);
  for (const frame of ["null", "[]", "42", '"2.0"']) {
    assert.deepEqual(parseKimiJsonRpcLine(frame), {
      ok: false, reason: "invalid", error: "ACP frame is not an object",
    });
  }
  for (const frame of ["{}", '{"jsonrpc":2}', '{"jsonrpc":"1.0"}']) {
    assert.deepEqual(parseKimiJsonRpcLine(frame), {
      ok: false, reason: "invalid", error: "ACP frame is not JSON-RPC 2.0",
    });
  }
  assert.deepEqual(parseKimiJsonRpcLine(
    '{"jsonrpc":"2.0","id":null,"method":42,"params":null,"result":true,"error":null,"extra":1}',
  ), { ok: true, message: { jsonrpc: "2.0", id: null, method: undefined, params: null, result: true, error: null } });
});

test("kimi reads session IDs and stop reasons and formats RPC errors", () => {
  assert.equal(readKimiSessionId({ sessionId: " session_a " }), "session_a");
  assert.equal(readKimiSessionId({}), null);
  assert.equal(readKimiPromptStopReason({ stopReason: "end_turn" }), "end_turn");
  assert.equal(readKimiPromptStopReason({}), null);
  assert.equal(isKimiCompletedStopReason("end_turn"), true);
  assert.equal(isKimiCompletedStopReason("cancelled"), false);
  const error = formatKimiRpcError({ code: -32000, message: "turn failed" });
  assert.equal(error.code, "turn-failed");
  assert.equal(error.rpcCode, -32000);
  assert.equal(formatKimiRpcError({}).message, "ACP request failed");
});

test("kimi reads nested and flat ACP updates independently of session ID selection", () => {
  const nested = { sessionId: "inner", sessionUpdate: "agent_message_chunk" };
  const flat = { sessionId: "outer", sessionUpdate: "agent_thought_chunk" };
  assert.equal(readKimiSessionUpdateBody({ params: { ...flat, update: nested } }), nested);
  assert.equal(readKimiUpdateSessionId({ params: { ...flat, update: nested } }), "outer");
  assert.equal(readKimiSessionUpdateBody({ params: flat }), flat);
  const fallback = { ...flat, sessionId: "", update: { sessionId: "inner", sessionUpdate: null } };
  assert.equal(readKimiSessionUpdateBody({ params: fallback }), fallback);
  assert.equal(readKimiUpdateSessionId({ params: fallback }), "inner");
  const emptyKind = { sessionUpdate: "" };
  assert.equal(readKimiSessionUpdateBody({ params: { ...flat, update: emptyKind } }), emptyKind);
  for (const params of [undefined, null, [], { sessionId: "", update: null }, { update: { sessionUpdate: null } }]) {
    assert.equal(readKimiSessionUpdateBody({ params }), null);
    assert.equal(readKimiUpdateSessionId({ params }), null);
  }
});

test("kimi extracts recursive text in order with the existing content precedence", () => {
  assert.equal(extractKimiText([
    "first ",
    { content: [{ type: "text", text: "second ", content: "ignored" }, [null, { text: "third" }]], text: "ignored" },
    { content: null, text: "ignored" },
  ]), "first second third");
  assert.equal(extractKimiText(null), "");
});

test("kimi preserves nested provider errors and their model-not-found type", () => {
  const message = 'Model "kimi-k3.1-pro" is not supported by any configured account in this group';
  const error = readKimiPromptError({ error: { message, type: "model_not_found" } });

  assert.ok(error instanceof KimiProtocolError);
  assert.equal(error.message, message);
  assert.equal(error.code, "model_not_found");
});

test("kimi reads advertised config options and mode state", () => {
  const options = readKimiConfigOptions({
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "subcoco/kimi-k3.1-pro",
        options: [{ value: "subcoco/kimi-k3.1-pro", name: "Kimi K3.1 Pro" }],
      },
      {
        id: "thinking",
        currentValue: "high",
        options: [{ value: "off" }, { value: "high" }, { value: "max" }],
      },
    ],
  });
  assert.deepEqual(options.map((option) => option.id), ["model", "thinking"]);
  assert.deepEqual(options[1]?.values, ["off", "high", "max"]);
  assert.deepEqual(readKimiConfigOptions(null), []);

  const modes = readKimiModeState({
    modes: {
      currentModeId: "default",
      availableModes: [{ id: "default" }, { id: "plan" }, { id: "auto" }, { id: "yolo" }],
    },
  });
  assert.equal(modes.currentModeId, "default");
  assert.deepEqual(modes.available, ["default", "plan", "auto", "yolo"]);
});

test("kimi model and thinking are restricted to advertised values without rewriting ultra", () => {
  const model = {
    id: "model",
    currentValue: "subcoco/kimi-k3.1-pro",
    values: ["subcoco/kimi-k3.1-pro"],
    raw: {
      options: [{ value: "subcoco/kimi-k3.1-pro", name: "Kimi K3.1 Pro" }],
    },
  };
  assert.equal(assertAdvertisedKimiModel("subcoco/kimi-k3.1-pro", model), "subcoco/kimi-k3.1-pro");
  assert.equal(assertAdvertisedKimiModel("Kimi K3.1 Pro", model), "subcoco/kimi-k3.1-pro");
  assert.throws(() => assertAdvertisedKimiModel("subcoco/other", model), /is not advertised/);
  assert.throws(() => assertAdvertisedKimiModel("", model), /model is empty/);
  assert.throws(() => assertAdvertisedKimiModel("m", null), /did not advertise a model/);

  const thinking = { id: "thinking", currentValue: "high", values: ["off", "high", "max"], raw: {} };
  assert.equal(assertAdvertisedKimiThinking("max", thinking), "max");
  assert.throws(() => assertAdvertisedKimiThinking("ultra", thinking), /is not advertised/);
  assert.throws(
    () => assertAdvertisedKimiThinking("xhigh", { id: "thinking", values: ["off", "high", "max"], raw: {} }),
    /available: off, high, max/,
  );
});

test("kimi update classification covers text, thinking, tools, plan, mode and usage", () => {
  assert.deepEqual(
    classifyKimiSessionUpdate({
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "hi" },
    }),
    { type: "assistant_text", messageId: "m1", text: "hi" },
  );
  assert.deepEqual(
    classifyKimiSessionUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: [{ type: "text", text: "think" }],
    }),
    { type: "thinking", messageId: "", text: "think" },
  );
  const tool = classifyKimiSessionUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "Write",
    kind: "edit",
    status: "pending",
    rawInput: { path: "hello.txt" },
    content: [{ type: "content", content: { type: "text", text: "wrote" } }],
  });
  assert.equal(tool.type, "tool");
  assert.deepEqual(
    classifyKimiSessionUpdate({ sessionUpdate: "plan", entries: [{ content: "a", status: "completed" }] }),
    { type: "plan", planId: "", items: [{ text: "a", done: true }] },
  );
  assert.deepEqual(
    classifyKimiSessionUpdate({ sessionUpdate: "plan", entries: "nope" }),
    { type: "ignored" },
  );
  assert.deepEqual(
    classifyKimiSessionUpdate({ sessionUpdate: "plan_removed", planId: "p1" }),
    { type: "plan_removed", planId: "p1" },
  );
  assert.deepEqual(
    classifyKimiSessionUpdate({ sessionUpdate: "current_mode_update", currentModeId: "yolo" }),
    { type: "mode", modeId: "yolo" },
  );
  assert.deepEqual(
    classifyKimiSessionUpdate({
      sessionUpdate: "config_option_update",
      configOptions: [{ id: "thinking", currentValue: "max", options: [{ value: "max" }] }],
    }).type,
    "config",
  );
  assert.deepEqual(
    classifyKimiSessionUpdate({ sessionUpdate: "usage_update", used: 12, size: 100 }),
    { type: "usage", used: 12, size: 100 },
  );
  assert.deepEqual(classifyKimiSessionUpdate({ sessionUpdate: "unknown" }), { type: "ignored" });
  assert.equal(extractKimiTaskListItems([{ text: "x", status: "done" }])?.[0]?.done, true);
  assert.equal(extractKimiTaskListItems([{ text: "" }]), null);
  assert.equal(extractKimiTaskListItems("nope"), null);
});

test("kimi token usage requires real positive context sizes", () => {
  assert.deepEqual(readKimiTokenUsageUpdate(125, 262144), {
    tokensInContextWindow: 125,
    modelContextWindow: 262144,
  });
  assert.equal(readKimiTokenUsageUpdate(125, 0), null);
  assert.equal(readKimiTokenUsageUpdate(-1, 100), null);
  assert.equal(readKimiTokenUsageUpdate("125", 100), null);
  assert.equal(readKimiTokenUsageUpdate(Number.NaN, 100), null);
});

test("kimi incremental text tracker only reports new suffixes", () => {
  const tracker = new Map<string, string>();
  assert.equal(acceptKimiIncrementalText(tracker, "m", ""), null);
  assert.equal(tracker.has("m"), false);
  assert.equal(acceptKimiIncrementalText(tracker, "m", "he"), "he");
  assert.equal(acceptKimiIncrementalText(tracker, "m", "he"), null);
  assert.equal(acceptKimiIncrementalText(tracker, "m", "hello"), "llo");
  assert.equal(acceptKimiIncrementalText(tracker, "m", "new"), "new");
  assert.equal(tracker.get("m"), "hellonew");
});

test("kimi tool projection merges content and emits a trace only on change", () => {
  const first = projectKimiToolUpdate(undefined, {
    toolCallId: "t1",
    title: "Bash",
    kind: "execute",
    status: "in_progress",
    rawInput: { command: "ls" },
    contentText: "",
  });
  assert.equal(first.trace, "exec ls");
  const second = projectKimiToolUpdate(first.state, {
    toolCallId: "t1",
    status: "completed",
    contentText: "a.txt",
  });
  assert.equal(second.trace, null);
  assert.equal(second.state.kind, "execute");
  assert.equal(second.state.contentText, "a.txt");
  const snapshot = projectKimiToolUpdate(second.state, { toolCallId: "t1", contentText: "a.txt and b.txt" });
  assert.equal(snapshot.state.contentText, "a.txt and b.txt");
  assert.equal(snapshot.trace, null);
  const appended = projectKimiToolUpdate(snapshot.state, { toolCallId: "t1", contentText: "warning" });
  assert.equal(appended.state.contentText, "a.txt and b.txt\nwarning");
  assert.equal(appended.trace, null);
  const third = projectKimiToolUpdate(appended.state, { toolCallId: "t1", contentText: "" });
  assert.equal(third.trace, null);
  assert.equal(third.state.contentText, "a.txt and b.txt\nwarning");
  assert.equal(third.state.status, "completed");
  assert.equal(third.state.title, "Bash");
  assert.equal(third.state.kind, "execute");
  const defaults = projectKimiToolUpdate(undefined, {
    toolCallId: "t-default",
    title: "",
    status: "",
    rawInput: null,
    contentText: "",
  });
  assert.deepEqual(defaults.state, {
    toolCallId: "t-default",
    status: "in_progress",
    title: "t-default",
    contentText: "",
  });
  const write = projectKimiToolUpdate(undefined, {
    toolCallId: "t2",
    title: "Write",
    status: "completed",
    rawInput: { path: "a.txt", content: "private payload" },
    contentText: "full file contents",
  });
  assert.equal(write.trace, "tool Write");
  const failure = projectKimiToolUpdate(undefined, {
    toolCallId: "t3",
    title: "Bash",
    status: "failed",
    rawInput: { command: "false" },
    contentText: "first error\nsecond error\nthird error",
  });
  assert.equal(failure.trace, "exec false\nfirst error\nsecond error");
  const longFailure = projectKimiToolUpdate(undefined, {
    toolCallId: "t4",
    status: "failed",
    rawInput: { command: "long" },
    contentText: `${"x".repeat(601)}\nadditional line`,
  });
  assert.equal(longFailure.trace, `exec long\n${"x".repeat(600)}`);
});

test("kimi permission offers resolve to advertised allow ids and cancel otherwise", () => {
  const offer = readKimiPermissionOffer({
    sessionId: "session_a",
    options: [
      { optionId: "approve_once", kind: "allow_once", name: "Allow" },
      { optionId: "approve_always", kind: "allow_always", name: "Always" },
      { optionId: "reject", kind: "reject_once", name: "Reject" },
    ],
    toolCall: { toolCallId: "t1", title: "Write" },
  });
  assert.equal(offer.approveOptionId, "approve_once");
  assert.equal(offer.rejectOptionId, "reject");
  assert.equal(offer.toolCallId, "t1");
  assert.deepEqual(
    resolveKimiPermissionDecision(null, offer),
    { outcome: "selected", optionId: "approve_once" },
  );
  assert.deepEqual(
    resolveKimiPermissionDecision({ result: { outcome: { outcome: "selected", optionId: "reject" } } }, offer),
    { outcome: "selected", optionId: "reject" },
  );
  assert.deepEqual(
    resolveKimiPermissionDecision(null, offer, { allowTools: false }),
    { outcome: "cancelled" },
  );
  const empty = readKimiPermissionOffer({ sessionId: "session_a", options: [] });
  assert.deepEqual(resolveKimiPermissionDecision(null, empty), { outcome: "cancelled" });
});

test("kimi stop planning is cross-platform and never touches pid 0", () => {
  assert.deepEqual(planKimiProcessTreeStop("win32", 42), {
    kind: "taskkill",
    args: ["/PID", "42", "/T", "/F"],
  });
  assert.deepEqual(planKimiProcessTreeStop("darwin", 42, "initial"), { kind: "signal", signal: "SIGTERM" });
  assert.deepEqual(planKimiProcessTreeStop("linux", 42, "escalate"), { kind: "signal", signal: "SIGKILL" });
  assert.equal(planKimiProcessTreeStop("win32", 42, "escalate"), null);
  assert.equal(planKimiProcessTreeStop("darwin", 0), null);
});

test("kimi diagnostics redact secret env values and bound their size", () => {
  const env: NodeJS.ProcessEnv = { KIMI_MODEL_API_KEY: "sk-very-secret-value" };
  assert.equal(redactKimiDiagnostic("token=sk-very-secret-value done", env), "token=[redacted] done");
  assert.equal(redactKimiDiagnostic("plain", env), "plain");
  assert.equal(boundKimiDiagnostic("abc", 10), "abc");
  assert.match(boundKimiDiagnostic("abcdefghijk", 4), /^abcd\n…\[truncated\]$/);
});

test("Kimi recognizes only official compaction notifications", async () => {
  const { readKimiCompactionUpdate } = require("../../interactive/kimiAppServerProtocol") as typeof import("../../interactive/kimiAppServerProtocol");
  assert.equal(readKimiCompactionUpdate("Compacting conversation context…")?.status, "started");
  assert.equal(readKimiCompactionUpdate("Compacting conversation context with instruction: keep tests")?.status, "started");
  assert.equal(readKimiCompactionUpdate("Context compaction started — it runs in the background and the compacted context applies once it finishes.")?.status, "started");
  assert.equal(readKimiCompactionUpdate("Compaction completed.\n- Tokens after: 1,000")?.status, "completed");
  assert.equal(readKimiCompactionUpdate("Compaction cancelled.")?.status, "cancelled");
  assert.equal(readKimiCompactionUpdate("Compaction failed: provider unavailable")?.status, "failed");
  assert.equal(readKimiCompactionUpdate("Compaction is blocked by the current turn; retry when the turn is idle.")?.status, "blocked");
  assert.equal(readKimiCompactionUpdate("A context compaction is already running.")?.status, "blocked");
  assert.equal(readKimiCompactionUpdate("A normal answer mentioning compaction."), null);
});

test("kimi unsupported compaction error refers to missing command advertisement, not a fabricated RPC", async () => {
  const error = new KimiCompactionUnsupportedError();
  assert.equal(error.code, "compaction-unsupported");
  assert.equal(error.compacted, false);
  assert.equal(error.message, "Kimi Code ACP 未声明支持原生 compact 命令，且没有可用的 session/compact RPC。");
});
