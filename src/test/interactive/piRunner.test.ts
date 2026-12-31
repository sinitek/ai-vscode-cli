import assert = require("node:assert/strict");
import test = require("node:test");
import { EventEmitter } from "node:events";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { PiPromptLifecycleEvent, PiRpcRecord } from "../../interactive/piRpcClient";
import { PI_RPC_MAX_FRAME_BYTES, PiRpcClient } from "../../interactive/piRpcClient";
import { buildPiVibeDelegationReadOnlyArgs, PiInteractiveRunner, type PiSpawn } from "../../interactive/piRunner";
import { initLogger, logPiPromptLifecycle, setDebugLogging } from "../../logger";

type Request = { id: string; type: string; message?: string; [key: string]: unknown };

class FakePi extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  pid = 12;
  signals: NodeJS.Signals[] = [];
  requests: Request[] = [];
  events: PiRpcRecord[] = [];
  contextUsage: PiRpcRecord | null | undefined = { tokens: 40, contextWindow: 1000, percent: 4 };
  state = { sessionId: "pi-session", thinkingLevel: "high", isStreaming: false, isCompacting: false,
    steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", autoCompactionEnabled: true,
    messageCount: 2, pendingMessageCount: 0, model: { provider: "test", id: "model" } };
  holdPrompt = false;
  holdPromptAdmission = false;
  pendingPromptAdmission: Request | null = null;
  holdAbort = false;
  holdCompact = false;
  failCompactEvent = false;
  promptDisposition = "started";
  promptResponseWithoutData = false;
  appendResponseWithoutData = false;
  failMethod: string | undefined;
  autoSettle = true;
  omitAgentSettled = false;
  holdInitialState = false;
  reverseDiscoveryReplies = false;
  legacyThinkingDiscovery = false;

  constructor() {
    super();
    let buffered = "";
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) this.receive(JSON.parse(line) as Request);
    });
  }

  receive(request: Request): void {
    this.requests.push(request);
    if (request.type === "get_state" && this.holdInitialState) return;
    if (this.legacyThinkingDiscovery && request.type === "get_available_thinking_levels") {
      this.write({ type: "response", command: request.type, success: false, error: `Unknown command: ${request.type}` });
      return;
    }
    if (request.type === this.failMethod) {
      this.write({ id: request.id, type: "response", command: request.type, success: false, error: "provider setup rejected" });
      return;
    }
    if (request.type === "prompt") {
      this.state.isStreaming = true;
      if (this.holdPromptAdmission) {
        this.pendingPromptAdmission = request;
        return;
      }
      if (!this.holdPrompt) {
        this.write({ type: "message_update", usage: { totalTokens: 1 },
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "嗨 你好 Pi" } });
        if (this.autoSettle) this.settle();
      }
      this.write(this.promptResponseWithoutData
        ? { id: request.id, type: "response", command: "prompt", success: true }
        : { id: request.id, type: "response", command: "prompt", success: true, data: { disposition: this.promptDisposition } });
      return;
    }
    if (request.type === "compact") {
      if (this.holdCompact) return;
      const result = { summary: "summary", firstKeptEntryId: "entry-1", tokensBefore: 120, estimatedTokensAfter: 30 };
      this.emitEvent(this.failCompactEvent
        ? { type: "compaction_end", reason: "manual", aborted: false, errorMessage: "provider compaction failed" }
        : { type: "compaction_end", reason: "manual", result, aborted: false });
      this.write({ id: request.id, type: "response", command: "compact", success: true, data: { result } });
      return;
    }
    if (request.type === "abort") {
      if (this.holdAbort) return;
      this.settle();
    }
    if (this.appendResponseWithoutData && (request.type === "steer" || request.type === "follow_up")) {
      this.write({ id: request.id, type: "response", command: request.type, success: true });
      return;
    }
    const data = request.type === "steer" || request.type === "follow_up" ? { disposition: "queued" }
      : request.type === "get_state" ? this.state
      : request.type === "get_available_models" ? { models: [{ provider: "test", id: "model" }] }
      : request.type === "set_model" ? { provider: request.provider, id: request.modelId }
      : request.type === "get_session_stats" ? { tokens: { total: 9999 }, contextUsage: this.contextUsage } : {};
    const response = { id: request.id, type: "response", command: request.type, success: true, data };
    if (this.reverseDiscoveryReplies && request.type === "get_available_models") setTimeout(() => this.write(response), 5);
    else this.write(response);
  }

  releasePromptAdmission(): void {
    const request = this.pendingPromptAdmission;
    this.pendingPromptAdmission = null;
    if (request) this.write(this.promptResponseWithoutData
      ? { id: request.id, type: "response", command: "prompt", success: true }
      : { id: request.id, type: "response", command: "prompt", success: true, data: { disposition: this.promptDisposition } });
  }
  write(value: unknown): void { this.stdout.write(`${JSON.stringify(value)}\n`); }
  settle(): void {
    this.state.isStreaming = false;
    this.emitEvent({ type: "agent_end", messages: [] });
    if (!this.omitAgentSettled) this.emitEvent({ type: "agent_settled", aborted: false });
  }
  emitEvent(event: PiRpcRecord): void { this.events.push(event); this.write(event); }
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    this.signalCode = signal;
    this.exitCode = 0;
    this.stdout.end(); this.stderr.end(); this.emit("exit", 0, signal); this.emit("close", 0, signal);
    return true;
  }
  finish(): void {
    this.exitCode = 0;
    this.stdout.end(); this.stderr.end();
    this.emit("exit", 0, null); this.emit("close", 0, null);
  }
}

test("Pi read-only Vibe launch replaces profile tools and extensions with the single explicit adapter", () => {
  assert.deepEqual(buildPiVibeDelegationReadOnlyArgs([
    "--provider", "fixture", "--model", "fixture/model", "--thinking", "low",
    "--extension", "/tmp/profile-extension.ts", "--tools=read,bash,write", "--skill", "/tmp/profile-skill",
    "--no-context-files", "--append-system-prompt=/tmp/prompt.md",
  ], "/extension/piVibeDelegationReadOnlyExtension.js"), [
    "--provider", "fixture", "--model", "fixture/model", "--thinking", "low",
    "--no-extensions", "--extension", "/extension/piVibeDelegationReadOnlyExtension.js",
    "--no-tools", "--tools", "vibe_read_file,vibe_search",
    "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp",
  ]);
});

test("Pi Vibe startup fails closed when the real tool and session evidence is missing", async () => {
  const child = new FakePi();
  let launchArgs: readonly string[] = [];
  let launchEnv: NodeJS.ProcessEnv | undefined;
  const runner = new PiInteractiveRunner({
    command: "/opt/pi",
    args: ["--extension", "/profile/untrusted.ts", "--tools", "read,bash"],
    cwd: "/workspace",
    vibeReadOnlyWorkspaceRoot: "/workspace",
    spawnImpl: (_command, args, options) => {
      launchArgs = [...args];
      launchEnv = options.env;
      return child;
    },
    requestTimeoutMs: 1000,
    shutdownTimeoutMs: 20,
  });
  await assert.rejects(runner.start(), /Pi 委派只读工具和新会话身份无法核验/u);
  assert.deepEqual(launchArgs.slice(-12), [
    "--no-extensions", "--extension", join(__dirname, "../../interactive/piVibeDelegationReadOnlyExtension.js"),
    "--no-tools", "--tools", "vibe_read_file,vibe_search",
    "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp", "--mode", "rpc",
  ]);
  const evidencePath = launchEnv?.SINITEK_VIBE_PI_READONLY_EVIDENCE;
  assert.ok(evidencePath);
  await assert.rejects(access(evidencePath));
  assert.deepEqual(child.signals, ["SIGTERM"]);
  await runner.dispose();
});

function setup(configure: (child: FakePi) => void = () => {}) {
  const child = new FakePi();
  configure(child);
  const launch: unknown[][] = [];
  const spawnImpl: PiSpawn = (command, args, options) => {
    launch.push([command, [...args], options]);
    return child;
  };
  const runner = new PiInteractiveRunner({ command: "/opt/pi", args: ["--provider", "test"], cwd: "/workspace",
    env: { PI_TEST: "1" }, sessionPath: "/sessions/existing.jsonl", spawnImpl, requestTimeoutMs: 1000,
    promptTimeoutMs: 1000, shutdownTimeoutMs: 20 });
  return { child, runner, launch };
}

async function capturePromptLifecycle(context: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "pi-prompt-lifecycle-"));
  const writes: Promise<void>[] = [];
  context.after(async () => {
    await Promise.allSettled(writes);
    await rm(home, { recursive: true, force: true });
  });
  const homeVariable = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const originalHome = process.env[homeVariable];
  process.env[homeVariable] = home;
  try { await initLogger(); }
  finally {
    if (originalHome === undefined) delete process.env[homeVariable];
    else process.env[homeVariable] = originalHome;
  }
  setDebugLogging(false);
  const log = (event: PiPromptLifecycleEvent) => {
    const write = logPiPromptLifecycle(event);
    void write.catch(() => undefined);
    writes.push(write);
  };
  const read = async () => {
    await Promise.all(writes);
    const dir = join(home, ".sinitek_cli", "logs");
    const files = (await readdir(dir)).filter((file) => file.endsWith(".log")).sort();
    const lines = (await Promise.all(files.map((file) => readFile(join(dir, file), "utf8")))).join("\n").split("\n");
    const prefix = "[INFO] pi-prompt-lifecycle | ";
    return lines.flatMap((line): PiRpcRecord[] => {
      const index = line.indexOf(prefix);
      return index < 0 ? [] : [JSON.parse(line.slice(index + prefix.length)) as PiRpcRecord];
    });
  };
  return { log, read };
}

function promptWriteIds(entries: PiRpcRecord[]): string[] {
  return entries.filter(({ method, phase }) => method === "prompt" && phase === "written").map(({ correlationId }) => {
    assert.ok(typeof correlationId === "string");
    assert.match(correlationId, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
    return correlationId;
  });
}

test("Pi starts in RPC mode, discovers models, preserves LF-only Unicode frames, and settles after agent_end", async () => {
  const { child, runner, launch } = setup();
  try {
    assert.equal((await runner.start()).sessionId, "pi-session");
    assert.deepEqual(launch[0]?.slice(0, 2), ["/opt/pi", ["--provider", "test", "--mode", "rpc", "--session", "/sessions/existing.jsonl"]]);
    assert.deepEqual(await runner.getAvailableModels(), [{ provider: "test", id: "model" }]);
    assert.deepEqual(await runner.setModel({ provider: "test", id: "next" }), { provider: "test", id: "next" });
    await runner.setThinkingLevel("high");
    await runner.setAutoCompaction(false);
    assert.deepEqual(child.requests.filter((request) => ["set_model", "set_thinking_level", "set_auto_compaction"].includes(request.type))
      .map((request) => request.type), ["set_model", "set_thinking_level", "set_auto_compaction"]);
    const eventTypes: unknown[] = [];
    runner.onEvent((event) => eventTypes.push(event.type));
    const prompt = runner.prompt("payload is never logged");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const request = child.requests.find((entry) => entry.type === "prompt");
    assert.ok(request);
    assert.ok(eventTypes.includes("agent_end"));
    assert.ok(eventTypes.includes("agent_settled"));
    assert.equal((await prompt).disposition, "started");
    assert.deepEqual(eventTypes, ["message_update", "agent_end", "agent_settled"]);
  } finally { await runner.dispose(); }
});

test("Pi handles legacy ID-less thinking discovery rejection without rejecting a concurrent model query", async () => {
  const { runner } = setup((child) => {
    child.legacyThinkingDiscovery = true;
    child.reverseDiscoveryReplies = true;
  });
  try {
    const state = await runner.start();
    const models = runner.getAvailableModels();
    await assert.rejects(runner.getAvailableThinkingLevels(), /^Error: Unknown command: get_available_thinking_levels$/);
    assert.deepEqual(await models, [{ provider: "test", id: "model" }]);
    assert.equal((await runner.getState()).sessionId, state.sessionId);
  } finally { await runner.dispose(); }
});

test("Pi strictly frames split UTF-8 and CRLF while preserving Unicode separators in JSON", async () => {
  const child = new FakePi();
  child.holdInitialState = true;
  const runner = new PiInteractiveRunner({ command: "pi", args: [], cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000, shutdownTimeoutMs: 20 });
  const start = runner.start();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const request = child.requests[0];
  assert.ok(request);
  const wire = Buffer.from(`${JSON.stringify({ id: request.id, type: "response", command: "get_state", success: true,
    data: { ...child.state, sessionId: "雪 separator -kept" } })}\r\n`);
  const split = wire.indexOf(Buffer.from("雪")) + 1;
  child.stdout.write(wire.subarray(0, split)); child.stdout.write(wire.subarray(split, wire.length - 2)); child.stdout.write("\r"); child.stdout.write("\n");
  try { assert.equal((await start).sessionId, "雪 separator -kept"); }
  finally { await runner.dispose(); }
});

test("Pi RPC bounds incomplete UTF-8 frames by bytes and resets the limit after LF", async () => {
  const child = new FakePi();
  const events: PiRpcRecord[] = [];
  const failures: Error[] = [];
  const client = new PiRpcClient({ child, requestTimeoutMs: 1000, maxFrameBytes: 32,
    onEvent: (event) => events.push(event), onFailure: (error) => failures.push(error) });
  const prefix = '{"type":"ok","value":"';
  const suffix = '"}';
  const frameAtLimit = `${prefix}${"a".repeat(32 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix))}${suffix}`;
  assert.equal(Buffer.byteLength(frameAtLimit), 32);
  child.stdout.write(Buffer.from(frameAtLimit.slice(0, 12)));
  child.stdout.write(Buffer.from(frameAtLimit.slice(12)));
  child.stdout.write("\n");
  child.stdout.write(Buffer.from('{"type":"one"}\n{"type":"two"}\n'));
  assert.deepEqual(events.map((event) => event.type), ["ok", "one", "two"]);

  const pending = client.request("get_state");
  const rejected = assert.rejects(pending, /frame exceeded 32 bytes/);
  child.stdout.write(Buffer.alloc(31, 0x61));
  const multibyte = Buffer.from("雪");
  child.stdout.write(multibyte.subarray(0, 1));
  child.stdout.write(multibyte.subarray(1));
  await rejected;
  assert.equal(failures.length, 1);
  assert.match(failures[0].message, /frame exceeded 32 bytes/);
  assert.equal(PI_RPC_MAX_FRAME_BYTES, 16 * 1024 * 1024);
});

test("Pi runner terminates the child when an RPC frame exceeds the configured limit", async () => {
  const { child, runner } = setup();
  try {
    await runner.start();
    const pending = runner.getState();
    const rejected = assert.rejects(pending, /frame exceeded 16777216 bytes/);
    child.stdout.write(Buffer.alloc(PI_RPC_MAX_FRAME_BYTES + 1, 0x61));
    await rejected;
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
    assert.equal(runner.status.kind, "failed");
    assert.deepEqual(child.signals, ["SIGTERM"]);
  } finally { await runner.dispose(); }
});

test("Pi correlates overlapping model discovery requests by ID when responses arrive out of order", async () => {
  const { child, runner } = setup((candidate) => { candidate.reverseDiscoveryReplies = true; });
  try {
    await runner.start();
    const [models, secondModels] = await Promise.all([runner.getAvailableModels(), runner.getAvailableModels()]);
    assert.deepEqual(models.map((model) => model.id), ["model"]);
    assert.deepEqual(secondModels.map((model) => model.id), ["model"]);
  } finally { await runner.dispose(); }
});

test("Pi reports missing and null context usage as unknown after compaction", async () => {
  for (const contextUsage of [undefined, null]) {
    const { child, runner } = setup((candidate) => { candidate.contextUsage = contextUsage; });
    try {
      await runner.start();
      assert.equal((await runner.getSessionStats()).contextUsage, null);
      assert.equal(await runner.getContextUsage(), null);
    } finally { await runner.dispose(); }
  }
});

test("Pi only uses valid positive native context counts and never lifetime totals", async () => {
  const { child, runner } = setup();
  try {
    await runner.start();
    assert.deepEqual(await runner.getContextUsage(), { tokens: 40, contextWindow: 1000, percent: 4 });
    for (const tokens of [null, undefined, 0, -1, 0.5, "40", Number.MAX_SAFE_INTEGER + 1]) {
      child.contextUsage = { tokens, contextWindow: 1000, percent: 4 };
      assert.deepEqual(await runner.getContextUsage(), { tokens: null, contextWindow: 1000, percent: null });
    }
    child.contextUsage = { tokens: 40, contextWindow: 0, percent: 4 };
    assert.equal(await runner.getContextUsage(), null);
    child.failMethod = "get_session_stats";
    await assert.rejects(runner.getContextUsage(), /provider setup rejected/);
  } finally { await runner.dispose(); }
});

test("Pi compact requires a successful native compaction_end event and preserves RPC errors", async () => {
  const { child, runner } = setup();
  try {
    await runner.start();
    child.failMethod = "compact";
    await assert.rejects(runner.compact(), /provider setup rejected/);
    child.failMethod = undefined;
    const result = await runner.compact();
    assert.equal(result.result && typeof result.result === "object", true);
    assert.equal(child.events.filter((event) => event.type === "compaction_end").length, 1);
    child.failCompactEvent = true;
    await assert.rejects(runner.compact(), /provider compaction failed/);
  } finally { await runner.dispose(); }
});

test("Pi compact times out and retires a writer whose native start or response cannot be confirmed", async () => {
  const child = new FakePi();
  child.holdCompact = true;
  const runner = new PiInteractiveRunner({ command: "/opt/pi", args: [], cwd: "/workspace",
    spawnImpl: () => child, compactionTimeoutMs: 15, stopTimeoutMs: 15, shutdownTimeoutMs: 5 });
  try {
    await runner.start();
    await assert.rejects(runner.compact(), /Pi native compaction timed out/);
    assert.equal(runner.status.kind, "failed");
    assert.deepEqual(child.signals, ["SIGTERM"]);
  } finally { await runner.dispose(); }
});

for (const first of ["event", "response"] as const) {
  test(`Pi compact owns the runner when the manual ${first} arrives first`, async () => {
    const { child, runner } = setup((candidate) => { candidate.holdCompact = true; });
    try {
      await runner.start();
      let completed = false;
      const compact = runner.compact().then(() => { completed = true; });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const request = child.requests.find((entry) => entry.type === "compact");
      assert.ok(request);
      const result = { summary: "summary" };
      child.emitEvent({ type: "compaction_end", reason: "threshold", result, aborted: false });
      const event = () => child.emitEvent({ type: "compaction_end", reason: "manual", result, aborted: false });
      const response = () => child.write({ id: request.id, type: "response", command: "compact", success: true, data: { result } });
      (first === "event" ? event : response)();
      await assert.rejects(runner.prompt("wait for compaction"), /already compacting/);
      await assert.rejects(runner.compact(), /already compacting/);
      assert.equal(completed, false);
      (first === "event" ? response : event)();
      await compact;
    } finally { await runner.dispose(); }
  });
}

test("Pi abort waits for native compact admission and both RPC acknowledgements", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdCompact = true; candidate.holdAbort = true; });
  try {
    await runner.start();
    const compact = runner.compact();
    const failed = assert.rejects(compact, /Pi native compaction did not complete/);
    const stopped = runner.abort();
    assert.equal(runner.abort(), stopped);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const request = child.requests.find((entry) => entry.type === "compact");
    assert.ok(request);
    assert.equal(child.requests.filter((entry) => entry.type === "abort").length, 0);
    child.emitEvent({ type: "compaction_start", reason: "manual" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const abort = child.requests.filter((entry) => entry.type === "abort");
    assert.equal(abort.length, 1);
    child.emitEvent({ type: "compaction_end", reason: "manual", aborted: true });
    child.write({ id: abort[0].id, type: "response", command: "abort", success: true });
    await assert.rejects(runner.prompt("wait for the compact response"), /still stopping/);
    child.write({ id: request.id, type: "response", command: "compact", success: false, error: "Compaction cancelled" });
    await Promise.all([failed, stopped]);
    assert.equal(runner.status.kind, "ready");
    await runner.prompt("resume");
  } finally { await runner.dispose(); }
});

test("Pi propagates command and provider errors while keeping agent_end separate from settlement", async () => {
  const { child, runner } = setup();
  try {
    await runner.start();
    child.failMethod = "set_model";
    await assert.rejects(runner.setModel({ provider: "test", id: "missing" }), /provider setup rejected/);
    child.failMethod = undefined;
    child.holdPrompt = true;
    child.autoSettle = false;
    const prompt = runner.prompt("request");
    const settled = assert.rejects(prompt, /model unavailable/);
    await new Promise<void>((resolve) => setImmediate(resolve));
    child.emitEvent({ type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: "model unavailable" }] });
    assert.equal(child.state.isStreaming, true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(child.events.some((event) => event.type === "agent_settled"), false);
    child.emitEvent({ type: "agent_settled", aborted: false });
    await settled;
  } finally { await runner.dispose(); }
});

test("Pi does not treat a retryable provider failure as final turn failure", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdPrompt = true; candidate.autoSettle = false; });
  try {
    await runner.start();
    const prompt = runner.prompt("retry this");
    await new Promise<void>((resolve) => setImmediate(resolve));
    child.emitEvent({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "temporary provider failure" } });
    child.emitEvent({ type: "agent_end", willRetry: true, messages: [] });
    child.emitEvent({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
    child.emitEvent({ type: "agent_end", willRetry: false, messages: [] });
    child.emitEvent({ type: "agent_settled", aborted: false });
    assert.equal((await prompt).disposition, "started");
  } finally { await runner.dispose(); }
});

test("Pi pause waits for prompt admission before aborting the native run", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdPromptAdmission = true; });
  try {
    await runner.start();
    const prompt = runner.prompt("continue only after native admission");
    const stopped = runner.abort();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(child.requests.some((request) => request.type === "abort"), false);
    child.releasePromptAdmission();
    await Promise.all([prompt, stopped]);
    assert.deepEqual(child.requests.filter((request) => ["prompt", "abort"].includes(request.type)).map(({ type }) => type),
      ["prompt", "abort"]);
    await runner.waitForStop();
  } finally { await runner.dispose(); }
});

test("Pi ignores a stale prompt ACK during compaction and times out without resending", async (context) => {
  context.mock.timers.enable();
  const child = new FakePi();
  child.promptDisposition = "handled";
  child.holdPrompt = true;
  const runner = new PiInteractiveRunner({ command: "pi", args: [], cwd: "/workspace", spawnImpl: () => child,
    promptTimeoutMs: 15, requestTimeoutMs: 1000, shutdownTimeoutMs: 5 });
  try {
    const lifecycle = await capturePromptLifecycle(context);
    await runner.start();
    assert.deepEqual(await runner.prompt("previous request", lifecycle.log), { disposition: "handled" });
    const previous = child.requests.find((request) => request.type === "prompt");
    assert.ok(previous);
    child.holdPromptAdmission = true;
    const prompt = runner.prompt("never replay automatically", lifecycle.log);
    assert.equal((await runner.getState()).isStreaming, true);
    assert.ok(child.pendingPromptAdmission);
    assert.notEqual(child.pendingPromptAdmission.id, previous.id);
    child.emitEvent({ type: "compaction_start", reason: "threshold" });
    child.write({ id: previous.id, type: "response", command: "prompt", success: true,
      data: { disposition: "handled", detail: "private stale ACK body" } });
    child.emitEvent({ type: "compaction_end", reason: "threshold", aborted: false, willRetry: false,
      errorMessage: "synthetic compaction provider error" });

    const rejected = assert.rejects(prompt, (error: Error) => {
      assert.equal(error.name, "PiPromptAdmissionTimeoutError");
      assert.equal(error.message, "Pi RPC prompt timed out.");
      return true;
    });
    context.mock.timers.tick(15);
    await rejected;
    // A response for the actual request can still arrive while the failed process is shutting down.
    child.releasePromptAdmission();
    context.mock.timers.tick(5);
    await runner.waitForStop();
    assert.equal(runner.status.kind, "failed");
    assert.deepEqual(child.signals, ["SIGTERM"]);
    assert.equal(child.requests.some((request) => request.type === "abort"), false);
    assert.deepEqual(child.requests.filter((request) => request.type === "prompt").map((request) => request.message),
      ["previous request", "never replay automatically"]);

    const entries = await lifecycle.read();
    const ids = promptWriteIds(entries);
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.deepEqual(entries.filter(({ method, phase }) => method === "prompt" && phase === "ack")
      .map(({ correlationId, disposition }) => [correlationId, disposition]), [[ids[0], "handled"]]);
    const stale = entries.find(({ phase }) => phase === "unmatched-response");
    assert.ok(stale);
    assert.equal(stale.correlationId, undefined);
    const current = entries.filter(({ correlationId }) => correlationId === ids[1]);
    const timeout = current.find(({ phase }) => phase === "timeout");
    assert.ok(timeout);
    assert.ok(entries.indexOf(stale) < entries.indexOf(timeout));
    assert.deepEqual(current.map(({ phase, result, errorKind, disposition }) => [phase, result ?? errorKind ?? disposition]), [
      ["written", undefined], ["event", "started"], ["event", "error"], ["timeout", "timeout"],
      ["settled", "error"], ["late-response", "handled"], ["process-exit", undefined],
    ]);
    assert.equal(current.at(-1)?.teardownStarted, true);
    assert.doesNotMatch(JSON.stringify(entries), /previous request|never replay automatically|private stale ACK body|synthetic compaction provider error/);
  } finally {
    if (child.exitCode === null) child.finish();
    await runner.dispose();
  }
});

test("Pi terminates its process when native abort cannot be confirmed", async () => {
  const child = new FakePi();
  child.holdAbort = true;
  const runner = new PiInteractiveRunner({ command: "pi", args: [], cwd: "/workspace", spawnImpl: () => child,
    promptTimeoutMs: 1000, stopTimeoutMs: 15, shutdownTimeoutMs: 5 });
  try {
    await runner.start();
    child.holdPrompt = true;
    child.autoSettle = false;
    const prompt = runner.prompt("long turn");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stopped = runner.abort();
    await Promise.all([assert.rejects(prompt, /Pi native stop timed out/), stopped]);
    await runner.waitForStop();
    assert.equal(runner.status.kind, "failed");
    assert.deepEqual(child.signals, ["SIGTERM"]);
  } finally { await runner.dispose(); }
});

test("Pi steer and follow-up work during a running prompt, abort settles, then compaction updates usage", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdPrompt = true; candidate.autoSettle = false; });
  try {
    await runner.start();
    const prompt = runner.prompt("first");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(await runner.steer("continue this turn"), "queued");
    assert.equal(await runner.followUp("after the turn"), "queued");
    const aborted = runner.abort();
    await Promise.all([prompt, aborted]);
    assert.deepEqual(child.requests.filter((request) => ["steer", "follow_up", "abort"].includes(request.type)).map(({ type }) => type),
      ["steer", "follow_up", "abort"]);
    child.contextUsage = null;
    await runner.compact("keep decisions");
    assert.equal(child.requests.some((request) => request.type === "compact" && request.customInstructions === "keep decisions"), true);
    assert.equal((await runner.getSessionStats()).contextUsage, null);
    assert.deepEqual(runner.status, { kind: "ready" });
  } finally { await runner.dispose(); }
});

test("Pi accepts native steer and follow_up acknowledgments without inventing a disposition or settling the turn", async () => {
  const { child, runner } = setup(candidate => {
    candidate.holdPrompt = true;
    candidate.appendResponseWithoutData = true;
  });
  try {
    await runner.start();
    const prompt = runner.prompt("当前任务");
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(await runner.steer("查收提醒"), "accepted");
    assert.equal(await runner.followUp("普通补充"), "accepted");
    assert.equal((await runner.getState()).isStreaming, true);
    child.failMethod = "steer";
    await assert.rejects(runner.steer("拒绝的提醒"), /provider setup rejected/);
    child.settle();
    await prompt;
  } finally { await runner.dispose(); }
});

test("Pi keeps a long prompt active across tool execution and silent periods until settlement", async (context) => {
  context.mock.timers.enable();
  const child = new FakePi();
  child.holdPrompt = true;
  const runner = new PiInteractiveRunner({ command: "pi", args: [], cwd: "/workspace", spawnImpl: () => child });
  try {
    await runner.start();
    const result = runner.prompt("long request").then(({ disposition }) => disposition, (error: Error) => error.message);
    assert.equal((await runner.getState()).isStreaming, true);
    context.mock.timers.tick(110_000);
    child.emitEvent({ type: "tool_execution_start", toolName: "bash" });
    context.mock.timers.tick(130_000);
    assert.equal(await Promise.race([result, runner.getState().then(() => "running")]), "running");
    await assert.rejects(runner.prompt("duplicate"), /active prompt/);
    assert.equal(await runner.steer("more details"), "queued");
    child.settle();
    assert.equal(await result, "started");
    child.holdPrompt = false;
    await runner.prompt("next request");
    assert.deepEqual(child.requests.filter((request) => request.type === "prompt").map((request) => request.message),
      ["long request", "next request"]);
  } finally {
    child.finish();
    await runner.dispose();
  }
});

test("Pi automatic compaction does not release a prompt before the continuation settles", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdPrompt = true; });
  try {
    await runner.start();
    const prompt = runner.prompt("continue after compaction");
    await new Promise<void>((resolve) => setImmediate(resolve));
    child.emitEvent({ type: "agent_end", messages: [] });
    child.emitEvent({ type: "compaction_end", reason: "overflow", aborted: false, result: {}, willRetry: true });
    child.emitEvent({ type: "agent_start" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await assert.rejects(runner.prompt("duplicate"), /active prompt/);
    child.settle();
    assert.equal((await prompt).disposition, "started");
  } finally { await runner.dispose(); }
});

test("Pi keeps a successful prompt result when native compaction fails", async (context) => {
  for (const reason of ["threshold", "overflow"]) {
    for (const timing of ["before admission", "after reply"]) {
      await context.test(`${reason} ${timing}`, async (scenario) => {
        const beforeAdmission = timing === "before admission";
        const { child, runner } = setup((candidate) => {
          candidate.holdPrompt = true;
          candidate.holdPromptAdmission = true;
        });
        try {
          const lifecycle = await capturePromptLifecycle(scenario);
          await runner.start();
          const received: PiRpcRecord[] = [];
          runner.onEvent((event) => received.push(event));
          const promptText = "synthetic prompt for compaction regression";
          const prompt = runner.prompt(promptText, lifecycle.log);
          await new Promise<void>((resolve) => setImmediate(resolve));
          const request = child.requests.find((entry) => entry.type === "prompt");
          assert.ok(request);
          assert.equal(request.message, promptText);
          assert.equal(child.pendingPromptAdmission, request);
          const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Synthetic final reply" }] };
          const sessionFile = String.raw`C:\Users\synthetic-private\session.jsonl`;
          const compaction = { type: "compaction_end", reason, aborted: false, willRetry: false,
            errorMessage: `synthetic compaction error at ${sessionFile}`, sessionFile };
          if (beforeAdmission) {
            child.emitEvent({ type: "compaction_start", reason });
            child.emitEvent(compaction);
          }
          child.releasePromptAdmission();
          child.emitEvent({ type: "agent_start" });
          child.emitEvent({ type: "message_end", message });
          child.emitEvent({ type: "agent_end", messages: [message], willRetry: false });
          if (!beforeAdmission) {
            child.emitEvent({ type: "compaction_start", reason });
            child.emitEvent(compaction);
          }
          await assert.rejects(runner.prompt("duplicate"), /active prompt/);
          child.emitEvent({ type: "agent_settled", aborted: false });
          assert.deepEqual(await prompt, { disposition: "started" });
          assert.deepEqual(received.find((event) => event.type === "compaction_end"), compaction);
          assert.equal(child.requests.filter((request) => request.type === "prompt").length, 1);

          const entries = await lifecycle.read();
          const ids = promptWriteIds(entries);
          assert.equal(ids.length, 1);
          const [id] = ids;
          assert.notEqual(id, request.id);
          const milestones = entries.filter(({ method, phase }) => method === "compact"
            || (method === "prompt" && ["written", "ack", "agent-settled", "settled"].includes(String(phase))));
          for (const entry of milestones) assert.equal(entry.correlationId, id);
          const compacted = [["event", "started"], ["event", "error"]];
          const ack = ["ack", "started"];
          assert.deepEqual(milestones.map(({ phase, result, disposition }) => [phase, result ?? disposition]), [
            ["written", undefined], ...(beforeAdmission ? [...compacted, ack] : [ack, ...compacted]),
            ["agent-settled", undefined], ["settled", "success"],
          ]);
          assert.deepEqual(milestones.filter(({ method }) => method === "compact").map((entry) => entry.reason), [reason, reason]);
          assert.equal(milestones.at(-1)?.stopReason, "stop");
          assert.doesNotMatch(JSON.stringify(entries), /synthetic prompt for compaction regression|Synthetic final reply|synthetic compaction error|synthetic-private|\/sessions\/existing\.jsonl|\/workspace/);
        } finally { await runner.dispose(); }
      });
    }
  }
});

test("Pi reports genuine turn failures across native compaction", async (context) => {
  for (const { message, reason, expected } of [
    { message: { role: "assistant", stopReason: "error", errorMessage: "model unavailable" },
      reason: "threshold", expected: /model unavailable/ },
    { message: { role: "assistant", stopReason: "length" },
      reason: "overflow", expected: /summary request timed out/ },
  ]) {
    await context.test(reason, async () => {
      const { child, runner } = setup((candidate) => { candidate.holdPrompt = true; });
      try {
        await runner.start();
        const rejected = assert.rejects(runner.prompt("finish this turn"), expected);
        await new Promise<void>((resolve) => setImmediate(resolve));
        child.emitEvent({ type: "agent_start" });
        child.emitEvent({ type: "message_end", message });
        child.emitEvent({ type: "agent_end", messages: [message], willRetry: false });
        child.emitEvent({ type: "compaction_end", reason, aborted: false, willRetry: false,
          errorMessage: "summary request timed out" });
        child.emitEvent({ type: "agent_settled", aborted: false });
        await rejected;
      } finally { await runner.dispose(); }
    });
  }
});

test("Pi clears a failed overflow recovery when a native continuation completes", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdPrompt = true; });
  try {
    await runner.start();
    const prompt = runner.prompt("finish this turn");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const truncated = { role: "assistant", stopReason: "length" };
    child.emitEvent({ type: "agent_start" });
    child.emitEvent({ type: "message_end", message: truncated });
    child.emitEvent({ type: "agent_end", messages: [truncated], willRetry: false });
    child.emitEvent({ type: "compaction_end", reason: "overflow", aborted: false, willRetry: false,
      errorMessage: "summary request timed out" });
    // Queued input can start another native run before the session settles.
    child.emitEvent({ type: "agent_start" });
    const complete = { role: "assistant", stopReason: "stop" };
    child.emitEvent({ type: "message_end", message: complete });
    child.emitEvent({ type: "agent_end", messages: [complete], willRetry: false });
    child.emitEvent({ type: "agent_settled", aborted: false });
    assert.deepEqual(await prompt, { disposition: "started" });
  } finally { await runner.dispose(); }
});

test("Pi prompt handled disposition completes without waiting for agent_settled", async () => {
  const { runner } = setup((candidate) => { candidate.promptDisposition = "handled"; candidate.holdPrompt = true; });
  try { await runner.start(); assert.equal((await runner.prompt("/command")).disposition, "handled"); }
  finally { await runner.dispose(); }
});

test("Pi accepts the official prompt success response without a disposition payload", async () => {
  const { runner } = setup((candidate) => { candidate.promptResponseWithoutData = true; });
  try {
    await runner.start();
    assert.deepEqual(await runner.prompt("use the official acknowledgement shape"), { disposition: "started" });
  } finally { await runner.dispose(); }
});

test("Pi settles on agent_end when the runtime omits agent_settled", async () => {
  const { runner } = setup((candidate) => { candidate.omitAgentSettled = true; });
  try {
    await runner.start();
    assert.deepEqual(await runner.prompt("runtime only emits agent_end"), { disposition: "started" });
  } finally { await runner.dispose(); }
});

test("Pi rejects a prompt on child exit during compaction", async (context) => {
  for (const timing of ["before admission", "after admission"]) {
    await context.test(timing, async (scenario) => {
      const { child, runner } = setup((candidate) => {
        candidate.holdPrompt = true;
        candidate.holdPromptAdmission = true;
      });
      try {
        const lifecycle = await capturePromptLifecycle(scenario);
        await runner.start();
        const rejected = assert.rejects(runner.prompt("synthetic prompt interrupted by exit", lifecycle.log), /process exited/);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.ok(child.pendingPromptAdmission);
        if (timing === "after admission") child.releasePromptAdmission();
        child.emitEvent({ type: "compaction_start", reason: "threshold" });
        child.exitCode = 9;
        child.emit("exit", 9, null);
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 9, null);
        await rejected;
        assert.equal(runner.status.kind, "failed");
        assert.equal(child.requests.filter((request) => request.type === "prompt").length, 1);

        const entries = await lifecycle.read();
        const ids = promptWriteIds(entries);
        assert.equal(ids.length, 1);
        const [id] = ids;
        const milestones = entries.filter(({ correlationId }) => correlationId === id);
        assert.deepEqual(milestones.map(({ phase, result, disposition, exitCode }) => [phase, result ?? disposition ?? exitCode]), [
          ["written", undefined], ...(timing === "after admission" ? [["ack", "started"]] : []),
          ["event", "started"], ["process-exit", 9], ["settled", "error"],
        ]);
        assert.equal(milestones.find(({ phase }) => phase === "process-exit")?.teardownStarted, false);
      } finally { await runner.dispose(); }
      assert.equal(runner.status.kind, "disposed");
    });
  }
});

test("Pi malformed JSON rejects all outstanding RPC requests", async () => {
  const { child, runner } = setup((candidate) => { candidate.holdInitialState = true; });
  const starting = runner.start();
  const rejected = assert.rejects(starting, /Invalid Pi RPC JSONL record/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  child.stdout.write("not-json\n");
  await rejected;
  assert.equal(runner.status.kind, "failed");
  await runner.dispose();
  assert.deepEqual(child.signals, ["SIGTERM"]);
});
