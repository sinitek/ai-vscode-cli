import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES } from "../../loopplusclonereview";
import { grokResponseText, requestReviewProvider, responseText, type ReviewProviderRequest } from "../../extensionHost/loopPlusReviewProvider";
import type { GrokReviewProvider } from "../../interactive/grokReviewProvider";
import type { ProviderResponseDiagnostic } from "../../loopPlusReviewProviderReasons";
import { isReviewRequestId } from "../../loopPlusReviewProviderReasons";

const binding = { model: "requested-model", apiKey: "PRIVATE_SENTINEL_API_KEY", responseUrl: "https://fixture.invalid/v1/responses" };
const prompt = "PRIVATE_SENTINEL_PROMPT";
const signal = new AbortController().signal;
const mockProviderRequest: ReviewProviderRequest = (url, init) => globalThis.fetch(url, { ...init, redirect: "error" } as RequestInit);

function response(output: unknown[] = [{ type: "message", role: "assistant", status: "completed",
  content: [{ type: "output_text", text: "review result" }] }]) {
  return { model: "requested-model", status: "completed", output };
}

function provider(backend: GrokReviewProvider["backend"]): GrokReviewProvider {
  return { backend, wireModel: "wire-model", url: "https://fixture.invalid/v1/reviews", apiKey: binding.apiKey,
    providerIdentity: "fixture-provider" };
}

test("classifies each Responses envelope and message validation failure", async t => {
  let body: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  const cases: Array<{ label: string; value: unknown; reason: string; field: string }> = [
    { label: "status", value: { ...response(), status: "queued" }, reason: "provider-status-invalid", field: "response.status" },
    { label: "output array", value: { ...response(), output: null }, reason: "provider-output-invalid", field: "response.output" },
    { label: "tool call", value: response([{ type: "function_call" }]), reason: "provider-output-item-invalid", field: "response.output[].type" },
    { label: "multiple messages", value: response([
      { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "one" }] },
      { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "two" }] },
    ]), reason: "provider-message-count", field: "response.output[type=message]" },
    { label: "message role", value: response([{ type: "message", role: "user", status: "completed", content: [] }]),
      reason: "provider-message-invalid", field: "response.output[type=message].role" },
    { label: "message status", value: response([{ type: "message", role: "assistant", status: "in_progress", content: [] }]),
      reason: "provider-message-invalid", field: "response.output[type=message].status" },
    { label: "message content", value: response([{ type: "message", role: "assistant", status: "completed", content: null }]),
      reason: "provider-message-invalid", field: "response.output[type=message].content" },
    { label: "refusal", value: response([{ type: "message", role: "assistant", status: "completed",
      content: [{ type: "refusal", refusal: "PRIVATE_SENTINEL_REFUSAL" }] }]),
      reason: "provider-refusal", field: "response.output[type=message].content" },
    { label: "content part", value: response([{ type: "message", role: "assistant", status: "completed",
      content: [{ type: "audio" }] }]), reason: "provider-content-invalid", field: "response.output[type=message].content[].type" },
    { label: "content text", value: response([{ type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: null }] }]), reason: "provider-content-invalid", field: "response.output[type=message].content[].text" },
    { label: "empty text", value: response([{ type: "message", role: "assistant", status: "completed", content: [] }]),
      reason: "provider-text-empty", field: "response.output_text" },
    { label: "text limit", value: response([{ type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "x".repeat(CLONE_REVIEW_OUTPUT_MAX_BYTES + 1) }] }]),
      reason: "provider-text-limit", field: "response.output_text" },
  ];

  for (const item of cases) {
    body = item.value;
    const diagnostics: Array<{ reason: string; detail: ProviderResponseDiagnostic }> = [];
    await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
      (reason, detail) => diagnostics.push({ reason, detail }), 1, mockProviderRequest), new RegExp(item.reason));
    assert.equal(diagnostics.length, 1, item.label);
    assert.equal(diagnostics[0].reason, item.reason, item.label);
    assert.equal(diagnostics[0].detail.field, item.field, item.label);
    assert.equal(JSON.stringify(diagnostics).includes("PRIVATE_SENTINEL"), false, item.label);
  }
});

test("reports provider status, model, service tier, JSON and UTF-8 failures without response text", async t => {
  let result: Response;
  t.mock.method(globalThis, "fetch", async () => result);
  const cases: Array<{ response: Response; reason: string; field: string }> = [
    { response: new Response("PRIVATE_SENTINEL_ERROR", { status: 401 }), reason: "provider-auth-rejected", field: "response.status" },
    { response: new Response("PRIVATE_SENTINEL_ERROR", { status: 429 }), reason: "provider-rate-limited", field: "response.status" },
    { response: new Response("PRIVATE_SENTINEL_ERROR", { status: 503 }), reason: "provider-server-error", field: "response.status" },
    { response: new Response("PRIVATE_SENTINEL_ERROR", { status: 200, headers: { "content-type": "application/json" } }),
      reason: "provider-json-invalid", field: "response.body" },
    { response: new Response(Uint8Array.from([0xff]), { status: 200, headers: { "content-type": "application/json" } }),
      reason: "provider-utf8-invalid", field: "response.body" },
  ];

  for (const item of cases) {
    result = item.response;
    const diagnostics: Array<{ reason: string; detail: ProviderResponseDiagnostic }> = [];
    await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
      (reason, detail) => diagnostics.push({ reason, detail }), 1, mockProviderRequest));
    assert.equal(diagnostics[0].reason, item.reason);
    assert.equal(diagnostics[0].detail.field, item.field);
    assert.equal(JSON.stringify(diagnostics).includes("PRIVATE_SENTINEL"), false);
  }

  result = Response.json({ error: { type: "model_error", code: "model_not_found", param: "model",
    message: "PRIVATE_SENTINEL_ERROR_BODY" } }, { status: 400 });
  const upstreamDiagnostics: Array<{ reason: string; detail: ProviderResponseDiagnostic }> = [];
  await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
    (reason, detail) => upstreamDiagnostics.push({ reason, detail }), 1, mockProviderRequest));
  assert.equal(upstreamDiagnostics[0].reason, "provider-model-unavailable");
  assert.equal(upstreamDiagnostics[0].detail.providerErrorCode, "model_not_found");
  assert.equal(upstreamDiagnostics[0].detail.providerErrorParam, "model");
  assert.equal(upstreamDiagnostics[0].detail.providerErrorType, "model_error");
  assert.equal(upstreamDiagnostics[0].detail.errorBodyState, "parsed");
  assert.equal(JSON.stringify(upstreamDiagnostics).includes("PRIVATE_SENTINEL"), false);

  result = Response.json({ ...response(), model: "different-model" });
  const modelDiagnostics: ProviderResponseDiagnostic[] = [];
  await assert.rejects(responseText({ ...binding, responseModel: "expected-model" }, prompt, "low", signal,
    undefined, (_reason, detail) => modelDiagnostics.push(detail), 1, mockProviderRequest), /provider-model-mismatch/u);
  assert.equal(modelDiagnostics[0].modelMatched, false);

  result = Response.json({ ...response(), service_tier: "default" });
  const tierDiagnostics: ProviderResponseDiagnostic[] = [];
  await assert.rejects(responseText({ ...binding, serviceTier: "priority" }, prompt, "low", signal,
    undefined, (_reason, detail) => tierDiagnostics.push(detail), 1, mockProviderRequest), /provider-tier-mismatch/u);
  assert.equal(tierDiagnostics[0].serviceTierMatched, false);
});

test("records ordinary exception type while excluding its message", async t => {
  const failure = new Error("PRIVATE_SENTINEL_EXCEPTION");
  failure.stack = ["Error: PRIVATE_SENTINEL_EXCEPTION",
    "    at responseText (/private/user/home/dist/extensionHost/loopPlusReviewProvider.js:487:17)",
    "    at revealSecret (/private/user/home/private.js:2:3)"].join("\n");
  t.mock.method(globalThis, "fetch", async () => { throw failure; });
  const diagnostics: Array<{ reason: string; detail: ProviderResponseDiagnostic }> = [];
  await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
    (reason, detail) => diagnostics.push({ reason, detail }), 1, mockProviderRequest));

  assert.equal(diagnostics[0].reason, "provider-network-failed");
  assert.equal(diagnostics[0].detail.errorType, "Error");
  assert.equal(diagnostics[0].detail.errorOrigin, "loopPlusReviewProvider.js:487");
  assert.equal(JSON.stringify(diagnostics).includes("PRIVATE_SENTINEL_EXCEPTION"), false);
  assert.equal(JSON.stringify(diagnostics).includes("/private/"), false);
});

test("classifies Responses SSE completion, interruption, invalid frames and output types", async t => {
  let streamBody: string | Uint8Array = "";
  let stream = false;
  t.mock.method(globalThis, "fetch", async () => new Response(typeof streamBody === "string" ? Buffer.from(streamBody, "utf8") : streamBody,
    { headers: { "content-type": stream ? "text/event-stream" : "application/json" } }));
  const events: Array<{ body: string; reason: string; field: string }> = [
    { body: "data: [DONE]\n\n", reason: "provider-stream-ended", field: "response.stream" },
    { body: "data: {broken}\n\n", reason: "provider-json-invalid", field: "event.data" },
    { body: "data: " + JSON.stringify({ type: "response.failed" }) + "\n\n", reason: "provider-stream-failed", field: "event.type" },
    { body: "data: " + JSON.stringify({ type: "response.incomplete" }) + "\n\n", reason: "provider-incomplete", field: "event.type" },
    { body: "data: " + JSON.stringify({ type: "response.completed", response: response([{ type: "function_call" }]) }) + "\n\n",
      reason: "provider-output-item-invalid", field: "response.output[].type" },
    { body: "data: " + JSON.stringify({ type: "response.completed", response: null }) + "\n\n",
      reason: "provider-envelope-invalid", field: "event.response" },
  ];
  for (const item of events) {
    stream = true;
    streamBody = item.body;
    const diagnostics: Array<{ reason: string; detail: ProviderResponseDiagnostic }> = [];
    await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
      (reason, detail) => diagnostics.push({ reason, detail }), 1, mockProviderRequest), new RegExp(item.reason));
    assert.equal(diagnostics[0].reason, item.reason);
    assert.equal(diagnostics[0].detail.field, item.field);
  }

  stream = true;
  streamBody = Uint8Array.from([0xff]);
  const utf8Diagnostics: string[] = [];
  await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
    reason => utf8Diagnostics.push(reason), 1, mockProviderRequest), /provider-utf8-invalid/u);
  assert.deepEqual(utf8Diagnostics, ["provider-utf8-invalid"]);

  stream = false;
  const text = "x".repeat(CLONE_REVIEW_OUTPUT_MAX_BYTES + 1);
  streamBody = JSON.stringify(response([{ type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text }] }]));
  const oversizedDiagnostics: ProviderResponseDiagnostic[] = [];
  await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
    (_reason, detail) => oversizedDiagnostics.push(detail), 1, mockProviderRequest), /provider-text-limit/u);
  assert.equal(oversizedDiagnostics[0].textBytes, CLONE_REVIEW_OUTPUT_MAX_BYTES + 1);
});

test("preserves the upstream cause across JSON errors, flat and nested SSE errors and incomplete responses", async t => {
  const upstream = { type: "invalid_request_error", code: "unsupported_parameter", param: "service_tier", message: prompt };
  const cases = [
    { event: { type: "error", code: upstream.code, param: upstream.param, message: prompt },
      reason: "provider-bad-request", code: upstream.code, param: upstream.param },
    { event: { type: "error", error: upstream },
      reason: "provider-bad-request", type: upstream.type, code: upstream.code, param: upstream.param },
    { event: { type: "response.failed", response: { error: { code: "model_not_found", param: "model" } } },
      reason: "provider-model-unavailable", code: "model_not_found", param: "model" },
    { event: { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } },
      reason: "provider-incomplete", incomplete: "max_output_tokens" },
    { json: { status: "incomplete", incomplete_details: { reason: "content_filter" } }, reason: "provider-incomplete", incomplete: "content_filter" },
    { json: { status: "incomplete", incomplete_details: { reason: prompt } }, reason: "provider-incomplete", incomplete: "other" },
    { json: { status: "failed", error: { code: "insufficient_quota" } }, reason: "provider-quota-exhausted", code: "insufficient_quota" },
    { json: { error: upstream }, reason: "provider-bad-request", type: upstream.type, code: upstream.code, param: upstream.param },
    { event: { type: "error", error: { code: prompt, param: prompt, type: "constructor" } },
      reason: "provider-stream-failed", code: "other", param: "other", type: "other" },
  ];
  let reply: Response;
  t.mock.method(globalThis, "fetch", async () => reply);
  for (const item of cases) {
    reply = item.event ? new Response("data: " + JSON.stringify(item.event) + "\n\n", { headers: { "content-type": "text/event-stream" } })
      : Response.json(item.json);
    const records: ProviderResponseDiagnostic[] = [];
    await assert.rejects(responseText({ ...binding, responseModel: "expected-model" }, prompt, "low", signal, undefined,
      (_reason, detail) => records.push(detail), 1, mockProviderRequest), { message: item.reason });
    assert.equal(records.length, 1);
    const [detail] = records;
    assert.equal(detail.status, 200);
    assert.equal(detail.contentType, item.event ? "text/event-stream" : "application/json");
    assert.equal(detail.providerErrorCode, item.code);
    assert.equal(detail.providerErrorParam, item.param);
    assert.equal(detail.providerErrorType, item.type);
    assert.equal(detail.incompleteReason, item.incomplete);
    assert.doesNotMatch(JSON.stringify(records), /PRIVATE_SENTINEL|constructor/u);
  }
});

test("records provider request correlation and classified message evidence without persisting provider prose", async t => {
  const rawMessage = "upstream timeout after 30 seconds PRIVATE_SENTINEL";
  const reply = new Response("data: " + JSON.stringify({ type: "error", code: "edge_timeout_4917", param: "PRIVATE_SENTINEL",
    message: rawMessage }) + "\n\n", {
    headers: { "content-type": "text/event-stream", "x-request-id": "req_0123456789abcdef0123456789abcdef" },
  });
  let requestHeaders: Headers | undefined;
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    requestHeaders = new Headers(init?.headers);
    return reply;
  });
  const diagnostics: ProviderResponseDiagnostic[] = [];
  await assert.rejects(responseText(binding, prompt, "low", signal, undefined,
    (_reason, detail) => diagnostics.push(detail), 1, mockProviderRequest));
  assert.ok(isReviewRequestId(requestHeaders?.get("x-client-request-id")));
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].clientRequestId, requestHeaders!.get("x-client-request-id"));
  assert.equal(diagnostics[0].providerRequestId, "req_0123456789abcdef0123456789abcdef");
  assert.equal(diagnostics[0].providerMessageHint, "timeout");
  assert.equal(diagnostics[0].providerErrorCode, "other");
  assert.match(diagnostics[0].providerErrorSignature!, /^[a-f0-9]{16}$/u);
  assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE_SENTINEL|upstream timeout/u);
  assert.equal(isReviewRequestId("PRIVATE_SENTINEL"), false);
  assert.equal(isReviewRequestId("req_0123456789abcdef0123456789abcdef"), true);
});

test("keeps the HTTP status when reading or cancelling the error body stalls", { timeout: 3000 }, async t => {
  const waiting = new Promise<void>(() => {});
  const result = new Response(new ReadableStream({ pull: () => waiting, cancel: () => waiting }), { status: 503 });
  t.mock.method(globalThis, "fetch", async () => result);
  const records: ProviderResponseDiagnostic[] = [];
  await assert.rejects(responseText(binding, prompt, "low", signal, undefined, (reason, detail) => {
    assert.equal(reason, "provider-server-error");
    records.push(detail);
  }, 1, mockProviderRequest));
  assert.equal(records[0]?.status, 503);
  assert.equal(records[0]?.errorBodyState, "timeout");
});

test("classifies Grok chat-completions and Messages rejection shapes", async t => {
  let result: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json(result));
  const cases: Array<{ backend: GrokReviewProvider["backend"]; value: unknown; reason: string; field: string }> = [
    { backend: "chat_completions", value: { model: "observed", choices: [] }, reason: "provider-message-count", field: "response.choices" },
    { backend: "chat_completions", value: { model: "observed", choices: [{ finish_reason: "content_filter",
      message: { role: "assistant", content: null } }] }, reason: "provider-refusal", field: "response.choices[0].finish_reason" },
    { backend: "chat_completions", value: { model: "observed", choices: [{ finish_reason: "stop",
      message: { role: "assistant", content: null } }] }, reason: "provider-content-invalid", field: "response.choices[0].message.content" },
    { backend: "messages", value: { model: "observed", role: "assistant", stop_reason: "max_tokens", content: [] },
      reason: "provider-incomplete", field: "response.stop_reason" },
    { backend: "messages", value: { error: { type: "authentication_error", message: prompt } },
      reason: "provider-auth-rejected", field: "response.error" },
    { backend: "chat_completions", value: { error: { code: "model_not_found", message: prompt } },
      reason: "provider-model-unavailable", field: "response.error" },
    { backend: "messages", value: { model: "observed", role: "assistant", stop_reason: "end_turn",
      content: [{ type: "tool_use" }] }, reason: "provider-output-item-invalid", field: "response.content[].type" },
  ];

  for (const item of cases) {
    result = item.value;
    const diagnostics: Array<{ reason: string; detail: ProviderResponseDiagnostic }> = [];
    await assert.rejects(grokResponseText(provider(item.backend), "observed", prompt, "low", signal,
      (reason, detail) => diagnostics.push({ reason, detail }), 1, mockProviderRequest), new RegExp(item.reason));
    assert.equal(diagnostics[0].reason, item.reason);
    assert.equal(diagnostics[0].detail.protocol, item.backend === "messages" ? "messages" : "chat-completions");
    assert.equal(diagnostics[0].detail.field, item.field);
  }
});

for (const phase of ["headers", "body"] as const) {
  test(`provider ${phase} wait stays open until the review signal cancels it`, { timeout: 5000 }, async t => {
    Reflect.apply(t.mock.timers.enable, t.mock.timers, [{ apis: ["setTimeout"] }]);
    const controller = new AbortController();
    let received!: () => void;
    let disconnected!: () => void;
    const arrived = new Promise<void>(resolve => { received = resolve; });
    const closed = new Promise<void>(resolve => { disconnected = resolve; });
    const server = createServer((req, res) => {
      assert.equal(req.headers["accept-encoding"], "identity");
      req.resume();
      res.once("close", disconnected);
      if (phase === "body") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("partial");
      }
      received();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { controller.abort(); server.closeAllConnections(); server.close(); });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/review`;
    let settled = false;
    const pending = requestReviewProvider(url, { method: "POST", headers: {}, body: "fixture", signal: controller.signal })
      .then(response => response.text()).finally(() => { settled = true; });
    const rejection = assert.rejects(pending);
    await arrived;
    t.mock.timers.tick(6 * 60_000);
    await setImmediate();
    assert.equal(settled, false);
    controller.abort("review-deadline");
    await rejection;
    await closed;
  });
}

test("provider HTTP request preserves UTF-8 bodies and rejects redirects without forwarding credentials", { timeout: 5000 }, async t => {
  let forwarded = false;
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/unexpected" }).end();
      return;
    }
    if (req.url === "/unexpected") forwarded = true;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(response([{ type: "message", role: "assistant",
      status: "completed", content: [{ type: "output_text", text: "已就绪" }] }])));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal(await responseText({ ...binding, responseUrl: url + "/review" }, prompt, "low", signal), "已就绪");
  const reasons: string[] = [];
  await assert.rejects(responseText({ ...binding, responseUrl: url + "/redirect" }, prompt, "low", signal, undefined,
    reason => reasons.push(reason)));
  assert.deepEqual(reasons, ["provider-request-failed"]);
  assert.equal(forwarded, false);
});
