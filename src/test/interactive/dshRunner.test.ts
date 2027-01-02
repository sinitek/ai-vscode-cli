import assert = require("node:assert/strict");
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import { PassThrough } from "node:stream";
import test = require("node:test");
import { DshProtocolError } from "../../interactive/dshAppServerProtocol";
import { installVscodeMock } from "../vscodeMock";
import type { DshChild, DshSpawn, DshStreamHandlers } from "../../interactive/dshRunner";

installVscodeMock();

const {
  DshInteractiveRunner,
} = require("../../interactive/dshRunner") as typeof import("../../interactive/dshRunner");

function protocolCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
}

const FLASH = JSON.stringify(["deepseek-official", "deepseek-v4-flash"]);
const PRO = JSON.stringify(["deepseek-official", "deepseek-v4-pro"]);
const SESSION_ID = "11111111-1111-4111-8111-111111111111";

class FakeDsh extends EventEmitter {
  public readonly stdin = new PassThrough();
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;
  public pid = 424242;
  public readonly lines: string[] = [];
  public readonly configReplies = new Map<string, { result?: unknown; error?: unknown }>();
  public sessionId = SESSION_ID;
  public modelOptions = [FLASH];
  public modelCurrent = FLASH;
  public reasoningOptions = ["low", "high", "xhigh", "max"];
  public reasoningCurrent = "high";
  public failResume = false;
  public omitResumeSessionId = false;
  public failConfig: string | null = null;
  public onPrompt: ((message: Record<string, unknown>) => void) | null = null;
  public permissionResult: unknown = null;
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
        options: [{
          group: "deepseek-official",
          name: "DeepSeek",
          options: this.modelOptions.map((value) => ({ value, name: value })),
        }],
      },
      {
        id: "reasoning_effort",
        name: "Reasoning effort",
        category: "thought_level",
        type: "select",
        currentValue: this.reasoningCurrent,
        options: this.reasoningOptions.map((value) => ({ value, name: value })),
      },
    ];
  }

  private respond(message: Record<string, unknown>): void {
    const method = String(message.method ?? "");
    const id = message.id;
    if (id === "perm-1") {
      this.permissionResult = message.result;
      if (this.pendingPrompt) {
        this.finishPrompt(this.pendingPrompt);
        this.pendingPrompt = null;
      }
      return;
    }
    if (method === "initialize") {
      this.send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" },
          authMethods: [],
        },
      });
      return;
    }
    if (method === "session/resume") {
      if (this.failResume) {
        this.send({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params: session is not resumable" } });
        return;
      }
      this.send({
        jsonrpc: "2.0",
        id,
        result: this.omitResumeSessionId
          ? { configOptions: this.configOptions() }
          : { sessionId: this.sessionId, configOptions: this.configOptions() },
      });
      return;
    }
    if (method === "session/new") {
      this.send({
        jsonrpc: "2.0",
        id,
        result: { sessionId: this.sessionId, configOptions: this.configOptions() },
      });
      return;
    }
    if (method === "session/set_config_option") {
      const params = message.params as { configId?: string; value?: string };
      const reply = this.configReplies.get(String(params.configId));
      if (reply) {
        this.send({ jsonrpc: "2.0", id, ...reply });
        return;
      }
      if (this.failConfig && this.failConfig === params.configId) {
        this.send({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Invalid params: unknown ${params.configId} option: ${String(params.value)}` },
        });
        return;
      }
      if (params.configId === "model" && typeof params.value === "string" && this.modelOptions.includes(params.value)) {
        this.modelCurrent = params.value;
      }
      if (params.configId === "reasoning_effort" && typeof params.value === "string" && this.reasoningOptions.includes(params.value)) {
        this.reasoningCurrent = params.value;
      }
      this.send({ jsonrpc: "2.0", id, result: { configOptions: this.configOptions() } });
      return;
    }
    if (method === "session/prompt") {
      if (this.onPrompt) {
        this.onPrompt(message);
        return;
      }
      this.finishPrompt(message);
      return;
    }
    if (method === "session/close") {
      this.send({ jsonrpc: "2.0", id, result: {} });
    }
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
          content: { type: "text", text: "think" },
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
          content: { type: "text", text: "hello" },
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
          title: "bash",
          status: "in_progress",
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
          content: [{ type: "content", content: { type: "text", text: "ok" } }],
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
          content: [{ type: "content", content: { type: "text", text: "ok" } }],
        },
      },
    });
    this.send({
      jsonrpc: "2.0",
      id: message.id,
      result: { stopReason: "end_turn" },
    });
  }

  public holdPrompt(message: Record<string, unknown>): void {
    this.pendingPrompt = message;
  }
}

function createRunner(fake: FakeDsh, options: Partial<ConstructorParameters<typeof DshInteractiveRunner>[0]> = {}): {
  runner: InstanceType<typeof DshInteractiveRunner>;
  spawnArgs: string[];
  spawnOptions: { detached?: boolean; env?: NodeJS.ProcessEnv };
  signals: string[];
} {
  const signals: string[] = [];
  const spawnArgs: string[] = [];
  const spawnOptions: { detached?: boolean; env?: NodeJS.ProcessEnv } = {};
  const spawnImpl: DshSpawn = (_command, args, spawnOptionsArg) => {
    spawnArgs.splice(0, spawnArgs.length, ...args);
    spawnOptions.detached = spawnOptionsArg.detached;
    spawnOptions.env = spawnOptionsArg.env;
    return fake as unknown as DshChild;
  };
  const runner = new DshInteractiveRunner({
    cwd: "/tmp/dsh-work",
    command: process.execPath,
    env: { PATH: process.env.PATH ?? "" },
    spawnImpl,
    killTreeImpl: (_child, signal) => {
      signals.push(String(signal));
      return true;
    },
    ...options,
  });
  return { runner, spawnArgs, spawnOptions, signals };
}

test("DSH ACP handshake and prompt complete only from stopReason", async () => {
  const fake = new FakeDsh();
  const { runner, spawnArgs } = createRunner(fake, {
    agentArgs: ["--patch", "/tmp/dsh-extra.yml"],
    model: FLASH,
    thinkingMode: "low",
  });
  const started = await runner.start();
  assert.equal(started.resumed, false);
  assert.equal(started.acpSessionId, SESSION_ID);
  assert.deepEqual(spawnArgs, ["--profile", "acp", "--patch", "/tmp/dsh-extra.yml"]);
  assert.equal(runner.isReusable(), true);
  const regularSessionNew = fake.lines
    .map(line => JSON.parse(line) as { method?: string; params?: { mcpServers?: unknown[] } })
    .find(message => message.method === "session/new");
  assert.deepEqual(regularSessionNew?.params?.mcpServers, []);
  assert.deepEqual(runner.getConfigSnapshot(), {
    model: FLASH,
    reasoningEffort: "low",
    modelOptions: [FLASH],
    reasoningOptions: ["low", "high", "xhigh", "max"],
  });

  const deltas: string[] = [];
  const traces: string[] = [];
  let sent = false;
  let completed = "";
  const result = await runner.prompt("reply with ok", {
    onPromptSent: () => { sent = true; },
    onAssistantDelta: (text) => deltas.push(text),
    onTrace: (text, kind) => traces.push(`${kind}:${text}`),
    onComplete: (meta) => {
      completed = meta.stopReason;
    },
  });
  assert.equal(result.stopReason, "end_turn");
  assert.equal(sent, true);
  assert.equal(completed, "end_turn");
  assert.deepEqual(deltas, ["hello"]);
  assert.equal(traces.filter((trace) => trace.startsWith("tool-use:")).length, 2);
  assert.equal(traces.some((trace) => trace === "thinking:think"), true);
  assert.equal(fake.methods().includes("session/load"), false);
  assert.equal(fake.methods().includes("initialized"), false);
  assert.equal(fake.lines.some((line) => line.includes("yoloMode")), false);
  const reasoning = fake.lines
    .map((line) => JSON.parse(line) as { method?: string; params?: { configId?: string; value?: unknown } })
    .find((message) => message.method === "session/set_config_option" && message.params?.configId === "reasoning_effort");
  assert.equal(reasoning?.params?.value, "low");
  runner.dispose();
});

test("DSH ACP session receives the loop peer MCP descriptor and confirms availability after start", async () => {
  const fake = new FakeDsh();
  const availability: boolean[] = [];
  const { runner } = createRunner(fake, {
    loopPeerMcp: {
      configure: () => ({
        "mcp_servers.sinitek_loop_peer": {
          url: "http://127.0.0.1:43121/v1/peer/mcp",
          http_headers: { Authorization: "Bearer fixture-token" },
        },
      }),
      isDiscovered: () => true,
      setAvailable: value => availability.push(value),
    },
  });

  await runner.start();
  assert.equal(runner.confirmLoopPeerAvailability(), true);
  const sessionNew = fake.lines
    .map(line => JSON.parse(line) as { method?: string; params?: { mcpServers?: unknown[] } })
    .find(message => message.method === "session/new");
  assert.deepEqual(sessionNew?.params?.mcpServers, [{
    type: "http",
    name: "sinitek_loop_peer",
    url: "http://127.0.0.1:43121/v1/peer/mcp",
    headers: [{ name: "Authorization", value: "Bearer fixture-token" }],
  }]);
  assert.deepEqual(availability, [true]);
  runner.dispose();
});

test("DSH ACP resume replaces the prior session lease with the current peer descriptor", async () => {
  const fake = new FakeDsh();
  const availability: boolean[] = [];
  const { runner } = createRunner(fake, {
    localSessionId: SESSION_ID,
    loopPeerMcp: {
      configure: () => ({
        "mcp_servers.sinitek_loop_peer": {
          url: "http://127.0.0.1:43121/v1/peer/mcp",
          http_headers: { Authorization: "Bearer current-lease-token" },
        },
      }),
      isDiscovered: () => true,
      setAvailable: value => availability.push(value),
    },
  });

  const started = await runner.start({ requireResume: true });
  assert.equal(started.resumed, true);
  assert.equal(runner.confirmLoopPeerAvailability(), true);
  const sessionResume = fake.lines
    .map(line => JSON.parse(line) as { method?: string; params?: { mcpServers?: unknown[] } })
    .find(message => message.method === "session/resume");
  assert.deepEqual(sessionResume?.params?.mcpServers, [{
    type: "http",
    name: "sinitek_loop_peer",
    url: "http://127.0.0.1:43121/v1/peer/mcp",
    headers: [{ name: "Authorization", value: "Bearer current-lease-token" }],
  }]);
  assert.deepEqual(availability, [true]);
  runner.dispose();
});

test("DSH delegated session owns its read-only profile patch and workspace MCP server", async () => {
  const fake = new FakeDsh();
  const { runner, spawnArgs } = createRunner(fake, {
    delegatedReadOnlyWorkspace: "/tmp/dsh-delegation-work",
  });
  await runner.start();

  const sessionNew = fake.lines
    .map(line => JSON.parse(line) as { method?: string; params?: { mcpServers?: unknown[] } })
    .find(message => message.method === "session/new");
  assert.equal(sessionNew?.params?.mcpServers?.length, 1);
  const server = sessionNew?.params?.mcpServers?.[0] as { command?: string; args?: string[] } | undefined;
  assert.equal(server?.command, process.execPath);
  assert.equal(server?.args?.includes("--sinitek-vibe-readonly-mcp"), true);
  assert.equal(server?.args?.at(-1), "/tmp/dsh-delegation-work");

  const patchIndex = spawnArgs.lastIndexOf("--patch");
  assert.ok(patchIndex >= 0);
  const patchPath = spawnArgs[patchIndex + 1];
  assert.ok(patchPath);
  const patch = await fs.readFile(patchPath, "utf8");
  assert.match(patch, /id: tool-fs-search\n  disabled: true/u);
  assert.match(patch, /id: tool-executor-ptc\n  disabled: true/u);

  const closing = runner.disposeAndWait();
  fake.emit("close", 0, null);
  await closing;
  await assert.rejects(fs.access(patchPath));
});

test("DSH adapter routes concurrent replies and leaves no pending request after write or process failure", async () => {
  const fake = new FakeDsh();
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
  await assert.rejects(pending, (error: unknown) => protocolCode(error) === "exited");
  assert.equal((runner as unknown as { requestBroker: { pendingCount: number } }).requestBroker.pendingCount, 0);
});

test("DSH runner keeps provider parse and natural EOF diagnostics through the shared dispatcher", async () => {
  const malformedFake = new FakeDsh();
  const malformed = createRunner(malformedFake);
  await malformed.runner.start();
  malformedFake.onPrompt = (message) => malformedFake.holdPrompt(message);
  const malformedRequest = malformed.runner.prompt("wait for malformed frame");
  malformedFake.stdout.write("{bad json}\n");
  await assert.rejects(malformedRequest, (error: unknown) => {
    assert.equal(protocolCode(error), "protocol");
    assert.match((error as Error).message, /^DSH protocol frame invalid:/);
    return true;
  });
  assert.equal(malformed.runner.isReusable(), false);

  const endedFake = new FakeDsh();
  const ended = createRunner(endedFake);
  await ended.runner.start();
  endedFake.onPrompt = (message) => endedFake.holdPrompt(message);
  const endedRequest = ended.runner.prompt("wait for EOF");
  endedFake.stdout.end();
  await assert.rejects(endedRequest, (error: unknown) => {
    assert.equal(protocolCode(error), "exited");
    assert.equal((error as Error).message, "DSH stdout ended");
    return true;
  });
  assert.equal(ended.runner.isReusable(), false);
});

test("DSH runner reassembles split frames and multiline chunks without splitting unicode separators", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  await runner.start();
  fake.onPrompt = (message) => {
    const thought = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_thought_chunk",
          messageId: "think-1",
          content: { type: "text", text: "思考\u2028继续\u2029完成" },
        },
      },
    });
    const ignored = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "other-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "foreign",
          content: { type: "text", text: "ignore-me" },
        },
      },
    });
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "msg-1",
          content: { type: "text", text: "正文" },
        },
      },
    });
    const done = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
    const blob = Buffer.from(`${thought}\n${ignored}\n${body}\n${done}\n`, "utf8");
    const marker = Buffer.from("思考", "utf8");
    const splitAt = blob.indexOf(marker) + marker.length + 1;
    fake.stdout.write(blob.subarray(0, splitAt));
    fake.stdout.write(blob.subarray(splitAt));
  };
  const deltas: string[] = [];
  const thoughts: string[] = [];
  const result = await runner.prompt("第一行\u2028第二行", {
    onAssistantDelta: (text) => deltas.push(text),
    onTrace: (text, kind) => {
      if (kind === "thinking") {
        thoughts.push(text);
      }
    },
  });
  assert.equal(result.stopReason, "end_turn");
  assert.deepEqual(deltas, ["正文"]);
  assert.equal(thoughts.join(""), "思考\u2028继续\u2029完成");
  const promptLine = fake.lines.find((line) => line.includes("session/prompt")) ?? "";
  assert.equal(promptLine.includes("\u2028"), false);
  assert.equal(promptLine.includes("\u2029"), false);
  assert.equal((JSON.parse(promptLine) as { params: { prompt: Array<{ text: string }> } }).params.prompt[0].text, "第一行\u2028第二行");
  runner.dispose();
});

test("DSH runner forwards task plans once without leaking tool status into task text", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  await runner.start();
  fake.onPrompt = (message) => {
    const update = {
      sessionUpdate: "tool_call",
      toolCallId: "todo-1",
      title: "todo_write",
      status: "in_progress",
      rawInput: {
        todos: [
          { content: "读取计划规则", status: "completed" },
          { content: "核对代码路径、测试与证据", status: "in_progress" },
          { content: "写 attempt report", status: "pending" },
        ],
      },
    };
    fake.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update } });
    fake.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update } });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const taskLists: Array<Array<{ text: string; done: boolean }>> = [];
  const traces: string[] = [];
  await runner.prompt("audit", {
    onTaskListUpdate: (items) => taskLists.push(items),
    onTrace: (text) => traces.push(text),
  });
  assert.deepEqual(taskLists, [[
    { text: "读取计划规则", done: true },
    { text: "核对代码路径、测试与证据", done: false },
    { text: "写 attempt report", done: false },
  ]]);
  assert.deepEqual(traces, []);
  runner.dispose();
});

test("DSH runner emits Codex-style tool snapshots without repeating unchanged output", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  await runner.start();
  fake.onPrompt = (message) => {
    const sendTool = (update: Record<string, unknown>) => fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: SESSION_ID, update },
    });
    sendTool({
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "bash",
      status: "in_progress",
      rawInput: { command: "npm test" },
    });
    sendTool({
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-1",
      status: "completed",
      content: { type: "text", text: "2 passing" },
    });
    sendTool({
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-1",
      status: "completed",
      content: { type: "text", text: "2 passing" },
    });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const traces: string[] = [];
  await runner.prompt("test", { onTrace: (text) => traces.push(text) });
  assert.deepEqual(traces, ["exec npm test", "exec npm test\n2 passing"]);
  runner.dispose();
});

test("DSH output state retires old ids across turns and resets plan and tool projections", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  await runner.start();
  const send = (update: Record<string, unknown>) => fake.send({
    jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update },
  });
  let turn = 0;
  fake.onPrompt = (message) => {
    turn += 1;
    if (turn === 1) {
      send({ sessionUpdate: "agent_message_chunk", messageId: "old-message", content: { type: "text", text: "old" } });
      send({ sessionUpdate: "tool_call", toolCallId: "old-tool", title: "bash", rawInput: { command: "old" } });
    } else {
      send({ sessionUpdate: "agent_message_chunk", messageId: "old-message", content: { type: "text", text: "stale" } });
      send({ sessionUpdate: "agent_message_chunk", messageId: "new-message", content: { type: "text", text: "fresh" } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "old-tool", content: { type: "text", text: "stale tool" } });
      send({ sessionUpdate: "tool_call", toolCallId: "new-tool", title: "bash", rawInput: { command: "new" } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "new-tool", content: { type: "text", text: "part" } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "new-tool", content: { type: "text", text: "partial" } });
    }
    send({ sessionUpdate: "plan", entries: [{ content: "same plan", status: "pending" }] });
    send({ sessionUpdate: "plan", entries: [{ content: "same plan", status: "pending" }] });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  const first: string[] = [];
  const second: string[] = [];
  const firstPlans: unknown[] = [];
  const secondPlans: unknown[] = [];
  const firstTaskHandler = {
    onAssistantDelta: (text: string) => first.push(text),
    onTrace: (text: string) => first.push(text),
    onTaskListUpdate: (items: unknown) => firstPlans.push(items),
  };
  const secondTaskHandler = {
    onAssistantDelta: (text: string) => second.push(text),
    onTrace: (text: string) => second.push(text),
    onTaskListUpdate: (items: unknown) => secondPlans.push(items),
  };
  await runner.prompt("first", firstTaskHandler);
  await runner.prompt("second", secondTaskHandler);
  assert.deepEqual(first, ["old", "exec old"]);
  assert.deepEqual(second, ["fresh", "exec new", "exec new\npart", "exec new\npartial"]);
  assert.equal(firstPlans.length, 1);
  assert.equal(secondPlans.length, 1);
  runner.dispose();
});

test("DSH model and thinking changes require advertised values and confirmed RPC state", async () => {
  const fake = new FakeDsh();
  fake.modelOptions = [FLASH, PRO];
  const { runner } = createRunner(fake, { model: FLASH });
  await runner.start();
  assert.equal(fake.methods().filter((method) => method === "session/set_config_option").length, 0);

  await assert.rejects(() => runner.setModel("deepseek-v4-pro"), (error: unknown) => {
    assert.equal(protocolCode(error), "model-wire-invalid");
    return true;
  });
  await assert.rejects(() => runner.setModel(JSON.stringify(["other", "missing"])), (error: unknown) => {
    assert.equal(protocolCode(error), "model-not-advertised");
    return true;
  });
  assert.equal(runner.getConfigSnapshot().model, FLASH);

  fake.failConfig = "model";
  await assert.rejects(() => runner.setModel(PRO), (error: unknown) => {
    assert.match((error as Error).message, /was not applied/);
    assert.match((error as Error).message, /deepseek-v4-flash/);
    return true;
  });
  assert.equal(runner.getConfigSnapshot().model, FLASH);
  fake.failConfig = null;

  await runner.setModel(PRO);
  assert.equal(runner.getConfigSnapshot().model, PRO);
  await assert.rejects(() => runner.setThinkingMode("ultra"), (error: unknown) => {
    assert.equal(protocolCode(error), "reasoning-not-advertised");
    return true;
  });
  assert.equal(fake.lines.some((line) => line.includes("\"ultra\"") || line.includes("\"max\"")), false);

  await runner.setThinkingMode("max");
  assert.equal(runner.getConfigSnapshot().reasoningEffort, "max");
  fake.reasoningOptions = ["off"];
  fake.reasoningCurrent = "off";
  await assert.rejects(() => runner.setModel(FLASH), (error: unknown) => {
    assert.equal(protocolCode(error), "reasoning-not-advertised");
    return true;
  });
  assert.equal(runner.getConfigSnapshot().model, FLASH);
  assert.equal(runner.getConfigSnapshot().reasoningEffort, "off");
  assert.equal(runner.getConfigSnapshot().reasoningEffort === "max", false);
  runner.dispose();
});

for (const setting of ["model", "thinking"] as const) {
  for (const reply of ["rejected", "unconfirmed", "missing-options"] as const) {
    test(`DSH ${setting} keeps server-confirmed state after ${reply} config writes`, async (t) => {
      const fake = new FakeDsh();
      const nextModel = PRO;
      fake.modelOptions.push(nextModel);
      const { runner } = createRunner(fake);
      t.after(() => runner.dispose());
      await runner.start();
      const before = runner.getConfigSnapshot();
      const configId = setting === "model" ? "model" : "reasoning_effort";
      const confirmed = setting === "model" ? FLASH : "low";
      fake.configReplies.set(configId, reply === "rejected"
        ? { error: { code: -32602, message: "config write rejected" } }
        : { result: { configOptions: reply === "missing-options" ? [] : fake.configOptions().map((option) =>
          option.id === configId ? { ...option, currentValue: confirmed } : option) } });

      await assert.rejects(
        setting === "model" ? runner.setModel(nextModel) : runner.setThinkingMode("max"),
        (error: unknown) => {
          assert.ok(error instanceof DshProtocolError);
          assert.equal(error.code, reply === "rejected" ? "rpc-error"
            : setting === "model" ? "model-not-confirmed" : "reasoning-not-confirmed");
          assert.equal(error.rpcCode, reply === "rejected" ? -32602 : undefined);
          assert.match(error.message, reply === "rejected" ? /was not applied/ : /was not confirmed/);
          return true;
        },
      );
      const after = runner.getConfigSnapshot();
      if (reply === "unconfirmed") {
        assert.equal(after[setting === "model" ? "model" : "reasoningEffort"], confirmed);
      } else {
        assert.deepEqual(after, before);
      }
      assert.equal(fake.methods().filter((method) => method === "session/set_config_option").length, 1);
    });
  }
}

test("DSH unchanged model and thinking skip config RPC without changing the snapshot", async (t) => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  t.after(() => runner.dispose());
  await runner.start();
  const before = runner.getConfigSnapshot();
  assert.deepEqual(await runner.setModel(FLASH), before);
  assert.deepEqual(await runner.setThinkingMode("high"), before);
  assert.equal(fake.methods().filter((method) => method === "session/set_config_option").length, 0);
});

test("DSH retains the confirmed model when reapplying thinking is rejected", async (t) => {
  const fake = new FakeDsh();
  const nextModel = PRO;
  fake.modelOptions.push(nextModel);
  const { runner } = createRunner(fake);
  t.after(() => runner.dispose());
  await runner.start();
  await runner.setThinkingMode("high");
  // The next model response reports a new server thinking value. The runner
  // must keep this snapshot even when restoring the requested effort fails.
  fake.reasoningCurrent = "low";
  fake.configReplies.set("reasoning_effort", { error: { code: -32602, message: "thinking restore rejected" } });
  const offset = fake.lines.length;
  await assert.rejects(runner.setModel(nextModel), (error: unknown) => {
    assert.ok(error instanceof DshProtocolError);
    assert.equal(error.code, "rpc-error");
    assert.equal(error.rpcCode, -32602);
    assert.match(error.message, /reasoning effort .*was not applied; confirmed value remains "low"/);
    return true;
  });
  const snapshot = runner.getConfigSnapshot();
  assert.equal(snapshot.model, nextModel);
  assert.equal(snapshot.reasoningEffort, "low");
  assert.deepEqual(fake.lines.slice(offset).map((line) => JSON.parse(line).params.configId), ["model", "reasoning_effort"]);
});

test("DSH resume succeeds only through session/resume and refuses a silent new session", async () => {
  const failing = new FakeDsh();
  failing.failResume = true;
  const failedRun = createRunner(failing, { localSessionId: SESSION_ID });
  await assert.rejects(() => failedRun.runner.start({ requireResume: true }), (error: unknown) => {
    assert.equal(protocolCode(error), "rpc-error");
    return true;
  });
  assert.equal(failing.methods().includes("session/resume"), true);
  assert.equal(failing.methods().includes("session/new"), false);
  assert.equal(failing.methods().includes("session/load"), false);
  assert.equal(failedRun.runner.isReusable(), false);

  const localOnly = new FakeDsh();
  let spawned = false;
  const localRun = createRunner(localOnly, {
    localSessionId: "local_pending",
    spawnImpl: () => {
      spawned = true;
      return localOnly as unknown as DshChild;
    },
  });
  await assert.rejects(() => localRun.runner.start({ requireResume: true }), (error: unknown) => {
    assert.equal(protocolCode(error), "resume-required");
    return true;
  });
  assert.equal(spawned, false);

  const resumed = new FakeDsh();
  const resumedRun = createRunner(resumed, { localSessionId: SESSION_ID });
  const started = await resumedRun.runner.start({ requireResume: true });
  assert.equal(started.resumed, true);
  assert.equal(started.acpSessionId, SESSION_ID);
  assert.equal(started.retainedLocalSessionId, SESSION_ID);
  assert.equal(resumed.methods().includes("session/resume"), true);
  assert.equal(resumed.methods().includes("session/new"), false);
  const again = await resumedRun.runner.start({ requireResume: true });
  assert.equal(again.resumed, true);
  assert.equal(resumed.methods().filter((method) => method === "initialize").length, 1);
  resumedRun.runner.dispose();

  const omitted = new FakeDsh();
  omitted.omitResumeSessionId = true;
  const omittedRun = createRunner(omitted, { localSessionId: SESSION_ID });
  const omittedStart = await omittedRun.runner.start({ requireResume: true });
  assert.equal(omittedStart.resumed, true);
  assert.equal(omittedStart.acpSessionId, SESSION_ID);
  assert.equal(omitted.methods().includes("session/new"), false);
  omittedRun.runner.dispose();
});

test("DSH usage notifications require real numbers and permission requests fail closed", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  await runner.start();
  const usage: Array<{ tokensInContextWindow: number; modelContextWindow: number }> = [];
  fake.onPrompt = (message) => {
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", used: 12, size: 1000 } },
    });
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", used: 12 } },
    });
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", size: 1000 } },
    });
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: SESSION_ID, update: { sessionUpdate: "usage_update", used: "4", size: 1000 } },
    });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  await runner.prompt("usage", { onTokenUsageUpdate: (update) => usage.push(update) });
  assert.deepEqual(usage, [{ tokensInContextWindow: 12, modelContextWindow: 1000 }]);

  fake.onPrompt = (message) => {
    fake.holdPrompt(message);
    fake.send({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: SESSION_ID,
        toolCall: { toolCallId: "tool-9" },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
  };
  const denied = runner.prompt("needs permission", {
    onRequest: () => ({ result: { outcome: { outcome: "selected", optionId: "reject-once" } } }),
  });
  const deniedResult = await denied;
  assert.equal(deniedResult.stopReason, "end_turn");
  assert.deepEqual(fake.permissionResult, { outcome: { outcome: "selected", optionId: "reject-once" } });

  fake.permissionResult = null;
  fake.onPrompt = (message) => {
    fake.holdPrompt(message);
    fake.send({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: SESSION_ID,
        toolCall: { toolCallId: "tool-allow", title: "read" },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
  };
  const allowed = await runner.prompt("allow permission", {
    onRequest: () => ({ result: { outcome: { outcome: "selected", optionId: "allow-once" } } }),
  });
  assert.equal(allowed.stopReason, "end_turn");
  assert.deepEqual(fake.permissionResult, { outcome: { outcome: "selected", optionId: "allow-once" } });

  fake.permissionResult = null;
  fake.onPrompt = (message) => {
    fake.holdPrompt(message);
    fake.send({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: SESSION_ID,
        toolCall: { toolCallId: "tool-9" },
        options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
      },
    });
  };
  await runner.prompt("cancel permission");
  assert.deepEqual(fake.permissionResult, { outcome: { outcome: "cancelled" } });
  runner.dispose();
});

test("DSH prompt RPC failure is not success after partial text", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake);
  await runner.start();
  const deltas: string[] = [];
  let completed = false;
  fake.onPrompt = (message) => {
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "msg-1",
          content: { type: "text", text: "partial" },
        },
      },
    });
    fake.send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: "Internal error: turn failed: missing credential" },
    });
  };
  const handlers: DshStreamHandlers = {
    onAssistantDelta: (text) => deltas.push(text),
    onComplete: () => {
      completed = true;
    },
  };
  await assert.rejects(() => runner.prompt("fail", handlers), (error: unknown) => {
    assert.equal(protocolCode(error), "turn-failed");
    return true;
  });
  assert.deepEqual(deltas, ["partial"]);
  assert.equal(completed, false);
  runner.dispose();
});

test("DSH child exit settles pending work and drops late output", async () => {
  const fake = new FakeDsh();
  const { runner } = createRunner(fake, {
    env: { PATH: "/usr/bin", DEEPSEEK_API_KEY: "dsh-fixture-secret-9f3a" },
  });
  await runner.start();
  const deltas: string[] = [];
  fake.onPrompt = () => {
    fake.stderr.write("token=dsh-fixture-secret-9f3a\n");
    fake.exitCode = 1;
    fake.emit("close", 1, null);
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "late",
          content: { type: "text", text: "late" },
        },
      },
    });
  };
  await assert.rejects(() => runner.prompt("boom", { onAssistantDelta: (text) => deltas.push(text) }), (error: unknown) => {
    const message = (error as Error).message;
    assert.equal(protocolCode(error), "exited");
    assert.equal(message.includes("dsh-fixture-secret-9f3a"), false);
    return true;
  });
  assert.deepEqual(deltas, []);
  assert.equal(runner.isReusable(), false);
  await assert.rejects(() => runner.prompt("again"), (error: unknown) => {
    assert.equal(protocolCode(error), "exited");
    return true;
  });
});

test("DSH cancel, dispose, and unknown requests do not leak into the next turn", async () => {
  const fake = new FakeDsh();
  const signals: string[] = [];
  const ended: string[] = [];
  fake.stdin.on("end", () => ended.push("end"));
  const { runner } = createRunner(fake, {
    platform: "darwin",
    shutdownGraceMs: 20,
    killTreeImpl: (child, signal) => {
      signals.push(String(signal));
      if (signal === "SIGTERM") {
        child.exitCode = 0;
        (child as FakeDsh).emit("close", 0, null);
      }
      return true;
    },
  });
  await runner.start();
  fake.send({ jsonrpc: "2.0", id: "srv-9", method: "terminal/create", params: { command: "pwd" } });
  await new Promise((resolve) => setImmediate(resolve));
  const unknown = fake.lines.map((line) => JSON.parse(line) as { id?: unknown; error?: { code?: number; data?: { method?: string } } })
    .find((message) => message.id === "srv-9");
  assert.equal(unknown?.error?.code, -32601);
  assert.equal(unknown?.error?.data?.method, "terminal/create");

  const firstDeltas: string[] = [];
  let releasePrompt: (message: Record<string, unknown>) => void = () => undefined;
  fake.onPrompt = (message) => {
    releasePrompt = () => fake.finishPrompt(message);
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "old",
          content: { type: "text", text: "before" },
        },
      },
    });
  };
  const first = runner.prompt("first", { onAssistantDelta: (text) => firstDeltas.push(text) });
  await new Promise((resolve) => setImmediate(resolve));
  runner.cancelTurn();
  fake.send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId: "old",
        content: { type: "text", text: "after-cancel" },
      },
    },
  });
  const cancel = fake.lines.map((line) => JSON.parse(line) as { method?: string; id?: unknown })
    .filter((message) => message.method === "session/cancel");
  assert.equal(cancel.length > 0, true);
  assert.equal(cancel.every((message) => message.id === undefined), true);
  releasePrompt(fake.lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((message) => message.method === "session/prompt") ?? {});
  const firstResult = await first;
  assert.equal(firstResult.stopReason, "end_turn");
  assert.deepEqual(firstDeltas, ["before"]);

  const secondDeltas: string[] = [];
  fake.onPrompt = (message) => {
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "old",
          content: { type: "text", text: "stale" },
        },
      },
    });
    fake.send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "new",
          content: { type: "text", text: "fresh" },
        },
      },
    });
    fake.send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  };
  await runner.prompt("second", { onAssistantDelta: (text) => secondDeltas.push(text) });
  assert.deepEqual(secondDeltas, ["fresh"]);

  const beforeDispose = fake.lines.length;
  await assert.rejects(runner.compactSession(), (error: unknown) => {
    assert.equal((error as { code?: string; compacted?: boolean }).code, "compaction-unsupported");
    assert.equal((error as { compacted?: boolean }).compacted, false);
    return true;
  });
  assert.equal(fake.lines.length, beforeDispose);
  assert.equal(fake.lines.some((line) => line.includes("/compact")), false);

  runner.dispose();
  await new Promise((resolve) => setImmediate(resolve));
  const shutdown = fake.lines.slice(beforeDispose).map((line) => JSON.parse(line) as { method?: string; id?: unknown });
  assert.equal(shutdown.some((message) => message.method === "session/cancel" && message.id === undefined), true);
  assert.equal(shutdown.some((message) => message.method === "session/close" && message.id !== undefined), true);
  assert.equal(shutdown.some((message) => message.method === "session/load"), false);
  assert.deepEqual(ended, ["end"]);
  assert.deepEqual(signals, ["SIGTERM"]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(signals, ["SIGTERM"]);
});

test("DSH dispose uses Windows taskkill semantics and rejects profile switching", async () => {
  const fake = new FakeDsh();
  const signals: string[] = [];
  const { runner } = createRunner(fake, {
    platform: "win32",
    killTreeImpl: (_child, signal) => {
      signals.push(String(signal));
      return true;
    },
  });
  await runner.start();
  assert.equal(runner.isReusable(), true);
  runner.dispose();
  assert.deepEqual(signals, ["SIGKILL"]);
  assert.equal(runner.isReusable(), false);

  const rejected = new FakeDsh();
  let spawned = false;
  const blocked = createRunner(rejected, {
    agentArgs: ["--profile", "headless"],
    spawnImpl: () => {
      spawned = true;
      return rejected as unknown as DshChild;
    },
  });
  await assert.rejects(() => blocked.runner.start(), (error: unknown) => {
    assert.equal(protocolCode(error), "agent-args");
    return true;
  });
  assert.equal(spawned, false);
});

test("DSH runner strips foreign credentials when env is omitted and rejects a second prompt", async () => {
  const previous = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "grok-fixture-secret";
  const fake = new FakeDsh();
  try {
    const { runner, spawnOptions } = createRunner(fake, { env: undefined, platform: "darwin" });
    await runner.start();
    assert.equal(spawnOptions.env?.XAI_API_KEY, undefined);
    assert.equal(spawnOptions.detached, true);
    const gate: { finish: (() => void) | null } = { finish: null };
    fake.onPrompt = (message) => {
      gate.finish = () => fake.finishPrompt(message);
    };
    const first = runner.prompt("one");
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(() => runner.prompt("two"), (error: unknown) => {
      assert.equal(protocolCode(error), "concurrent-prompt");
      return true;
    });
    gate.finish?.();
    assert.equal((await first).stopReason, "end_turn");
    runner.dispose();
  } finally {
    if (previous === undefined) {
      delete process.env.XAI_API_KEY;
    } else {
      process.env.XAI_API_KEY = previous;
    }
  }
});

for (const reentry of ["repeated dispose", "late child error"] as const) {
  test(`DSH preserves one POSIX escalation after ${reentry} and waits for close`, async () => {
    const fake = new FakeDsh();
    const signals: Array<NodeJS.Signals | number> = [];
    const { runner } = createRunner(fake, {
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

test("DSH stops signalling on early exit and keeps waiting for close", async () => {
  const fake = new FakeDsh();
  const { runner, signals } = createRunner(fake, { platform: "linux", shutdownGraceMs: 10 });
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

test("DSH requests Windows termination once across repeated disposal and waiters", async () => {
  const fake = new FakeDsh();
  const { runner, signals } = createRunner(fake, { platform: "win32", shutdownGraceMs: 10 });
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

test("DSH keeps spawn and missing-stdout failures on the provider error path", async () => {
  const spawnFailure = createRunner(new FakeDsh(), {
    spawnImpl: () => { throw new Error("spawn fixture failed"); },
  });
  await assert.rejects(() => spawnFailure.runner.start(), /spawn fixture failed/);
  assert.equal(spawnFailure.runner.isReusable(), false);

  const child = new FakeDsh();
  (child as unknown as { stdout: PassThrough | null }).stdout = null;
  const missingStdout = createRunner(child);
  await assert.rejects(() => missingStdout.runner.start(), (error: unknown) => {
    assert.equal(protocolCode(error), "stdio");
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
