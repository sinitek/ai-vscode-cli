import assert = require("node:assert/strict");
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test = require("node:test");
import type { AcpJsonRpcMessage } from "../../interactive/acpSessionProtocol";
import type {
  AcpStdioSpawnOptions,
  AcpStdioTransportOptions,
} from "../../interactive/acpStdioTransport";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { AcpStdioTransport } = require("../../interactive/acpStdioTransport") as typeof import("../../interactive/acpStdioTransport");

type Transport = import("../../interactive/acpStdioTransport").AcpStdioTransport<FakeChild>;

class TestProtocolError extends Error {
  public constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "TestProtocolError";
  }
}

class FakeChild extends EventEmitter {
  public readonly stdin = new PassThrough();
  public readonly stdout: PassThrough | null = new PassThrough();
  public readonly stderr = new PassThrough();
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;
  public pid = 424242;
  private buffer = "";

  public constructor() {
    super();
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      this.buffer += chunk;
    });
  }

  public kill(signal?: NodeJS.Signals): boolean {
    this.signalCode = signal ?? null;
    return true;
  }

  public messages(): Record<string, unknown>[] {
    return this.buffer.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  public send(message: Record<string, unknown>): void {
    this.stdout?.write(`${JSON.stringify(message)}\n`);
  }
}

function createHarness(
  child = new FakeChild(),
  overrides: Partial<AcpStdioTransportOptions<FakeChild>> = {},
): {
  child: FakeChild;
  failures: Error[];
  options: AcpStdioTransportOptions<FakeChild>;
  signals: string[];
  spawnCalls: { command: string; args: readonly string[]; options: AcpStdioSpawnOptions }[];
  transport: Transport;
} {
  const failures: Error[] = [];
  const signals: string[] = [];
  const spawnCalls: { command: string; args: readonly string[]; options: AcpStdioSpawnOptions }[] = [];
  const options: AcpStdioTransportOptions<FakeChild> = {
    providerName: "Test",
    command: process.execPath,
    cwd: "/tmp/acp-stdio-transport",
    buildArgs: () => ["--profile", "acp"],
    buildEnv: () => ({ PATH: process.env.PATH ?? "", TEST_SECRET: "secret" }),
    defaultShutdownGraceMs: 1000,
    spawnImpl: (command, args, spawnOptions) => {
      spawnCalls.push({ command, args: [...args], options: spawnOptions });
      return child;
    },
    killTreeImpl: (_target, signal) => {
      signals.push(String(signal));
      child.exitCode = 0;
      return true;
    },
    createError: (message, code) => new TestProtocolError(message, code),
    findForbiddenWire: () => null,
    redactDiagnostic: (text) => text,
    boundDiagnostic: (text) => text,
    diagnosticLimit: 128,
    onFailure: (error) => failures.push(error),
    ...overrides,
  };
  return {
    child,
    failures,
    options,
    signals,
    spawnCalls,
    transport: new AcpStdioTransport(options),
  };
}

function consumeResponses(transport: Transport): Promise<void> {
  const lines = transport.lines;
  assert.ok(lines);
  return (async () => {
    for await (const line of lines) {
      const message = JSON.parse(line) as AcpJsonRpcMessage;
      transport.requestBroker.consumeResponse(message, (error) => new TestProtocolError(
        `RPC ${JSON.stringify(error)}`,
        "rpc",
      ));
    }
  })();
}

test("ACP stdio transport assembles NDJSON requests and cleans write or shutdown failures", async () => {
  const harness = createHarness();
  harness.transport.launch();
  assert.equal(harness.spawnCalls.length, 1);
  assert.equal(harness.spawnCalls[0].command, process.execPath);
  assert.deepEqual(harness.spawnCalls[0].args, ["--profile", "acp"]);
  assert.equal(harness.spawnCalls[0].options.env?.TEST_SECRET, "secret");

  const consumed = consumeResponses(harness.transport);
  const first = harness.transport.request("test/first", { value: 1 });
  const second = harness.transport.request("test/second", { value: 2 });
  const requests = harness.child.messages();
  assert.deepEqual(requests.map((message) => message.id), [1, 2]);
  harness.child.send({ jsonrpc: "2.0", id: 2, error: { code: -32000, message: "second failed" } });
  harness.child.send({ jsonrpc: "2.0", id: 1, result: "first result" });
  assert.equal(await first, "first result");
  await assert.rejects(second, /second failed/);
  assert.equal(harness.transport.requestBroker.pendingCount, 0);

  const writeError = new Error("synchronous stdin write failure");
  const originalWrite = harness.child.stdin.write.bind(harness.child.stdin);
  (harness.child.stdin as unknown as { write: (chunk: string) => unknown }).write = () => { throw writeError; };
  await assert.rejects(harness.transport.request("test/write-failure", {}), (error: unknown) => error === writeError);
  assert.equal(harness.transport.requestBroker.pendingCount, 0);
  harness.child.stdin.write = originalWrite;

  harness.child.stdout?.end();
  await consumed;
  const pending = harness.transport.request("test/pending", {});
  const shutdownError = new Error("transport stopped");
  harness.transport.shutdown(shutdownError);
  await assert.rejects(pending, (error: unknown) => error === shutdownError);
  assert.equal(harness.transport.requestBroker.pendingCount, 0);
  assert.equal(harness.signals.length, 1);
});

test("ACP stdio transport enforces provider wire policy and preserves cancel-close order", () => {
  const harness = createHarness(new FakeChild(), {
    findForbiddenWire: (message) => message.method === "session/load" ? "session/load" : null,
  });
  harness.transport.launch();
  assert.throws(
    () => harness.transport.write({ jsonrpc: "2.0", method: "session/load", params: {} }),
    (error: unknown) => error instanceof TestProtocolError && error.code === "forbidden-method",
  );
  assert.deepEqual(harness.child.messages(), []);

  harness.transport.writeShutdownAttempts({
    sessionId: "session-1",
    runnerClosed: false,
    buildCancelParams: (sessionId) => ({ sessionId, reason: "cancel" }),
    buildCloseParams: (sessionId) => ({ sessionId, reason: "close" }),
  });
  const messages = harness.child.messages();
  assert.deepEqual(messages.map((message) => message.method), ["session/cancel", "session/close"]);
  assert.deepEqual(messages.map((message) => (message.params as { reason: string }).reason), ["cancel", "close"]);
  assert.equal(messages[1].id, 1);

  const failedCancel = createHarness();
  failedCancel.transport.launch();
  (failedCancel.child.stdin as unknown as { write: (chunk: string) => unknown }).write = (chunk) => {
    if (chunk.includes('"session/cancel"')) {
      throw new Error("cancel write failed");
    }
    return true;
  };
  failedCancel.transport.writeShutdownAttempts({
    sessionId: "session-1",
    runnerClosed: false,
    buildCancelParams: (sessionId) => ({ sessionId }),
    buildCloseParams: (sessionId) => ({ sessionId }),
  });
  assert.deepEqual(failedCancel.child.messages(), []);
});

test("ACP stdio transport applies provider diagnostics to process exits and traces", () => {
  const environments: (string | undefined)[] = [];
  const harness = createHarness(new FakeChild(), {
    diagnosticLimit: 24,
    redactDiagnostic: (text, env) => {
      environments.push(env?.TEST_SECRET);
      return text.split("secret").join("[redacted]");
    },
    boundDiagnostic: (text, limit) => text.slice(-(limit ?? text.length)),
  });
  harness.transport.launch();
  harness.child.stderr.write("secret-1234567890-abcdefghijklmn");
  harness.child.exitCode = 7;
  harness.child.emit("close", 7, null);

  assert.equal(harness.failures.length, 1);
  const failure = harness.failures[0];
  const diagnostic = "[redacted]-1234567890-abcdefghijklmn".slice(-24).trim();
  assert.equal(failure.message, `Test process exited (7): ${diagnostic}`);
  assert.equal((failure as TestProtocolError).code, "exited");
  assert.equal(harness.transport.redactTrace("secret-1234567890-abcdefghijklmn"), diagnostic);
  assert.ok(environments.every((value) => value === "secret"));
  harness.transport.shutdown(new Error("cleanup"));
});

test("ACP stdio transport keeps empty-command, spawn and missing-stdout failure paths", async () => {
  const empty = createHarness(new FakeChild(), { command: "  " });
  assert.throws(
    () => empty.transport.launch(),
    (error: unknown) => error instanceof TestProtocolError && error.code === "empty-command",
  );
  assert.deepEqual(empty.failures, []);

  const spawnError = new Error("spawn fixture failed");
  const spawnFailure = createHarness(new FakeChild(), {
    spawnImpl: () => { throw spawnError; },
  });
  assert.throws(() => spawnFailure.transport.launch(), (error: unknown) => error === spawnError);
  assert.deepEqual(spawnFailure.failures, [spawnError]);

  const child = new FakeChild();
  (child as unknown as { stdout: PassThrough | null }).stdout = null;
  const missingStdout = createHarness(child);
  assert.throws(
    () => missingStdout.transport.launch(),
    (error: unknown) => error instanceof TestProtocolError && error.code === "stdio",
  );
  assert.equal(missingStdout.failures.length, 1);
  assert.equal((missingStdout.failures[0] as TestProtocolError).code, "stdio");
  let closed = false;
  const waiting = missingStdout.transport.childClose.then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  child.emit("close", null, null);
  await waiting;
  assert.equal(closed, true);
});
