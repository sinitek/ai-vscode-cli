import assert = require("node:assert/strict");
import test = require("node:test");
import {
  acceptDshIncrementalText,
  assertAdvertisedDshModel,
  assertAdvertisedDshReasoning,
  buildDshChildEnv,
  buildDshInitializeParams,
  buildDshLaunchArgs,
  buildDshMethodNotFoundError,
  buildDshPermissionResult,
  buildDshSessionNewParams,
  buildDshSessionPromptParams,
  buildDshSessionResumeParams,
  buildDshSetConfigOptionParams,
  classifyDshSessionUpdate,
  DshCompactionUnsupportedError,
  DshProtocolError,
  DSH_ACP_PROTOCOL_VERSION,
  extractDshText,
  findDshForbiddenWire,
  parseDshJsonRpcLine,
  parseDshModelWireValue,
  planDshProcessTreeStop,
  projectDshToolUpdate,
  readDshConfigOptions,
  readDshSessionUpdateBody,
  readDshTokenUsageUpdate,
  readDshUpdateSessionId,
  redactDshDiagnostic,
  isDshCompletedStopReason,
  resolveDshHostResumeId,
  resolveDshPermissionDecision,
} from "../../interactive/dshAppServerProtocol";

const FLASH = JSON.stringify(["deepseek-official", "deepseek-v4-flash"]);
const PRO = JSON.stringify(["deepseek-official", "deepseek-v4-pro"]);

test("DSH distinguishes empty and invalid ACP frames and projects the RPC fields", () => {
  assert.deepEqual(parseDshJsonRpcLine(" \t\r\n"), { ok: false, reason: "empty", error: "empty" });
  const malformed = parseDshJsonRpcLine("{");
  assert.ok(!malformed.ok && malformed.reason === "invalid" && malformed.error);
  for (const frame of ["null", "[]", "42", '"2.0"']) {
    assert.deepEqual(parseDshJsonRpcLine(frame), {
      ok: false, reason: "invalid", error: "ACP frame is not an object",
    });
  }
  for (const frame of ["{}", '{"jsonrpc":2}', '{"jsonrpc":"1.0"}']) {
    assert.deepEqual(parseDshJsonRpcLine(frame), {
      ok: false, reason: "invalid", error: "ACP frame is not JSON-RPC 2.0",
    });
  }
  assert.deepEqual(parseDshJsonRpcLine(
    '{"jsonrpc":"2.0","id":null,"method":42,"params":null,"result":true,"error":null,"extra":1}',
  ), { ok: true, message: { jsonrpc: "2.0", id: null, method: undefined, params: null, result: true, error: null } });
});

test("DSH reads nested and flat ACP updates independently of session ID selection", () => {
  const nested = { sessionId: "inner", sessionUpdate: "agent_message_chunk" };
  const flat = { sessionId: "outer", sessionUpdate: "agent_thought_chunk" };
  assert.equal(readDshSessionUpdateBody({ params: { ...flat, update: nested } }), nested);
  assert.equal(readDshUpdateSessionId({ params: { ...flat, update: nested } }), "outer");
  assert.equal(readDshSessionUpdateBody({ params: flat }), flat);
  const fallback = { ...flat, sessionId: "", update: { sessionId: "inner", sessionUpdate: null } };
  assert.equal(readDshSessionUpdateBody({ params: fallback }), fallback);
  assert.equal(readDshUpdateSessionId({ params: fallback }), "inner");
  const emptyKind = { sessionUpdate: "" };
  assert.equal(readDshSessionUpdateBody({ params: { ...flat, update: emptyKind } }), emptyKind);
  for (const params of [undefined, null, [], { sessionId: "", update: null }, { update: { sessionUpdate: null } }]) {
    assert.equal(readDshSessionUpdateBody({ params }), null);
    assert.equal(readDshUpdateSessionId({ params }), null);
  }
});

test("DSH extracts recursive text in order with the existing content precedence", () => {
  assert.equal(extractDshText([
    "first ",
    { content: [{ type: "text", text: "second ", content: "ignored" }, [null, { text: "third" }]], text: "ignored" },
    { content: null, text: "ignored" },
  ]), "first second third");
  assert.equal(extractDshText(null), "");
});

test("DSH plans use structured task text instead of status markers or tool summaries", () => {
  const items = [
    { content: "读取执行日志", status: "completed" },
    { content: "修复任务列表", status: "in_progress" },
    { text: "运行验证", status: "pending" },
  ];
  const expected = [
    { text: "读取执行日志", done: true },
    { text: "修复任务列表", done: false },
    { text: "运行验证", done: false },
  ];
  assert.deepEqual(classifyDshSessionUpdate({ sessionUpdate: "plan", entries: items }), { type: "plan", items: expected });
  assert.deepEqual(classifyDshSessionUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "todo-1",
    title: "todo_write",
    status: "in_progress",
    rawInput: { todos: items },
  }), { type: "plan", items: expected });
  assert.deepEqual(classifyDshSessionUpdate({ sessionUpdate: "plan", entries: [] }), { type: "plan", items: [] });
  assert.equal(classifyDshSessionUpdate({ sessionUpdate: "plan", entries: [{ content: "", status: "pending" }] }).type, "ignored");
  assert.deepEqual(classifyDshSessionUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "todo-2",
    title: "todo_write",
    status: "completed",
  }), { type: "tool", toolCallId: "todo-2", title: "todo_write", status: "completed", contentText: "" });
});

test("DSH launch args stay on the ACP profile and only accept explicit patch args", () => {
  assert.deepEqual(buildDshLaunchArgs(), ["--profile", "acp"]);
  assert.deepEqual(buildDshLaunchArgs(["--patch", "/tmp/dsh-extra.yml", "--patch=/tmp/other.yml"]), [
    "--profile",
    "acp",
    "--patch",
    "/tmp/dsh-extra.yml",
    "--patch",
    "/tmp/other.yml",
  ]);
  for (const rejected of ["headless", "sdk", "tui", "desktop", "--profile", "--profile=headless", "--dump-config"]) {
    assert.throws(() => buildDshLaunchArgs([rejected]), (error: unknown) => {
      assert.equal((error as DshProtocolError).code, "agent-args");
      return true;
    });
  }
});

test("DSH child env keeps an explicit map and strips foreign credentials from the fallback", () => {
  const explicit = buildDshChildEnv({ DEEPSEEK_API_KEY: "dsh-fixture-secret", XAI_API_KEY: "kept-by-caller" }, {});
  assert.equal(explicit.XAI_API_KEY, "kept-by-caller");
  const fallback = buildDshChildEnv(undefined, {
    PATH: "/usr/bin",
    DEEPSEEK_API_KEY: "dsh-fixture-secret",
    XAI_API_KEY: "grok-fixture-secret",
    OPENAI_API_KEY: "openai-fixture-secret",
    ANTHROPIC_API_KEY: "anthropic-fixture-secret",
  });
  assert.equal(fallback.PATH, "/usr/bin");
  assert.equal(fallback.DEEPSEEK_API_KEY, "dsh-fixture-secret");
  assert.equal(fallback.XAI_API_KEY, undefined);
  assert.equal(fallback.OPENAI_API_KEY, undefined);
  assert.equal(fallback.ANTHROPIC_API_KEY, undefined);
});

test("DSH initialize goes directly to a versioned handshake without Grok metadata", () => {
  const params = buildDshInitializeParams();
  assert.equal(params.protocolVersion, DSH_ACP_PROTOCOL_VERSION);
  assert.equal(findDshForbiddenWire({ method: "initialize", params }), null);
  assert.equal("session/load" in buildDshSessionNewParams("/tmp/work"), false);
  assert.deepEqual(buildDshSessionResumeParams("sess-1", "/tmp/work"), {
    sessionId: "sess-1",
    cwd: "/tmp/work",
    mcpServers: [],
  });
  assert.deepEqual(buildDshSessionResumeParams("sess-1", "/tmp/work", [{ type: "http", name: "peer" }]), {
    sessionId: "sess-1",
    cwd: "/tmp/work",
    mcpServers: [{ type: "http", name: "peer" }],
  });
  assert.equal(findDshForbiddenWire({ method: "session/load", params: { _meta: { yoloMode: true } } }), "$.method=session/load");
});

test("DSH model wire values must be canonical and advertised", () => {
  assert.deepEqual(parseDshModelWireValue(FLASH), { provider: "deepseek-official", model: "deepseek-v4-flash" });
  assert.equal(parseDshModelWireValue("deepseek-v4-flash"), null);
  assert.equal(parseDshModelWireValue("[\"deepseek-official\", \"deepseek-v4-flash\"]"), null);
  assert.deepEqual(assertAdvertisedDshModel(FLASH, [FLASH]), { provider: "deepseek-official", model: "deepseek-v4-flash" });
  assert.throws(() => assertAdvertisedDshModel("deepseek-v4-flash", [FLASH]), (error: unknown) => {
    assert.equal((error as DshProtocolError).code, "model-wire-invalid");
    return true;
  });
  assert.throws(() => assertAdvertisedDshModel(PRO, [FLASH]), (error: unknown) => {
    assert.equal((error as DshProtocolError).code, "model-not-advertised");
    return true;
  });
});

test("DSH reasoning accepts only advertised scalar options and preserves xhigh", () => {
  assert.equal(assertAdvertisedDshReasoning("low", ["low", "high", "xhigh", "max"]), "low");
  assert.equal(assertAdvertisedDshReasoning("xhigh", ["low", "high", "xhigh", "max"]), "xhigh");
  assert.equal(assertAdvertisedDshReasoning("custom", ["custom"]), "custom");
  assert.throws(() => assertAdvertisedDshReasoning("off", ["low", "high", "xhigh", "max"]), (error: unknown) => {
    const protocolError = error as DshProtocolError;
    assert.equal(protocolError.code, "reasoning-not-advertised");
    assert.equal(protocolError.message.includes("xhigh"), true);
    return true;
  });
  assert.deepEqual(buildDshSetConfigOptionParams("sess-1", "reasoning_effort", "low"), {
    sessionId: "sess-1",
    configId: "reasoning_effort",
    value: "low",
  });
  assert.equal(typeof buildDshSetConfigOptionParams("sess-1", "model", FLASH).value, "string");
});

test("DSH config option reader keeps grouped model values and scalar reasoning values", () => {
  const options = readDshConfigOptions({
    configOptions: [
      {
        id: "model",
        currentValue: FLASH,
        options: [{ group: "deepseek-official", options: [{ value: FLASH, name: "deepseek-v4-flash" }] }],
      },
      {
        id: "reasoning_effort",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "XHigh" },
          { value: "max", name: "Max" },
        ],
      },
    ],
  });
  assert.deepEqual(options.find((option) => option.id === "model")?.values, [FLASH]);
  assert.deepEqual(options.find((option) => option.id === "reasoning_effort")?.values, ["low", "high", "xhigh", "max"]);
});

test("DSH usage ignores missing values and accepts a real zero", () => {
  assert.equal(readDshTokenUsageUpdate(undefined, 1000), null);
  assert.equal(readDshTokenUsageUpdate(12, undefined), null);
  assert.equal(readDshTokenUsageUpdate("12", 1000), null);
  assert.equal(readDshTokenUsageUpdate(Number.NaN, 1000), null);
  assert.equal(readDshTokenUsageUpdate(-1, 1000), null);
  assert.deepEqual(readDshTokenUsageUpdate(0, 1000), {
    tokensInContextWindow: 0,
    modelContextWindow: 1000,
  });
  assert.deepEqual(readDshTokenUsageUpdate(12, 1000), {
    tokensInContextWindow: 12,
    modelContextWindow: 1000,
  });
});

test("DSH text and tool updates do not replay a full snapshot", () => {
  const tracker = new Map<string, string>();
  assert.equal(acceptDshIncrementalText(tracker, "m1", ""), null);
  assert.equal(tracker.has("m1"), false);
  assert.equal(acceptDshIncrementalText(tracker, "m1", "hel"), "hel");
  assert.equal(acceptDshIncrementalText(tracker, "m1", "hello"), "lo");
  assert.equal(acceptDshIncrementalText(tracker, "m1", "hello"), null);
  assert.equal(acceptDshIncrementalText(tracker, "m1", "lo"), "lo");
  assert.equal(tracker.get("m1"), "hellolo");

  const first = projectDshToolUpdate(undefined, {
    toolCallId: "tool-1",
    title: "bash",
    status: "in_progress",
    rawInput: { command: "npm test" },
    contentText: "",
  });
  assert.equal(first.trace, "exec npm test");
  const completed = projectDshToolUpdate(first.state, {
    toolCallId: "tool-1",
    status: "completed",
    contentText: "ok",
  });
  assert.equal(completed.trace, "exec npm test\nok");
  const snapshot = projectDshToolUpdate(completed.state, {
    toolCallId: "tool-1",
    contentText: "okay",
  });
  assert.equal(snapshot.state.contentText, "okay");
  assert.equal(snapshot.trace, "exec npm test\nokay");
  const appended = projectDshToolUpdate(snapshot.state, {
    toolCallId: "tool-1",
    contentText: "more output",
  });
  assert.equal(appended.state.contentText, "okay\nmore output");
  assert.equal(appended.trace, "exec npm test\nokay\nmore output");
  const duplicate = projectDshToolUpdate(appended.state, {
    toolCallId: "tool-1",
    status: "completed",
    contentText: "okay\nmore output",
  });
  assert.equal(duplicate.trace, null);
  assert.equal(duplicate.state.rawInput, first.state.rawInput);
  const empty = projectDshToolUpdate(duplicate.state, { toolCallId: "tool-1", contentText: "" });
  assert.equal(empty.state.contentText, "okay\nmore output");
  assert.equal(empty.trace, null);
  assert.equal(projectDshToolUpdate(undefined, {
    toolCallId: "tool-2",
    title: "read",
    status: "completed",
    rawInput: { path: "src/example.ts" },
    contentText: "const answer = 42;",
  }).trace, 'tool read\n{\n  "path": "src/example.ts"\n}\nconst answer = 42;');
  assert.equal(projectDshToolUpdate(undefined, {
    toolCallId: "tool-3",
    title: "bash",
    status: "in_progress",
    contentText: "",
  }).trace, "tool bash");
});

test("DSH permission decisions fail closed unless the host selects an offered option", () => {
  assert.deepEqual(resolveDshPermissionDecision(undefined, ["allow-once", "reject-once"]), { outcome: "cancelled" });
  assert.deepEqual(resolveDshPermissionDecision({ error: { message: "cancelled" } }, ["allow-once"]), { outcome: "cancelled" });
  assert.deepEqual(
    resolveDshPermissionDecision({ result: { outcome: { outcome: "selected", optionId: "allow-always" } } }, ["allow-once", "reject-once"]),
    { outcome: "cancelled" },
  );
  assert.deepEqual(
    resolveDshPermissionDecision({ result: { outcome: { outcome: "selected", optionId: "reject-once" } } }, ["allow-once", "reject-once"]),
    { outcome: "selected", optionId: "reject-once" },
  );
  assert.deepEqual(buildDshPermissionResult({ outcome: "cancelled" }), { outcome: { outcome: "cancelled" } });
});

test("DSH resume ids ignore plugin local ids and completion does not treat an empty reason as success", () => {
  assert.equal(resolveDshHostResumeId("local_1792000000000_abc", null), null);
  assert.equal(resolveDshHostResumeId("local_1792000000000_abc", "9a871318-21c4-4603-8e65-693ba8589abe"), "9a871318-21c4-4603-8e65-693ba8589abe");
  assert.equal(resolveDshHostResumeId("9a871318-21c4-4603-8e65-693ba8589abe", null), "9a871318-21c4-4603-8e65-693ba8589abe");
  assert.equal(isDshCompletedStopReason("end_turn"), true);
  assert.equal(isDshCompletedStopReason("cancelled"), false);
  assert.equal(isDshCompletedStopReason(""), false);
  assert.equal(isDshCompletedStopReason(null), false);
});

test("DSH unknown methods use the ACP method-not-found shape", () => {
  assert.deepEqual(buildDshMethodNotFoundError("terminal/create"), {
    code: -32601,
    message: "\"Method not found\": terminal/create",
    data: { method: "terminal/create" },
  });
});

test("DSH process stop plan covers Windows taskkill and POSIX signals", () => {
  assert.deepEqual(planDshProcessTreeStop("win32", 4242, "initial"), {
    kind: "taskkill",
    args: ["/PID", "4242", "/T", "/F"],
  });
  assert.equal(planDshProcessTreeStop("win32", 4242, "escalate"), null);
  assert.deepEqual(planDshProcessTreeStop("darwin", 4242, "initial"), { kind: "signal", signal: "SIGTERM" });
  assert.deepEqual(planDshProcessTreeStop("linux", 4242, "escalate"), { kind: "signal", signal: "SIGKILL" });
  assert.equal(planDshProcessTreeStop("darwin", undefined, "initial"), null);
});

test("DSH diagnostics redact credential values and stay bounded", () => {
  const redacted = redactDshDiagnostic(
    "missing DEEPSEEK_API_KEY=dsh-fixture-secret-9f3a bearer Bearer abcdefghijklmnop",
    { DEEPSEEK_API_KEY: "dsh-fixture-secret-9f3a" },
  );
  assert.equal(redacted.includes("dsh-fixture-secret-9f3a"), false);
  assert.equal(redacted.includes("abcdefghijklmnop"), false);
  assert.match(redacted, /DEEPSEEK_API_KEY=\[redacted\]/);
});

test("DSH compaction helper cannot report success", () => {
  const error = new DshCompactionUnsupportedError();
  assert.equal(error.code, "compaction-unsupported");
  assert.equal(error.compacted, false);
  assert.equal(buildDshSessionPromptParams("sess-1", "hello").prompt instanceof Array, true);
});
