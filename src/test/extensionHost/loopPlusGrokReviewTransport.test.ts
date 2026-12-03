import assert = require("node:assert/strict");
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test = require("node:test");
import { serializeGrokToml } from "../../config/grokToml";
import { LoopPlusCloneReviewRunner } from "../../extensionHost/loopplusclonereviewrunner";
import { installVscodeMock } from "../vscodeMock";

const executable = process.env.GROK_REVIEW_TEST_EXECUTABLE;

test("three native Grok forks isolate a malformed receipt and preserve ordered ratings", { skip: !executable, timeout: 60_000 }, async (t) => {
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

  const calls: string[][] = [];
  const errors: unknown[] = [];
  let allStarted!: () => void;
  const barrier = new Promise<void>(resolve => { allStarted = resolve; });
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      assert.equal(body.model, "grok-4.7");
      assert.equal(body.reasoning_effort, "low");
      assert.equal(body.tools, undefined);
      assert.equal(body.messages.length, 1);
      assert.equal(body.messages[0].role, "user");
      const prompt: string = body.messages[0].content;
      assert.doesNotMatch(prompt, /<user_info>|<system-reminder>|Initialize empty Loop\+ seed/);
      const { materials, ...binding } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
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
  const route = grokReviewRoute(identity, "fixture", "low");
  const transport = createGrokReviewTransport(identity, route);
  const sessionIds = new Set<string>();
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, transport: { async openVerifiedSession(...args) {
    const session = await transport.openVerifiedSession(...args);
    if (session) sessionIds.add(session.sessionId);
    return session;
  } } });
  const events = Array.from({ length: 9 }, (_, index) => ({
    subtaskId: "sub-" + index, eventId: "event-" + index, attemptId: "attempt-" + index,
  }));
  const signal = AbortSignal.timeout(30_000);
  const result = await runner.run({ parentTaskId: "task", reviewRunId: "run", expiresAt: Date.now() + 30_000, signal, route,
    events, snapshot: { id: "snapshot", materials: events.map(event => ({ event, criteria: [{ id: "contracts", text: "检查返回契约" }],
      evidence: [{ id: "proof", kind: "test", text: event.eventId === "event-0" ? "必填字段缺失" : "契约检查通过" }] })) } });
  assert.deepEqual(errors, []);
  assert.equal(sessionIds.size, 3);
  assert.equal(sessionIds.has(acpSessionId), false);
  assert.deepEqual(calls.slice(0, 3).map(group => group.length), [3, 3, 3]);
  assert.deepEqual(calls.slice(3).map(group => group.join(",")).sort(), ["event-1", "event-4"]);
  assert.equal(result.kind, "reviewed");
  assert.deepEqual(result.findings.map(f => [f.eventId, f.verdict]), events.map((e, index) => [e.eventId, index === 0 ? "fail" : index === 1 ? "inconclusive" : "pass"]));
  assert.equal(result.findings[1].reason, "receipt-repair-exhausted");
  assert.deepEqual(result.findings[0].checks[0].ratings?.[0].ids, ["core_correctness_contracts"]);
  // Removing the authorized route is enough to invalidate a previously verified transport.
  await writeFile(file, "[models]\ndefault=\"new-route\"\n");
  assert.equal(await transport.openVerifiedSession(route, signal), undefined);
  assert.equal(await transport.openVerifiedSession(route, AbortSignal.abort()), undefined);
});

for (const backend of ["chat_completions", "messages", "responses"] as const) {
  test(`Grok ${backend} binds the upstream model, effort and text-only receipt`, async (t) => {
    const { grokResponseText } = await import("../../extensionHost/loopPlusReviewProvider");
    const provider = { backend, wireModel: "requested", url: "https://fixture.invalid/v1", apiKey: "fixture", digest: "fixture" };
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
    const read = () => grokResponseText(provider, "observed", prompt, "low", new AbortController().signal);
    assert.equal(await read(), "receipt");
    model = "different";
    await assert.rejects(read);
    model = "observed";
    includeTool = true;
    await assert.rejects(read);
  });
}
