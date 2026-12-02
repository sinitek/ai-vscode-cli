import * as assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { realpath } from "node:fs/promises";
import { isCloneReviewId, type CloneReviewRoute } from "../../loopplusclonereview";
import {
  codexReviewConfigDigest, codexReviewExecutableLaunch, createCodexReviewTransport,
  type CodexReviewBinding,
} from "../../extensionHost/loopplusclonereviewcodextransport";

const executable = process.env.CODEX_REVIEW_TEST_EXECUTABLE;
const actualCodexProtocol = executable ? test : test.skip;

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
  const binding: CodexReviewBinding = {
    provider: "openai-api-key", providerId: "synthetic-openai", providerDigest: "a".repeat(64), executable: path,
    executableSha256: createHash("sha256").update(await import("node:fs/promises").then(fs => fs.readFile(path))).digest("hex"),
    apiKey: "synthetic-test-key-not-a-real-credential", project: "synthetic-project", model: "gpt-6.1-sol",
    thinking, mainSessionId: "synthetic-main-session",
  };
  const route: CloneReviewRoute = { cli: "codex", configDigest: codexReviewConfigDigest(binding), model: binding.model,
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
    return { model: request.model, effort: request.effort, text: syntheticText };
  }, onProbeError: error => probeErrors.push(error), onRelayError: error => relayErrors.push(error) });
  const session = await transport.openVerifiedSession(route, new AbortController().signal);
  assert.deepEqual(probeErrors, [], `Codex fork seed failed: ${JSON.stringify(probeErrors)}`);
  assert.ok(session, `Codex fork seed failed: ${JSON.stringify(probeErrors)}; relay=${relayErrors.map(error => error instanceof Error ? error.message : String(error))}`);
  assert.ok(isCloneReviewId(session.sessionId));
  assert.notEqual(session.sessionId, route.mainSessionId);
  assert.equal(session.route.configDigest, route.configDigest);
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
  assert.deepEqual(received.map(({ model, effort }) => ({ model, effort })), [{ model: "gpt-6.1-sol", effort: "high" }]);
  assert.match(received[0].prompt, /^Only synthetic frozen evidence$/);
});

actualCodexProtocol("sends only the frozen prompt as a Responses input message on the provider path", { timeout: 30_000 }, async (t) => {
  const { binding, route } = await setup("low");
  const prompt = "Evaluate this frozen fixture.";
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    return Response.json({ model: "provider-canonical-model", status: "completed", output: [
      { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "fixture result" }] },
    ] });
  });
  const signal = new AbortController().signal;
  const session = await createCodexReviewTransport(binding, { beforeFork: async () => true }).openVerifiedSession(route, signal);
  assert.ok(session);
  t.after(() => session.dispose());
  const chunks: Uint8Array[] = [];
  for await (const chunk of session.finalResponse(prompt, signal)) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "fixture result");
  assert.deepEqual(requests, [{ model: binding.model, input: [{ type: "message", role: "user",
    content: [{ type: "input_text", text: prompt }] }], tools: [], tool_choice: "none", store: false, stream: true,
    reasoning: { effort: "low" }, max_output_tokens: 8_192 }]);
});

actualCodexProtocol("reads the completed Responses event across split UTF-8 and CRLF before closing the stream", { timeout: 30_000 }, async t => {
  const { binding, route } = await setup("low");
  const result = { status: "completed", output: [{
    type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "验收意见" }],
  }] };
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
    { events: [{ type: "response.output_text.delta", delta: "partial" }], reason: "provider-stream-ended" },
    { events: [{ type: "response.failed" }, completed], reason: "provider-stream-failed" },
    { events: [{ type: "response.incomplete" }, completed], reason: "provider-incomplete" },
    { events: [completed], reason: "provider-response-invalid" },
  ];
  let body = "";
  t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
  for (const { events, reason } of cases) {
    body = events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("");
    const reasons: string[] = [];
    const signal = new AbortController().signal;
    const session = await createCodexReviewTransport(binding, { beforeFork: async () => true })
      .openVerifiedSession(route, signal, code => reasons.push(code));
    assert.ok(session);
    try {
      await assert.rejects(session.finalResponse("冻结材料", signal)[Symbol.asyncIterator]().next());
      assert.equal(reasons[0], reason);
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
    const reasons: string[] = [];
    const signal = new AbortController().signal;
    const transport = createCodexReviewTransport(binding, { beforeFork: async () => true });
    const session = await transport.openVerifiedSession(route, signal, code => reasons.push(code));
    assert.ok(session);
    try {
      await assert.rejects(session.finalResponse("Frozen example", signal)[Symbol.asyncIterator]().next());
      assert.equal(reasons[0], reason);
    } finally {
      session.dispose();
    }
  }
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
    syntheticUpstream: async request => ({ model: request.model, effort: request.effort, text: '[{"verdict":"inconclusive","checks":[]}]' }),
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
  const transport = createCodexReviewTransport(binding, { beforeFork: async () => true, syntheticUpstream: async ({ signal }) => {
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

actualCodexProtocol("binding digest fingerprints provider, executable, authentication, model and reasoning without exposing secrets", async () => {
  const { binding, route } = await setup();
  const changed = codexReviewConfigDigest({ ...binding, apiKey: `${binding.apiKey}-rotated` });
  assert.notEqual(changed, route.configDigest);
  assert.equal(route.configDigest.includes(binding.apiKey), false);
});
