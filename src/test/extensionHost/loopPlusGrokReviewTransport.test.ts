import { verifyLiveReviewExchange } from "./loopPlusReviewWireFixture";
import assert = require("node:assert/strict");
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test = require("node:test");
import { serializeGrokToml } from "../../config/grokToml";
import { LoopPlusCloneReviewRunner } from "../../extensionHost/loopplusclonereviewrunner";
import { grokResponseText, type ReviewProviderRequest } from "../../extensionHost/loopPlusReviewProvider";
import { buildCloneReviewPrompt } from "../../extensionHost/loopPlusReviewPrompt";
import { reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import { CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_RESPONSE, type FrozenCloneReviewRequest } from "../../loopplusclonereview";
import { installVscodeMock } from "../vscodeMock";

const executable = process.env.GROK_REVIEW_TEST_EXECUTABLE;
const mockProviderRequest: ReviewProviderRequest = (url, init) => globalThis.fetch(url, { ...init, redirect: "error" } as RequestInit);

test("Grok provider receives one correction for an explicitly bound malformed report", async t => {
  const event = { eventId: "event", subtaskId: "subtask", attemptId: "attempt" };
  const material = { event, reportPolicyVersion: 3 as const, criteria: [{ id: "contracts", text: "核对契约" }],
    evidence: [{ id: "delivery-report-content", kind: "delivery" as const, text: "报告要求核对 src/View.tsx。" },
      { id: "reported-source-1", kind: "delivery" as const, text: "src/View.tsx\nexport const fixture = true;" }] };
  const request: FrozenCloneReviewRequest = { parentTaskId: "parent", reviewRunId: "run", snapshot: { id: "snapshot", materials: [material] },
    route: { cli: "grok", mainSessionId: "main", configId: "a".repeat(64), model: "fixture-model", thinking: "low" },
    expiresAt: null, signal: new AbortController().signal, events: [event] };
  const slot = { request, eventIds: [event.eventId], current: () => true };
  const sent: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ model: "fixture-wire", choices: [{ finish_reason: "stop",
      message: { role: "assistant", content: 'buildReceipt event\n{"broken"\nendReceipt' } }] });
  });
  const provider = { backend: "chat_completions" as const, wireModel: "fixture-wire", url: "https://fixture.invalid/v1/chat/completions",
    apiKey: "fixture", providerIdentity: "fixture-provider" };
  const prompt = buildCloneReviewPrompt(request, [material]);
  assert.doesNotMatch(prompt, /sha-?256|checksum|校验和清单|十六进制摘要/iu);
  const answer = await reviewWithEvidence(prompt, text => grokResponseText(provider,
    "fixture-wire", text, "low", request.signal, undefined, 1, mockProviderRequest), slot);
  assert.equal(sent.length, 2);
  const body = sent[0] as { messages: Array<{ content: string }> };
  assert.doesNotMatch(body.messages[0].content, /sha-?256|checksum|校验和清单|十六进制摘要/iu);
  assert.match(body.messages[0].content, /报告要求核对 src\/View\.tsx/u);
  assert.match(body.messages[0].content, /export const fixture = true/u);
  assert.match(body.messages[0].content, /"reportPolicyVersion":3/u);
  assert.match(body.messages[0].content, /delivery-report-content/u);
  assert.match(body.messages[0].content, /reported-source-1/u);
  assert.equal(JSON.parse(answer)[0].verdict, "inconclusive");
});

test("three native Grok forks review deliveries during an active ACP prompt and isolate malformed receipts", { skip: !executable, timeout: 60_000 }, async (t) => {
  installVscodeMock();
  const { GrokInteractiveRunner } = await import("../../interactive/grokRunner");
  const { createGrokReviewTransport, grokReviewRoute } = await import("../../extensionHost/loopPlusGrokReviewTransport");
  const root = await mkdtemp(join(tmpdir(), "loopplus-grok-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const cwd = join(root, "workspace");
  await mkdir(home);
  await mkdir(cwd);
  const previous = process.env.GROK_HOME;
  process.env.GROK_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = previous; });

  let readinessCalls = 0;
  const calls: string[][] = [];
  const errors: unknown[] = [];
  let allStarted!: () => void;
  const barrier = new Promise<void>(resolve => { allStarted = resolve; });
  let mainStarted!: () => void;
  let finishMain!: () => void;
  const active = new Promise<void>(resolve => { mainStarted = resolve; });
  const held = new Promise<void>(resolve => { finishMain = resolve; });
  t.after(() => finishMain());
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (body.stream === true) {
        // Grok also requests a conversation title with the last user message attached.
        const title = body.messages.length === 2 && body.messages[0].role === "system" && /title/i.test(body.messages[0].content);
        if (!title) {
          assert.equal(body.model, "grok-4.7");
          assert.equal(body.messages.at(-1)?.content, "<user_query>\nHOLD_MAIN_QUESTION\n</user_query>");
          mainStarted();
          await held;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        const content = title ? "验收测试" : "MAIN_OK";
        for (const choice of [{ delta: { role: "assistant", content }, finish_reason: null }, { delta: {}, finish_reason: "stop" }]) {
          res.write("data: " + JSON.stringify({ id: "main-response", object: "chat.completion.chunk", created: 1, model: body.model,
            choices: [{ index: 0, ...choice }] }) + "\n\n");
        }
        res.end("data: [DONE]\n\n");
        return;
      }
      assert.equal(body.stream, false);
      assert.equal(body.model, "grok-4.7");
      assert.equal(body.reasoning_effort, "low");
      assert.equal(body.tools, undefined);
      assert.equal(body.messages.length, 1);
      assert.equal(body.messages[0].role, "user");
      const prompt: string = body.messages[0].content;
      if (prompt === CLONE_REVIEW_READY_PROMPT) {
        readinessCalls++;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ model: body.model, choices: [{ finish_reason: "stop",
          message: { role: "assistant", content: CLONE_REVIEW_READY_RESPONSE } }] }));
        return;
      }
      assert.doesNotMatch(prompt, /<user_info>|<system-reminder>|Initialize empty Loop\+ seed/);
      const { materials, ...binding } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
      for (const material of materials) {
        const id = material.event.eventId;
        assert.deepEqual(material.evidence.slice(0, 2).map((item: { text: string }) => item.text),
          [`报告引用 src/${id}.ts`, `src/${id}.ts\nexport const id = "${id}";`]);
      }
      calls.push(materials.map((m: { event: { eventId: string } }) => m.event.eventId));
      if (calls.length === 3) allStarted();
      await barrier;
      const receipts = materials.map((m: { event: { eventId: string }; criteria: { policy: { id: string; priority: string }[] }[] }) => {
        const high = m.criteria[0].policy.filter(item => item.priority === "high").map(item => item.id);
        assert.ok(high.includes("core_correctness_contracts"));
        const failed = m.event.eventId === "event-0";
        const verdict = failed ? "fail" : "pass";
        return { ...binding, ...m.event, verdict, checks: [{ criterionId: "contracts", verdict, evidenceIds: ["proof"],
          ratings: [[verdict, "proof", failed ? "返回结果缺少约定字段" : "核对返回契约和边界通过", failed ? ["core_correctness_contracts"] : high]] }] };
      });
      res.setHeader("content-type", "application/json");
      const output = receipts.map((row: { eventId: string }) => {
        const broken = row.eventId === "event-1" || (row.eventId === "event-4" && materials.length > 1);
        return ["buildReceipt " + row.eventId, broken ? '{"unterminated' : JSON.stringify(row), "endReceipt"].join("\n");
      }).join("\n");
      res.end(JSON.stringify({ model: body.model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: output } }] }));
    } catch (error) { errors.push(error); res.writeHead(400).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { allStarted(); server.closeAllConnections(); server.close(); });
  const config = serializeGrokToml({ models: { default: "grok" }, model: { grok: { model: "grok-4.7", api_key: "fixture",
    api_backend: "chat_completions", base_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` } } });
  assert.ok(config.ok);
  const file = join(home, "config.toml");
  await writeFile(file, config.content);
  const main = new GrokInteractiveRunner({ cwd, command: executable, model: "grok", thinkingMode: "low", agentArgs: [],
    env: { ...process.env, HOME: home, USERPROFILE: home } });
  t.after(() => main.disposeAndWait());
  const { acpSessionId } = await main.start();
  const identity = main.readReviewIdentity(acpSessionId);
  assert.ok(identity);
  let mainAnswer = "";
  const parentTurn = main.prompt("HOLD_MAIN_QUESTION", { onAssistantDelta: text => { mainAnswer += text; } });
  await Promise.race([active, parentTurn.then(() => assert.fail("main prompt ended before reviewers started"))]);
  const route = grokReviewRoute(identity, "fixture", "low");
  const transport = createGrokReviewTransport(identity, route);
  const sessionIds = new Set<string>();
  const runner = new LoopPlusCloneReviewRunner({
    isCurrent: () => main.readReviewIdentity(acpSessionId) === identity,
    transport: { async openVerifiedSession(...args) {
      const session = await transport.openVerifiedSession(...args);
      if (session) sessionIds.add(session.sessionId);
      return session;
    } },
  });
  const events = Array.from({ length: 9 }, (_, index) => ({
    subtaskId: "sub-" + index, eventId: "event-" + index, attemptId: "attempt-" + index,
  }));
  const signal = AbortSignal.timeout(30_000);
  const result = await runner.run({ parentTaskId: "task", reviewRunId: "run", expiresAt: Date.now() + 30_000, signal, route,
    events, snapshot: { id: "snapshot", materials: events.map(event => ({ event, criteria: [{ id: "contracts", text: "检查返回契约" }],
      evidence: [{ id: "delivery-report-content", kind: "delivery", text: `报告引用 src/${event.eventId}.ts` },
        { id: "reported-source-1", kind: "source", text: `src/${event.eventId}.ts\nexport const id = "${event.eventId}";` },
        { id: "proof", kind: "test", text: event.eventId === "event-0" ? "必填字段缺失" : "契约检查通过" }] })) } });
  assert.deepEqual(errors, []);
  assert.equal(sessionIds.size, 3);
  assert.equal(readinessCalls, 3);
  assert.equal(sessionIds.has(acpSessionId), false);
  assert.deepEqual([...calls].sort((a, b) => a[0].localeCompare(b[0])), [0, 3, 6].map(i => events.slice(i, i + 3).map(e => e.eventId)));
  assert.equal(calls.length, 3);
  assert.equal(result.kind, "reviewed");
  assert.deepEqual(result.findings.map(f => [f.eventId, f.verdict]), events.map((e, index) => [e.eventId, index === 0 ? "fail" : (index === 1 || index === 4) ? "inconclusive" : "pass"]));
  assert.equal(result.findings[1].reason, "receipt-json");
  assert.equal(mainAnswer, "");
  finishMain();
  assert.equal((await parentTurn).stopReason, "end_turn");
  assert.equal(mainAnswer, "MAIN_OK");
  assert.deepEqual(result.findings[0].checks[0].ratings?.[0].ids, ["core_correctness_contracts"]);
  await t.test("reads hidden paths, full references and current contents through a native Grok session", async child => {
    await verifyLiveReviewExchange(child, route, (read, providerRequest) => createGrokReviewTransport(identity, route, read, providerRequest), "grok-4.7");
  });
  await t.test("one Grok fork corrects the missing delivery criterion and settles both FIFO reports", async child => {
    await verifyLiveReviewExchange(child, route, (read, providerRequest) => createGrokReviewTransport(identity, route, read, providerRequest), "grok-4.7", "repair-scope");
  });
  await t.test("valid and missing Markdown line links with a valid sibling in one Grok request", async child => {
    await verifyLiveReviewExchange(child, route, (read, providerRequest) => createGrokReviewTransport(identity, route, read, providerRequest), "grok-4.7", "line-links");
  });
  await t.test("native Grok cannot open until its provider confirms readiness", async () => {
    const prompts: string[] = [];
    const reasons: string[] = [];
    const unready = createGrokReviewTransport(identity, route, undefined, async (_url, init) => {
      const body = JSON.parse(init.body);
      prompts.push(body.messages[0].content);
      return Response.json({ model: "grok-4.7", choices: [{ finish_reason: "stop",
        message: { role: "assistant", content: "仍在初始化" } }] });
    });
    assert.equal(await unready.openVerifiedSession(route, signal, reason => reasons.push(reason)), undefined);
    assert.deepEqual(prompts, [CLONE_REVIEW_READY_PROMPT]);
    assert.ok(reasons.includes("ready-turn-response"));
  });
  // Removing the authorized route is enough to invalidate a previously verified transport.
  await writeFile(file, "[models]\ndefault=\"new-route\"\n");
  assert.equal(await transport.openVerifiedSession(route, signal), undefined);
  assert.equal(await transport.openVerifiedSession(route, AbortSignal.abort()), undefined);
});

for (const backend of ["chat_completions", "messages", "responses"] as const) {
  test(`Grok ${backend} binds the upstream model, effort and text-only receipt`, async (t) => {
    const { grokResponseText } = await import("../../extensionHost/loopPlusReviewProvider");
    const provider = { backend, wireModel: "requested", url: "https://fixture.invalid/v1", apiKey: "fixture", providerIdentity: "fixture-provider" };
    const prompt = "仅审阅冻结的测试结果";
    let model = "observed";
    let includeTool = false;
    t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      assert.equal(body.model, "requested");
      if (backend === "responses") {
        assert.deepEqual(body.tools, []);
        assert.equal(body.reasoning.effort, "low");
        assert.equal(body.input.length, 1);
        assert.equal(body.input[0].content[0].text, prompt);
        return Response.json({ model, status: "completed", output: [{ type: "message", role: "assistant", status: "completed",
          content: [{ type: "output_text", text: "receipt" }] }, ...(includeTool ? [{ type: "function_call" }] : [])] });
      }
      assert.deepEqual(body.messages, [{ role: "user", content: prompt }]);
      assert.equal(body.tools, undefined);
      if (backend === "messages") {
        assert.equal(body.output_config.effort, "low");
        return Response.json({ model, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "receipt" },
          ...(includeTool ? [{ type: "tool_use" }] : [])] });
      }
      assert.equal(body.reasoning_effort, "low");
      return Response.json({ model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "receipt",
        ...(includeTool ? { tool_calls: [{ type: "function" }] } : {}) } }] });
    });
    const read = () => grokResponseText(provider, "observed", prompt, "low", new AbortController().signal, undefined, 1, mockProviderRequest);
    assert.equal(await read(), "receipt");
    model = "different";
    await assert.rejects(read);
    model = "observed";
    includeTool = true;
    await assert.rejects(read);
  });
}
