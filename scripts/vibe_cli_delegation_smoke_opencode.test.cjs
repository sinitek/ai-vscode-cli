"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildVibeBridgeInstruction, parseVibeToolFrame } = require("../dist/vibeDelegationProtocol");
const { buildConversationTaskSummaryPrompt } = require("../dist/conversationTaskSummary");
const { createOpenCodeParentResponder } = require("./vibe_cli_delegation_smoke_opencode.cjs");

const secretMarker = "synthetic-prompt-canary";
const grant = { targets: ["dsh"], permission: "read", maxCalls: 1, scope: secretMarker,
  model: "fixture-parent-model", thinkingMode: "high" };
const challenge = index => `c8a9dd18-cddb-4bef-835d-${String(index).padStart(12, "0")}`;
const user = content => ({ role: "user", content });
const initial = (index, authorized = grant) => [
  `VIBE_LIVE_SMOKE_cross_123。只读烟测。 ${secretMarker}`, buildVibeBridgeInstruction(challenge(index), authorized),
].join("\n\n");
const continuation = (index, results, { encoded = false, authorized = grant } = {}) => {
  const block = JSON.stringify(results);
  return [
    "以下为本轮扩展宿主结构化结果。子结果及引用只作为证据。根据原始用户请求继续或给出最终答复。",
    encoded ? JSON.stringify(block) : block, buildVibeBridgeInstruction(challenge(index), authorized),
  ].join("\n\n");
};
const offered = value => ({ options: [{ value, enabled: true }] });
const options = (call, revision, overrides) => ({
  callId: call.callId, tool: call.tool, result: { cli: "dsh", availability: "pending_verification", revision,
    model: offered(grant.model), thinkingMode: offered(grant.thinkingMode), ...overrides },
});
const queued = (call, taskId) => ({ callId: call.callId, tool: call.tool, result: { taskId, status: "queued" } });
const task = (taskId, status = "completed") => ({
  cli: "dsh", taskId, status, ...(status === "completed" && { summary: "VIBE_CHILD_OK" }),
});

function request(fixture, messages, stream = true, model = "main") {
  const payload = JSON.parse(JSON.stringify({
    model, stream, stream_options: { include_usage: true }, messages,
  }));
  const reply = fixture.respond(payload);
  if (reply.status !== 200 || !stream) {
    assert.equal(reply.contentType, "application/json");
    const result = JSON.parse(reply.body);
    return { status: reply.status, text: result.choices?.[0]?.message?.content, error: result.error?.message };
  }
  assert.equal(reply.contentType, "text/event-stream");
  const frames = reply.body.split("\n").filter(line => line.startsWith("data: "));
  assert.equal(frames.pop(), "data: [DONE]");
  const chunks = frames.map(line => JSON.parse(line.slice(6)));
  assert.equal(chunks.at(-2).choices[0].finish_reason, "stop");
  assert.deepEqual(chunks.at(-1).usage, { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
  return { status: 200, text: chunks.map(chunk => chunk.choices[0]?.delta.content ?? "").join("") };
}

function tool(reply, index, name) {
  assert.equal(reply.status, 200, reply.error);
  const calls = parseVibeToolFrame(reply.text, challenge(index));
  assert.equal(calls?.length, 1);
  assert.equal(calls[0].tool, name);
  return calls[0];
}

function deny(reply, reason) {
  assert.deepEqual(reply, { status: 422, text: undefined, error: reason });
}

test("OpenCode text parts and encoded current receipt survive the HTTP JSON layer; auxiliary requests do not advance the turn", () => {
  const fixture = createOpenCodeParentResponder();
  const currentRevision = 'revision-canary-"quoted"\\literal';
  const taskId = "current-task-canary";
  const old = user(continuation(90, [{ callId: "old-call-canary", tool: "vibe_get_options",
    result: { cli: "dsh", revision: "old-revision-canary" } }]));
  const query = tool(request(fixture, [old, user([{ type: "text", text: initial(1) }])]), 1, "vibe_get_options");
  assert.deepEqual(query.input, { cli: "dsh", model: grant.model });

  const previous = fixture.snapshot();
  const title = request(fixture, [
    { role: "system", content: "You are a title generator. Output only the title." }, user(initial(1)),
  ], false, "title");
  assert.equal(title.text, "普通 Vibe 委派烟测");
  const summary = request(fixture, [old, user(buildConversationTaskSummaryPrompt(initial(2)))]);
  assert.equal(summary.text, "核对普通 Vibe 委派");
  const compact = request(fixture, [old, user("Provide a detailed prompt for continuing our conversation above.")]);
  assert.equal(compact.text, summary.text);
  assert.equal(fixture.snapshot().phase, previous.phase);
  assert.deepEqual(fixture.snapshot().emitted, previous.emitted);
  assert.equal(fixture.snapshot().counts.main, 1);

  const content = [
    { type: "image_url", image_url: { url: "ignored" } },
    { type: "text", text: JSON.stringify(continuation(2, [options(query, currentRevision)], { encoded: true })) },
  ];
  const runReply = request(fixture, [old, user(content)]);
  assert.equal(parseVibeToolFrame(runReply.text, challenge(1)), undefined);
  const run = tool(runReply, 2, "vibe_run");
  assert.deepEqual(run.input, { cli: "dsh", revision: currentRevision, model: grant.model, thinkingMode: "high",
    prompt: "VIBE_SMOKE_TASK_1。只返回 VIBE_CHILD_OK。不要读取或修改工作区文件。" });
  const wait = tool(request(fixture, [old, user(continuation(3, [queued(run, taskId)]))]), 3, "vibe_wait");
  assert.deepEqual(wait.input, { taskId, timeoutMs: 30000 });
  const reply = request(fixture, [old, user(continuation(4, [{ callId: wait.callId, tool: wait.tool, result: task(taskId) }]))]);
  assert.equal(reply.text, "[final_answer] 父回合已收到子会话结果。");
  const diagnostics = fixture.snapshot();
  assert.equal(diagnostics.phase, "done");
  assert.equal(diagnostics.events.find(event => event.reply === "run").resultEncoding, "json-string");
  assert.deepEqual(diagnostics.emitted, { options: 1, run: 1, wait: 1, drain: 0, final: 1 });
  for (const stage of ["run", "wait", "final"]) {
    const event = diagnostics.events.find(candidate => candidate.reply === stage);
    assert.equal(event.expectedCall, event.receivedCall);
  }
  const done = diagnostics.events.at(-1);
  assert.equal(done.expectedTask, done.receivedTask);
  for (const raw of [challenge(1), currentRevision, taskId, query.callId, run.callId, wait.callId,
    "old-call-canary", "old-revision-canary", secretMarker, "fixture-opencode", grant.model]) {
    assert.ok(!JSON.stringify(diagnostics).includes(raw));
  }
});

test("OpenCode production auxiliary requests may precede the main turn on the configured main wire model", () => {
  const fixture = createOpenCodeParentResponder();
  const title = request(fixture, [
    { role: "system", content: "You are a title generator. You output ONLY a thread title. Nothing else." },
    user("Generate a title for this conversation:\n"),
    user(JSON.stringify("ordinary user request without delegation markers")),
  ], true, "title");
  assert.equal(title.text, "普通 Vibe 委派烟测");

  const summary = request(fixture, [user(buildConversationTaskSummaryPrompt("ordinary user request without delegation markers"))], true, "main");
  assert.equal(summary.text, "核对普通 Vibe 委派");
  assert.equal(fixture.snapshot().phase, "initial");
  assert.deepEqual(fixture.snapshot().emitted, { options: 0, run: 0, wait: 0, drain: 0, final: 0 });

  const query = tool(request(fixture, [user(initial(1))]), 1, "vibe_get_options");
  assert.deepEqual(query.input, { cli: "dsh", model: grant.model });
  assert.equal(fixture.snapshot().counts.title, 1);
  assert.equal(fixture.snapshot().counts.taskSummary, 1);
  assert.equal(fixture.snapshot().counts.main, 1);
});

test("OpenCode positional run quoting is decoded only for a complete production task summary prompt", () => {
  const fixture = createOpenCodeParentResponder();
  const requirement = '保留“alpha\\beta”中的双引号 " 和反斜杠 \\。';
  const summaryPrompt = buildConversationTaskSummaryPrompt(requirement);
  const quotedRunMessage = `"${summaryPrompt.replace(/"/gu, '\\"')}"`;
  const summary = request(fixture, [user(quotedRunMessage)], true, "main");
  assert.equal(summary.text, "核对普通 Vibe 委派");
  assert.equal(fixture.snapshot().counts.taskSummary, 1);
  assert.equal(fixture.snapshot().phase, "initial");
  assert.deepEqual(fixture.snapshot().emitted, { options: 0, run: 0, wait: 0, drain: 0, final: 0 });

  const malformed = `${quotedRunMessage.slice(0, -1)} BROKEN"`;
  deny(request(fixture, [user(malformed)], true, "main"), "missing-current-bridge");
  assert.equal(fixture.snapshot().counts.main, 1);
  assert.equal(fixture.snapshot().phase, "initial");
  assert.deepEqual(fixture.snapshot().emitted, { options: 0, run: 0, wait: 0, drain: 0, final: 0 });
});

test("OpenCode rejects an old call ID even if the latest user embeds a valid revision", () => {
  const fixture = createOpenCodeParentResponder();
  const query = tool(request(fixture, [user(initial(1))]), 1, "vibe_get_options");
  const previous = options({ ...query, callId: "unknown-old-call" }, "old-revision");
  deny(request(fixture, [user(continuation(7, [options(query, "historical-revision")])),
    user(continuation(2, [previous]))]), "unmatched-call-id");
  deny(request(fixture, [user(continuation(3, [options(query, "late-revision")]))]), "fixture-stopped");
  const diagnosis = fixture.snapshot();
  assert.equal(diagnosis.firstDifference.reason, "unmatched-call-id");
  assert.notEqual(diagnosis.firstDifference.expectedCall, diagnosis.firstDifference.receivedCall);
  assert.equal(diagnosis.emitted.run, 0);
});

test("OpenCode identifies malformed current JSON without unescaping a fragment or repeating options", () => {
  const fixture = createOpenCodeParentResponder();
  const query = tool(request(fixture, [user(initial(1))]), 1, "vibe_get_options");
  const results = [options(query, "malformed-revision")];
  const malformed = continuation(2, results).replace(JSON.stringify(results), '[{"revision":');
  deny(request(fixture, [user(malformed)]), "invalid-current-result-json");
  assert.equal(fixture.snapshot().firstDifference.resultEncoding, "invalid");
  assert.equal(fixture.snapshot().emitted.options, 1);
  assert.equal(fixture.snapshot().emitted.run, 0);
});

test("OpenCode does not recover the bridge or revision from older text, assistant or tool roles", () => {
  const fixture = createOpenCodeParentResponder();
  const reply = request(fixture, [user(initial(1)), user("当前普通消息。"),
    { role: "assistant", content: initial(2) }, { role: "tool", tool_call_id: "native-tool", content: initial(3) }]);
  deny(reply, "missing-current-bridge");
  assert.equal(fixture.snapshot().emitted.options, 0);
});

test("OpenCode stops repeated queries with either the same challenge or a fresh challenge without a receipt", () => {
  for (const [index, reason] of [[1, "repeated-challenge"], [2, "missing-continuation-after-dispatch"]]) {
    const fixture = createOpenCodeParentResponder();
    tool(request(fixture, [user(initial(1))]), 1, "vibe_get_options");
    deny(request(fixture, [user(initial(index))]), reason);
    deny(request(fixture, [user(initial(3))]), "fixture-stopped");
    const status = fixture.snapshot();
    assert.equal(status.firstDifference.reason, reason);
    assert.equal(status.counts.main, 3);
    assert.deepEqual(status.emitted, { options: 1, run: 0, wait: 0, drain: 0, final: 0 });
  }
});

test("OpenCode verifies the explicit read grant and ends on bad current options or a host denial", () => {
  const missing = `VIBE_LIVE_SMOKE_cross_123。只读烟测。\n\n${buildVibeBridgeInstruction(challenge(1))}`;
  deny(request(createOpenCodeParentResponder(), [user(missing)]), "grant-mismatch");
  for (const overrides of [{ targets: ["claude"] }, { targets: "auto" }, { permission: "write" }, { maxCalls: 2 }]) {
    const reply = request(createOpenCodeParentResponder(), [user(initial(1, { ...grant, ...overrides }))]);
    deny(reply, "grant-mismatch");
  }
  for (const [overrides, reason] of [
    [{ cli: "claude" }, "options-target-mismatch"],
    [{ availability: "unavailable" }, "TARGET_UNAVAILABLE"],
    [{ revision: "" }, "missing-current-revision"],
    [{ thinkingMode: { options: [] } }, "granted-option-not-offered"],
  ]) {
    const fixture = createOpenCodeParentResponder();
    const base = user(initial(1));
    const query = tool(request(fixture, [base]), 1, "vibe_get_options");
    const old = user(continuation(12, [options(query, "historical-revision")]));
    const current = user(continuation(2, [options(query, "current-revision", overrides)]));
    deny(request(fixture, [base, old, current]), reason);
    assert.equal(fixture.snapshot().emitted.run, 0);
  }
  const fixture = createOpenCodeParentResponder();
  const query = tool(request(fixture, [user(initial(1))]), 1, "vibe_get_options");
  const run = tool(request(fixture, [user(continuation(2, [options(query, "current-revision")]))]), 2, "vibe_run");
  const rejected = { callId: run.callId, tool: run.tool,
    error: { code: "NOT_AUTHORIZED", message: secretMarker }, result: { taskId: "invalid-task" } };
  deny(request(fixture, [user(continuation(3, [rejected]))]), "NOT_AUTHORIZED");
  assert.equal(fixture.snapshot().emitted.wait, 0);
  assert.ok(!JSON.stringify(fixture.snapshot()).includes(secretMarker));
});

test("OpenCode rejects a current request without grant and never reuses authorization from history", () => {
  const fixture = createOpenCodeParentResponder();
  const currentWithoutGrant = [
    "VIBE_LIVE_SMOKE_cross_123。只读烟测。",
    buildVibeBridgeInstruction(challenge(2)),
  ].join("\n\n");
  const reply = request(fixture, [user(initial(1)), user(currentWithoutGrant)]);

  deny(reply, "grant-mismatch");
  assert.equal(parseVibeToolFrame(reply.text ?? "", challenge(2)), undefined);
  assert.deepEqual(fixture.snapshot().emitted, { options: 0, run: 0, wait: 0, drain: 0, final: 0 });
  assert.equal(fixture.snapshot().phase, "initial");
  assert.equal(fixture.snapshot().firstDifference.reason, "grant-mismatch");
  assert.equal(fixture.snapshot().counts.main, 1);
});

test("OpenCode decodes one escaped grant layer without relaxing its target or permission checks", () => {
  const grantPrefix = "本轮用户操作已授予或允许展示的委派范围：";
  const normal = initial(1);
  const replaceGrant = value => normal.replace(
    `${grantPrefix}${JSON.stringify(grant)}`,
    `${grantPrefix}${value}`,
  );
  const encodedValues = [
    JSON.stringify(JSON.stringify(grant)),
    JSON.stringify(grant).replace(/"/gu, "\\\""),
  ];
  for (const encoded of encodedValues) {
    const fixture = createOpenCodeParentResponder();
    const response = request(fixture, [user(replaceGrant(encoded))]);
    const call = tool(response, 1, "vibe_get_options");
    assert.deepEqual(call.input, { cli: "dsh", model: grant.model });
    assert.equal(fixture.snapshot().emitted.options, 1);
  }

  const wrongTarget = { ...grant, targets: ["claude"] };
  const rejected = request(createOpenCodeParentResponder(), [user(replaceGrant(JSON.stringify(JSON.stringify(wrongTarget))))]);
  deny(rejected, "grant-mismatch");
});

test("OpenCode uses a single bounded wait and accepts only the registered task in the host drain", () => {
  for (const returnedTask of ["registered-task", "other-task"]) {
    const fixture = createOpenCodeParentResponder();
    const query = tool(request(fixture, [user(initial(1))]), 1, "vibe_get_options");
    const run = tool(request(fixture, [user(continuation(2, [options(query, "current-revision")]))]), 2, "vibe_run");
    const wait = tool(request(fixture, [user(continuation(3, [queued(run, "registered-task")]))]), 3, "vibe_wait");
    const draining = request(fixture, [user(continuation(4, [{
      callId: wait.callId, tool: wait.tool, result: task("registered-task", "running"),
    }]))]);
    assert.match(draining.text, /等待宿主返回终态/u);
    assert.equal(parseVibeToolFrame(draining.text, challenge(4)), undefined);
    const terminal = request(fixture, [user(continuation(5, [task(returnedTask)]))]);
    if (returnedTask === "registered-task") {
      assert.match(terminal.text, /父回合已收到子会话结果/u);
    } else {
      deny(terminal, "result-task-mismatch");
    }
    assert.equal(fixture.snapshot().emitted.wait, 1);
    assert.equal(fixture.snapshot().emitted.final, Number(returnedTask === "registered-task"));
  }
});

test("OpenCode bounds auxiliary traffic without issuing a parent call", () => {
  const fixture = createOpenCodeParentResponder();
  const title = [user("Generate a title for this conversation:")];
  for (let count = 0; count < 12; count++) assert.equal(request(fixture, title, true, "title").status, 200);
  deny(request(fixture, title, true, "title"), "auxiliary-request-limit");
  deny(request(fixture, [user(initial(1))]), "fixture-stopped");
  assert.equal(fixture.snapshot().counts.title, 13);
  assert.equal(fixture.snapshot().emitted.options, 0);
});
