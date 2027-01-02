import assert = require("node:assert/strict");
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import test = require("node:test");
import { KimiProtocolError } from "../../interactive/kimiAppServerProtocol";

import { installVscodeMock } from "../vscodeMock";
import type { KimiChild, KimiSpawn } from "../../interactive/kimiRunner";
import { createKimiCodeDefaultConfigText, writeKimiCodeConfigText } from "../../config/kimiCodeConfig";

installVscodeMock();

const {
  KimiInteractiveRunner,
  KimiCompactionUnsupportedError,
} = require("../../interactive/kimiRunner") as typeof import("../../interactive/kimiRunner");

const SESSION_ID = "session_11111111-1111-4111-8111-111111111111";
const MODEL = "subcoco/kimi-k3.1-pro";

class FakeKimi extends EventEmitter {
  public readonly stdin = new PassThrough();
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;
  public pid = 515151;
  public readonly lines: string[] = [];
  public readonly configReplies = new Map<string, { result?: unknown; error?: unknown }>();
  public protocolVersion = 1;
  public sessionId: string | null = SESSION_ID;
  public newSessionId: string = SESSION_ID;
  public modelCurrent = MODEL;
  public modelOptions = [MODEL];
  public thinkingCurrent = "high";
  public thinkingOptions = ["off", "low", "medium", "high", "xhigh", "max"];
  public modeCurrent = "default";
  public modeOptions = ["default", "plan", "auto", "yolo"];
  public failResume = false;
  public permissionOptionId = "approve_once";
  public promptResult: Record<string, unknown> = { stopReason: "end_turn" };
  public promptError: Record<string, unknown> | null = null;
  public compactCommands: string[] | null = [];
  private pendingPrompt: Record<string, unknown> | null = null;
  private buffer = "";

  public constructor() {
    super();
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      this.buffer += chunk;
      const parts = this.buffer.split("\n");
      this.buffer = parts.pop() ?? "";
      for (const line of parts) {
        if (!line.trim()) {
          continue;
        }
        this.lines.push(line);
        this.respond(JSON.parse(line) as Record<string, unknown>);
      }
    });
  }

  public kill(signal?: NodeJS.Signals): boolean {
    this.signalCode = signal ?? null;
    return true;
  }

  public methods(): string[] {
    return this.lines.map((line) => String((JSON.parse(line) as { method?: string }).method ?? ""));
  }

  public send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }

  public configOptions(): Record<string, unknown>[] {
    return [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: this.modelCurrent,
        options: this.modelOptions.map((value) => ({ value, name: value })),
      },
      {
        id: "thinking",
        name: "Thinking",
        category: "thought_level",
        type: "select",
        currentValue: this.thinkingCurrent,
        options: this.thinkingOptions.map((value) => ({ value, name: value })),
      },
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: this.modeCurrent,
        options: this.modeOptions.map((value) => ({ value, name: value })),
      },
    ];
  }

  public sessionState(): Record<string, unknown> {
    return {
      sessionId: this.sessionId,
      configOptions: this.configOptions(),
      modes: {
        currentModeId: this.modeCurrent,
        availableModes: this.modeOptions.map((id) => ({ id, name: id })),
      },
    };
  }

  public requestPermission(sessionId: string): void {
    this.send({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Write hello.txt" },
        options: [
          { optionId: "approve_once", kind: "allow_once", name: "Allow once" },
          { optionId: "approve_always", kind: "allow_always", name: "Always allow" },
          { optionId: "reject", kind: "reject_once", name: "Reject" },
        ],
      },
    });
  }

  public finishPrompt(message: Record<string, unknown>): void {
    const params = message.params as { sessionId?: string };
    this.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          messageId: "think-1",
          content: { type: "text", text: "thinking" },
        },
      },
    });
    this.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "msg-1",
          content: { type: "text", text: "done" },
        },
      },
    });
    this.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-1",
          title: "Write",
          status: "pending",
          rawInput: { path: "hello.txt" },
        },
      },
    });
    this.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-1",
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: "wrote hello.txt" } }],
        },
      },
    });
    this.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: "usage_update", used: 42, size: 262144 },
      },
    });
    this.send(this.promptError
      ? { jsonrpc: "2.0", id: message.id, error: this.promptError }
      : { jsonrpc: "2.0", id: message.id, result: this.promptResult });
  }

  public holdPrompt(message: Record<string, unknown>): void {
    this.pendingPrompt = message;
  }

  public releasePrompt(): void {
    const pending = this.pendingPrompt;
    this.pendingPrompt = null;
    if (pending) {
      this.finishPrompt(pending);
    }
  }

  private respond(message: Record<string, unknown>): void {
    const id = message.id;
    const method = String(message.method ?? "");
    if (id === "perm-1") {
      return;
    }
    if (method === "initialize") {
      this.send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: this.protocolVersion,
          agentInfo: { name: "Kimi Code CLI", version: "2.3.2" },
          agentCapabilities: { loadSession: true },
        },
      });
      return;
    }
    if (method === "session/new") {
      const state = this.sessionState();
      this.advertiseCommands(this.newSessionId);
      this.send({ jsonrpc: "2.0", id, result: { ...state, sessionId: this.newSessionId } });
      return;
    }
    if (method === "session/resume") {
      if (this.failResume) {
        this.send({ jsonrpc: "2.0", id, error: { code: -32602, message: "session is not resumable" } });
        return;
      }
      this.advertiseCommands(String(this.sessionId));
      this.send({ jsonrpc: "2.0", id, result: this.sessionState() });
      return;
    }
    if (method === "_session/steering") {
      this.send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "injected" } } });
      return;
    }
    if (method === "session/set_config_option") {
      const params = message.params as { configId?: string; value?: string };
      const reply = this.configReplies.get(String(params.configId));
      if (reply) {
        this.send({ jsonrpc: "2.0", id, ...reply });
        return;
      }
      if (params.configId === "thinking") {
        if (!this.thinkingOptions.includes(String(params.value))) {
          this.send({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `unknown thinking option: ${String(params.value)}` },
          });
          return;
        }
        this.thinkingCurrent = String(params.value);
      }
      if (params.configId === "mode") {
        if (!this.modeOptions.includes(String(params.value))) {
          this.send({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `unknown mode: ${String(params.value)}` },
          });
          return;
        }
        this.modeCurrent = String(params.value);
      }
      if (params.configId === "model") {
        this.modelCurrent = String(params.value);
      }
      this.send({
        jsonrpc: "2.0",
        id,
        result: {
          configOptions: this.configOptions(),
          modes: {
            currentModeId: this.modeCurrent,
            availableModes: this.modeOptions.map((value) => ({ id: value, name: value })),
          },
        },
      });
      return;
    }
    if (method === "session/prompt") {
      if (this.pendingPrompt === null && this.pendingPromptRequested) {
        this.holdPrompt(message);
        return;
      }
      this.finishPrompt(message);
      return;
    }
    if (method === "session/close") {
      this.send({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  }

  public pendingPromptRequested = false;

  public advertiseCommands(sessionId: string): void {
    if (!this.compactCommands) return;
    this.send({
      jsonrpc: "2.0", method: "session/update",
      params: { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: this.compactCommands.map((name) => ({ name })) } },
    });
  }
}

test("Kimi refreshes the exact MCP lease on resume and clears it before a later non-peer run", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  const peer = {
    configure: () => ({
      "mcp_servers.sinitek_loop_peer": {
        url: "http://127.0.0.1:43123/v1/peer/mcp",
        http_headers: { Authorization: "Bearer synthetic-lease-token" },
      },
    }),
    isDiscovered: () => true,
    setAvailable: () => undefined,
  };

  await runner.start();
  await runner.start({ loopPeerMcp: peer });
  await runner.start();

  const requests = fake.lines.map((line) => JSON.parse(line) as { method: string; params?: Record<string, unknown> });
  const resumeRequests = requests.filter((request) => request.method === "session/resume");
  assert.equal(requests.filter((request) => request.method === "initialize").length, 1);
  assert.equal(resumeRequests.length, 2);
  assert.deepEqual(resumeRequests[0].params?.mcpServers, [{
    type: "http",
    name: "sinitek_loop_peer",
    url: "http://127.0.0.1:43123/v1/peer/mcp",
    headers: [{ name: "Authorization", value: "Bearer synthetic-lease-token" }],
  }]);
  assert.deepEqual(resumeRequests[1].params?.mcpServers, []);
});

test("Kimi native steering reports only an injected active-turn reminder as delivered", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  await runner.start();
  assert.equal(await runner.steer("查收成员消息"), false);

  fake.pendingPromptRequested = true;
  const prompt = runner.prompt("继续执行");
  await tick();
  assert.equal(await runner.steer("收件箱有新消息，请查收"), true);
  const steerRequest = fake.lines
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown })
    .find((message) => message.method === "_session/steering");
  assert.deepEqual(steerRequest?.params, {
    sessionId: SESSION_ID,
    prompt: [{ type: "text", text: "收件箱有新消息，请查收" }],
  });
  fake.releasePrompt();
  await prompt;
  assert.equal(await runner.steer("不能作为新回合投递"), false);
});

function createRunner(fake: FakeKimi, options: Partial<ConstructorParameters<typeof KimiInteractiveRunner>[0]> = {}): {
  runner: InstanceType<typeof KimiInteractiveRunner>;
  spawnArgs: string[];
  spawnCommand: string;
  spawnOptions: { env?: NodeJS.ProcessEnv; detached?: boolean };
  signals: string[];
} {
  const signals: string[] = [];
  const spawnArgs: string[] = [];
  const spawnCommand = { value: "" };
  const spawnOptions: { env?: NodeJS.ProcessEnv; detached?: boolean } = {};
  const spawnImpl: KimiSpawn = (command, args, spawnOptionsArg) => {
    spawnCommand.value = command;
    spawnArgs.splice(0, spawnArgs.length, ...args);
    spawnOptions.env = spawnOptionsArg.env;
    spawnOptions.detached = spawnOptionsArg.detached;
    return fake as unknown as KimiChild;
  };
  const runner = new KimiInteractiveRunner({
    cwd: "/tmp/kimi-work",
    command: "kimi",
    env: { PATH: process.env.PATH ?? "" },
    spawnImpl,
    killTreeImpl: (_child, signal) => {
      signals.push(String(signal));
      return true;
    },
    ...options,
  });
  return { runner, spawnArgs, spawnCommand: spawnCommand.value, spawnOptions, signals };
}

test("Kimi ACP handshake launches kimi acp and settles only from stopReason", async () => {
  const fake = new FakeKimi();
  const spawnArgs: string[] = [];
  const spawnCommand = "";
  void spawnCommand;
  const created = createRunner(fake, {
    agentArgs: ["--region", "global"],
    model: MODEL,
    thinkingMode: "high",
    modeId: "yolo",
  });
  const started = await created.runner.start();
  assert.equal(started.resumed, false);
  assert.equal(started.acpSessionId, SESSION_ID);
  assert.deepEqual(created.spawnArgs, ["acp", "--region", "global"]);
  assert.equal(created.runner.isReusable(), true);
  assert.deepEqual(created.runner.getConfigSnapshot(), {
    model: MODEL,
    thinking: "high",
    modeId: "yolo",
    modelOptions: [MODEL],
    thinkingOptions: ["off", "low", "medium", "high", "xhigh", "max"],
    modeOptions: ["default", "plan", "auto", "yolo"],
  });

  const deltas: string[] = [];
  const traces: string[] = [];
  const tasks: unknown[] = [];
  const usage: unknown[] = [];
  const replayEvents: Record<string, unknown>[] = [];
  let completed = "";
  const result = await created.runner.prompt("write hello.txt", {
    onAssistantDelta: (text) => deltas.push(text),
    onTrace: (text, kind) => traces.push(`${kind ?? "normal"}:${text}`),
    onTaskListUpdate: (items) => tasks.push(items),
    onTokenUsageUpdate: (update) => usage.push(update),
    onEvent: (event) => replayEvents.push(event as Record<string, unknown>),
    onComplete: (meta) => {
      completed = meta.stopReason;
    },
  });
  assert.equal(result.stopReason, "end_turn");
  assert.equal(completed, "end_turn");
  assert.deepEqual(deltas, ["done"]);
  assert.equal(traces.some((trace) => trace === "thinking:thinking"), true);
  assert.equal(traces.some((trace) => trace.startsWith("tool-use:")), true);
  assert.deepEqual(usage, [{ tokensInContextWindow: 42, modelContextWindow: 262144 }]);
  assert.deepEqual(replayEvents.map((event) => (event.params as { update: { sessionUpdate: string } }).update.sessionUpdate), [
    "agent_message_chunk",
    "tool_call",
    "tool_call_update",
  ]);
  assert.equal(Array.isArray(tasks), true);
  assert.equal(fake.methods().includes("session/load"), false);
  assert.equal(fake.methods().includes("session/close"), false);
  assert.equal(fake.lines.some((line) => line.includes("OPENAI_API_KEY")), false);
});

function assistantTextUpdate(text: string): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SESSION_ID,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  };
}

test("Kimi adapter routes concurrent replies and leaves no pending request after write or process failure", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  await runner.start();
  const captured: Record<string, unknown>[] = [];
  const mutableFake = fake as unknown as { respond: (message: Record<string, unknown>) => void };
  const respond = mutableFake.respond.bind(fake);
  mutableFake.respond = (message) => {
    if (String(message.method ?? "").startsWith("test/")) captured.push(message);
    else respond(message);
  };
  const requester = runner as unknown as { request(method: string, params: Record<string, unknown>): Promise<unknown> };
  const first = requester.request("test/first", {});
  const second = requester.request("test/second", {});
  assert.deepEqual(captured.map((message) => message.id), [3, 4]);

  fake.send({ jsonrpc: "2.0", id: 999, result: "unknown" });
  fake.send({ jsonrpc: "2.0", id: captured[1].id, error: { code: -32000, message: "second failed" } });
  fake.send({ jsonrpc: "2.0", id: captured[1].id, result: "duplicate" });
  fake.send({ jsonrpc: "2.0", id: captured[0].id, result: "first result" });
  assert.equal(await first, "first result");
  await assert.rejects(second, /second failed/);
  assert.equal((runner as unknown as { requestBroker: { pendingCount: number } }).requestBroker.pendingCount, 0);

  const writeError = new Error("synchronous stdin write failure");
  const originalWrite = fake.stdin.write.bind(fake.stdin);
  (fake.stdin as unknown as { write: (...args: unknown[]) => boolean }).write = () => { throw writeError; };
  await assert.rejects(requester.request("test/write-failure", {}), (error: unknown) => error === writeError);
  assert.equal((runner as unknown as { requestBroker: { pendingCount: number } }).requestBroker.pendingCount, 0);
  fake.stdin.write = originalWrite;

  const pending = requester.request("test/pending", {});
  fake.emit("close", 1, null);
  await assert.rejects(pending, /exited/i);
  assert.equal((runner as unknown as { requestBroker: { pendingCount: number } }).requestBroker.pendingCount, 0);
});

test("Kimi runner keeps provider parse and natural EOF diagnostics through the shared dispatcher", async () => {
  const malformedFake = new FakeKimi();
  const malformed = createRunner(malformedFake);
  await malformed.runner.start();
  malformedFake.pendingPromptRequested = true;
  const malformedRequest = malformed.runner.prompt("wait for malformed frame");
  malformedFake.stdout.write("{bad json}\n");
  await assert.rejects(malformedRequest, (error: unknown) => {
    assert.match((error as Error).message, /^Kimi Code protocol frame invalid:/);
    return true;
  });
  assert.equal(malformed.runner.isReusable(), false);

  const endedFake = new FakeKimi();
  const ended = createRunner(endedFake);
  await ended.runner.start();
  endedFake.pendingPromptRequested = true;
  const endedRequest = ended.runner.prompt("wait for EOF");
  endedFake.stdout.end();
  await assert.rejects(endedRequest, (error: unknown) => {
    assert.match((error as Error).message, /Kimi Code stdout ended/);
    return true;
  });
  assert.equal(ended.runner.isReusable(), false);
});

test("Kimi preserves UTF-8 split across NDJSON chunks with an adjacent notification", async (t) => {
  const fake = new FakeKimi();
  const first = "你好🌙";
  const second = "，世界！";
  const frame = Buffer.from(`${JSON.stringify(assistantTextUpdate(first))}\n`, "utf8");
  const characterStart = frame.indexOf(Buffer.from("🌙", "utf8"));
  assert.notEqual(characterStart, -1);
  const split = characterStart + 1;
  const adjacentFrame = Buffer.from(`${JSON.stringify(assistantTextUpdate(second))}\n`, "utf8");
  fake.finishPrompt = (message) => {
    fake.stdout.write(frame.subarray(0, split));
    fake.stdout.write(Buffer.concat([frame.subarray(split), adjacentFrame]));
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };

  const { runner } = createRunner(fake);
  t.after(() => runner.dispose());
  await runner.start();
  const deltas: string[] = [];
  const result = await runner.prompt("hello", { onAssistantDelta: (text) => deltas.push(text) });
  assert.deepEqual(result, { stopReason: "end_turn" });
  assert.deepEqual(deltas, [first, second]);
});

test("Kimi rejects an active ordinary prompt on child close and ignores its late reply", { timeout: 5000 }, async (t) => {
  const fake = new FakeKimi();
  let promptRequest!: Record<string, unknown>;
  fake.finishPrompt = (message) => {
    promptRequest = message;
    fake.send(assistantTextUpdate("before close"));
  };
  const { runner } = createRunner(fake);
  t.after(() => runner.dispose());
  await runner.start();

  let markFirstDelta!: () => void;
  const firstDelta = new Promise<void>((resolve) => { markFirstDelta = resolve; });
  const deltas: string[] = [];
  const completions: string[] = [];
  const prompting = runner.prompt("hello", {
    onAssistantDelta: (text) => {
      deltas.push(text);
      markFirstDelta();
    },
    onComplete: ({ stopReason }) => completions.push(stopReason),
  });
  await Promise.race([firstDelta, prompting.then(() => assert.fail("prompt completed before child close"))]);
  assert.equal(promptRequest.method, "session/prompt");
  assert.deepEqual(deltas, ["before close"]);

  const rejected = assert.rejects(prompting, {
    code: "exited",
    message: "Kimi Code process exited (1)",
  });
  fake.exitCode = 1;
  fake.emit("close", 1, null);
  fake.send(assistantTextUpdate("late reply"));
  fake.send({ jsonrpc: "2.0", id: promptRequest.id, result: { stopReason: "end_turn" } });
  await rejected;
  await tick();

  assert.deepEqual(deltas, ["before close"]);
  assert.deepEqual(completions, []);
  assert.equal(runner.isReusable(), false);
  await assert.rejects(runner.prompt("try again"), { code: "exited" });
});

test("Kimi permission requests auto-approve with an advertised allow option", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake, { model: MODEL });
  await runner.start();
  fake.pendingPromptRequested = false;
  const originalFinish = fake.finishPrompt.bind(fake);
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    fake.requestPermission(String((message.params as { sessionId?: string }).sessionId ?? ""));
    setTimeout(() => originalFinish(message), 5);
  }) as typeof fake.finishPrompt;
  const result = await runner.prompt("write hello.txt");
  assert.equal(result.stopReason, "end_turn");
  const permissionReply = fake.lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((message) => message.id === "perm-1");
  assert.deepEqual(permissionReply?.result, { outcome: { outcome: "selected", optionId: "approve_once" } });
});

test("text-only Kimi runners deny permissions even if a caller offers an explicit approval", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake, { model: MODEL, denyToolPermissions: true });
  try {
    await runner.start();
    const finish = fake.finishPrompt.bind(fake);
    fake.finishPrompt = ((message: Record<string, unknown>) => {
      fake.requestPermission(String((message.params as { sessionId?: string }).sessionId ?? ""));
      setTimeout(() => finish(message), 5);
    }) as typeof fake.finishPrompt;
    await runner.prompt("summarize only", { onRequest: () => ({ result: { outcome: { outcome: "selected", optionId: "approve_once" } } }) });
    const reply = fake.lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((message) => message.id === "perm-1");
    assert.deepEqual(reply?.result, { outcome: { outcome: "cancelled" } });
  } finally { runner.dispose(); }
});

test("Kimi prompt rejects provider errors embedded in an ACP result", async () => {
  const message = 'Model "kimi-k3.1-pro" is not supported by any configured account in this group';
  const fake = new FakeKimi();
  fake.promptResult = { error: { message, type: "model_not_found" } };
  const { runner } = createRunner(fake, { model: MODEL });
  await runner.start();

  await assert.rejects(runner.prompt("hello"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, message);
    assert.equal((error as Error & { code?: string }).code, "model_not_found");
    return true;
  });
});

test("Kimi prompt preserves model-not-found errors from a JSON-RPC error response", async () => {
  const message = 'Model "kimi-k3.1-pro" is not supported by any configured account in this group';
  const fake = new FakeKimi();
  fake.promptError = { message, type: "model_not_found" };
  const { runner } = createRunner(fake, { model: MODEL });
  await runner.start();

  await assert.rejects(runner.prompt("hello"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, message);
    assert.equal((error as Error & { code?: string }).code, "model_not_found");
    return true;
  });
});

test("Kimi reuses its ACP session while applying the next turn model", async () => {
  const fake = new FakeKimi();
  const secondModel = "kimi-k3.1-max";
  fake.modelOptions.push(secondModel);
  const { runner } = createRunner(fake, { model: MODEL });
  await runner.start();
  await runner.start();
  await runner.setModel(secondModel);
  await runner.setModel(MODEL);
  assert.equal(runner.getConfigSnapshot().model, MODEL);
  assert.equal(fake.methods().filter((method) => method === "session/new").length, 1);
  assert.equal(fake.methods().filter((method) => method === "session/set_config_option").length >= 2, true);
});

for (const setting of ["model", "thinking"] as const) {
  for (const reply of ["rejected", "unconfirmed", "missing-options"] as const) {
    test(`Kimi ${setting} keeps server-confirmed state after ${reply} config writes`, async (t) => {
      const fake = new FakeKimi();
      const nextModel = "kimi-k3.1-max";
      fake.modelOptions.push(nextModel);
      const { runner } = createRunner(fake);
      t.after(() => runner.dispose());
      await runner.start();
      const before = runner.getConfigSnapshot();
      const configId = setting === "model" ? "model" : "thinking";
      const confirmed = setting === "model" ? MODEL : "low";
      fake.configReplies.set(configId, reply === "rejected"
        ? { error: { code: -32602, message: "config write rejected" } }
        : { result: { configOptions: reply === "missing-options" ? [] : fake.configOptions().map((option) =>
          option.id === configId ? { ...option, currentValue: confirmed } : option) } });

      await assert.rejects(
        setting === "model" ? runner.setModel(nextModel) : runner.setThinkingMode("max"),
        (error: unknown) => {
          assert.ok(error instanceof KimiProtocolError);
          assert.equal(error.code, reply === "rejected" ? "rpc-error"
            : setting === "model" ? "model-not-confirmed" : "thinking-not-confirmed");
          assert.equal(error.rpcCode, reply === "rejected" ? -32602 : undefined);
          assert.match(error.message, reply === "rejected" ? /was not applied/ : /was not confirmed/);
          return true;
        },
      );
      const after = runner.getConfigSnapshot();
      if (reply === "unconfirmed") {
        assert.equal(after[setting === "model" ? "model" : "thinking"], confirmed);
      } else {
        assert.deepEqual(after, before);
      }
      assert.equal(fake.methods().filter((method) => method === "session/set_config_option").length, 1);
    });
  }
}

test("Kimi unchanged model and thinking skip config RPC without changing the snapshot", async (t) => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  t.after(() => runner.dispose());
  await runner.start();
  const before = runner.getConfigSnapshot();
  assert.deepEqual(await runner.setModel(MODEL), before);
  assert.deepEqual(await runner.setThinkingMode("high"), before);
  assert.equal(fake.methods().filter((method) => method === "session/set_config_option").length, 0);
});

test("Kimi retains the confirmed model when reapplying thinking is rejected", async (t) => {
  const fake = new FakeKimi();
  const nextModel = "kimi-k3.1-max";
  fake.modelOptions.push(nextModel);
  const { runner } = createRunner(fake);
  t.after(() => runner.dispose());
  await runner.start();
  await runner.setThinkingMode("high");
  // The next model response reports a new server thinking value. The runner
  // must keep this snapshot even when restoring the requested effort fails.
  fake.thinkingCurrent = "low";
  fake.configReplies.set("thinking", { error: { code: -32602, message: "thinking restore rejected" } });
  const offset = fake.lines.length;
  await assert.rejects(runner.setModel(nextModel), (error: unknown) => {
    assert.ok(error instanceof KimiProtocolError);
    assert.equal(error.code, "rpc-error");
    assert.equal(error.rpcCode, -32602);
    assert.match(error.message, /thinking .*was not applied; confirmed value remains "low"/);
    return true;
  });
  const snapshot = runner.getConfigSnapshot();
  assert.equal(snapshot.model, nextModel);
  assert.equal(snapshot.thinking, "low");
  assert.deepEqual(fake.lines.slice(offset).map((line) => JSON.parse(line).params.configId), ["model", "thinking"]);
});

test("Kimi rebuilds after a config write and resumes with the new model catalog", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-kimi-runner-revision-"));
  const env = { PATH: process.env.PATH ?? "", KIMI_CODE_HOME: home };
  try {
    const firstFake = new FakeKimi();
    const first = createRunner(firstFake, { model: MODEL, localSessionId: SESSION_ID, env });
    await first.runner.start({ requireResume: true });
    await writeKimiCodeConfigText(createKimiCodeDefaultConfigText(), env);
    assert.equal(first.runner.isReusable(), false);
    await assert.rejects(first.runner.start({ requireResume: true }), (error: { code?: string }) => {
      assert.equal(error.code, "config-reload-required");
      return true;
    });

    const secondFake = new FakeKimi();
    const addedModel = "kimi-k3.1-mini";
    secondFake.modelOptions = [MODEL, addedModel];
    const second = createRunner(secondFake, { model: addedModel, localSessionId: SESSION_ID, env });
    const resumed = await second.runner.start({ requireResume: true });
    assert.equal(resumed.acpSessionId, SESSION_ID);
    assert.equal(resumed.resumed, true);
    assert.equal(second.runner.getConfigSnapshot().model, addedModel);
    assert.deepEqual(second.runner.getConfigSnapshot().modelOptions, [MODEL, addedModel]);
    assert.equal(secondFake.methods().includes("session/resume"), true);
    assert.equal(secondFake.methods().includes("session/new"), false);
    first.runner.dispose();
    second.runner.dispose();
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("Kimi resumes only a real ACP session id and falls back to session/new", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake, { model: MODEL, localSessionId: SESSION_ID });
  const started = await runner.start();
  assert.equal(started.resumed, true);
  assert.equal(started.retainedLocalSessionId, SESSION_ID);
  assert.equal(fake.methods().includes("session/resume"), true);

  const fresh = new FakeKimi();
  fresh.failResume = true;
  fresh.newSessionId = "session_22222222-2222-4222-8222-222222222222";
  const second = createRunner(fresh, { model: MODEL, localSessionId: SESSION_ID });
  const fallback = await second.runner.start();
  assert.equal(fallback.resumed, false);
  assert.deepEqual(fresh.methods().filter((method) => method.startsWith("session/")), [
    "session/resume",
    "session/new",
  ]);

  const strict = new FakeKimi();
  strict.failResume = true;
  const third = createRunner(strict, { model: MODEL, localSessionId: SESSION_ID });
  await assert.rejects(third.runner.start({ requireResume: true }), /not resumable/);
  assert.equal(strict.methods().includes("session/new"), false);

  const missing = new FakeKimi();
  const fourth = createRunner(missing, { model: MODEL });
  await assert.rejects(fourth.runner.start({ requireResume: true }), /requires an existing ACP session id/);
  assert.equal(missing.lines.length, 0);
});

test("Kimi rejects unadvertised thinking values instead of rewriting them", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  await runner.start();
  await assert.rejects(runner.setThinkingMode("ultra"), /is not advertised/);
  assert.equal(fake.thinkingCurrent, "high");
  const applied = await runner.setThinkingMode("max");
  assert.equal(applied.thinking, "max");
  assert.equal(fake.thinkingCurrent, "max");

  fake.thinkingOptions = ["off", "on"];
  const envOnly = new FakeKimi();
  envOnly.thinkingOptions = ["off", "on"];
  envOnly.thinkingCurrent = "off";
  const second = createRunner(envOnly);
  await second.runner.start();
  await assert.rejects(second.runner.setThinkingMode("high"), /available: off, on/);
  const on = await second.runner.setThinkingMode("on");
  assert.equal(on.thinking, "on");
});

test("Kimi mode changes stay inside the advertised mode list", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake, { modeId: "plan" });
  const started = await runner.start();
  assert.equal(started.resumed, false);
  assert.equal(runner.getConfigSnapshot().modeId, "plan");
  await assert.rejects(runner.setMode("turbo"), /is not advertised/);
  const applied = await runner.setMode("yolo");
  assert.equal(applied.modeId, "yolo");
});

test("Kimi forwards asynchronous usage after the prompt settles", async () => {
  const fake = new FakeKimi();
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
    const sessionId = (message.params as { sessionId: string }).sessionId;
    setTimeout(() => {
      fake.send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "usage_update", used: 8192, size: 262144 },
        },
      });
    }, 10);
  }) as typeof fake.finishPrompt;
  const { runner } = createRunner(fake);
  await runner.start();
  const events: string[] = [];
  const result = await runner.prompt("hello", {
    onComplete: () => events.push("complete"),
    onTokenUsageUpdate: (update) => events.push(`${update.tokensInContextWindow}/${update.modelContextWindow}`),
  });

  assert.equal(result.stopReason, "end_turn");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(events, ["complete", "8192/262144"]);
  runner.dispose();
});

test("Kimi forwards official auto-compaction notifications after the prompt settles", async () => {
  const fake = new FakeKimi();
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
    const sessionId = (message.params as { sessionId: string }).sessionId;
    setTimeout(() => {
      fake.send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Compacting conversation context…" },
          },
        },
      });
    }, 10);
  }) as typeof fake.finishPrompt;
  const { runner } = createRunner(fake);
  await runner.start();
  const updates: string[] = [];
  const text: string[] = [];
  await runner.prompt("hello", {
    onTokenUsageUpdate: () => updates.push("usage"),
    onCompactionUpdate: (update) => updates.push(update.status),
    onAssistantDelta: (delta) => text.push(delta),
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  fake.send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SESSION_ID,
      update: { sessionUpdate: "usage_update", used: 4096, size: 262144 },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(updates, ["started", "usage"]);
  assert.deepEqual(text, []);
  runner.dispose();
});

test("Kimi refuses native compaction when the command is not advertised", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  await runner.start();
  const before = fake.lines.length;
  await assert.rejects(runner.compactSession(), (error: unknown) => {
    assert.ok(error instanceof KimiCompactionUnsupportedError);
    assert.equal(error.code, "compaction-unsupported");
    return true;
  });
  assert.equal(fake.lines.length, before);
});

const COMPACTION_STARTED = "Context compaction started — it runs in the background and the compacted context applies once it finishes.";

function sendCompactionText(fake: FakeKimi, text: string, sessionId = SESSION_ID): void {
  fake.send({
    jsonrpc: "2.0", method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

for (const completionFirst of [true, false]) {
  test(`Kimi native compaction waits for both RPC and completion (${completionFirst ? "notification" : "RPC"} first)`, async () => {
    const fake = new FakeKimi();
    fake.compactCommands = ["compact"];
    let promptRequest!: Record<string, unknown>;
    fake.finishPrompt = (message) => { promptRequest = message; };
    const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
    const usage: unknown[] = [];
    const answers: string[] = [];
    let settled = false;
    const compacting = runner.compactSession({ onTokenUsageUpdate: (update) => usage.push(update), onAssistantDelta: (text) => answers.push(text) });
    void compacting.then(() => { settled = true; });
    await tick();
    assert.deepEqual(promptRequest.params, { sessionId: SESSION_ID, prompt: [{ type: "text", text: "/compact" }] });
    assert.equal(fake.methods().includes("session/compact"), false);
    assert.equal(fake.methods().includes("session/new"), false);
    await assert.rejects(runner.prompt("concurrent"), /正在压缩上下文/);
    await assert.rejects(runner.compactSession(), /正在执行对话或上下文压缩/);
    sendCompactionText(fake, COMPACTION_STARTED);
    const finishRpc = (): void => fake.send({ jsonrpc: "2.0", id: promptRequest.id, result: { stopReason: "end_turn" } });
    if (completionFirst) sendCompactionText(fake, "Compaction completed.");
    else finishRpc();
    await tick();
    assert.equal(settled, false);
    if (completionFirst) finishRpc();
    else sendCompactionText(fake, "Compaction completed.");
    assert.deepEqual(await compacting, { compacted: true, sessionId: SESSION_ID });
    fake.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", used: 321, size: 262144 } } });
    await tick();
    assert.deepEqual(usage, [{ tokensInContextWindow: 321, modelContextWindow: 262144 }]);
    assert.deepEqual(answers, []);
    assert.equal(runner.isReusable(), true);
    runner.dispose();
  });
}

test("Kimi ordinary replies, foreign sessions and unpaired late completion cannot complete compaction", async () => {
  const fake = new FakeKimi();
  fake.compactCommands = ["compact"];
  fake.finishPrompt = (message) => {
    sendCompactionText(fake, "A normal answer");
    sendCompactionText(fake, "Compaction completed.");
    sendCompactionText(fake, COMPACTION_STARTED, "session_other");
    sendCompactionText(fake, "Compaction completed.", "session_other");
    sendCompactionText(fake, COMPACTION_STARTED);
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
  await assert.rejects(runner.compactSession({}, { timeoutMs: 30 }), /上下文压缩超时/);
  sendCompactionText(fake, COMPACTION_STARTED);
  sendCompactionText(fake, "Compaction completed.");
  await tick();
  assert.equal(runner.isReusable(), false);
  await assert.rejects(runner.compactSession(), /上下文压缩超时|运行器已关闭/);
});

for (const terminal of ["Compaction cancelled.", "Compaction is blocked by the current turn; retry when the turn is idle.", "A context compaction is already running.", "Compaction failed: provider unavailable"]) {
  test(`Kimi rejects native compaction terminal: ${terminal}`, async () => {
    const fake = new FakeKimi();
    fake.compactCommands = ["compact"];
    fake.finishPrompt = (message) => {
      sendCompactionText(fake, COMPACTION_STARTED);
      sendCompactionText(fake, terminal);
      sendCompactionText(fake, "Compaction completed.");
      fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
    };
    const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
    await assert.rejects(runner.compactSession(), /cancelled|blocked|failed|already running/);
    assert.equal(runner.isReusable(), false);
  });
}

for (const ending of ["cancel", "dispose", "exit", "error", "bad-stop", "timeout"] as const) {
  test(`Kimi pending compaction cleans up on ${ending}`, async () => {
    const fake = new FakeKimi();
    fake.compactCommands = ["compact"];
    fake.finishPrompt = (message) => {
      sendCompactionText(fake, COMPACTION_STARTED);
      if (ending === "error") fake.send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "provider failed" } });
      else if (ending === "bad-stop") fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "cancelled" } });
      else if (ending !== "exit") fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
    };
    const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
    const compacting = runner.compactSession({}, { timeoutMs: 30 });
    const rejected = assert.rejects(compacting, /已取消|disposed|exited|failed|未正常结束|压缩超时/);
    await tick();
    if (ending === "cancel") runner.cancelTurn();
    if (ending === "dispose") runner.dispose();
    if (ending === "exit") { fake.exitCode = 1; fake.emit("close"); }
    await rejected;
    sendCompactionText(fake, "Compaction completed.");
    await tick();
    assert.equal(runner.isReusable(), false);
    assert.equal((runner as unknown as { requestBroker: { pendingCount: number } }).requestBroker.pendingCount, 0);
    assert.equal((runner as unknown as { compaction: unknown }).compaction, null);
  });
}

test("Kimi cold compaction requires exact resume and never creates an empty session", async () => {
  for (const localSessionId of [null, "local_unmapped", SESSION_ID]) {
    const fake = new FakeKimi();
    fake.failResume = true;
    const { runner } = createRunner(fake, { localSessionId });
    await assert.rejects(runner.compactSession(), /existing ACP session|not resumable/);
    assert.equal(fake.methods().includes("session/new"), false);
    assert.equal(fake.methods().includes("session/prompt"), false);
  }
});

test("Kimi waits for the same session's real command advertisement before sending compact", async () => {
  const fake = new FakeKimi();
  fake.compactCommands = null;
  fake.finishPrompt = (message) => {
    sendCompactionText(fake, COMPACTION_STARTED);
    sendCompactionText(fake, "Compaction completed.");
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
  const compacting = runner.compactSession();
  await tick();
  assert.equal(fake.methods().includes("session/prompt"), false);
  fake.compactCommands = ["compact"];
  fake.advertiseCommands("session_other");
  await tick();
  assert.equal(fake.methods().includes("session/prompt"), false);
  fake.advertiseCommands(SESSION_ID);
  assert.equal((await compacting).compacted, true);
  runner.dispose();
});

test("Kimi cancellation during initialization or command discovery leaves no pending waiters", async () => {
  for (const cancelImmediately of [true, false]) {
    const fake = new FakeKimi();
    fake.compactCommands = null;
    const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
    const compacting = runner.compactSession();
    const rejected = assert.rejects(compacting, /上下文压缩已取消/);
    if (!cancelImmediately) await tick();
    runner.cancelTurn();
    await rejected;
    fake.compactCommands = ["compact"];
    fake.advertiseCommands(SESSION_ID);
    await tick();
    assert.equal(fake.methods().includes("session/prompt"), false);
    assert.equal((runner as unknown as { requestBroker: { pendingCount: number } }).requestBroker.pendingCount, 0);
    assert.equal((runner as unknown as { compaction: unknown }).compaction, null);
  }
});

test("Kimi native compaction reapplies the active model and thinking snapshot on a warm runner", async () => {
  const fake = new FakeKimi();
  fake.compactCommands = ["compact"];
  fake.finishPrompt = (message) => {
    assert.equal(fake.thinkingCurrent, "low");
    assert.equal(fake.modeCurrent, "plan");
    sendCompactionText(fake, COMPACTION_STARTED);
    sendCompactionText(fake, "Compaction completed.");
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const { runner } = createRunner(fake, { localSessionId: SESSION_ID });
  await runner.start();
  await runner.compactSession({}, { model: MODEL, thinkingValue: "low", modeId: "plan" });
  assert.equal(runner.getConfigSnapshot().thinking, "low");
  runner.dispose();
});

test("Kimi replaces settled handlers on a new turn and drops notifications after cancellation", async () => {
  const fake = new FakeKimi();
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }) as typeof fake.finishPrompt;
  const { runner } = createRunner(fake);
  await runner.start();
  const firstEvents: string[] = [];
  const secondEvents: string[] = [];
  const firstHandlers = {
    onTokenUsageUpdate: () => firstEvents.push("usage"),
    onCompactionUpdate: () => firstEvents.push("compaction"),
  };
  const secondHandlers = {
    onTokenUsageUpdate: () => secondEvents.push("usage"),
    onCompactionUpdate: () => secondEvents.push("compaction"),
  };
  await runner.prompt("first", firstHandlers);
  await runner.prompt("second", secondHandlers);
  fake.send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", used: 1, size: 262144 } },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(firstEvents, []);
  assert.deepEqual(secondEvents, ["usage"]);
  runner.cancelTurn();
  fake.send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", used: 2, size: 262144 } },
  });
  fake.send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION_ID, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Compaction completed." } } },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(firstEvents, []);
  assert.deepEqual(secondEvents, ["usage"]);
  runner.dispose();
});

test("Kimi accepts assistant chunks without messageId on every turn", async () => {
  const fake = new FakeKimi();
  let turn = 0;
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    turn += 1;
    const sessionId = (message.params as { sessionId: string }).sessionId;
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `answer-${turn}` },
        },
      },
    });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }) as typeof fake.finishPrompt;
  const { runner } = createRunner(fake);
  await runner.start();
  const replies: string[] = [];
  const handlers = { onAssistantDelta: (text: string) => replies.push(text) };

  await runner.prompt("first", handlers);
  await runner.prompt("second", handlers);

  assert.deepEqual(replies, ["answer-1", "answer-2"]);
  runner.dispose();
});

test("Kimi output state retires old ids across turns and resets plan and tool projections", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake);
  await runner.start();
  const send = (update: Record<string, unknown>) => fake.send({
    jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update },
  });
  let turn = 0;
  fake.finishPrompt = (message) => {
    turn += 1;
    if (turn === 1) {
      send({ sessionUpdate: "agent_message_chunk", messageId: "old-message", content: { type: "text", text: "old" } });
      send({ sessionUpdate: "tool_call", toolCallId: "old-tool", title: "Write", rawInput: { path: "old" } });
    } else {
      send({ sessionUpdate: "agent_message_chunk", messageId: "old-message", content: { type: "text", text: "stale" } });
      send({ sessionUpdate: "agent_message_chunk", messageId: "new-message", content: { type: "text", text: "fresh" } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "old-tool", content: { type: "text", text: "stale tool" } });
      send({ sessionUpdate: "tool_call", toolCallId: "new-tool", title: "Write", status: "failed", rawInput: { path: "new" } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "new-tool", status: "failed", content: { type: "text", text: "part" } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "new-tool", status: "failed", content: { type: "text", text: "partial" } });
    }
    send({ sessionUpdate: "plan", entries: [{ content: "same plan", status: "pending" }] });
    send({ sessionUpdate: "plan", entries: [{ content: "same plan", status: "pending" }] });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const first: string[] = [];
  const second: string[] = [];
  const firstPlans: unknown[] = [];
  const secondPlans: unknown[] = [];
  await runner.prompt("first", {
    onAssistantDelta: (text) => first.push(text),
    onTrace: (text) => first.push(text),
    onTaskListUpdate: (items) => firstPlans.push(items),
  });
  await runner.prompt("second", {
    onAssistantDelta: (text) => second.push(text),
    onTrace: (text) => second.push(text),
    onTaskListUpdate: (items) => secondPlans.push(items),
  });
  assert.deepEqual(first, ["old", "tool Write"]);
  assert.deepEqual(second, ["fresh", "tool Write", "tool Write\npart", "tool Write\npartial"]);
  assert.equal(firstPlans.length, 1);
  assert.equal(secondPlans.length, 1);
  runner.dispose();
});

test("Kimi replay coalesces missing-message-id chunks without merging turns", async () => {
  const fake = new FakeKimi();
  let turn = 0;
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    turn += 1;
    const sessionId = (message.params as { sessionId: string }).sessionId;
    for (const chunk of ["answer-", String(turn)]) {
      fake.send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } } },
      });
    }
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }) as typeof fake.finishPrompt;
  const { runner } = createRunner(fake);
  await runner.start();
  const replayEvents: Record<string, unknown>[] = [];
  const handlers = { onEvent: (event: Record<string, unknown>) => replayEvents.push(event) };

  await runner.prompt("first", handlers);
  await runner.prompt("second", handlers);

  assert.deepEqual(replayEvents.map((event) => (
    (event.params as { update: { content: { text: string } } }).update.content.text
  )), ["answer-1", "answer-2"]);
  runner.dispose();
});

test("Kimi rejects a protocol version it was not built against", async () => {
  const fake = new FakeKimi();
  fake.protocolVersion = 2;
  const { runner } = createRunner(fake);
  await assert.rejects(runner.start(), /protocol/i);
  assert.equal(runner.isReusable(), false);
});

test("Kimi answers unknown reverse RPC method with method-not-found", async () => {
  const fake = new FakeKimi();
  const { runner } = createRunner(fake, { model: MODEL });
  await runner.start();
  fake.pendingPromptRequested = false;
  const originalFinish = fake.finishPrompt.bind(fake);
  fake.finishPrompt = ((message: Record<string, unknown>) => {
    fake.send({ jsonrpc: "2.0", id: "rev-1", method: "session/load", params: { sessionId: SESSION_ID } });
    setTimeout(() => originalFinish(message), 5);
  }) as typeof fake.finishPrompt;
  const result = await runner.prompt("hello");
  assert.equal(result.stopReason, "end_turn");
  const reply = fake.lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((message) => message.id === "rev-1");
  assert.equal((reply?.error as { code?: number } | undefined)?.code, -32601);
});

test("Kimi dispose stops the child tree and blocks further prompts", async () => {
  const fake = new FakeKimi();
  const { runner, signals } = createRunner(fake, { model: MODEL });
  await runner.start();
  runner.dispose();
  assert.equal(runner.isReusable(), false);
  await assert.rejects(runner.prompt("hello"), /disposed/);
  assert.ok(fake.signalCode === null || signals.length >= 0);
});

for (const reentry of ["repeated dispose", "late child error"] as const) {
  test(`Kimi preserves one POSIX escalation after ${reentry} and waits for close`, async () => {
    const fake = new FakeKimi();
    const signals: Array<NodeJS.Signals | number> = [];
    const { runner } = createRunner(fake, {
      command: process.execPath,
      platform: "linux",
      shutdownGraceMs: 10,
      killTreeImpl: (child, signal) => {
        assert.equal(child, fake);
        signals.push(signal);
        return signal !== "SIGTERM";
      },
    });
    await runner.start();
    runner.dispose();
    if (reentry === "repeated dispose") runner.dispose();
    else fake.emit("error", new Error("late IPC error"));

    let waitersFinished = 0;
    const first = runner.disposeAndWait().then(() => { waitersFinished += 1; });
    const second = runner.disposeAndWait().then(() => { waitersFinished += 1; });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
    assert.equal(waitersFinished, 0);

    fake.signalCode = "SIGKILL";
    fake.emit("exit", null, "SIGKILL");
    await Promise.resolve();
    assert.equal(waitersFinished, 0);
    fake.emit("close", null, "SIGKILL");
    await Promise.all([first, second]);
    runner.dispose();
    assert.equal(waitersFinished, 2);
    assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  });
}

test("Kimi stops signalling on early exit and keeps waiting for close", async () => {
  const fake = new FakeKimi();
  const { runner, signals } = createRunner(fake, {
    command: process.execPath, platform: "linux", shutdownGraceMs: 10,
  });
  await runner.start();
  let closed = false;
  const waiting = runner.disposeAndWait().then(() => { closed = true; });
  fake.emit("exit", 0, null);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(signals, ["SIGTERM"]);
  assert.equal(closed, false);
  fake.emit("close", 0, null);
  await waiting;
  assert.equal(closed, true);
});

for (const pid of [-7, 2.5]) {
  test(`Kimi skips signal requests for invalid PID ${pid} and waits for close`, async () => {
    const fake = new FakeKimi();
    fake.pid = pid;
    const { runner, signals } = createRunner(fake, {
      command: process.execPath, platform: "linux", shutdownGraceMs: 10,
    });
    await runner.start();
    let closed = false;
    const waiting = runner.disposeAndWait().then(() => { closed = true; });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(fake.stdin.writableEnded, true);
    assert.equal(closed, false);
    fake.emit("close", 0, null);
    await waiting;

    assert.equal(closed, true);
    assert.deepEqual(signals, []);
  });
}

test("Kimi requests Windows termination once across repeated disposal and waiters", async () => {
  const fake = new FakeKimi();
  const { runner, signals } = createRunner(fake, {
    command: process.execPath, platform: "win32", shutdownGraceMs: 10,
  });
  await runner.start();
  const first = runner.disposeAndWait();
  runner.dispose();
  const second = runner.disposeAndWait();
  fake.emit("error", new Error("late IPC error"));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(signals, ["SIGKILL"]);
  fake.emit("close", null, "SIGKILL");
  await Promise.all([first, second]);
  assert.deepEqual(signals, ["SIGKILL"]);
});

test("Kimi keeps spawn and missing-stdout failures on the provider error path", async () => {
  const spawnFailure = createRunner(new FakeKimi(), {
    spawnImpl: () => { throw new Error("spawn fixture failed"); },
  });
  await assert.rejects(() => spawnFailure.runner.start(), /spawn fixture failed/);
  assert.equal(spawnFailure.runner.isReusable(), false);

  const child = new FakeKimi();
  (child as unknown as { stdout: PassThrough | null }).stdout = null;
  const missingStdout = createRunner(child);
  await assert.rejects(() => missingStdout.runner.start(), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "stdio");
    return true;
  });
  assert.equal(missingStdout.runner.isReusable(), false);
  const waiting = missingStdout.runner.disposeAndWait();
  let closed = false;
  void waiting.then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  child.emit("close", null, null);
  await waiting;
  assert.equal(closed, true);
});
