import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenCodeSubagentRuntimePreparer, type OpenCodeSubagentRuntimeDeps } from "../../extensionHost/openCodeSubagentRuntime";
import type { OpenCodeRuntimePreparation } from "../../extensionHost/promptExecutionShared";
import type { OpenCodeSubagentConnection } from "../../cli/openCodeSubagentMonitor";
import type { RunProcess } from "../../cli/commandRunner";

const runtime: OpenCodeRuntimePreparation = {
  envOverrides: {}, configContent: "{}", role: "main", mainModel: "synthetic/local", subtaskModel: null,
  effectiveModel: "synthetic/local", mainVariant: null, subtaskVariant: null, effectiveVariant: null,
  modelFallback: "none", primaryModel: "synthetic/local", smallModel: null, primaryVariant: null, smallVariant: null,
};

function processHandle(onExit?: (code: number | null) => void): { handle: RunProcess; kills: number } {
  let kills = 0;
  const handle: RunProcess = {
    pid: 9001,
    kill: () => { kills += 1; onExit?.(0); return true; },
    lifecycle: Promise.resolve({
      processTerminal: { status: "confirmed", evidence: "child-process-close" },
      streams: { status: "confirmed", evidence: "owned-stdio-ended-and-closed" },
      temp: { status: "not-applicable", reason: "no-runtime-overlay" },
    }),
  };
  return { handle, get kills() { return kills; } };
}

function dependencies(overrides: Partial<OpenCodeSubagentRuntimeDeps> = {}) {
  const started: { port: number; options: unknown; handlers: { onExit?: (code: number | null) => void }; process: ReturnType<typeof processHandle> }[] = [];
  let nextPort = 46181;
  const deps: OpenCodeSubagentRuntimeDeps = {
    getOpenCodeCliArgs: () => [],
    resolveConnection: async (): Promise<OpenCodeSubagentConnection> => ({ serverUrl: `http://127.0.0.1:${nextPort}`, serverPort: nextPort++ }),
    startServer: (port, handlers, options) => {
      const process = processHandle(handlers.onExit);
      started.push({ port, options, handlers, process });
      return process.handle;
    },
    waitForServerReady: async () => undefined,
    verifyOwnership: async () => true,
    buildServerProcessLabel: (runId) => `test-${runId}`,
    getDefaultDirectory: () => "/tmp/workspace",
    logDebug: () => undefined,
    logInfo: () => undefined,
    logError: () => undefined,
    ...overrides,
  };
  return { deps, started };
}

test("each managed OpenCode runtime has a distinct auth capability and waits for owned process release", async () => {
  const fixture = dependencies();
  const prepare = createOpenCodeSubagentRuntimePreparer(fixture.deps);
  const first = await prepare({ cwd: "/tmp/workspace", runId: "first", runtime });
  const second = await prepare({ cwd: "/tmp/workspace", runId: "second", runtime });
  assert.equal(first.endpointSource, "managed-server");
  assert.equal(second.endpointSource, "managed-server");
  assert.notEqual(first.connection?.authorization, second.connection?.authorization);
  const firstOptions = fixture.started[0].options as { envOverrides: Record<string, string> };
  const secondOptions = fixture.started[1].options as { envOverrides: Record<string, string> };
  assert.equal(firstOptions.envOverrides.OPENCODE_SERVER_PASSWORD?.length, 64);
  assert.notEqual(firstOptions.envOverrides.OPENCODE_SERVER_PASSWORD, secondOptions.envOverrides.OPENCODE_SERVER_PASSWORD);
  assert.equal(await first.release?.(), true);
  assert.equal(await first.release?.(), true);
  assert.equal(fixture.started[0].process.kills, 1);
  assert.equal(fixture.started[1].process.kills, 0);
  second.dispose();
  assert.equal(fixture.started[1].process.kills, 1);
});

test("configured attach stays outside the owned service path", async () => {
  const fixture = dependencies({
    resolveConnection: async () => ({ serverUrl: "http://127.0.0.1:46000", authorization: "Basic existing" }),
  });
  const prepared = await createOpenCodeSubagentRuntimePreparer(fixture.deps)({ cwd: "/tmp/workspace", runId: "attach", runtime });
  assert.equal(prepared.endpointSource, "configured-attach");
  assert.equal(prepared.connection?.authorization, "Basic existing");
  assert.equal(fixture.started.length, 0);
});

test("managed runtime forwards peer MCP only to its owned server and closes availability on release", async () => {
  const fixture = dependencies();
  const states: boolean[] = [];
  const peer = {
    configure: () => ({ "mcp_servers.sinitek_loop_peer": { url: "http://127.0.0.1:46000/v1/peer/mcp" } }),
    isDiscovered: () => true,
    setAvailable: (available: boolean) => states.push(available),
    markReady: () => undefined,
  };
  const prepared = await createOpenCodeSubagentRuntimePreparer(fixture.deps)({
    cwd: "/tmp/workspace", runId: "peer", runtime, loopPeerMcp: peer,
  });
  assert.equal(prepared.endpointSource, "managed-server");
  assert.equal((fixture.started[0].options as { loopPeerMcp?: unknown }).loopPeerMcp, peer);
  assert.deepEqual(states, [true]);
  assert.equal(await prepared.release?.(), true);
  assert.deepEqual(states, [true, false]);
});

test("startup failure kills and awaits the owned process", async () => {
  const fixture = dependencies({ waitForServerReady: async () => { throw new Error("startup-failed"); } });
  const prepared = await createOpenCodeSubagentRuntimePreparer(fixture.deps)({ cwd: "/tmp/workspace", runId: "failure", runtime });
  assert.equal(prepared.endpointSource, "unavailable");
  assert.equal(fixture.started[0].process.kills, 1);
});

test("cancellation while waiting for readiness releases the process", async () => {
  const fixture = dependencies({
    waitForServerReady: async () => new Promise<void>(() => undefined),
  });
  const controller = new AbortController();
  const preparing = createOpenCodeSubagentRuntimePreparer(fixture.deps)({
    cwd: "/tmp/workspace", runId: "cancel", runtime, signal: controller.signal,
  });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  const prepared = await preparing;
  assert.equal(prepared.endpointSource, "unavailable");
  assert.equal(fixture.started.length, 1);
});
