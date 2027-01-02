import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import os = require("node:os");

import type { ContextCompactionRunDeps } from "../../contextCompactionRunner";
import type { CliName, InteractiveMode, ThinkingMode } from "../../cli/types";
import { withCodexIdentityFixture } from "../config/codexRuntimeConfigFixture";
import { managedZcodeFixture } from "../interactive/zcodeProcessFixture";

type SilentCodexCompactionOptions = {
  compactThread?: () => Promise<{ compacted: boolean; threadId: string }>;
};

const Module = require("node:module") as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = Module._load;

Module._load = (request: string, parent: unknown, isMain: boolean): unknown => {
  if (request === "vscode") {
    return {
      env: { language: "en" },
      window: {
        createTerminal: () => ({ sendText: () => {} }),
      },
      workspace: {
        getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }),
      },
    };
  }
  return originalLoad(request, parent, isMain);
};

function createSilentCodexCompactionDeps(options: SilentCodexCompactionOptions = {}) {
  let activeRunId: string | undefined;
  let activeStop: (() => void) | null = null;
  const calls = {
    sendRunStatuses: [] as Array<{ status: "start" | "end" | "error" | "stopped"; activity?: "contextCompaction" }>,
    appendCompletionMessage: 0,
    persistActiveMessages: 0,
    clearActiveRun: 0,
    appendSystemMessage: 0,
    appendStopMessageToStore: 0,
    killActiveProcess: 0,
    stopAndRebuild: 0,
    piCompactionCalls: 0,
    panelMessages: [] as unknown[],
    systemMessages: [] as string[],
  };

  const runner = {
    compactThread: options.compactThread ?? (async () => ({ compacted: true, threadId: "thread-after-compact" })),
    stopAndRebuild: () => {
      calls.stopAndRebuild += 1;
    },
  };

  const deps: ContextCompactionRunDeps = {
    getCurrentCli: () => "codex",
    getActiveConversationTabId: () => "tab-1",
    isInteractiveSupported: () => true,
    appendSystemMessageForCli: () => {},
    getCurrentSessionId: () => "session-1",
    hasActiveProcessOrInteractiveStop: () => false,
    resolveInteractiveSessionForResume: async () => "session-1",
    resolveWorkspaceCwd: () => undefined,
    getActiveConfigIdForCli: () => "config-codex",
    getSelectedCliModel: () => null,
    getEffectiveThinkingMode: () => "medium" as ThinkingMode,
    getWorkspaceInteractiveMode: () => "coding" as InteractiveMode,
    applyThinkingWorkspaceFiles: () => {},
    getEffectiveCliArgs: () => [],
    getCliCommand: () => "codex",
    resolveClaudeInteractiveEntrypoint: () => undefined,
    logCliStartup: () => {},
    loadSessionMessages: () => [],
    createMessageId: () => "run-1",
    beginActiveRunState: ({ runId }) => {
      activeRunId = runId;
    },
    getActiveRunId: () => activeRunId,
    setActiveInteractiveStop: (stop) => {
      activeStop = stop;
    },
    isActiveInteractiveStop: (stop) => activeStop === stop,
    appendStopMessageToStore: () => {
      calls.appendStopMessageToStore += 1;
    },
    killActiveProcess: () => {
      calls.killActiveProcess += 1;
    },
    sendRunStatus: (status, _message, options) => {
      calls.sendRunStatuses.push({ status, activity: options?.activity });
    },
    appendCompletionMessage: () => {
      calls.appendCompletionMessage += 1;
    },
    persistActiveMessages: () => {
      calls.persistActiveMessages += 1;
    },
    clearActiveRun: () => {
      calls.clearActiveRun += 1;
      activeRunId = undefined;
    },
    interactiveRunnerManager: {
      beginActiveRun: () => {},
      endActiveRun: () => {},
      getOrCreateCodexRunner: () => runner as never,
      getOrCreateKimiCodeRunner: () => { throw new Error("Unexpected Kimi runner"); },
      hasKimiCodeRunner: () => false,
      getOrCreateClaudeRunner: () => {
        throw new Error("Claude runner should not be used in this test");
      },
      getOrCreateGrokRunner: () => {
        throw new Error("Grok runner should not be used in this test");
      },
      waitForPendingDisposal: async () => {},
      hasZcodeRunner: () => true,
      getOrCreateZcodeRunner: () => {
        throw new Error("ZCode runner should not be used in this test");
      },
      getPiRunner: () => null,
      setRunner: () => {},
    },
    resolveInteractiveMappedId: (cli: CliName) => cli === "codex" ? "thread-before-compact" : null,
    appendSystemMessage: (message) => {
      calls.appendSystemMessage += 1;
      calls.systemMessages.push(message);
    },
    upsertInteractiveMapping: () => {},
    sendRawStreamDelta: () => {},
    sendPanelMessage: (message) => {
      calls.panelMessages.push(message);
    },
    updateProcessTitle: () => {},
    appendTraceMessage: () => {},
    prepareGeminiRunProfile: (selectedModel) => ({ runtimeModel: selectedModel }),
    setActiveProcess: () => {},
    appendAssistantChunk: () => {},
    adoptSessionId: () => {},
  };

  return { deps, calls };
}

type OpenCodeRunCall = {
  cli: CliName;
  prompt: string;
  cwd?: string;
  sessionId?: string | null;
  model?: string | null;
  openCodeSmallModel?: string | null;
  openCodeVariant?: string | null;
  openCodeConfigContent?: string | null;
  envOverrides?: Record<string, string>;
  processLabel?: string;
};

type OpenCodeCompactionFixtureOptions = {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  error?: Error;
  currentSessionId?: string | null;
  resolvedSessionId?: string | null | undefined;
  triggerStopBeforeError?: boolean;
};

function createOpenCodeCompactionDeps(options: OpenCodeCompactionFixtureOptions = {}) {
  let activeRunId: string | undefined;
  let activeStop: (() => void) | null = null;
  const currentSessionId = Object.prototype.hasOwnProperty.call(options, "currentSessionId")
    ? options.currentSessionId ?? null
    : "session-before";
  const calls = {
    sendRunStatuses: [] as string[],
    appendCompletionStatuses: [] as string[],
    persistActiveMessages: 0,
    clearActiveRun: 0,
    appendSystemMessages: [] as string[],
    appendSystemMessagesForCli: [] as string[],
    runStreamCalls: [] as OpenCodeRunCall[],
    adoptedSessions: [] as Array<{ cli: CliName; sessionId: string; tabId: string | null }>,
    rawStreams: [] as Array<{ stream?: "stdout" | "stderr" | "event"; content: unknown }>,
    traceMessages: [] as string[],
    prepareProfiles: [] as Array<{ selectedModel: string | null; cwd?: string; cli?: CliName }>,
    activeProcessStates: [] as string[],
  };

  const runCliStreamImpl: NonNullable<ContextCompactionRunDeps["runCliStream"]> = (
    cli,
    prompt,
    handlers,
    runOptions = {}
  ) => {
    calls.runStreamCalls.push({
      cli,
      prompt,
      cwd: runOptions.cwd,
      sessionId: runOptions.sessionId,
      model: runOptions.model,
      openCodeSmallModel: runOptions.openCodeSmallModel,
      openCodeVariant: runOptions.openCodeVariant,
      openCodeConfigContent: runOptions.openCodeConfigContent,
      envOverrides: runOptions.envOverrides,
      processLabel: runOptions.processLabel,
    });
    queueMicrotask(() => {
      if (options.triggerStopBeforeError) {
        activeStop?.();
      }
      if (options.error) {
        handlers.onError(options.error);
        return;
      }
      if (options.stdout) {
        handlers.onStdout(options.stdout);
      }
      if (options.stderr) {
        handlers.onStderr(options.stderr);
      }
      handlers.onExit(Object.prototype.hasOwnProperty.call(options, "exitCode") ? options.exitCode ?? null : 0);
    });
    return {
      pid: 123,
      resolvedCommand: "opencode",
      kill: () => true,
    };
  };

  const deps: ContextCompactionRunDeps = {
    getCurrentCli: () => "opencode",
    getActiveConversationTabId: () => "tab-opencode",
    isInteractiveSupported: () => true,
    appendSystemMessageForCli: (_cli, _sessionId, content) => {
      calls.appendSystemMessagesForCli.push(content);
    },
    getCurrentSessionId: () => currentSessionId,
    hasActiveProcessOrInteractiveStop: () => false,
    resolveInteractiveSessionForResume: async () => Object.prototype.hasOwnProperty.call(options, "resolvedSessionId")
      ? options.resolvedSessionId
      : currentSessionId,
    resolveWorkspaceCwd: () => "/workspace",
    getActiveConfigIdForCli: () => "config-opencode",
    getSelectedCliModel: () => "stored/model",
    getEffectiveThinkingMode: () => "medium" as ThinkingMode,
    getWorkspaceInteractiveMode: () => "coding" as InteractiveMode,
    applyThinkingWorkspaceFiles: () => {},
    getEffectiveCliArgs: () => ["run"],
    getCliCommand: () => "opencode",
    resolveClaudeInteractiveEntrypoint: () => undefined,
    logCliStartup: () => {},
    loadSessionMessages: () => [],
    createMessageId: () => "run-opencode",
    beginActiveRunState: ({ runId }) => {
      activeRunId = runId;
    },
    getActiveRunId: () => activeRunId,
    setActiveInteractiveStop: (stop) => {
      activeStop = stop;
    },
    isActiveInteractiveStop: (stop) => activeStop === stop,
    appendStopMessageToStore: () => {},
    killActiveProcess: () => {},
    sendRunStatus: (status) => {
      calls.sendRunStatuses.push(status);
    },
    appendCompletionMessage: (status) => {
      calls.appendCompletionStatuses.push(status);
    },
    persistActiveMessages: () => {
      calls.persistActiveMessages += 1;
    },
    clearActiveRun: () => {
      calls.clearActiveRun += 1;
      activeRunId = undefined;
    },
    interactiveRunnerManager: {
      beginActiveRun: () => {},
      endActiveRun: () => {},
      hasKimiCodeRunner: () => false,
      getOrCreateCodexRunner: () => {
        throw new Error("Codex runner should not be used in this test");
      },
      getOrCreateKimiCodeRunner: () => { throw new Error("Unexpected Kimi runner"); },
      getOrCreateClaudeRunner: () => {
        throw new Error("Claude runner should not be used in this test");
      },
      getOrCreateGrokRunner: () => {
        throw new Error("Grok runner should not be used in this test");
      },
      waitForPendingDisposal: async () => {},
      hasZcodeRunner: () => true,
      getOrCreateZcodeRunner: () => {
        throw new Error("ZCode runner should not be used in this test");
      },
      setRunner: () => {},
    },
    resolveInteractiveMappedId: () => null,
    appendSystemMessage: (content) => {
      calls.appendSystemMessages.push(content);
    },
    upsertInteractiveMapping: () => {},
    sendRawStreamDelta: (content, streamOptions) => {
      calls.rawStreams.push({ stream: streamOptions?.stream, content });
    },
    sendPanelMessage: () => {},
    updateProcessTitle: () => {},
    appendTraceMessage: (content) => {
      calls.traceMessages.push(content);
    },
    prepareGeminiRunProfile: (selectedModel) => ({ runtimeModel: selectedModel }),
    prepareOpenCodeRunProfile: (selectedModel, cwd, cli) => {
      calls.prepareProfiles.push({ selectedModel, cwd, cli });
      return {
        openCodeVariant: "reasoning-high",
        model: "primary/model",
        openCodeSmallModel: "small/model",
        openCodeConfigContent: "{\"model\":\"primary/model\"}",
        envOverrides: { OPENCODE_CONFIG: "/tmp/opencode.json" },
      };
    },
    setActiveProcess: (process) => {
      calls.activeProcessStates.push(process ? "set" : "clear");
    },
    appendAssistantChunk: () => {},
    adoptSessionId: (cli, sessionId, tabId) => {
      calls.adoptedSessions.push({ cli, sessionId, tabId });
    },
    runCliStream: runCliStreamImpl,
    buildProcessLabel: (cli, sessionId) => `label:${cli}:${sessionId ?? "new"}`,
  };

  return { deps, calls };
}

test("Codex compact passes cwd to the real semantic identity and preserves reuse isolation", async (t) => {
  const errors: unknown[] = [];
  const logger = require("../../logger") as typeof import("../../logger");
  t.mock.method(logger, "logError", async (_event: string, data: unknown) => { errors.push(data); });
  await withCodexIdentityFixture(async (f) => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const { InteractiveRunnerManager } = require("../../interactive/manager") as typeof import("../../interactive/manager");
    const manager = new InteractiveRunnerManager();
    const runners: import("../../interactive/codexRunner").CodexInteractiveRunner[] = [];
    const fingerprints: Array<string | undefined> = [];
    const getRunner = manager.getOrCreateCodexRunner.bind(manager);
    manager.getOrCreateCodexRunner = (input) => {
      const runner = getRunner(input);
      runners.push(runner);
      fingerprints.push(input.configFingerprint);
      runner.compactThread = async () => {
        await f.trust(f.a);
        return { compacted: true, threadId: "synthetic-thread" };
      };
      return runner;
    };
    const { deps } = createSilentCodexCompactionDeps();
    deps.interactiveRunnerManager = manager;
    deps.resolveWorkspaceCwd = () => f.a;
    deps.readRuntimeConfigFingerprint = async (cli, configId, cwd) => {
      assert.equal(cwd, f.a);
      return f.fingerprint(cli, configId, cwd);
    };
    try {
      assert.equal(await runContextCompactionWithDeps(deps, { silent: true }), true, JSON.stringify(errors));
      assert.equal(fingerprints[0], await f.fingerprint("codex", "config-codex", f.a));
      await f.trust(f.b);
      assert.equal(await runContextCompactionWithDeps(deps, { silent: true }), true, JSON.stringify(errors));
      assert.equal(runners[1], runners[0]);
      await f.writeConfig('sandbox_mode="read-only"\n');
      assert.equal(await runContextCompactionWithDeps(deps, { silent: true }), true, JSON.stringify(errors));
      assert.notEqual(runners[2], runners[0]);
      assert.notEqual(fingerprints[2], fingerprints[0]);
    } finally {
      manager.disposeAll();
    }
  });
});

test("silent context compaction emits status events for the active compaction indicator", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createSilentCodexCompactionDeps();

  const compacted = await runContextCompactionWithDeps(deps, {
    silent: true,
    cli: "codex",
    tabId: "tab-1",
    sessionId: "session-1",
  });

  assert.equal(compacted, true);
  assert.deepEqual(calls.sendRunStatuses, [
    { status: "start", activity: "contextCompaction" },
    { status: "end", activity: undefined },
  ]);
  assert.equal(calls.appendCompletionMessage, 0);
  assert.equal(calls.persistActiveMessages, 1);
  assert.equal(calls.clearActiveRun, 1);
  assert.equal(calls.appendSystemMessage, 1);
});

test("background subtask compaction never mutates an occupied primary run", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { createIsolatedContextCompactionDeps } = require("../../extensionHost/isolatedContextCompaction") as typeof import("../../extensionHost/isolatedContextCompaction");
  const { deps, calls } = createSilentCodexCompactionDeps();
  deps.beginActiveRunState({ runId: "primary-run", cli: "codex", sessionId: "main-session", tabId: "main-tab", messageTarget: [] });
  deps.hasActiveProcessOrInteractiveStop = () => true;
  const statuses: Array<{ tabId: string | null; status: string }> = [];
  const published: Array<{ tabId: string | null; content: string }> = [];
  const saved: string[] = [];
  const isolated = createIsolatedContextCompactionDeps(deps, {
    publishPanelMessage: () => {},
    saveMessages: (_cli, sessionId, messages) => {
      saved.push(sessionId);
      assert.equal(messages.length, 1);
    },
    publishMessage: (message, tabId) => { published.push({ tabId, content: message.content }); },
    sendRunStatus: (tabId, status) => { statuses.push({ tabId, status }); },
  });
  isolated.beginActiveRunState({ runId: "isolated-run", cli: "opencode", sessionId: "session-1", tabId: "child-tab", messageTarget: [] });
  isolated.adoptSessionId("opencode", "session-1", "child-tab");
  assert.throws(() => isolated.adoptSessionId("opencode", "other-session", "child-tab"), /保留原子任务会话记录/);
  isolated.clearActiveRun();
  assert.equal(await runContextCompactionWithDeps(isolated, { silent: true, cli: "codex", tabId: "child-tab", sessionId: "session-1" }), true);
  assert.equal(deps.getActiveRunId(), "primary-run");
  assert.deepEqual(calls.sendRunStatuses, []);
  assert.equal(calls.clearActiveRun, 0);
  assert.equal(calls.persistActiveMessages, 0);
  assert.equal(calls.appendCompletionMessage, 0);
  assert.deepEqual(statuses, [{ tabId: "child-tab", status: "start" }, { tabId: "child-tab", status: "end" }]);
  assert.deepEqual(saved, ["session-1"]);
  assert.equal(published.length, 1);
  assert.equal(published[0].tabId, "child-tab");
});

test("background subtask compaction failure or timeout leaves primary state intact", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { createIsolatedContextCompactionDeps } = require("../../extensionHost/isolatedContextCompaction") as typeof import("../../extensionHost/isolatedContextCompaction");
  for (const compactThread of [async () => { throw new Error("native failure"); }, () => new Promise<never>(() => {})]) {
    const { deps, calls } = createSilentCodexCompactionDeps({ compactThread });
    deps.beginActiveRunState({ runId: "primary-run", cli: "codex", sessionId: "main-session", tabId: "main-tab", messageTarget: [] });
    const isolated = createIsolatedContextCompactionDeps(deps, { saveMessages: () => {}, publishMessage: () => {}, publishPanelMessage: () => {}, sendRunStatus: () => {} });
    assert.equal(await runContextCompactionWithDeps(isolated, { silent: true, timeoutMs: 10, cli: "codex", tabId: "child-tab", sessionId: "session-1" }), false);
    assert.equal(deps.getActiveRunId(), "primary-run");
    assert.equal(calls.clearActiveRun, 0);
    assert.equal(calls.killActiveProcess, 0);
    assert.equal(calls.appendCompletionMessage, 0);
  }
});

test("silent Codex compaction stops and returns when native compact times out", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createSilentCodexCompactionDeps({
    compactThread: () => new Promise(() => {}),
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    silent: true,
    cli: "codex",
    tabId: "tab-1",
    sessionId: "session-1",
    timeoutMs: 10,
  });

  assert.equal(compacted, false);
  assert.deepEqual(calls.sendRunStatuses, [
    { status: "start", activity: "contextCompaction" },
    { status: "stopped", activity: undefined },
  ]);
  assert.equal(calls.appendCompletionMessage, 0);
  assert.equal(calls.persistActiveMessages, 0);
  assert.equal(calls.clearActiveRun, 1);
  assert.equal(calls.appendStopMessageToStore, 1);
  assert.equal(calls.killActiveProcess, 1);
  assert.equal(calls.stopAndRebuild, 1);
  assert.equal(calls.appendSystemMessage, 0);
});

test("OpenCode manual compaction runs native slash command with active session", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps({
    stdout: `${JSON.stringify({ type: "assistant", sessionID: "session-after", text: "Compacted current session" })}\n`,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "opencode",
    tabId: "tab-opencode",
    sessionId: "session-before",
  });

  assert.equal(compacted, true);
  assert.deepEqual(calls.sendRunStatuses, ["start", "end"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
  assert.equal(calls.runStreamCalls.length, 1);
  assert.equal(calls.runStreamCalls[0]?.cli, "opencode");
  assert.equal(calls.runStreamCalls[0]?.prompt, "/compact");
  assert.equal(calls.runStreamCalls[0]?.sessionId, "session-before");
  assert.equal(calls.runStreamCalls[0]?.model, "primary/model");
  assert.equal(calls.runStreamCalls[0]?.openCodeSmallModel, "small/model");
  assert.equal(calls.runStreamCalls[0]?.openCodeVariant, "reasoning-high");
  assert.equal(calls.runStreamCalls[0]?.openCodeConfigContent, "{\"model\":\"primary/model\"}");
  assert.deepEqual(calls.runStreamCalls[0]?.envOverrides, { OPENCODE_CONFIG: "/tmp/opencode.json" });
  assert.equal(calls.runStreamCalls[0]?.processLabel, "label:opencode:session-before");
  assert.deepEqual(calls.adoptedSessions, [{ cli: "opencode", sessionId: "session-after", tabId: "tab-opencode" }]);
  assert.match(calls.appendSystemMessages[0] ?? "", /OpenCode context compaction completed/);
  assert.equal(calls.persistActiveMessages, 1);
  assert.equal(calls.clearActiveRun, 1);
});

test("OpenCode silent compaction keeps automatic after-run path quiet", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps({
    stdout: `${JSON.stringify({ type: "assistant", sessionID: "auto-session", text: "Compacted current session" })}\n`,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    silent: true,
    cli: "opencode",
    tabId: "tab-opencode",
    sessionId: "session-before",
  });

  assert.equal(compacted, true);
  assert.equal(calls.runStreamCalls.length, 1);
  assert.deepEqual(calls.sendRunStatuses, ["start", "end"]);
  assert.deepEqual(calls.appendCompletionStatuses, []);
  assert.deepEqual(calls.adoptedSessions, [{ cli: "opencode", sessionId: "auto-session", tabId: "tab-opencode" }]);
  assert.equal(calls.persistActiveMessages, 1);
  assert.equal(calls.clearActiveRun, 1);
});

test("OpenCode compaction ignores stale errors after manual stop", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const abortError = new Error("OpenCode run aborted");
  abortError.name = "AbortError";
  const { deps, calls } = createOpenCodeCompactionDeps({
    error: abortError,
    triggerStopBeforeError: true,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "opencode",
    tabId: "tab-opencode",
    sessionId: "session-before",
  });

  assert.equal(compacted, false);
  assert.deepEqual(calls.sendRunStatuses, ["start", "stopped"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["stopped"]);
  assert.deepEqual(calls.appendSystemMessages, []);
  assert.equal(calls.persistActiveMessages, 1);
  assert.equal(calls.clearActiveRun, 1);
});

test("OpenCode compaction does not run without a resumable session", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps({ currentSessionId: null });

  const compacted = await runContextCompactionWithDeps(deps, { cli: "opencode" });

  assert.equal(compacted, false);
  assert.equal(calls.runStreamCalls.length, 0);
  assert.equal(calls.prepareProfiles.length, 0);
  assert.equal(calls.appendSystemMessagesForCli.length, 1);
});

test("OpenCode compaction reports unsupported slash command clearly", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps({
    stdout: `${JSON.stringify({ type: "assistant", sessionID: "session-before", text: "Unknown command /compact" })}\n`,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "opencode",
    tabId: "tab-opencode",
    sessionId: "session-before",
  });

  assert.equal(compacted, false);
  assert.equal(calls.runStreamCalls.length, 1);
  assert.match(calls.appendSystemMessages.at(-1) ?? "", /did not accept the native \/compact command/);
  assert.deepEqual(calls.sendRunStatuses, ["start", "error"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["error"]);
  assert.deepEqual(calls.adoptedSessions, []);
});

test("OpenCode compaction reports provider failure details", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps({
    exitCode: 1,
    stdout: `${JSON.stringify({ type: "error", error: { message: "provider failed", data: { statusCode: 500 } } })}\n`,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "opencode",
    tabId: "tab-opencode",
    sessionId: "session-before",
  });

  assert.equal(compacted, false);
  assert.match(calls.appendSystemMessages.at(-1) ?? "", /provider failed/);
  assert.deepEqual(calls.sendRunStatuses, ["start", "error"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["error"]);
});

test("owned Loop main compaction continues while the primary run reservation is held", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const blocked = createSilentCodexCompactionDeps();
  blocked.deps.hasActiveProcessOrInteractiveStop = () => true;

  const skipped = await runContextCompactionWithDeps(blocked.deps, {
    silent: true,
    cli: "codex",
    tabId: "tab-1",
    sessionId: "session-1",
  });
  assert.equal(skipped, false);
  assert.deepEqual(blocked.calls.sendRunStatuses, []);

  const allowed = createSilentCodexCompactionDeps();
  allowed.deps.hasActiveProcessOrInteractiveStop = () => true;
  let stopReady = false;
  const compacted = await runContextCompactionWithDeps(allowed.deps, {
    silent: true,
    cli: "codex",
    tabId: "tab-1",
    sessionId: "session-1",
    allowActiveRun: true,
    onStopReady: () => {
      stopReady = true;
    },
  });

  assert.equal(compacted, true);
  assert.equal(stopReady, true);
  assert.deepEqual(allowed.calls.sendRunStatuses, [
    { status: "start", activity: "contextCompaction" },
    { status: "end", activity: undefined },
  ]);
});

type StrategySelectionOptions = {
  cli?: CliName;
  currentSessionId?: string | null;
  resolvedSessionId?: string | null | undefined;
  mappedId?: string | null;
  selectedModel?: string | null;
  configId?: string | null;
  compactThread?: () => Promise<{ compacted: boolean; threadId: string }>;
  compactSession?: () => Promise<{ compacted: boolean; sessionId: string | null; previousSessionId: string | null }>;
  grokCompactSession?: () => Promise<import("../../interactive/grokRunner").GrokCompactionResult>;
};

test("context compaction strategies expose support and preserve automatic eligibility", () => {
  const { getContextCompactionCapability, isAutoContextCompactionCli } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  for (const cli of ["codex", "claude", "opencode", "grok", "kimi-code", "zcode", "pi"]) assert.equal(isAutoContextCompactionCli(cli), true);
  for (const cli of ["", "gemini", "dsh", "unknown"]) assert.equal(isAutoContextCompactionCli(cli), false);

  const codex = getContextCompactionCapability("codex");
  assert.equal(codex.supported, true);
  if (codex.supported) {
    assert.equal(codex.cli, "codex");
    assert.equal(codex.strategy.cli, "codex");
  }
  assert.deepEqual(getContextCompactionCapability("dsh"), {
    supported: false,
    cli: "dsh",
    reason: "not-implemented",
  });
});

test("OpenCode automatic compaction remains blocked when the injected host lacks interactive support", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps();
  const messages: string[] = [];
  deps.isInteractiveSupported = () => false;
  deps.appendSystemMessageForCli = (_cli, _sessionId, content) => messages.push(content);
  deps.getCliCommand = () => { throw new Error("must not prepare compaction without an interactive host"); };
  assert.equal(await runContextCompactionWithDeps(deps, { cli: "opencode", sessionId: "session-before" }), false);
  assert.deepEqual(messages, ["当前 CLI 不支持上下文压缩。"]);
  assert.deepEqual(calls.runStreamCalls, []);
});

test("OpenCode silent compaction rejects an unsupported interactive host without a transcript message", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps();
  let cliCommandCalls = 0;
  deps.isInteractiveSupported = (cli) => cli !== "opencode";
  deps.getCliCommand = () => {
    cliCommandCalls += 1;
    return "opencode";
  };

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "opencode",
    sessionId: "session-before",
    silent: true,
  });

  assert.equal(compacted, false);
  assert.deepEqual(calls.runStreamCalls, []);
  assert.equal(cliCommandCalls, 0);
  assert.deepEqual(calls.prepareProfiles, []);
  assert.deepEqual(calls.appendSystemMessagesForCli, []);
  assert.deepEqual(calls.appendSystemMessages, []);
});

for (const { silent, state } of [
  { silent: false, state: "accepted" },
  { silent: true, state: "accepted" },
  { silent: true, state: "already_running" },
] as const) {
  test(`ZCode ${silent ? "automatic" : "manual"} compaction resumes before compacting and publishes final usage (${state})`, async () => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const { deps, calls } = createSilentCodexCompactionDeps();
    const events: string[] = [];
    const messages: unknown[] = [];
    let finishCompaction!: () => void;
    const completed = new Promise<void>((resolve) => { finishCompaction = resolve; });
    deps.getCurrentCli = () => "zcode";
    deps.getCliCommand = () => "zcode";
    deps.resolveInteractiveMappedId = () => "sess_zcode";
    deps.interactiveRunnerManager.beginActiveRun = (cli, sessionId) => { events.push(`begin:${cli}:${sessionId}`); };
    deps.interactiveRunnerManager.endActiveRun = (cli, sessionId) => { events.push(`end:${cli}:${sessionId}`); };
    deps.upsertInteractiveMapping = (cli, sessionId, mappedId) => { events.push(`map:${cli}:${sessionId}:${mappedId}`); };
    deps.sendPanelMessage = (message) => { events.push("panel"); messages.push(message); };
    deps.interactiveRunnerManager.getOrCreateZcodeRunner = (options) => {
      assert.equal(options.localSessionId, "sess_zcode");
      return {
        start: async () => { events.push("resume"); },
        compact: async () => {
          events.push("compact");
          await completed;
          return { state, usage: { tokensInContextWindow: 7733, modelContextWindow: 200000 } };
        },
        cancelTurn: () => {},
      } as never;
    };
    const compacting = runContextCompactionWithDeps(deps, { silent });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(events, ["begin:zcode:session-1", "resume", "compact"]);
    assert.equal(calls.appendSystemMessage, 0);
    assert.equal(calls.sendRunStatuses.some((status) => status.status === "end"), false);
    finishCompaction();
    assert.equal(await compacting, true);
    assert.deepEqual(events, [
      "begin:zcode:session-1", "resume", "compact", "map:zcode:session-1:sess_zcode", "panel", "end:zcode:session-1",
    ]);
    assert.equal(calls.appendSystemMessage, 1);
    assert.deepEqual(messages, [{
      type: "contextTokenUsage", tabId: "tab-1", tokensInContextWindow: 7733,
      modelContextWindow: 200000, contextWindowSource: "zcode-projection",
    }]);
    assert.deepEqual(calls.sendRunStatuses.map((status) => status.status), ["start", "end"]);
  });
}

function createStrategySelectionDeps(options: StrategySelectionOptions = {}) {
  const cli = options.cli ?? "codex";
  let activeRunId: string | undefined;
  const tabRuns = new Map<string, { runId: string; runRevision: object }>();
  let activeStop: (() => void) | null = null;
  const currentSessionId = Object.prototype.hasOwnProperty.call(options, "currentSessionId")
    ? options.currentSessionId ?? null
    : "session-1";
  const mappedId = Object.prototype.hasOwnProperty.call(options, "mappedId")
    ? options.mappedId ?? null
    : "mapped-1";
  const selectedModel = Object.prototype.hasOwnProperty.call(options, "selectedModel")
    ? options.selectedModel ?? null
    : " gpt-5 ";
  const configId = Object.prototype.hasOwnProperty.call(options, "configId")
    ? options.configId ?? null
    : " config-codex ";
  const calls = {
    events: [] as string[],
    codexRunnerOptions: [] as Array<Parameters<ContextCompactionRunDeps["interactiveRunnerManager"]["getOrCreateCodexRunner"]>[0]>,
    claudeRunnerOptions: [] as Array<Parameters<ContextCompactionRunDeps["interactiveRunnerManager"]["getOrCreateClaudeRunner"]>[0]>,
    grokRunnerOptions: [] as Array<Parameters<ContextCompactionRunDeps["interactiveRunnerManager"]["getOrCreateGrokRunner"]>[0]>,
    grokDisposed: 0,
    setRunnerCalls: [] as Array<{
      cli: CliName;
      sessionId: string;
      thinkingMode: ThinkingMode;
      interactiveMode: InteractiveMode;
      model: string | null;
      extra?: Parameters<ContextCompactionRunDeps["interactiveRunnerManager"]["setRunner"]>[6];
    }>,
    mappings: [] as Array<{
      cli: CliName;
      localSessionId: string;
      mappedSessionId: string;
      options?: Parameters<ContextCompactionRunDeps["upsertInteractiveMapping"]>[3];
    }>,
    systemMessages: [] as string[],
    systemMessagesForCli: [] as string[],
    processTitles: [] as string[],
    runStreamPrompts: [] as string[],
    sendRunStatuses: [] as Array<{ status: "start" | "end" | "error" | "stopped"; activity?: "contextCompaction" }>,
    appendCompletionStatuses: [] as string[],
    clearActiveRun: 0,
  };

  const deps: ContextCompactionRunDeps = {
    getCurrentCli: () => cli,
    getActiveConversationTabId: () => "tab-1",
    isInteractiveSupported: () => true,
    appendSystemMessageForCli: (_targetCli, _sessionId, content) => {
      calls.systemMessagesForCli.push(content);
    },
    getCurrentSessionId: () => currentSessionId,
    hasActiveProcessOrInteractiveStop: () => false,
    resolveInteractiveSessionForResume: async () => Object.prototype.hasOwnProperty.call(options, "resolvedSessionId")
      ? options.resolvedSessionId
      : currentSessionId,
    resolveWorkspaceCwd: () => "/workspace",
    getActiveConfigIdForCli: () => configId,
    getSelectedCliModel: () => selectedModel,
    getEffectiveThinkingMode: () => "medium" as ThinkingMode,
    getWorkspaceInteractiveMode: () => "coding" as InteractiveMode,
    applyThinkingWorkspaceFiles: () => {},
    getEffectiveCliArgs: () => [],
    getCliCommand: () => cli,
    resolveClaudeInteractiveEntrypoint: () => undefined,
    logCliStartup: () => {},
    loadSessionMessages: () => [],
    createMessageId: () => "run-strategy",
    beginActiveRunState: ({ runId, tabId }) => {
      activeRunId = runId;
      if (tabId) tabRuns.set(tabId, { runId, runRevision: {} });
    },
    getActiveRunId: () => activeRunId,
    getContextCompactionTabState: (tabId) => ({
      cli,
      sessionId: currentSessionId,
      runId: tabRuns.get(tabId)?.runId,
      runRevision: tabRuns.get(tabId)?.runRevision ?? tabRuns,
    }),
    setActiveInteractiveStop: (stop) => {
      activeStop = stop;
    },
    isActiveInteractiveStop: (stop) => activeStop === stop,
    appendStopMessageToStore: () => {},
    killActiveProcess: () => {},
    sendRunStatus: (status, _message, statusOptions) => {
      calls.sendRunStatuses.push({ status, activity: statusOptions?.activity });
    },
    appendCompletionMessage: (status) => {
      calls.appendCompletionStatuses.push(status);
    },
    persistActiveMessages: () => {},
    clearActiveRun: () => {
      calls.clearActiveRun += 1;
      activeRunId = undefined;
    },
    interactiveRunnerManager: {
      beginActiveRun: (targetCli, sessionId) => {
        calls.events.push(`begin:${targetCli}:${sessionId}`);
      },
      endActiveRun: (targetCli, sessionId) => {
        calls.events.push(`end:${targetCli}:${sessionId}`);
      },
      getOrCreateCodexRunner: (runnerOptions) => {
        calls.codexRunnerOptions.push(runnerOptions);
        return {
          compactThread: () => {
            calls.events.push("compact-thread");
            if (options.compactThread) {
              return options.compactThread();
            }
            return Promise.resolve({ compacted: true, threadId: "thread-after-compact" });
          },
          stopAndRebuild: () => {},
        } as never;
      },
      getOrCreateKimiCodeRunner: () => { throw new Error("Unexpected Kimi runner"); },
      hasKimiCodeRunner: () => true,
      getOrCreateClaudeRunner: (runnerOptions) => {
        calls.claudeRunnerOptions.push(runnerOptions);
        return {
          compactSession: async () => {
            calls.events.push("compact-session");
            if (options.compactSession) {
              return options.compactSession();
            }
            return {
              compacted: true,
              sessionId: "claude-after",
              previousSessionId: "claude-before",
            };
          },
          stopAndRebuild: () => {},
          runForText: async () => ({ sessionId: mappedId, text: "summary" }),
          runStreamed: async () => {},
          getSessionId: () => mappedId,
          dispose: () => {},
        } as never;
      },
      getOrCreateGrokRunner: (runnerOptions) => {
        calls.grokRunnerOptions.push(runnerOptions);
        return {
          compactSession: async () => {
            calls.events.push("grok-compact-session");
            return options.grokCompactSession?.() ?? {
              compacted: true,
              sessionId: runnerOptions.localSessionId,
              tokensBefore: 8000,
              tokensAfter: 2000,
            };
          },
          dispose: () => { calls.grokDisposed += 1; },
        } as never;
      },
      waitForPendingDisposal: async () => {},
      hasZcodeRunner: () => true,
      getOrCreateZcodeRunner: () => {
        throw new Error("ZCode runner should not be used in this test");
      },
      setRunner: (targetCli, sessionId, _runner, thinkingMode, interactiveMode, model, extra) => {
        calls.events.push(`set-runner:${targetCli}:${sessionId}`);
        calls.setRunnerCalls.push({ cli: targetCli, sessionId, thinkingMode, interactiveMode, model, extra });
      },
    },
    resolveInteractiveMappedId: () => mappedId,
    appendSystemMessage: (content) => {
      calls.systemMessages.push(content);
    },
    upsertInteractiveMapping: (targetCli, localSessionId, mappedSessionId, mappingOptions) => {
      calls.events.push(`map:${targetCli}:${localSessionId}:${mappedSessionId}`);
      calls.mappings.push({ cli: targetCli, localSessionId, mappedSessionId, options: mappingOptions });
    },
    sendRawStreamDelta: () => {},
    sendPanelMessage: () => {},
    updateProcessTitle: (targetCli, sessionId) => {
      calls.processTitles.push(`${targetCli}:${sessionId}`);
    },
    appendTraceMessage: () => {},
    prepareGeminiRunProfile: (model) => ({ runtimeModel: model }),
    setActiveProcess: () => {},
    appendAssistantChunk: () => {},
    adoptSessionId: () => {},
    runCliStream: ((_targetCli, prompt) => {
      calls.runStreamPrompts.push(prompt);
      return { pid: 1, resolvedCommand: cli, kill: () => true };
    }) as NonNullable<ContextCompactionRunDeps["runCliStream"]>,
  };

  return { deps, calls };
}

for (const silent of [false, true]) {
  test(`Kimi ${silent ? "automatic" : "manual"} compaction preserves launch, original mapping and usage destination`, async () => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const mappedSessionId = "session_native_kimi";
    const { deps, calls } = createStrategySelectionDeps({ cli: "kimi-code", mappedId: mappedSessionId });
    const messages: unknown[] = [];
    let handlers!: import("../../interactive/kimiRunner").KimiStreamHandlers;
    let finish!: (result: import("../../interactive/kimiRunner").KimiCompactionResult) => void;
    deps.resolveKimiModelWireForRun = async () => "kimi-alias";
    deps.readRuntimeConfigFingerprint = async () => "snapshot-fingerprint";
    deps.prepareKimiInteractiveLaunch = async (input) => {
      assert.equal(input.selectedModel, "kimi-alias");
      return { agentArgs: ["--region", "cn"], env: { KIMI_CODE_HOME: "/isolated/kimi" }, modeId: "yolo", modelAlias: "kimi-alias", thinkingValue: "high" };
    };
    deps.sendPanelMessage = (message) => { messages.push(message); };
    deps.interactiveRunnerManager.getOrCreateKimiCodeRunner = (options) => {
      assert.equal(options.localSessionId, mappedSessionId);
      assert.equal(options.configFingerprint, "snapshot-fingerprint");
      assert.equal(options.env?.KIMI_CODE_HOME, "/isolated/kimi");
      assert.deepEqual(options.agentArgs, ["--region", "cn"]);
      assert.equal(options.modeId, "yolo");
      assert.equal(options.thinkingValue, "high");
      return {
        compactSession: (received: typeof handlers) => {
          handlers = received;
          return new Promise((resolve) => { finish = resolve; });
        },
        cancelTurn: () => {},
      } as never;
    };
    const compacting = runContextCompactionWithDeps(deps, { silent, tabId: "tab-kimi" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls.mappings, []);
    assert.deepEqual(calls.sendRunStatuses.map((status) => status.status), ["start"]);
    finish({ compacted: true, sessionId: mappedSessionId });
    assert.equal(await compacting, true);
    assert.deepEqual(calls.systemMessages, [`Kimi Code 当前会话上下文压缩已完成：${mappedSessionId}`]);
    deps.beginActiveRunState({ runId: "different-tab-run", cli: "codex", sessionId: "other-session", tabId: "other-tab", messageTarget: [] });
    handlers.onTokenUsageUpdate?.({ tokensInContextWindow: 999, modelContextWindow: 262144 });
    assert.deepEqual(messages, [{ type: "contextTokenUsage", tabId: "tab-kimi", tokensInContextWindow: 999, modelContextWindow: 262144, contextWindowSource: "kimi-config-window" }]);
    assert.deepEqual(calls.mappings, [{ cli: "kimi-code", localSessionId: "session-1", mappedSessionId, options: undefined }]);
    assert.deepEqual(calls.runStreamPrompts, []);
  });
}

for (const isolated of [false, true]) {
  for (const boundary of ["other-tab", "cli", "session", "cleared", "closed", "run", "settled-run", "mapping", "runner", "missing-port"] as const) {
    test(`Kimi ${isolated ? "isolated" : "primary"} compaction checks current tab ownership after ${boundary}`, async () => {
      const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
      const { createIsolatedContextCompactionDeps } = require("../../extensionHost/isolatedContextCompaction") as typeof import("../../extensionHost/isolatedContextCompaction");
      const { deps: base, calls } = createStrategySelectionDeps({ cli: "kimi-code", mappedId: "session_kimi" });
      let currentTab: (NonNullable<ReturnType<NonNullable<ContextCompactionRunDeps["getContextCompactionTabState"]>>> & {
        sessionIdByCli: { "kimi-code": string };
      }) | undefined = {
        cli: "kimi-code", sessionId: "session-1", runId: undefined, runRevision: {},
        sessionIdByCli: { "kimi-code": "session-1" },
      };
      const oldSessionRefs = currentTab.sessionIdByCli;
      let currentMapping = "session_kimi";
      let runnerOwned = true;
      let handlers!: import("../../interactive/kimiRunner").KimiStreamHandlers;
      let finish!: (result: import("../../interactive/kimiRunner").KimiCompactionResult) => void;
      const messages: unknown[] = [];
      const runner = {
        compactSession: (received: typeof handlers) => {
          handlers = received;
          return new Promise((resolve) => { finish = resolve; });
        },
        cancelTurn: () => {},
      };
      base.getContextCompactionTabState = (tabId) => {
        assert.equal(tabId, "tab-kimi");
        return currentTab ? { ...currentTab } : undefined;
      };
      base.resolveInteractiveMappedId = (_cli, sessionId) => {
        assert.equal(sessionId, "session-1");
        return currentMapping;
      };
      base.interactiveRunnerManager.getOrCreateKimiCodeRunner = () => runner as never;
      base.interactiveRunnerManager.hasKimiCodeRunner = (sessionId, candidate) => {
        assert.equal(sessionId, "session-1");
        assert.equal(candidate, runner);
        return runnerOwned;
      };
      base.prepareKimiInteractiveLaunch = async () => ({ agentArgs: [], env: {}, modeId: "yolo", modelAlias: null, thinkingValue: null });
      base.sendPanelMessage = (message) => { messages.push(message); };
      const deps = isolated ? createIsolatedContextCompactionDeps(base, {
        saveMessages: () => {}, publishMessage: () => {},
        publishPanelMessage: (message) => { messages.push(message); }, sendRunStatus: () => {},
      }) : base;
      const compacting = runContextCompactionWithDeps(deps, { tabId: "tab-kimi" });
      await new Promise<void>((resolve) => setImmediate(resolve));
      finish({ compacted: true, sessionId: "session_kimi" });
      assert.equal(await compacting, true);
      handlers.onTokenUsageUpdate?.({ tokensInContextWindow: 100, modelContextWindow: 262144 });
      assert.deepEqual(messages, [{
        type: "contextTokenUsage", tabId: "tab-kimi", tokensInContextWindow: 100,
        modelContextWindow: 262144, contextWindowSource: "kimi-config-window",
      }]);
      if (boundary === "other-tab") base.beginActiveRunState({ runId: "other-run", cli: "codex", sessionId: "other-session", tabId: "other-tab", messageTarget: [] });
      if (boundary === "cli") currentTab.cli = "codex";
      if (boundary === "session") currentTab.sessionId = "replacement-session";
      if (boundary === "cleared") currentTab.sessionId = null;
      if (boundary === "run") currentTab.runId = "replacement-run";
      if (boundary === "settled-run") {
        currentTab.runRevision = {};
        currentTab.runId = undefined;
      }
      if (boundary === "closed") currentTab = undefined;
      if (boundary === "mapping") currentMapping = "session_replaced";
      if (boundary === "runner") runnerOwned = false;
      if (boundary === "missing-port") deps.getContextCompactionTabState = undefined;
      assert.equal(oldSessionRefs["kimi-code"], "session-1");
      assert.equal(base.resolveInteractiveMappedId("kimi-code", "session-1"), boundary === "mapping" ? "session_replaced" : "session_kimi");
      handlers.onTokenUsageUpdate?.({ tokensInContextWindow: 200, modelContextWindow: 262144 });
      assert.equal(messages.length, boundary === "other-tab" ? 2 : 1);
      if (boundary === "other-tab") assert.deepEqual(messages[1], {
        type: "contextTokenUsage", tabId: "tab-kimi", tokensInContextWindow: 200,
        modelContextWindow: 262144, contextWindowSource: "kimi-config-window",
      });
      assert.equal(calls.mappings.length, 1);
    });
  }
}

for (const isolated of [false, true]) {
  test(`Kimi ${isolated ? "isolated" : "primary"} compaction does not write mappings after its tab is rebound mid-operation`, async () => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const { createIsolatedContextCompactionDeps } = require("../../extensionHost/isolatedContextCompaction") as typeof import("../../extensionHost/isolatedContextCompaction");
    const { deps: base, calls } = createStrategySelectionDeps({ cli: "kimi-code", mappedId: "session_kimi" });
    let finish!: (result: import("../../interactive/kimiRunner").KimiCompactionResult) => void;
    let handlers!: import("../../interactive/kimiRunner").KimiStreamHandlers;
    const tabState = { cli: "kimi-code" as CliName, sessionId: "session-1", runId: undefined, runRevision: {} };
    const messages: unknown[] = [];
    base.getContextCompactionTabState = () => ({ ...tabState });
    base.prepareKimiInteractiveLaunch = async () => ({ agentArgs: [], env: {}, modeId: "yolo", modelAlias: null, thinkingValue: null });
    base.interactiveRunnerManager.getOrCreateKimiCodeRunner = () => ({
      compactSession: (received: typeof handlers) => {
        calls.events.push("kimi-compact-session");
        handlers = received;
        return new Promise((resolve) => { finish = resolve; });
      },
      cancelTurn: () => {},
    }) as never;
    base.sendPanelMessage = (message) => { messages.push(message); };
    const deps = isolated ? createIsolatedContextCompactionDeps(base, {
      saveMessages: () => {}, publishMessage: () => {}, sendRunStatus: () => {},
      publishPanelMessage: (message) => { messages.push(message); },
    }) : base;
    const compacting = runContextCompactionWithDeps(deps);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls.events, ["begin:kimi-code:session-1", "kimi-compact-session"]);
    tabState.sessionId = "replacement-session";
    finish({ compacted: true, sessionId: "session_kimi" });
    assert.equal(await compacting, false);
    assert.deepEqual(calls.events, ["begin:kimi-code:session-1", "kimi-compact-session", "end:kimi-code:session-1"]);
    tabState.sessionId = "session-1";
    handlers.onTokenUsageUpdate?.({ tokensInContextWindow: 1, modelContextWindow: 262144 });
    assert.equal(base.resolveInteractiveMappedId("kimi-code", "session-1"), "session_kimi");
    assert.deepEqual(calls.mappings, []);
    assert.deepEqual(messages, []);
  });
}

for (const isolated of [false, true]) for (const ending of ["stop", "timeout", "exit", "wrong-session", "missing-session"] as const) {
  test(`Kimi ${isolated ? "isolated" : "primary"} compaction never writes a successful mapping after ${ending}`, async () => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const { deps, calls } = createStrategySelectionDeps({ cli: "kimi-code", mappedId: ending === "missing-session" ? null : "session_kimi" });
    let finish!: (result: import("../../interactive/kimiRunner").KimiCompactionResult) => void;
    let handlers!: import("../../interactive/kimiRunner").KimiStreamHandlers;
    let stopped = 0;
    const messages: unknown[] = [];
    deps.sendPanelMessage = (message) => { messages.push(message); };
    deps.prepareKimiInteractiveLaunch = async () => ({ agentArgs: [], env: {}, modeId: "yolo", modelAlias: null, thinkingValue: null });
    deps.interactiveRunnerManager.getOrCreateKimiCodeRunner = () => ({
      compactSession: (received: typeof handlers) => {
        handlers = received;
        if (ending === "exit") return Promise.reject(new Error("process exited"));
        if (ending === "wrong-session") return Promise.resolve({ compacted: true, sessionId: "session_other" });
        return new Promise((resolve) => { finish = resolve; });
      },
      cancelTurn: () => { stopped += 1; finish({ compacted: true, sessionId: "session_kimi" }); },
      dispose: () => {},
    }) as never;
    const { createIsolatedContextCompactionDeps } = require("../../extensionHost/isolatedContextCompaction") as typeof import("../../extensionHost/isolatedContextCompaction");
    const runDeps = isolated ? createIsolatedContextCompactionDeps(deps, {
      saveMessages: () => {}, publishMessage: () => {},
      publishPanelMessage: (message) => { messages.push(message); },
      sendRunStatus: (_tabId, status, message, options) => deps.sendRunStatus(status, message, options),
    }) : deps;
    let stop!: () => void;
    const compacting = runContextCompactionWithDeps(runDeps, { timeoutMs: 30, onStopReady: (received) => { stop = received; } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (ending === "stop") stop();
    assert.equal(await compacting, false);
    handlers?.onTokenUsageUpdate?.({ tokensInContextWindow: 1, modelContextWindow: 262144 });
    assert.deepEqual(calls.mappings, []);
    if (ending === "stop" || ending === "timeout") {
      assert.deepEqual(calls.systemMessages, []);
      assert.deepEqual(calls.sendRunStatuses.map((status) => status.status), ["start", "stopped"]);
    }
    assert.deepEqual(messages, []);
    if (ending === "stop" || ending === "timeout") assert.equal(stopped, 1);
  });
}

test("context compaction strategy registry selects Codex and preserves selection lifecycle", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "codex" });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "codex",
    tabId: "tab-1",
    sessionId: "session-1",
  });

  assert.equal(compacted, true);
  assert.deepEqual(calls.events, [
    "begin:codex:session-1",
    "compact-thread",
    "map:codex:session-1:thread-after-compact",
    "set-runner:codex:session-1",
    "end:codex:session-1",
  ]);
  assert.equal(calls.claudeRunnerOptions.length, 0);
  assert.deepEqual(calls.runStreamPrompts, []);
  assert.deepEqual(calls.codexRunnerOptions, [{
    sessionId: "session-1",
    threadId: "mapped-1",
    command: "codex",
    args: [],
    cwd: "/workspace",
    thinkingMode: "medium",
    interactiveMode: "coding",
    model: "gpt-5",
    configId: "config-codex",
  }]);
  assert.deepEqual(calls.mappings, [{
    cli: "codex",
    localSessionId: "session-1",
    mappedSessionId: "thread-after-compact",
    options: {
      freezePrevious: "mapped-1",
      codexSelection: { configId: "config-codex", model: "gpt-5" },
    },
  }]);
  assert.deepEqual(calls.setRunnerCalls, [{
    cli: "codex",
    sessionId: "session-1",
    thinkingMode: "medium",
    interactiveMode: "coding",
    model: "gpt-5",
    extra: { configId: "config-codex", command: "codex", args: [], cwd: "/workspace" },
  }]);
  assert.deepEqual(calls.systemMessages, ["Codex 当前线程上下文压缩已完成：thread-after-compact"]);
  assert.deepEqual(calls.sendRunStatuses, [
    { status: "start", activity: "contextCompaction" },
    { status: "end", activity: undefined },
  ]);
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
  assert.equal(calls.clearActiveRun, 1);
});

test("context compaction strategy registry selects Claude native compaction", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "claude" });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "claude",
    tabId: "tab-claude",
    sessionId: "session-1",
  });

  assert.equal(compacted, true);
  assert.deepEqual(calls.events, [
    "begin:claude:session-1",
    "compact-session",
    "end:claude:session-1",
    "map:claude:session-1:claude-after",
    "set-runner:claude:session-1",
  ]);
  assert.equal(calls.codexRunnerOptions.length, 0);
  assert.deepEqual(calls.runStreamPrompts, []);
  assert.equal(calls.claudeRunnerOptions.length, 1);
  assert.equal(calls.claudeRunnerOptions[0]?.sessionId, "session-1");
  assert.equal(calls.claudeRunnerOptions[0]?.mappedSessionId, "mapped-1");
  assert.equal(calls.claudeRunnerOptions[0]?.model, " gpt-5 ");
  assert.equal(calls.claudeRunnerOptions[0]?.entrypoint, undefined);
  assert.deepEqual(calls.mappings, [{
    cli: "claude",
    localSessionId: "session-1",
    mappedSessionId: "claude-after",
    options: { freezePrevious: "claude-before" },
  }]);
  assert.deepEqual(calls.setRunnerCalls, [{
    cli: "claude",
    sessionId: "session-1",
    thinkingMode: "medium",
    interactiveMode: "coding",
    model: " gpt-5 ",
    extra: undefined,
  }]);
  assert.deepEqual(calls.processTitles, ["claude:claude-after"]);
  assert.deepEqual(calls.systemMessages, ["Claude 上下文压缩已完成：claude-before -> claude-after"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
});

test("Claude fallback releases native compact and summary before entering the new session", async (t) => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { ClaudeInteractiveRunner } = require("../../interactive/claudeRunner") as typeof import("../../interactive/claudeRunner");
  const { deps, calls } = createStrategySelectionDeps({
    cli: "claude",
    compactSession: async () => { throw new Error("unknown slash command /compact"); },
  });
  const getOriginalRunner = deps.interactiveRunnerManager.getOrCreateClaudeRunner;
  deps.interactiveRunnerManager.getOrCreateClaudeRunner = (options) => {
    const runner = getOriginalRunner(options);
    runner.runForText = async () => {
      calls.events.push("summarize");
      return { sessionId: "mapped-1", text: "test summary" };
    };
    runner.dispose = () => { calls.events.push("dispose-original"); };
    return runner;
  };
  t.mock.method(ClaudeInteractiveRunner.prototype, "runStreamed", async function (
    this: InstanceType<typeof ClaudeInteractiveRunner>,
    prompt: string,
    handlers: Parameters<InstanceType<typeof ClaudeInteractiveRunner>["runStreamed"]>[1]
  ) {
    calls.events.push("bootstrap");
    assert.equal(this.getSessionId(), null);
    assert.match(prompt, /test summary/);
    handlers.onSessionId?.("claude-after-fallback");
  });
  deps.appendTraceMessage = (content) => { calls.events.push(`trace:${content}`); };

  assert.equal(await runContextCompactionWithDeps(deps), true);
  assert.deepEqual(calls.events, [
    "begin:claude:session-1", "compact-session", "end:claude:session-1",
    "begin:claude:session-1", "summarize", "end:claude:session-1", "dispose-original",
    "begin:claude:session-1", "bootstrap", "map:claude:session-1:claude-after-fallback", "trace:test summary",
    "set-runner:claude:session-1", "end:claude:session-1",
  ]);
  assert.deepEqual(calls.mappings[0]?.options, { freezePrevious: "mapped-1" });
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
});

test("Codex strategy returns false when the mapped thread is missing", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "codex", mappedId: null });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "codex",
    tabId: "tab-1",
    sessionId: "session-1",
  });

  assert.equal(compacted, false);
  assert.deepEqual(calls.events, []);
  assert.deepEqual(calls.codexRunnerOptions, []);
  assert.deepEqual(calls.systemMessages, ["当前会话尚未建立，无法压缩。"]);
  assert.deepEqual(calls.systemMessagesForCli, []);
  assert.deepEqual(calls.sendRunStatuses, [
    { status: "start", activity: "contextCompaction" },
    { status: "end", activity: undefined },
  ]);
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
  assert.equal(calls.clearActiveRun, 1);
});

test("Codex compaction preserves the runtime configuration fingerprint", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "codex" });
  deps.readRuntimeConfigFingerprint = async (cli, configId) => {
    assert.equal(cli, "codex");
    assert.equal(configId, "config-codex");
    return "current-fingerprint";
  };
  assert.equal(await runContextCompactionWithDeps(deps, { cli: "codex", tabId: "tab-1", sessionId: "session-1" }), true);
  assert.equal(calls.codexRunnerOptions[0]?.configFingerprint, "current-fingerprint");
  assert.equal(calls.setRunnerCalls[0]?.extra?.configFingerprint, "current-fingerprint");
});

test("stopping Codex compaction during preparation cannot acquire a replacement runner", { timeout: 2000 }, async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createSilentCodexCompactionDeps();
  let finishRead!: (value: string) => void;
  let readStarted!: () => void;
  const reading = new Promise<void>((resolve) => { readStarted = resolve; });
  deps.readRuntimeConfigFingerprint = () => {
    readStarted();
    return new Promise<string>((resolve) => { finishRead = resolve; });
  };
  let runnerAcquired = 0;
  deps.interactiveRunnerManager.getOrCreateCodexRunner = () => {
    runnerAcquired += 1;
    throw new Error("cancelled preparation acquired a replacement runner");
  };
  let stop!: () => void;
  const compacting = runContextCompactionWithDeps(deps, { silent: true, timeoutMs: 1000, onStopReady: (fn) => { stop = fn; } });
  await reading;
  stop();
  deps.beginActiveRunState({ runId: "replacement", cli: "codex", sessionId: "session-1", tabId: "tab-1", messageTarget: [] });
  finishRead("late-fingerprint");
  assert.equal(await compacting, false);
  assert.equal(runnerAcquired, 0);
  assert.equal(calls.stopAndRebuild, 0);
  assert.equal(deps.getActiveRunId(), "replacement");
});

test("Codex fingerprint reads respect the compaction timeout before creating a runner", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "codex" });
  deps.readRuntimeConfigFingerprint = () => new Promise<string>(() => undefined);
  assert.equal(await runContextCompactionWithDeps(deps, { cli: "codex", tabId: "tab-1", sessionId: "session-1", timeoutMs: 10 }), false);
  assert.equal(calls.codexRunnerOptions.length, 0);
});

test("context compaction does not select a strategy without a recoverable session", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({
    cli: "claude",
    resolvedSessionId: undefined,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "claude",
    tabId: "tab-claude",
    sessionId: "session-1",
  });

  assert.equal(compacted, false);
  assert.deepEqual(calls.events, []);
  assert.deepEqual(calls.claudeRunnerOptions, []);
  assert.deepEqual(calls.codexRunnerOptions, []);
  assert.deepEqual(calls.runStreamPrompts, []);
  assert.deepEqual(calls.systemMessages, []);
  assert.deepEqual(calls.systemMessagesForCli, []);
  assert.deepEqual(calls.sendRunStatuses, []);
  assert.equal(calls.clearActiveRun, 0);
});

for (const failure of ["synchronous throw", "asynchronous rejection"] as const) {
  test(`Codex strategy releases the runner before reporting a ${failure}`, async () => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const failCompaction = () => { throw new Error("codex compact failed"); };
    const { deps, calls } = createStrategySelectionDeps({
      cli: "codex",
      compactThread: failure === "synchronous throw" ? failCompaction : async () => failCompaction(),
    });
    const appendSystemMessage = deps.appendSystemMessage;
    deps.appendSystemMessage = (content) => {
      calls.events.push("message");
      appendSystemMessage(content);
    };

    assert.equal(await runContextCompactionWithDeps(deps), false);
    assert.deepEqual(calls.events, ["begin:codex:session-1", "compact-thread", "end:codex:session-1", "message"]);
    assert.deepEqual(calls.mappings, []);
    assert.deepEqual(calls.setRunnerCalls, []);
    assert.deepEqual(calls.systemMessages, ["上下文压缩失败（执行异常），未进行会话切换。"]);
    assert.deepEqual(calls.sendRunStatuses, [
      { status: "start", activity: "contextCompaction" },
      { status: "error", activity: undefined },
    ]);
    assert.deepEqual(calls.appendCompletionStatuses, ["error"]);
    assert.equal(calls.clearActiveRun, 1);
  });
}

test("Codex registration failure reaches orchestration without compacting or releasing", async (t) => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const logger = require("../../logger") as typeof import("../../logger");
  const { deps, calls } = createStrategySelectionDeps({ cli: "codex" });
  const beginActiveRun = deps.interactiveRunnerManager.beginActiveRun;
  const errorLog = t.mock.method(logger, "logError", async () => {});
  deps.interactiveRunnerManager.beginActiveRun = (cli, sessionId) => {
    beginActiveRun(cli, sessionId);
    throw new Error("registration failed");
  };

  assert.equal(await runContextCompactionWithDeps(deps), false);
  assert.deepEqual(calls.events, ["begin:codex:session-1"]);
  assert.equal(errorLog.mock.callCount(), 1);
  assert.equal(errorLog.mock.calls[0]?.arguments[0], "context-compact-command-failed");
  assert.equal((errorLog.mock.calls[0]?.arguments[1] as { error: string })?.error, "registration failed");
  assert.equal(calls.sendRunStatuses.at(-1)?.status, "error");
});

test("OpenCode strategy selection still runs native compact without runner fallback", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createOpenCodeCompactionDeps({
    stdout: `${JSON.stringify({ type: "assistant", sessionID: "session-after", text: "Compacted current session" })}\n`,
  });

  const compacted = await runContextCompactionWithDeps(deps, {
    cli: "opencode",
    tabId: "tab-opencode",
    sessionId: "session-before",
  });

  assert.equal(compacted, true);
  assert.equal(calls.runStreamCalls.length, 1);
  assert.equal(calls.runStreamCalls[0]?.prompt, "/compact");
  assert.equal(calls.runStreamCalls[0]?.sessionId, "session-before");
  assert.equal(calls.runStreamCalls[0]?.model, "primary/model");
  assert.deepEqual(calls.prepareProfiles, [{
    selectedModel: "stored/model",
    cwd: "/workspace",
    cli: "opencode",
  }]);
  assert.deepEqual(calls.adoptedSessions, [{ cli: "opencode", sessionId: "session-after", tabId: "tab-opencode" }]);
  assert.deepEqual(calls.appendSystemMessages, [
    "OpenCode context compaction completed for current session: session-after",
  ]);
  assert.deepEqual(calls.sendRunStatuses, ["start", "end"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
  assert.deepEqual(calls.activeProcessStates, ["set", "clear"]);
});

test("Grok compaction keeps the mapped session, selected model and silent status lifecycle", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "grok", selectedModel: "gpt-6.1-sol" });
  assert.equal(await runContextCompactionWithDeps(deps, { silent: true }), true);
  assert.deepEqual(calls.grokRunnerOptions, [{
    sessionId: "session-1", command: "grok", agentArgs: [], cwd: "/workspace",
    thinkingMode: "medium", interactiveMode: "coding", model: "gpt-6.1-sol", localSessionId: "mapped-1",
  }]);
  assert.deepEqual(calls.events, ["begin:grok:session-1", "grok-compact-session", "map:grok:session-1:mapped-1", "end:grok:session-1"]);
  assert.deepEqual(calls.mappings, [{ cli: "grok", localSessionId: "session-1", mappedSessionId: "mapped-1", options: undefined }]);
  assert.deepEqual(calls.sendRunStatuses, [{ status: "start", activity: "contextCompaction" }, { status: "end", activity: undefined }]);
  assert.deepEqual(calls.appendCompletionStatuses, []);
  assert.deepEqual(calls.codexRunnerOptions, []);
  assert.deepEqual(calls.claudeRunnerOptions, []);
});

test("silent Grok compaction keeps the main review route and the current configuration fingerprint", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "grok", selectedModel: "default-model" });
  deps.getActiveConfigIdForCli = () => "review-profile";
  deps.readReviewTurnSelection = (cli, session, configId) => {
    assert.deepEqual([cli, session, configId], ["grok", "session-1", "review-profile"]);
    return { model: "main-review-model", thinkingMode: "low" };
  };
  deps.readRuntimeConfigFingerprint = async (cli, configId, cwd) => {
    assert.deepEqual([cli, configId, cwd], ["grok", "review-profile", "/workspace"]);
    return "current-fingerprint";
  };
  assert.equal(await runContextCompactionWithDeps(deps, { silent: true }), true);
  assert.deepEqual(calls.grokRunnerOptions, [{
    sessionId: "session-1", configFingerprint: "current-fingerprint", command: "grok", agentArgs: [], cwd: "/workspace",
    thinkingMode: "low", interactiveMode: "coding", model: "main-review-model", localSessionId: "mapped-1",
  }]);
});

test("Grok manual compaction uses a real ACP session id without requiring a mapping", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "grok", currentSessionId: "real-acp-session", mappedId: null });
  assert.equal(await runContextCompactionWithDeps(deps), true);
  assert.equal(calls.grokRunnerOptions[0]?.localSessionId, "real-acp-session");
  assert.deepEqual(calls.systemMessages, ["Grok 当前会话上下文压缩已完成：real-acp-session"]);
  assert.deepEqual(calls.appendCompletionStatuses, ["end"]);
});

test("Grok compaction refuses an unmapped local-only session", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createStrategySelectionDeps({ cli: "grok", currentSessionId: "local_unestablished", mappedId: null });
  assert.equal(await runContextCompactionWithDeps(deps), false);
  assert.deepEqual(calls.grokRunnerOptions, []);
  assert.deepEqual(calls.mappings, []);
});

test("Grok compaction failures do not replace the original session mapping", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  for (const scenario of ["failed", "unconfirmed", "wrong-session"]) {
    const { deps, calls } = createStrategySelectionDeps({
      cli: "grok",
      grokCompactSession: async () => {
        if (scenario === "failed") throw new Error("native compaction failed");
        return { compacted: scenario !== "unconfirmed", sessionId: scenario === "wrong-session" ? "new-empty-session" : "mapped-1", tokensBefore: null, tokensAfter: null };
      },
    });
    assert.equal(await runContextCompactionWithDeps(deps), false);
    assert.deepEqual(calls.mappings, []);
    assert.equal(calls.sendRunStatuses.at(-1)?.status, "error");
    assert.equal(calls.events.at(-1), "end:grok:session-1");
  }
});

test("automatic Grok compaction times out, disposes its runner and ignores late completion", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  let complete!: (result: import("../../interactive/grokRunner").GrokCompactionResult) => void;
  const { deps, calls } = createStrategySelectionDeps({
    cli: "grok",
    grokCompactSession: () => new Promise((resolve) => { complete = resolve; }),
  });
  const getGrokRunner = deps.interactiveRunnerManager.getOrCreateGrokRunner;
  deps.interactiveRunnerManager.getOrCreateGrokRunner = (options) => {
    const runner = getGrokRunner(options);
    const dispose = runner.dispose.bind(runner);
    runner.dispose = () => { calls.events.push("dispose-grok"); dispose(); };
    return runner;
  };
  assert.equal(await runContextCompactionWithDeps(deps, { silent: true, timeoutMs: 10 }), false);
  complete({ compacted: true, sessionId: "mapped-1", tokensBefore: 8000, tokensAfter: 2000 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.grokDisposed, 1);
  assert.deepEqual(calls.events, ["begin:grok:session-1", "grok-compact-session", "dispose-grok", "end:grok:session-1"]);
  assert.deepEqual(calls.mappings, []);
  assert.deepEqual(calls.systemMessages, []);
  assert.deepEqual(calls.appendCompletionStatuses, []);
  assert.deepEqual(calls.sendRunStatuses, [{ status: "start", activity: "contextCompaction" }, { status: "stopped", activity: undefined }]);
  assert.equal(calls.clearActiveRun, 1);
});

test("DSH compaction uses the unsupported status and does not start a compact prompt", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createSilentCodexCompactionDeps();
  const messages: string[] = [];
  let began = 0;
  deps.isInteractiveSupported = () => true;
  deps.getCurrentCli = () => "dsh";
  deps.appendSystemMessageForCli = (_cli, _sessionId, content) => {
    messages.push(content);
  };
  deps.beginActiveRunState = () => {
    began += 1;
  };
  deps.getCliCommand = () => {
    throw new Error("must not prepare a DSH compact command");
  };
  assert.equal(await runContextCompactionWithDeps(deps, { cli: "dsh", sessionId: "local_1" }), false);
  assert.deepEqual(messages, ["当前 CLI 不支持上下文压缩。"]);
  assert.equal(began, 0);
  assert.deepEqual(calls.sendRunStatuses, []);
  messages.length = 0;
  assert.equal(await runContextCompactionWithDeps(deps, { cli: "dsh", silent: true }), false);
  assert.deepEqual(messages, []);
});

for (const silent of [false, true]) {
  test(`Pi native ${silent ? "automatic" : "manual"} compaction reaches its strategy from the normal entry point`, async (t) => {
    const { runContextCompactionWithDeps, isAutoContextCompactionCli } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const { deps, calls } = createSilentCodexCompactionDeps();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pi-compact-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const cwd = silent ? directory : process.cwd();
    const sessionPath = path.join(directory, "native.jsonl");
    fs.writeFileSync(sessionPath, JSON.stringify({ type: "session", cwd, id: "session-pi" }) + "\n");
    const runner = {
      status: { kind: "ready" as const },
      getState: async () => ({ sessionId: "session-pi", sessionFile: sessionPath, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }),
      compact: async () => { calls.piCompactionCalls += 1; return { compacted: true }; },
      getContextUsage: async () => null,
      abort: async () => undefined,
    };
    deps.getCurrentCli = () => "pi";
    deps.getActiveConfigIdForCli = () => "profile-pi";
    deps.getCliCommand = () => "pi";
    deps.resolveWorkspaceCwd = () => process.cwd();
    deps.resolveInteractiveSessionForResume = async () => assert.fail("Pi must reuse its current native session");
    const runRevision = {};
    deps.getContextCompactionTabState = () => ({ cli: "pi", sessionId: "session-pi", runId: deps.getActiveRunId(), runRevision });
    deps.resolveInteractiveMappedId = () => sessionPath;
    deps.interactiveRunnerManager.getPiRunner = (sessionId) => {
      assert.equal(sessionId, "session-pi");
      return runner as never;
    };

    assert.equal(isAutoContextCompactionCli("pi"), true);
    const options = silent ? { silent, piExecutionCwd: cwd } : { sessionId: "session-pi" };
    assert.equal(await runContextCompactionWithDeps(deps, options), true);
    assert.equal(calls.piCompactionCalls, 1);
    assert.deepEqual(calls.panelMessages.map((message) => (message as { tokensInContextWindow: number | null }).tokensInContextWindow), [null]);
    assert.match(calls.systemMessages[0], /压缩已完成/);
    assert.deepEqual(calls.sendRunStatuses.map((status) => status.status), ["start", "end"]);
  });
}

test("Pi manual compaction remains unavailable when its interactive host is unavailable", async () => {
  const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
  const { deps, calls } = createSilentCodexCompactionDeps();
  const messages: string[] = [];
  deps.isInteractiveSupported = () => false;
  deps.appendSystemMessageForCli = (_cli, _sessionId, content) => messages.push(content);
  deps.getCliCommand = () => { throw new Error("must not prepare Pi compact without an interactive host"); };

  assert.equal(await runContextCompactionWithDeps(deps, { cli: "pi", sessionId: "session-pi" }), false);
  assert.deepEqual(messages, ["当前 CLI 不支持上下文压缩。"]);
  assert.deepEqual(calls.sendRunStatuses, []);
});

for (const ending of ["release", "stop", "timeout", "replaced", "rejection"] as const) {
  test(`ZCode compaction uses the actual manager disposal barrier through ${ending}`, async () => {
    const { runContextCompactionWithDeps } = require("../../contextCompactionRunner") as typeof import("../../contextCompactionRunner");
    const f = managedZcodeFixture();
    let compacting: Promise<boolean> | undefined;
    try {
      const { deps, calls } = createSilentCodexCompactionDeps();
      deps.getCurrentCli = () => "zcode";
      deps.getCliCommand = () => "zcode";
      deps.resolveWorkspaceCwd = () => process.cwd();
      deps.resolveInteractiveMappedId = () => "sess_test";
      deps.interactiveRunnerManager = f.manager;
      const old = f.manager.getOrCreateZcodeRunner(f.options("before", "session-1"));
      if (ending === "rejection") old.dispose = () => Promise.reject(new Error("release failed"));
      else await old.start();
      let stop = () => {};
      compacting = runContextCompactionWithDeps(deps, {
        silent: true, ...(ending === "timeout" ? { timeoutMs: 20 } : {}),
        onStopReady: (fn) => { stop = fn; },
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(f.children.length, ending === "rejection" ? 0 : 1);
      if (ending === "rejection") {
        assert.equal(await compacting, false);
        return;
      }
      if (ending === "stop") stop();
      if (ending === "stop" || ending === "timeout") {
        assert.equal(await compacting, false, "stop/timeout settles while predecessor is still held");
        assert.deepEqual(calls.sendRunStatuses.map((s) => s.status), ["start", "stopped"]);
      }
      if (ending === "replaced") f.manager.getOrCreateZcodeRunner(f.options("replacement", "session-1"));
      f.children[0].emit("exit", 0);
      f.children[0].emit("close", 0);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(f.children.length, 1, "compaction cannot resume before EOF");
      f.children[0].stdout.end();
      assert.equal(await compacting, ending === "release");
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(f.children.length, ending === "release" ? 2 : 1);
      if (ending === "release") {
        assert.equal(f.children[1].requests[0].method, "session/resume");
        assert.equal(f.children[1].requests.filter((r) => r.method === "session/compact").length, 1);
      }
    } finally {
      await f.cleanup();
      await compacting;
    }
  });
}
