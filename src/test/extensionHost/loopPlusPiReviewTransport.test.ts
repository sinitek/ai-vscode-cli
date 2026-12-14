import * as assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createPiReviewTransport, recordPiReviewBinding, readPiReviewBinding, verifyPiReviewBinding } from "../../extensionHost/loopPlusPiReviewTransport";
import type { PiInteractiveRunner, PiState, PiRunnerEvent } from "../../interactive/piRunner";
import { CLONE_REVIEW_READY_PROMPT } from "../../loopplusclonereview";

const model = { provider: "fixture", id: "team/model", reasoning: true };
const models = { providers: { fixture: { api: "openai-completions" } } };

async function fixture(t: TestContext, behavior: "normal" | "same-id" | "changed-binding" | "tool" | "abort" = "normal") {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const temp = join(homedir(), "work", "tmp", date);
  await mkdir(temp, { recursive: true });
  const profile = await mkdtemp(join(temp, "pi-review-test-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const mainState: PiState = { model, sessionId: "native-main", sessionFile: join(profile, "main.jsonl"),
    messageCount: 2, thinkingLevel: "max", isStreaming: false, isCompacting: false, pendingMessageCount: 0,
    steeringMode: "all", followUpMode: "all", autoCompactionEnabled: true };
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { ...models.providers, other: { apiKey: "!unused-command" } } }));
  await writeFile(join(profile, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fixture-key" }, other: { type: "oauth" } }));
  const main = { status: { kind: "ready" }, getState: async () => mainState } as PiInteractiveRunner;
  const launch = { command: "pi", cwd: profile, agentDir: profile, configId: "config", selectedModel: "fixture/team/model", thinkingMode: "ultra" } as const;
  const session = { uiSessionId: "ui-main", nativeSessionId: mainState.sessionId, sessionFile: mainState.sessionFile };
  const capture = () => recordPiReviewBinding(main, launch, session, () => true);
  await capture();
  const binding = readPiReviewBinding(main);
  assert.ok(binding);
  const prompts: string[] = [];
  const actions: string[] = [];
  const controller = new AbortController();
  let scratch = "";
  const transport = createPiReviewTransport(binding, {
    async beforeFork() {
      actions.push("verify");
      return behavior !== "changed-binding" && verifyPiReviewBinding(main, binding);
    },
    createRunner(opts) {
      scratch = dirname(opts.cwd);
      t.after(() => rm(scratch, { recursive: true, force: true }));
      const sessions = opts.args[opts.args.indexOf("--session-dir") + 1];
      const state = { ...mainState, sessionId: "seed", sessionFile: join(sessions, "seed.jsonl"), messageCount: 0 };
      const listeners = new Set<(event: PiRunnerEvent) => void>();
      return {
        async start() {
          for (const flag of ["--no-tools", "--no-extensions", "--no-mcp", "--no-context-files", "--offline"]) assert.ok(opts.args.includes(flag));
          assert.equal(opts.env?.HOME, scratch);
          assert.ok(opts.args.includes("fixture/team/model"));
          assert.ok(opts.args.includes("max"));
          const auth = JSON.parse(await readFile(join(opts.cwd, "..", "agent", "auth.json"), "utf8"));
          assert.deepEqual(auth, { fixture: { type: "api_key", key: "fixture-key" } });
          const savedModels = JSON.parse(await readFile(join(opts.cwd, "..", "agent", "models.json"), "utf8"));
          assert.deepEqual(savedModels, models);
          return { ...state };
        },
        async getState() { return { ...state }; },
        async setAutoCompaction(enabled) { assert.equal(enabled, false); },
        async setAutoRetry(enabled) { assert.equal(enabled, false); },
        async dispose() { actions.push("dispose"); },
        async cloneSession() {
          actions.push("clone");
          if (behavior === "same-id") return;
          state.sessionId = "branch";
          state.sessionFile = join(sessions, "branch.jsonl");
        },
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        async prompt(prompt) {
          prompts.push(prompt);
          if (behavior === "abort") controller.abort();
          if (behavior === "tool") listeners.forEach(listener => listener({ type: "tool_execution_start" }));
          state.messageCount += state.messageCount === 0 ? 3 : 2;
          listeners.forEach(listener => listener({ type: "message_end", message: { role: "assistant", stopReason: "stop",
            content: [{ type: "text", text: prompt === CLONE_REVIEW_READY_PROMPT ? "已就绪" : "验收结果" }] } }));
          return { disposition: "started" };
        },
      };
    },
  });
  const reports: string[] = [];
  return { capture, main, binding, profile, prompts, actions, reports, controller, scratch: () => scratch,
    open: () => transport.openVerifiedSession(binding.route, controller.signal, reason => reports.push(reason)) };
}

test("Pi verifies the binding between the persisted seed and clone and only sends material after branch readiness", async t => {
  const env = await fixture(t);
  assert.equal(env.binding.route.mainSessionId, "native-main");
  assert.equal(env.binding.uiSessionId, "ui-main");
  await env.capture();
  assert.equal(readPiReviewBinding(env.main), env.binding);
  const reviewer = await env.open();
  assert.equal(reviewer?.sessionId, "branch");
  assert.deepEqual(env.actions, ["verify", "clone"]);
  assert.deepEqual(env.prompts, [CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_PROMPT]);
  const output: Uint8Array[] = [];
  for await (const part of reviewer.finalResponse("冻结材料", env.controller.signal)) output.push(part);
  assert.equal(Buffer.concat(output).toString(), "验收结果");
  assert.deepEqual(env.prompts, [CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_PROMPT, "冻结材料"]);
  await reviewer.dispose();
  assert.deepEqual(env.actions, ["verify", "clone", "dispose"]);
  await assert.rejects(readFile(join(env.scratch(), "agent", "auth.json")), { code: "ENOENT" });
});

for (const [behavior, reason, actions] of [
  ["same-id", "thread-fork-validate", ["verify", "clone", "dispose"]],
  ["changed-binding", "thread-fork-binding-check", ["verify", "dispose"]],
  ["tool", "thread-seed-turn", ["dispose"]],
  ["abort", "cancelled", ["dispose"]],
] as const) {
  test(`Pi startup rolls back and cleans its temporary profile on ${behavior}`, async t => {
    const env = await fixture(t, behavior);
    assert.equal(await env.open(), undefined);
    assert.deepEqual(env.actions, actions);
    assert.deepEqual(env.reports, [reason]);
    assert.deepEqual(env.prompts, [CLONE_REVIEW_READY_PROMPT]);
    await assert.rejects(readFile(join(env.scratch(), "agent", "auth.json")), { code: "ENOENT" });
  });
}

test("Pi withdraws review binding when the model profile changes or requires a credential command", async t => {
  const env = await fixture(t);
  await writeFile(join(env.profile, "models.json"), JSON.stringify({ providers: { fixture: { ...models.providers.fixture, name: "Changed" } } }));
  assert.equal(await verifyPiReviewBinding(env.main, env.binding), false);
  assert.equal(await env.open(), undefined);
  assert.deepEqual(env.prompts, []);
  await writeFile(join(env.profile, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "!fixture-command" } }));
  await env.capture();
  assert.equal(readPiReviewBinding(env.main), undefined);
});
