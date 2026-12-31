import assert = require("node:assert/strict");
import * as fs from "node:fs/promises";
import test = require("node:test");
import { installVscodeMock } from "../vscodeMock";
import type { GrokInteractiveRunner } from "../../interactive/grokRunner";
import type { GrokVibeChildAttempt } from "../../extensionHost/vibeDelegationGrok";
import { resolveGrokVibeSandboxProfile, verifyGrokVibeDelegationSend } from "../../extensionHost/vibeDelegationGrok";

installVscodeMock();

const { buildGrokAgentStdioArgs } = require("../../cli/config") as typeof import("../../cli/config");
const { GrokAcpClient, GrokAcpClientError } = require("../../interactive/grokAcpClient") as typeof import("../../interactive/grokAcpClient");

async function workspaceRoot(): Promise<string> {
  return fs.realpath(process.cwd());
}

function sessionEvidence(overrides: Record<string, unknown> = {}) {
  return {
    acpSessionId: "fresh-grok-session",
    resumed: false,
    retainedLocalSessionId: null,
    model: "grok-4.1",
    thinkingMode: "medium",
    sandboxLaunch: { profile: "read-only", cwd: process.cwd(), command: "/usr/local/bin/grok", acpHandshakeComplete: true },
    ...overrides,
  };
}

async function attempt(overrides: Partial<GrokVibeChildAttempt> = {}) {
  const boundary = { kind: "read-only" as const };
  let verified: unknown;
  const value: GrokVibeChildAttempt = {
    binding: {
      workspaceKey: "workspace-key",
      configId: "grok-profile",
      permission: "read",
      boundary,
      requiresSessionVerification: true,
      recheckGrant: async () => undefined,
      verifyBeforeSend: async actual => { verified = actual; },
      onWaitingUser: () => undefined,
      onStarted: () => undefined,
    },
    workspaceKey: "workspace-key",
    workspaceCwd: await workspaceRoot(),
    boundary,
    model: "grok-4.1",
    thinkingMode: "on",
    profileRevision: "revision-1",
    readSelection: async () => ({ ready: true, configId: "grok-profile", revision: "revision-1" }),
    isCurrent: () => true,
    ...overrides,
  };
  return { value, get verified() { return verified; } };
}

function runner(evidence: unknown): GrokInteractiveRunner {
  return { readSessionEvidence: () => evidence } as unknown as GrokInteractiveRunner;
}

test("Grok 委派只允许本机 Chat Completions 路由回报对应的基础模型", async () => {
  const { vibeGrokResponseModels } = await import("../../extensionHost/vibeGrokModelTurn");
  const provider = { url: "http://127.0.0.1/v1/chat/completions", backend: "chat_completions", wireModel: "fixture-wire-jw" };
  assert.deepEqual(vibeGrokResponseModels(provider), ["fixture-wire-jw", "fixture-wire"]);
  assert.deepEqual(vibeGrokResponseModels({ ...provider, url: "https://example.org" }), ["fixture-wire-jw"]);
  assert.deepEqual(vibeGrokResponseModels({ ...provider, backend: "responses" }), ["fixture-wire-jw"]);
  assert.deepEqual(vibeGrokResponseModels({ ...provider, wireModel: "fixture-wire" }), ["fixture-wire"]);
});

test("Grok delegation maps authorized boundaries to launch profiles only", async () => {
  const root = await workspaceRoot();
  assert.deepEqual(await resolveGrokVibeSandboxProfile({ kind: "read-only" }, root), {
    profile: "read-only", cwd: root,
  });
  assert.deepEqual(await resolveGrokVibeSandboxProfile({ kind: "workspace-write", writableRoots: [root] }, root), {
    profile: "workspace", cwd: root,
  });
  assert.equal(await resolveGrokVibeSandboxProfile({ kind: "read-only" }, root, `${root}/src`), undefined);
  assert.equal(await resolveGrokVibeSandboxProfile({ kind: "workspace-write", writableRoots: [`${root}/src`] }, root), undefined);
  assert.equal(await resolveGrokVibeSandboxProfile({ kind: "workspace-write", writableRoots: [root, `${root}/src`] }, root), undefined);
});

test("Grok delegation launch requests the read-only profile and removes configured overrides", () => {
  assert.deepEqual(buildGrokAgentStdioArgs(["--sandbox", "disabled", "--sandbox=disabled", "--model", "wrong"], "grok-4.1", "read-only"), [
    "--no-auto-update",
    "--permission-mode",
    "bypassPermissions",
    "--sandbox",
    "read-only",
    "agent",
    "--model",
    "grok-4.1",
    "stdio",
  ]);
});

test("Grok delegation refuses a launch record without runtime sandbox proof before send", async () => {
  const fixture = await attempt();
  const evidence = sessionEvidence();
  await assert.rejects(
    verifyGrokVibeDelegationSend(fixture.value, runner(evidence), () => true),
    error => error instanceof Error
      && (error as Error & { code?: string }).code === "PERMISSION_UNAVAILABLE"
      && /未提供当前会话原生沙箱的生效证据/.test(error.message),
  );
  assert.equal(fixture.verified, undefined);
});

test("Grok delegation rejects stale profile, reused session, changed options and missing sandbox evidence", async () => {
  const stale = await attempt({
    readSelection: async () => ({ ready: true, configId: "grok-profile", revision: "revision-2" }),
  });
  await assert.rejects(verifyGrokVibeDelegationSend(stale.value, runner(sessionEvidence()), () => true), /激活档案或档案内容已变化/);
  assert.equal(stale.verified, undefined);

  const reused = await attempt();
  await assert.rejects(verifyGrokVibeDelegationSend(reused.value, runner(sessionEvidence({ resumed: true })), () => true), /独立原生会话或沙箱配置/);

  const wrongModel = await attempt();
  await assert.rejects(verifyGrokVibeDelegationSend(wrongModel.value, runner(sessionEvidence({ model: "other-model" })), () => true), /未确认所选模型/);

  const wrongEffort = await attempt();
  await assert.rejects(verifyGrokVibeDelegationSend(wrongEffort.value, runner(sessionEvidence({ thinkingMode: "low" })), () => true), /未确认所选思考力度/);

  const noSandbox = await attempt();
  await assert.rejects(verifyGrokVibeDelegationSend(noSandbox.value, runner({ ...sessionEvidence(), sandboxLaunch: undefined }), () => true), /独立原生会话或沙箱配置/);
});

test("delegated Grok ACP rejects host-mediated terminal, filesystem and permission requests", async () => {
  const client = new GrokAcpClient(process.cwd(), undefined, true);
  await assert.rejects(client.handle("terminal/create", { sessionId: "fresh" }, "fresh"), GrokAcpClientError);
  await assert.rejects(client.handle("session/request_permission", {
    sessionId: "fresh",
    options: [{ optionId: "allow", kind: "allow_once" }],
  }, "fresh"), GrokAcpClientError);
  await assert.rejects(client.handle("fs/write_text_file", { sessionId: "fresh" }, "fresh"), GrokAcpClientError);
  await assert.rejects(client.handle("fs/read_text_file", { sessionId: "fresh" }, "fresh"), GrokAcpClientError);
});

test("Grok 独立只读路径拒绝写授权和档案漂移", async () => {
  const { runGrokVibeReadOnly } = await import("../../extensionHost/vibeDelegationGrok");
  const { value } = await attempt({ isolatedCommand: "unused" });
  const port = {
    activeConfigId: value.binding.configId, selectedModel: value.model, isCurrentRunActive: () => true,
    setStopCurrentTurn() {}, syncInteractiveRunEntry() {},
  } as unknown as import("../../extensionHost/interactiveTurnStrategy").InteractiveTurnAttemptPort;
  value.binding.permission = "write";
  await assert.rejects(runGrokVibeReadOnly(value, port), { code: "PERMISSION_UNAVAILABLE" });
  value.binding.permission = "read";
  value.profileRevision = "stale";
  await assert.rejects(runGrokVibeReadOnly(value, port), { code: "STALE_OPTIONS" });
});

test("原生 Grok 隔离子会话按授权只发一次模型请求并支持取消", {
  skip: !process.env.GROK_REVIEW_TEST_EXECUTABLE, timeout: 30_000,
}, async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { runGrokVibeReadOnly } = await import("../../extensionHost/vibeDelegationGrok");
  const { serializeGrokToml } = await import("../../config/grokToml");
  const { configurePromptRuleIndex } = await import("../../promptRuleIndex");
  const { buildThinkingPrompt } = await import("../../promptRuntime");
  const root = join(__dirname, "../../..");
  assert.ok(configurePromptRuleIndex(root, "indexed"));
  t.after(() => { configurePromptRuleIndex(root, "full"); });
  const prompt = buildThinkingPrompt("grok", "on", "独立测试输入", { vibeChild: true, includeSuffix: false });
  const dir = await fs.mkdtemp(join(tmpdir(), "vibe-grok-test-"));
  const original = process.env.GROK_HOME;
  process.env.GROK_HOME = dir;
  t.after(async () => {
    if (original === undefined) delete process.env.GROK_HOME;
    else process.env.GROK_HOME = original;
    await fs.rm(dir, { force: true, recursive: true });
  });
  const bodies: Record<string, unknown>[] = [];
  let started = 0;
  let stop = () => {};
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(JSON.parse(body));
    if (bodies.length === 2) { stop(); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ model: "fixture-wire", choices: [{ finish_reason: "stop",
      message: { role: "assistant", content: "独立答复" } }] }));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as import("node:net").AddressInfo).port;
  const config = serializeGrokToml({ models: { default: "grok-4.1" }, model: { "grok-4.1": {
    model: "fixture-wire-jw", api_backend: "chat_completions", api_key: "fixture", base_url: "http://127.0.0.1:" + port + "/v1",
  } } });
  assert.ok(config.ok);
  await fs.writeFile(join(dir, "config.toml"), config.content);
  const sessions: string[] = [];
  const run = async () => {
    const fixture = await attempt({ isolatedCommand: process.env.GROK_REVIEW_TEST_EXECUTABLE });
    fixture.value.binding.onStarted = () => {
      const verified = fixture.verified as { sessionVerified: boolean; nativeSessionId: string; boundary: object };
      assert.equal(verified.sessionVerified, true);
      assert.equal(verified.nativeSessionId, sessions.at(-1));
      assert.deepEqual(verified.boundary, { kind: "read-only" });
      started++;
    };
    return runGrokVibeReadOnly(fixture.value, {
      attemptPrompt: prompt, activeConfigId: fixture.value.binding.configId, selectedModel: fixture.value.model,
      get uiSessionId() { return sessions.at(-1) ?? null; },
      updateSessionForNewRun(id: string) { sessions.push(id); },
      setStopCurrentTurn(fn: () => void) { stop = fn; }, syncInteractiveRunEntry() {}, isCurrentRunActive: () => true,
    } as unknown as import("../../extensionHost/interactiveTurnStrategy").InteractiveTurnAttemptPort);
  };
  assert.equal(await run(), "独立答复");
  assert.equal(started, 1);
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].messages, [{ role: "user", content: prompt }]);
  assert.match(prompt, /独立测试输入/);
  assert.match(prompt, /修改界面时核对信息层级/);
  assert.doesNotMatch(prompt, /RULES_UNREADABLE|规则根目录|todo_write/);
  assert.equal(bodies[0].model, "fixture-wire-jw");
  assert.equal(bodies[0].tools, undefined);
  assert.equal(bodies[0].reasoning_effort, "medium");
  await assert.rejects(run());
  assert.equal(started, 2);
  assert.equal(bodies.length, 2);
  assert.equal(new Set(sessions).size, 2);
});
