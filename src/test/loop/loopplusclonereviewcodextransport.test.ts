import { verifyLiveReviewExchange } from "../extensionHost/loopPlusReviewWireFixture";
import * as assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { realpath } from "node:fs/promises";
import { getLoopPlusDefaultAcceptanceCheckNames } from "../../loopPlusAcceptancePlan";
import { buildCloneReviewPrompt } from "../../extensionHost/loopPlusReviewPrompt";
import { parseCloneReviewReceipts } from "../../extensionHost/loopPlusReviewReceipts";
import { CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_RESPONSE, isCloneReviewId, type CloneReviewRoute } from "../../loopplusclonereview";
import {
  codexReviewExecutableIdentity, codexReviewExecutableLaunch, createCodexReviewTransport as createCodexReviewTransportCore, readCodexReviewTurn,
  type CodexReviewBinding,
} from "../../extensionHost/loopplusclonereviewcodextransport";
import type { ProviderResponseDiagnostic } from "../../loopPlusReviewProviderReasons";
import { responseText, type ReviewProviderRequest } from "../../extensionHost/loopPlusReviewProvider";
import { reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import type { FrozenCloneReviewRequest } from "../../loopplusclonereview";

const executable = process.env.CODEX_REVIEW_TEST_EXECUTABLE;
const actualCodexProtocol = executable ? test : test.skip;

const testProviderRequest: ReviewProviderRequest = async (url, init) => {
  const body = JSON.parse(init.body) as { model?: string; input?: Array<{ content?: Array<{ text?: string }> }> };
  if (body.input?.[0]?.content?.[0]?.text === CLONE_REVIEW_READY_PROMPT) {
    return Response.json({ model: body.model, status: "completed", output: [{ type: "message", role: "assistant",
      status: "completed", content: [{ type: "output_text", text: CLONE_REVIEW_READY_RESPONSE }] }] });
  }
  return globalThis.fetch(url, { ...init, redirect: "error" } as RequestInit);
};

function createCodexReviewTransport(binding: CodexReviewBinding,
  options: Parameters<typeof createCodexReviewTransportCore>[1]) {
  return createCodexReviewTransportCore(binding, { ...options, providerRequest: options.providerRequest ?? testProviderRequest });
}

test("Codex Responses receives one correction for an explicitly bound malformed report", async t => {
  const event = { eventId: "event", subtaskId: "subtask", attemptId: "attempt" };
  const material = { event, reportPolicyVersion: 3 as const, criteria: [{ id: "contracts", text: "核对契约" }],
    evidence: [{ id: "delivery-report-content", kind: "delivery" as const, text: "报告要求核对 src/View.tsx。" },
      { id: "reported-source-1", kind: "delivery" as const, text: "src/View.tsx\nexport const fixture = true;" }] };
  const request: FrozenCloneReviewRequest = { parentTaskId: "parent", reviewRunId: "run", snapshot: { id: "snapshot", materials: [material] },
    route: { cli: "codex", mainSessionId: "main", configId: "a".repeat(64), model: "fixture-model", thinking: "low" },
    expiresAt: null, signal: new AbortController().signal, events: [event] };
  const slot = { request, eventIds: [event.eventId], current: () => true };
  const sent: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ model: "fixture-model", status: "completed", output: [{ type: "message", role: "assistant",
      status: "completed", phase: "final_answer", content: [{ type: "output_text", text: 'buildReceipt event\n{"broken"\nendReceipt' }] }] });
  });
  const prompt = buildCloneReviewPrompt(request, [material]);
  const answer = await reviewWithEvidence(prompt, text => responseText({
    apiKey: "fixture", model: "fixture-model", responseModel: "fixture-model", responseUrl: "https://fixture.invalid/v1/responses",
  }, text, "low", request.signal, undefined, undefined, 1, testProviderRequest), slot);
  assert.equal(sent.length, 2);
  const body = sent[0] as { input: Array<{ content: Array<{ text: string }> }>; tools: unknown[] };
  assert.equal(body.input[0].content[0].text, prompt);
  assert.match(body.input[0].content[0].text, /报告要求核对 src\/View\.tsx/u);
  assert.match(body.input[0].content[0].text, /export const fixture = true/u);
  assert.match(body.input[0].content[0].text, /"reportPolicyVersion":3/u);
  assert.match(body.input[0].content[0].text, /delivery-report-content/u);
  assert.match(body.input[0].content[0].text, /reported-source-1/u);
  assert.deepEqual(body.tools, []);
  assert.equal(JSON.parse(answer)[0].verdict, "inconclusive");
});

test("Codex notifications may precede the start reply but a different thread, turn or missing reply cannot confirm a receipt", async () => {
  const threadId = "review-thread", turnId = "review-turn";
  const reply = { id: 5, result: { turn: { id: turnId } } };
  const input = { method: "item/completed", params: { threadId, turnId, item: { type: "userMessage" } } };
  const output = { method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", text: "receipt" } } };
  const done = { method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } };
  async function* stream(frames: Record<string, unknown>[]) { yield* frames; }
  const read = (...frames: Record<string, unknown>[]) => readCodexReviewTurn(stream(frames), new AbortController().signal, 5,
    threadId, { output: () => "receipt" });
  for (const frames of [[reply, input, output, done], [input, reply, output, done], [input, output, done, reply]]) {
    assert.deepEqual(await read(...frames), { turnId, text: "receipt" });
  }
  await assert.rejects(read(input, output, done));
  await assert.rejects(read(input, output, done, { id: 5, result: { turn: { id: "another-turn" } } }));
  await assert.rejects(read(input, reply, { ...output, params: { ...output.params, threadId: "another-thread" } }, done));
  await assert.rejects(read(reply, output, { ...done, params: { threadId, turn: { id: "another-turn", status: "completed" } } }));
});

test("Node CLI shim launches through the current Node executable when PATH is restricted", () => {
  const executablePath = "/opt/sinitek/bin/codex";
  assert.deepEqual(codexReviewExecutableLaunch(executablePath, "#!/usr/bin/env node"), {
    command: process.execPath,
    argsPrefix: [executablePath],
    ...(process.versions.electron ? { environment: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
  });
  assert.deepEqual(codexReviewExecutableLaunch(executablePath, "#!/usr/bin/env node", {
    executable: "/Applications/Editor/Code Helper (Plugin)", electron: true,
  }), {
    command: "/Applications/Editor/Code Helper (Plugin)",
    argsPrefix: [executablePath],
    environment: { ELECTRON_RUN_AS_NODE: "1" },
  });
  assert.deepEqual(codexReviewExecutableLaunch(executablePath, "#!/usr/bin/env node", {
    executable: "/usr/local/bin/node", electron: false,
  }), {
    command: "/usr/local/bin/node",
    argsPrefix: [executablePath],
  });
  assert.deepEqual(codexReviewExecutableLaunch(executablePath, "#!/bin/sh"), {
    command: executablePath,
    argsPrefix: [],
  });
});

async function setup(thinking: CloneReviewRoute["thinking"] = "high") {
  assert.ok(executable);
  const path = await realpath(executable);
  const executableIdentity = codexReviewExecutableIdentity(path, await import("node:fs/promises").then(fs => fs.stat(path, { bigint: true })));
  const binding: CodexReviewBinding = {
    provider: "openai-api-key", providerId: "synthetic-openai", providerIdentity: "synthetic-provider", executable: path,
    executableIdentity,
    apiKey: "synthetic-test-key-not-a-real-credential", project: "synthetic-project", model: "gpt-6.1-sol",
    thinking, mainSessionId: "synthetic-main-session", configurationId: randomUUID(),
  };
  const route: CloneReviewRoute = { cli: "codex", configId: binding.configurationId, model: binding.model,
    thinking, mainSessionId: binding.mainSessionId };
  return { binding, route };
}

actualCodexProtocol("real Codex app-server enforces a fresh, isolated synthetic-only review session", { timeout: 30_000 }, async () => {
  const { binding, route } = await setup();
  const syntheticText = '[{"verdict":"inconclusive","checks":[]}]';
  const received: Array<{ model: string; effort: string; prompt: string }> = [];
  const probeErrors: unknown[] = [];
  const relayErrors: unknown[] = [];
  const transport = createCodexReviewTransport(binding, { beforeFork: async () => true, syntheticUpstream: async request => {
    received.push({ model: request.model, effort: request.effort, prompt: request.prompt });
    return { model: request.model, effort: request.effort, text: request.prompt === CLONE_REVIEW_READY_PROMPT ? CLONE_REVIEW_READY_RESPONSE : syntheticText };
  }, onProbeError: error => probeErrors.push(error), onRelayError: error => relayErrors.push(error) });
  const session = await transport.openVerifiedSession(route, new AbortController().signal);
  assert.deepEqual(probeErrors, [], `Codex fork seed failed: ${JSON.stringify(probeErrors)}`);
  assert.ok(session, `Codex fork seed failed: ${JSON.stringify(probeErrors)}; relay=${relayErrors.map(error => error instanceof Error ? error.message : String(error))}`);
  assert.ok(isCloneReviewId(session.sessionId));
  assert.notEqual(session.sessionId, route.mainSessionId);
  assert.equal(session.route.configId, route.configId);
  assert.equal(session.confinement, "frozen-input-only/no-writes");
  assert.equal(session.lifecycle, "fresh-ephemeral");
  assert.equal(session.approvals, "never");
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of session.finalResponse("Only synthetic frozen evidence", new AbortController().signal)) {
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) { assert.fail(`${String(error)}; relay=${relayErrors.map(String).join(",")}`); }
  session.dispose();
  assert.equal(Buffer.concat(chunks).toString(), syntheticText);
  assert.deepEqual(relayErrors, []);
  assert.deepEqual(received.map(({ model, effort, prompt }) => ({ model, effort, prompt })), [
    { model: "gpt-6.1-sol", effort: "high", prompt: CLONE_REVIEW_READY_PROMPT },
    { model: "gpt-6.1-sol", effort: "high", prompt: "Only synthetic frozen evidence" },
  ]);
});

actualCodexProtocol("sends only the frozen prompt as a Responses input message on the provider path", { timeout: 30_000 }, async (t) => {
  const { binding, route } = await setup("low");
  const prompt = "Evaluate this frozen fixture.";
  const requests: Array<{ input: Array<{ content: Array<{ text: string }> }>; tools: unknown[]; tool_choice: string }> = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    requests.push(body);
    const promptText = body.input[0].content[0].text;
    return Response.json({ model: "provider-canonical-model", status: "completed", output: [
      { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text",
        text: promptText === CLONE_REVIEW_READY_PROMPT ? CLONE_REVIEW_READY_RESPONSE : "fixture result" }] },
    ] });
  });
  const signal = new AbortController().signal;
  const session = await createCodexReviewTransport(binding, { beforeFork: async () => true,
    providerRequest: (url, init) => globalThis.fetch(url, { ...init, redirect: "error" } as RequestInit) }).openVerifiedSession(route, signal);
  assert.ok(session);
  t.after(() => session.dispose());
  const chunks: Uint8Array[] = [];
  for await (const chunk of session.finalResponse(prompt, signal)) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "fixture result");
  assert.deepEqual(requests.map((body: { input: Array<{ content: Array<{ text: string }> }> }) => body.input[0].content[0].text),
    [CLONE_REVIEW_READY_PROMPT, prompt]);
  assert.ok(requests.every((body: { tools: unknown[]; tool_choice: string }) => body.tools.length === 0 && body.tool_choice === "none"));
});

actualCodexProtocol("reads the completed Responses event across split UTF-8 and CRLF before closing the stream", { timeout: 30_000 }, async t => {
  const { binding, route } = await setup("low");
  const result = { status: "completed", output: [
    { type: "message", role: "assistant", status: "completed", phase: "commentary", content: [{ type: "output_text", text: "正在验收" }] },
    { type: "message", role: "assistant", status: "completed", phase: "final_answer", content: [{ type: "output_text", text: "验收意见" }] },
  ] };
  const stream = Buffer.from([
    ": keepalive", "", 'data: {"type":"response.output_text.delta","delta":"partial"}', "",
    "event: response.completed", 'data: {"type":"response.completed",', "data: \"response\":" + JSON.stringify(result) + "}", "", "",
  ].join("\r\n"));
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) { for (const byte of stream) controller.enqueue(Uint8Array.of(byte)); },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } }));
  const signal = new AbortController().signal;
  const session = await createCodexReviewTransport(binding, { beforeFork: async () => true }).openVerifiedSession(route, signal);
  assert.ok(session);
  t.after(() => session.dispose());
  const chunks: Uint8Array[] = [];
  for await (const chunk of session.finalResponse("冻结材料", signal)) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "验收意见");
  assert.equal(cancelled, true);
});

actualCodexProtocol("rejects interrupted, failed and empty Responses streams", { timeout: 30_000 }, async t => {
  const { binding, route } = await setup("low");
  const completed = { type: "response.completed", response: { model: "other-model", status: "completed", output: [] } };
  const cases = [
    { events: [{ type: "response.output_text.delta", delta: "partial" }], reason: "provider-stream-ended", field: "response.stream" },
    { events: [{ type: "response.failed" }, completed], reason: "provider-stream-failed", field: "event.type" },
    { events: [{ type: "response.incomplete" }, completed], reason: "provider-incomplete", field: "event.type" },
    { events: [completed], reason: "provider-message-count", field: "response.output[type=message]" },
  ];
  let body = "";
  t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
  for (const { events, reason, field } of cases) {
    body = events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("");
    const diagnostics: Array<{ reason: string; detail?: ProviderResponseDiagnostic }> = [];
    const signal = new AbortController().signal;
    const session = await createCodexReviewTransport(binding, { beforeFork: async () => true })
      .openVerifiedSession(route, signal, (reason, _timing, detail) => diagnostics.push({ reason, detail }));
    assert.ok(session);
    try {
      await assert.rejects(session.finalResponse("冻结材料", signal)[Symbol.asyncIterator]().next());
      assert.equal(diagnostics[0].reason, reason);
      assert.equal(diagnostics[0].detail?.field, field);
      assert.equal(diagnostics[0].detail?.providerCall, 1);
    } finally {
      session.dispose();
    }
  }
});

actualCodexProtocol("distinguishes transport failure from a provider rejecting the review input", { timeout: 30_000 }, async (t) => {
  const { binding, route } = await setup("low");
  let responseStatus = 400;
  t.mock.method(globalThis, "fetch", async () => {
    if (responseStatus === 0) throw new TypeError("fetch failed");
    return new Response(null, { status: responseStatus });
  });
  for (const [status, reason] of [[400, "provider-bad-request"], [0, "provider-network-failed"]] as const) {
    responseStatus = status;
    const diagnostics: Array<{ reason: string; detail?: ProviderResponseDiagnostic }> = [];
    const signal = new AbortController().signal;
    const transport = createCodexReviewTransport(binding, { beforeFork: async () => true });
    const session = await transport.openVerifiedSession(route, signal, (code, _timing, detail) => diagnostics.push({ reason: code, detail }));
    assert.ok(session);
    try {
      await assert.rejects(session.finalResponse("Frozen example", signal)[Symbol.asyncIterator]().next());
      assert.equal(diagnostics[0].reason, reason);
      assert.equal(diagnostics[0].detail?.field, status === 400 ? "response.status" : "fetch");
      if (status === 400) assert.equal(diagnostics[0].detail?.status, 400);
      if (status === 0) assert.equal(diagnostics[0].detail?.networkErrorCode, "unknown");
    } finally {
      session.dispose();
    }
  }
});

actualCodexProtocol("does not read evidence or make a second provider call for tool-shaped reviewer output", { timeout: 30_000 }, async t => {
  const { binding, route } = await setup("low");
  const signal = new AbortController().signal;
  const event = { eventId: "event-1", subtaskId: "sub-1", attemptId: "attempt-1" };
  const request = { route, events: [event], signal, expiresAt: null, parentTaskId: "parent", reviewRunId: "review",
    snapshot: { id: "snapshot", materials: [{ event, criteria: [], evidence: [] }] } };
  let calls = 0;
  const evidenceRequest = { readEvidence: [{ eventId: event.eventId, root: "communication", path: "PRIVATE_SENTINEL_REPORT.md" }] };
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ status: "completed", output: [{ type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: JSON.stringify(evidenceRequest) }] }] });
  });
  let reads = 0;
  const transport = createCodexReviewTransport(binding, { beforeFork: async () => true, readEvidence: async () => {
    reads++;
    return "PRIVATE_SENTINEL_EVIDENCE";
  } });
  const records: Array<{ reason: string; detail?: ProviderResponseDiagnostic }> = [];
  const session = await transport.openVerifiedSession(route, signal, (reason, _timing, detail) => records.push({ reason, detail }));
  assert.ok(session);
  t.after(() => session.dispose());
  const slot = { request, eventIds: [event.eventId], current: () => true };
  const chunks: Buffer[] = [];
  for await (const chunk of session.finalResponse("验收\n{}", signal, 1, slot)) chunks.push(Buffer.from(chunk));
  assert.equal(calls, 1);
  assert.equal(reads, 0);
  const receipts = JSON.parse(Buffer.concat(chunks).toString());
  assert.deepEqual(receipts.map((row: { eventId: string; verdict: string; reason: string }) =>
    [row.eventId, row.verdict, row.reason]), [[event.eventId, "inconclusive", "receipt-checks"]]);
  assert.deepEqual(records, []);
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_SENTINEL/u);
});

actualCodexProtocol("a native Codex reviewer retries only the malformed report and keeps the valid sibling", { timeout: 30_000 }, async t => {
  const { binding, route } = await setup("low");
  const events = ["first", "second", "third"].map(id => ({ eventId: id, subtaskId: "sub-" + id, attemptId: "attempt-" + id }));
  const criteria = getLoopPlusDefaultAcceptanceCheckNames(1).map(name => ({ id: name.replace(/ /gu, "-"), text: name }));
  const materials = events.map(event => ({ event, criteria, reportPolicyVersion: 1 as const,
    evidence: [{ id: "delivery-report-content", kind: "delivery" as const, text: `核对 src/${event.eventId}.ts` },
      { id: event.eventId === "third" ? "reported-source-unavailable-1" : "reported-source-1", kind: "delivery" as const,
        text: event.eventId === "third" ? "文件缺失" : `src/${event.eventId}.ts\nexport const result = "${event.eventId}";` }] }));
  const request = { route, events, signal: new AbortController().signal, expiresAt: null, parentTaskId: "parent", reviewRunId: "run",
    snapshot: { id: "snapshot", materials } };
  const calls: string[][] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.deepEqual(body.tools, []);
    const payload = JSON.parse(body.input[0].content[0].text.split("\n").at(-1));
    assert.deepEqual(payload.materials.map((row: typeof materials[number]) => row.evidence), calls.length ? [materials[1].evidence] : materials.map(row => row.evidence));
    const ids: string[] = payload.materials.map((row: { event: { eventId: string } }) => row.event.eventId);
    calls.push(ids);
    const valid = ["acceptance passed", 'reason 已核对含有 "引号" 的返回值', ...criteria.map(check => check.id + " pass 验证记录通过")];
    const text = ids.map(id => ["buildReceipt " + id, ...(id === "second" ? ["malformed"] : id === "third" ? ["acceptance inconclusive", "reason 待核实资料。"] : valid), "endReceipt"].join("\n")).join("\n");
    return Response.json({ model: binding.model, status: "completed", output: [
      { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }] });
  });
  const transport = createCodexReviewTransport(binding, { beforeFork: async () => true });
  const session = await transport.openVerifiedSession(route, request.signal);
  assert.ok(session);
  t.after(() => session.dispose());
  const chunks = [];
  for await (const bytes of session.finalResponse(buildCloneReviewPrompt(request, materials), request.signal, 3,
    { request, eventIds: ["first", "second", "third"], current: () => true })) chunks.push(Buffer.from(bytes));
  assert.deepEqual(calls, [["first", "second", "third"], ["second"]]);
  const [valid, fallback, missing] = JSON.parse(Buffer.concat(chunks).toString());
  assert.deepEqual([missing.eventId, missing.verdict, missing.reason], ["third", "inconclusive", "receipt-evidence"]);
  t.diagnostic(JSON.stringify({ providerRequests: calls.length, orderedEvents: calls[0], tools: [], evidence: materials.map(m => m.evidence),
    responseFields: ["acceptance passed", "malformed", "acceptance passed"],
    localResults: [valid.report.acceptance, fallback.verdict, missing.verdict] }));
  assert.equal(parseCloneReviewReceipts(request, [materials[0]], JSON.stringify([valid]))?.[0].report?.acceptance, "passed");
  assert.deepEqual([fallback.eventId, fallback.verdict, fallback.reason], ["second", "inconclusive", "receipt-repair-exhausted"]);
});

actualCodexProtocol("checks the current binding independently before each native fork", { timeout: 30_000 }, async () => {
  const { binding, route } = await setup();
  const checks: boolean[] = [];
  const transport = createCodexReviewTransport(binding, {
    beforeFork: async signal => {
      checks.push(signal.aborted);
      // The main binding check has its own 30 second budget after seed startup.
      await new Promise(resolve => setTimeout(resolve, 10_500));
      return !signal.aborted;
    },
    syntheticUpstream: async request => ({ model: request.model, effort: request.effort, text: request.prompt === CLONE_REVIEW_READY_PROMPT ? CLONE_REVIEW_READY_RESPONSE : '[{"verdict":"inconclusive","checks":[]}]' }),
  });
  const sessions = await Promise.all(Array.from({ length: 3 }, () => transport.openVerifiedSession(route, new AbortController().signal)));
  assert.equal(checks.length, 3);
  assert.deepEqual(checks, [false, false, false]);
  assert.ok(sessions.every(Boolean));
  assert.equal(new Set(sessions.map(session => session?.sessionId)).size, 3);
  for (const session of sessions) session?.dispose();
});

actualCodexProtocol("refuses the native fork when the live binding check fails", { timeout: 30_000 }, async () => {
  const { binding, route } = await setup();
  const errors: Array<{ stage?: string }> = [];
  const reasons: string[] = [];
  const session = await createCodexReviewTransport(binding, {
    beforeFork: async () => false,
    onProbeError: error => errors.push(error as { stage?: string }),
    syntheticUpstream: async request => ({ model: request.model, effort: request.effort, text: "seed" }),
  }).openVerifiedSession(route, new AbortController().signal, reason => reasons.push(reason));
  assert.equal(session, undefined);
  assert.equal(errors.at(-1)?.stage, "thread-fork-binding-check");
  assert.deepEqual(reasons, ["thread-fork-binding-check"]);
});

actualCodexProtocol("route identity mismatch is rejected without opening a session", { timeout: 5_000 }, async () => {
  const { binding, route } = await setup();
  const opened = await createCodexReviewTransport(binding, { beforeFork: async () => true })
    .openVerifiedSession({ ...route, thinking: "low" }, new AbortController().signal);
  assert.equal(opened, undefined);
});

actualCodexProtocol("cancellation interrupts an in-flight synthetic review and reclaims its child", { timeout: 30_000 }, async () => {
  const { binding, route } = await setup();
  const entered = new AbortController();
  let cancelled = false;
  const transport = createCodexReviewTransport(binding, { beforeFork: async () => true, syntheticUpstream: async ({ signal, model, effort, prompt }) => {
    if (prompt === CLONE_REVIEW_READY_PROMPT) return { model, effort, text: CLONE_REVIEW_READY_RESPONSE };
    entered.abort();
    return new Promise<never>((_resolve, reject) => {
      const stop = () => { cancelled = true; reject(new Error("synthetic cancellation")); };
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) { stop(); }
    });
  } });
  const session = await transport.openVerifiedSession(route, new AbortController().signal);
  assert.ok(session);
  const chunks: Buffer[] = [];
  await assert.rejects(async () => {
    for await (const chunk of session.finalResponse("Synthetic cancellation fixture", entered.signal)) { chunks.push(Buffer.from(chunk)); }
  });
  assert.equal(cancelled, true);
  assert.deepEqual(chunks, []);
  session.dispose();
  await new Promise(resolve => setTimeout(resolve, 100));
});

actualCodexProtocol("configuration identity does not depend on credentials or executable content", async () => {
  const { binding, route } = await setup();
  assert.ok(isCloneReviewId(binding.configurationId));
  assert.equal(route.configId, binding.configurationId);
  assert.equal(JSON.stringify(route).includes(binding.apiKey), false);
});

actualCodexProtocol("reads hidden paths, full references and current contents through a native Codex session", async t => {
  const { binding, route } = await setup("low");
  await verifyLiveReviewExchange(t, route, (readEvidence, providerRequest) => createCodexReviewTransport(binding, { beforeFork: async () => true, readEvidence, providerRequest }), binding.model);
});

actualCodexProtocol("one Codex fork corrects a missing delivery criterion and settles both FIFO reports", async t => {
  const { binding, route } = await setup("low");
  await verifyLiveReviewExchange(t, route, (readEvidence, providerRequest) => createCodexReviewTransport(binding, { beforeFork: async () => true, readEvidence, providerRequest }), binding.model, "repair-scope");
});
actualCodexProtocol("valid and missing Markdown line links with a valid sibling in one Codex request", async t => {
  const { binding, route } = await setup("low");
  await verifyLiveReviewExchange(t, route, (readEvidence, providerRequest) => createCodexReviewTransport(binding, { beforeFork: async () => true, readEvidence, providerRequest }), binding.model, "line-links");
});

actualCodexProtocol("a native Codex reviewer must confirm readiness through its provider before opening", { timeout: 30_000 }, async () => {
  const { binding, route } = await setup("low");
  const prompts: string[] = [];
  const reasons: string[] = [];
  const session = await createCodexReviewTransportCore(binding, {
    beforeFork: async () => true,
    providerRequest: async (_url, init) => {
      const body = JSON.parse(init.body);
      prompts.push(body.input[0].content[0].text);
      return Response.json({ model: binding.model, status: "completed", output: [{ type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: "仍在初始化" }] }] });
    },
  }).openVerifiedSession(route, new AbortController().signal, reason => reasons.push(reason));
  assert.equal(session, undefined);
  assert.deepEqual(prompts, [CLONE_REVIEW_READY_PROMPT]);
  assert.ok(reasons.includes("ready-turn-response"));
});
