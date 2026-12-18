import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import os = require("node:os");
import type { ContextCompactionRunDeps } from "../../contextCompactionRunner";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

function createHarness(contextUsage: { tokens: number | null; contextWindow: number; percent: number | null } | null, mapped?: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pi-context-compact-"));
  const sessionPath = mapped ?? path.join(directory, "native.jsonl");
  const mappedSessionPath = sessionPath;
  fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
  fs.writeFileSync(sessionPath, JSON.stringify({ type: "session", cwd: process.cwd(), id: "session-1" }) + "\n");
  const messages: Record<string, unknown>[] = [];
  const systems: string[] = [];
  const runnerCalls: Record<string, unknown>[] = [];
  let revision = {};
  let mappedId = mappedSessionPath;
  let tabOpen = true;
  let runnerReleased = false;
  let activeRunId: string | undefined = "compact-run";
  const runner = {
    status: { kind: "ready" as const },
    getState: async () => ({ sessionId: "session-1", sessionFile: sessionPath, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }),
    compact: async () => { runnerCalls.push({ type: "compact" }); return { compacted: true }; },
    getContextUsage: async () => contextUsage,
    abort: async () => undefined,
  };
  const deps = {
    getActiveConfigIdForCli: () => "profile-a",
    getActiveRunId: () => activeRunId,
    getContextCompactionTabState: () => tabOpen ? { cli: "pi", sessionId: "session-1", runId: activeRunId, runRevision: revision } : undefined,
    resolveInteractiveMappedId: () => mappedId,
    interactiveRunnerManager: {
      beginActiveRun: () => undefined,
      endActiveRun: () => undefined,
      getPiRunner: () => runnerReleased ? null : runner,
    },
    setActiveInteractiveStop: () => undefined,
    isActiveInteractiveStop: () => true,
    sendPanelMessage: (message: Record<string, unknown>) => messages.push(message),
    appendSystemMessage: (message: string) => systems.push(message),
    upsertInteractiveMapping: () => undefined,
  } as unknown as ContextCompactionRunDeps;
  return { deps, messages, systems, runner, runnerCalls, sessionPath, directory, setMappedId: (value: string) => { mappedId = value; },
    replaceTab: () => { revision = {}; }, closeTab: () => { tabOpen = false; }, releaseRunner: () => { runnerReleased = true; },
    stopRun: () => { activeRunId = undefined; } };
}

const run = {
  cli: "pi" as const, tabId: "tab-1", sessionId: "session-1", cwd: process.cwd(), activeConfigId: "profile-a",
  selectedModel: null, thinkingMode: "medium" as const, compactReviewThread: false, interactiveMode: "coding" as const,
  args: [], command: "pi", commandForRunner: "pi", claudeEntrypoint: undefined, messageTarget: [],
};

test("Pi compact reuses the active native runner and leaves absent usage unknown", async () => {
  const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const harness = createHarness(null);
  const compacted = await executePiContextCompaction(harness.deps, run, {
    withCompactionTimeout: (operation) => operation,
    setStopCurrentTurn: () => undefined,
  });
  assert.equal(compacted, true);
  const foreign = createHarness(null);
  foreign.deps.getActiveConfigIdForCli = () => "profile-b";
  assert.equal(await executePiContextCompaction(foreign.deps, run, {
    withCompactionTimeout: (operation) => operation,
    setStopCurrentTurn: () => undefined,
  }), false);
  assert.deepEqual(harness.messages.map((message) => message.tokensInContextWindow), [null]);
  assert.match(harness.systems[0], /压缩已完成/);
  assert.deepEqual(harness.runnerCalls.filter((call) => call.type === "compact").length, 1);
  assert.deepEqual(foreign.runnerCalls.filter((call) => call.type === "compact").length, 0);
  fs.rmSync(harness.directory, { recursive: true, force: true });
  fs.rmSync(foreign.directory, { recursive: true, force: true });
});

for (const label of ["foreign", "empty", "relative"] as const) {
  test(`Pi compact refuses a ${label} session cwd`, async (t) => {
    const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const harness = createHarness(null);
    t.after(() => fs.rmSync(harness.directory, { recursive: true, force: true }));
    const cwd = label === "foreign" ? harness.directory : label === "relative" ? "." : "";
    fs.writeFileSync(harness.sessionPath, JSON.stringify({ type: "session", cwd, id: "session-1" }) + "\n");
    await assert.rejects(executePiContextCompaction(harness.deps, run, {
      withCompactionTimeout: (operation) => operation,
      setStopCurrentTurn: () => undefined,
    }), /Pi compaction refused: cwd/);
    assert.deepEqual(harness.runnerCalls, []);
  });
}

test("Pi native session ID mapping resolves to the runner's current session file", async () => {
  const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const harness = createHarness(null);
  harness.setMappedId("session-1");
  assert.equal(await executePiContextCompaction(harness.deps, run, {
    withCompactionTimeout: (operation) => operation,
    setStopCurrentTurn: () => undefined,
  }), true);
  assert.equal(harness.runnerCalls.filter((call) => call.type === "compact").length, 1);
  fs.rmSync(harness.directory, { recursive: true, force: true });
});

test("Pi compact publishes usage only when a fresh native stat is available", async () => {
  const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const harness = createHarness({ tokens: 80, contextWindow: 1000, percent: 8 });
  const compacted = await executePiContextCompaction(harness.deps, run, {
    withCompactionTimeout: (operation) => operation,
    setStopCurrentTurn: () => undefined,
  });
  assert.equal(compacted, true);
  assert.deepEqual(harness.messages.map((message) => message.tokensInContextWindow), [80]);
  fs.rmSync(harness.directory, { recursive: true, force: true });
});

for (const change of ["tab replaced", "tab closed", "runner released", "mapping replaced", "run stopped", "config changed"] as const) {
  test(`Pi compact refuses a stale session after cwd lookup (${change})`, async (t) => {
    const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const harness = createHarness(null);
    t.after(() => fs.rmSync(harness.directory, { recursive: true, force: true }));
    let checks = 0;
    const compacted = await executePiContextCompaction(harness.deps, run, {
      withCompactionTimeout: async (operation) => {
        const result = await operation;
        if (++checks === 3) {
          if (change === "tab replaced") harness.replaceTab();
          if (change === "tab closed") harness.closeTab();
          if (change === "runner released") harness.releaseRunner();
          if (change === "mapping replaced") harness.setMappedId(path.join(harness.directory, "replacement.jsonl"));
          if (change === "run stopped") harness.stopRun();
          if (change === "config changed") harness.deps.getActiveConfigIdForCli = () => "profile-b";
        }
        return result;
      },
      setStopCurrentTurn: () => assert.fail("stale session must not start compaction"),
    });
    assert.equal(compacted, false);
    assert.deepEqual(harness.runnerCalls, []);
    assert.deepEqual(harness.messages, []);
    assert.deepEqual(harness.systems, []);
  });
}

for (const { nativeState, reason } of [
  { nativeState: { sessionId: "other-session" }, reason: "session-id" },
  { nativeState: { sessionFile: "relative.jsonl" }, reason: "session-path" },
  { nativeState: { isStreaming: true }, reason: "busy" },
  { nativeState: { isCompacting: true }, reason: "busy" },
  { nativeState: { pendingMessageCount: 1 }, reason: "busy" },
]) {
  test(`Pi compact rejects native state ${JSON.stringify(nativeState)}`, async (t) => {
    const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const harness = createHarness(null);
    t.after(() => fs.rmSync(harness.directory, { recursive: true, force: true }));
    const state = await harness.runner.getState();
    harness.runner.getState = async () => ({ ...state, ...nativeState });

    await assert.rejects(executePiContextCompaction(harness.deps, run, {
      withCompactionTimeout: (operation) => operation,
      setStopCurrentTurn: () => assert.fail("refused session must not start compaction"),
    }), { message: `Pi compaction refused: ${reason}` });
    assert.deepEqual(harness.runnerCalls, []);
    assert.deepEqual(harness.messages, []);
    assert.deepEqual(harness.systems, []);
  });
}

test("Pi compact drops completion after the conversation tab is replaced", async (t) => {
  const { executePiContextCompaction } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const harness = createHarness(null);
  t.after(() => fs.rmSync(harness.directory, { recursive: true, force: true }));
  const compacted = await executePiContextCompaction(harness.deps, run, {
    withCompactionTimeout: async (operation) => {
      const result = await operation;
      if (harness.runnerCalls.length > 0) harness.replaceTab();
      return result;
    },
    setStopCurrentTurn: () => undefined,
  });
  assert.equal(compacted, false);
  assert.deepEqual(harness.runnerCalls, [{ type: "compact" }]);
  assert.deepEqual(harness.messages, []);
  assert.deepEqual(harness.systems, []);
});
