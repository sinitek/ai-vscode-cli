import test = require("node:test");
import assert = require("node:assert/strict");
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { blockRealProcessSignals, fakeCodexSpawn } from "./codexProcessFixture";
import type { CodexRuntimePorts } from "../../interactive/codexRuntimePorts";
import type { CodexStreamHandlers } from "../../interactive/codexRunnerCore";

const crossSpawn = require("cross-spawn") as { spawn: (...args: unknown[]) => unknown };
const { CodexInteractiveRunner } = require("../../interactive/codexRunnerCore") as typeof import("../../interactive/codexRunnerCore");

type FakeChild = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: PassThrough;
  pid: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: (signal?: NodeJS.Signals | number) => boolean;
};

function createFakeChild(pid: number): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    child.signalCode = typeof signal === "string" ? signal : "SIGTERM";
    child.emit("exit", null, child.signalCode);
    child.stdin.end();
    child.stdin.destroy();
    child.stdout.end();
    child.stdout.destroy();
    child.stderr.end();
    child.stderr.destroy();
    child.emit("close", null, child.signalCode);
    return true;
  };
  queueMicrotask(() => child.emit("spawn"));
  return child;
}

function send(child: FakeChild, message: Record<string, unknown>): void {
  child.stdout.write(`${JSON.stringify(message)}\n`);
}

function attachVibeChildAppServer(
  child: FakeChild,
  thread: Record<string, unknown>,
): { methods: Array<Record<string, unknown>> } {
  const methods: Array<Record<string, unknown>> = [];
  let input = "";
  child.stdin.on("data", (chunk: Buffer | string) => {
    input += String(chunk);
    const lines = input.split(/\r?\n/u);
    input = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const message = JSON.parse(line) as Record<string, unknown>;
      methods.push(message);
      if (message.method === "initialize") {
        send(child, { jsonrpc: "2.0", id: message.id, result: {} });
        continue;
      }
      if (message.method === "config/read") {
        send(child, {
          jsonrpc: "2.0",
          id: message.id,
          result: { config: { features: { apps: false, plugins: false, hooks: false, multi_agent: false, memories: false }, mcp_servers: {} } },
        });
        continue;
      }
      if (message.method === "thread/start") {
        send(child, { jsonrpc: "2.0", id: message.id, result: thread });
        continue;
      }
      if (message.method === "turn/start") {
        send(child, { jsonrpc: "2.0", id: message.id, result: { turn: { id: "child-turn", status: "inProgress" } } });
        queueMicrotask(() => send(child, {
          jsonrpc: "2.0",
          method: "turn/completed",
          params: { threadId: message.params && (message.params as Record<string, unknown>).threadId, turn: { id: "child-turn", status: "completed" } },
        }));
      }
    }
  });
  return { methods };
}

function createRuntime(): CodexRuntimePorts {
  return { macTaskShell: "bash", logInfo: () => undefined, logError: () => undefined };
}

function createHandlers(onThreadId: (threadId: string) => void): CodexStreamHandlers {
  return {
    onAssistantDelta: () => undefined,
    onTrace: () => undefined,
    onTaskListUpdate: () => undefined,
    onThreadId,
  };
}

function createCase(): { root: string; cwd: string; env: NodeJS.ProcessEnv } {
  const base = path.join(os.homedir(), "work", "tmp", "20261229", "round-15-codex-vibe-child");
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "case-"));
  return {
    root,
    cwd: root,
    env: { HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, ".codex"), PATH: process.env.PATH },
  };
}

test.beforeEach(blockRealProcessSignals);

test("Codex Vibe child rejects the broad native read scope before beforeSend", async t => {
  const fixture = createCase();
  const child = createFakeChild(72101);
  const server = attachVibeChildAppServer(child, {
    thread: { id: "child-thread", turns: [], cwd: fixture.cwd },
    approvalPolicy: "never",
    sandbox: { type: "readOnly", networkAccess: false },
    model: "selected-model",
    reasoningEffort: "none",
  });
  t.mock.method(crossSpawn, "spawn", fakeCodexSpawn(() => child));
  const order: string[] = [];
  const runner = new CodexInteractiveRunner({
    command: process.execPath,
    args: [],
    cwd: fixture.cwd,
    env: fixture.env,
    thinkingMode: "off",
    interactiveMode: "coding",
    model: "selected-model",
    threadId: null,
    vibeChild: {
      beforeSend: async effective => {
        order.push(`before:${runner.getThreadId()}:${effective.model}:${effective.thinkingMode}`);
      },
      onSent: () => order.push("sent"),
    },
  }, createRuntime());
  t.after(async () => {
    runner.dispose();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  });

  let observedThreadId = "";
  await assert.rejects(runner.runStreamed("子会话正文", createHandlers(threadId => { observedThreadId = threadId; })), {
    code: "PERMISSION_UNAVAILABLE",
  });

  const turnStart = server.methods.find(message => message.method === "turn/start");
  assert.equal(observedThreadId, "child-thread");
  assert.equal(runner.getThreadId(), "child-thread");
  assert.deepEqual(order, []);
  const threadStart = server.methods.find(message => message.method === "thread/start");
  assert.equal(Object.prototype.hasOwnProperty.call(threadStart?.params ?? {}, "runtimeWorkspaceRoots"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(threadStart?.params ?? {}, "dynamicTools"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(threadStart?.params ?? {}, "environments"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(turnStart?.params ?? {}, "environments"), false);
  assert.equal(turnStart, undefined);
});

test("Codex Vibe child rejects an unbound thread/start response without sending正文", async t => {
  const fixture = createCase();
  const child = createFakeChild(72102);
  const server = attachVibeChildAppServer(child, {
    thread: { id: " child-thread ", turns: [], cwd: fixture.cwd },
    approvalPolicy: "never",
    sandbox: { type: "readOnly", networkAccess: false },
    model: "selected-model",
    reasoningEffort: "none",
  });
  t.mock.method(crossSpawn, "spawn", fakeCodexSpawn(() => child));
  let beforeSendCalls = 0;
  const runner = new CodexInteractiveRunner({
    command: process.execPath, args: [], cwd: fixture.cwd, env: fixture.env,
    thinkingMode: "off", interactiveMode: "coding", model: "selected-model", threadId: null,
    vibeChild: { beforeSend: async () => { beforeSendCalls += 1; }, onSent: () => assert.fail("must not send") },
  }, createRuntime());
  t.after(async () => {
    runner.dispose();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  });

  await assert.rejects(runner.runStreamed("正文", createHandlers(() => undefined)), { code: "PERMISSION_UNAVAILABLE" });
  assert.equal(beforeSendCalls, 0);
  assert.equal(server.methods.some(message => message.method === "turn/start"), false);
});

test("Codex Vibe child rejects the unsupported native scope before正文", async t => {
  const fixture = createCase();
  const child = createFakeChild(72103);
  const server = attachVibeChildAppServer(child, {
    thread: { id: "child-thread", turns: [], cwd: fixture.cwd },
    approvalPolicy: "never",
    sandbox: { type: "readOnly", networkAccess: false },
    model: "selected-model",
    reasoningEffort: "none",
  });
  t.mock.method(crossSpawn, "spawn", fakeCodexSpawn(() => child));
  let beforeSendCalls = 0;
  const runner = new CodexInteractiveRunner({
    command: process.execPath, args: [], cwd: fixture.cwd, env: fixture.env,
    thinkingMode: "off", interactiveMode: "coding", model: "selected-model", threadId: null,
    vibeChild: {
      beforeSend: async () => { beforeSendCalls += 1; throw new Error("不应到达 beforeSend"); },
      onSent: () => assert.fail("must not send"),
    },
  }, createRuntime());
  t.after(async () => {
    runner.dispose();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  });

  await assert.rejects(runner.runStreamed("正文", createHandlers(() => undefined)), { code: "PERMISSION_UNAVAILABLE" });
  assert.equal(beforeSendCalls, 0);
  assert.equal(server.methods.some(message => message.method === "turn/start"), false);
});
