import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { CliName, InteractiveMode } from "../../cli/types";
import { createScheduledTaskExecutor } from "../../extensionHost/scheduledTaskExecution";
import { createScheduledTaskRecord } from "../../scheduledTaskStore";

type ExecutionDeps = Parameters<typeof createScheduledTaskExecutor>[0];

function scheduledTaskFixture(overrides: Partial<ExecutionDeps> = {}) {
  const events: string[] = [];
  const deps: ExecutionDeps = {
    getWorkspaceKey: () => "workspace",
    getWorkspaceInteractiveMode: () => "coding",
    readToolSettings: () => ({ loopEnabled: true, loopPlusEnabled: true }),
    getConversationTabById: (id) => ({ id, cli: "codex" }),
    getActiveConversationTabId: () => "previous",
    getActiveConversationTab: () => ({ id: "created" }),
    setActiveConversationTab: (id) => { events.push(`restore-tab:${id}`); },
    addConversationTab: (cli, sessionId) => { events.push(`add-tab:${cli}:${sessionId}`); },
    getCurrentCli: () => "grok",
    restoreCurrentCli: (cli) => { events.push(`restore-cli:${cli}`); },
    waitForConfiguration: async (cli) => { events.push(`wait:${cli}`); return true; },
    buildPromptWithAutoContext: (prompt) => {
      events.push("context");
      return { modelPrompt: `context: ${prompt}`, contextTags: ["tag"] };
    },
    injectLongTermMemory: (_displayPrompt, modelPrompt) => {
      events.push("memory");
      return `memory: ${modelPrompt}`;
    },
    resolveCodexImagePathsForPrompt: async () => { events.push("images"); return ["image.png"]; },
    getActiveConfigIdForCli: (cli) => `${cli}-current`,
    getSelectedCliModel: (_cli, configId) => `${configId}-model`,
    getSelectedLoopCliModel: (_cli, role, configId) => `${configId}-${role}`,
    resolvePromptRunTarget: (tabId) => ({ tabId, cli: "codex", sessionId: null }),
    preloadUserMessageForPrompt: (input, target, messageId) => {
      events.push(`preload:${target.tabId}:${messageId}`);
      return { ...input, preloadedUserMessageId: "preloaded" };
    },
    schedulingModeForInteractiveMode: (mode) => mode === "loop_plus" ? "event_driven" : undefined,
    runPrompt: async (_input, options) => { events.push("vibe"); options.onTaskHandoff(); },
    runLoopPrompt: async (_input, options) => { events.push("loop"); options.onTaskStarted(); },
    ...overrides,
  };
  return { execute: createScheduledTaskExecutor(deps), events };
}

function scheduledTask(interactiveMode?: InteractiveMode, cli: CliName = "codex") {
  return createScheduledTaskRecord({
    id: "scheduled", scheduledAt: 200, prompt: "执行", cli, tabId: "tab", workspaceKey: "workspace",
    interactiveMode, model: "old-model", loopMainModel: "old-main", loopSubtaskCli: "grok",
    loopSubtaskConfigId: "old-profile", loopSubtaskModel: "old-subtask",
  }, 100);
}

test("scheduled tasks use their saved mode and current CLI profiles and models", async () => {
  for (const mode of ["coding", "loop", "loop_plus", undefined] as const) {
    const dispatches: unknown[] = [];
    const record = scheduledTaskFixture({
      getWorkspaceInteractiveMode: () => "loop_plus",
      runPrompt: async (input, options) => {
        options.onTaskHandoff();
        dispatches.push({ input, options: { targetTabId: options.targetTabId }, route: "vibe" });
      },
      runLoopPrompt: async (input, options) => {
        options.onTaskStarted();
        const { onTaskStarted: _onTaskStarted, ...dispatchOptions } = options;
        dispatches.push({ input, options: dispatchOptions, route: "loop" });
      },
    });
    assert.equal(await record.execute(scheduledTask(mode)), "handed-off");
    const route = mode === "coding" ? "vibe" : "loop";
    const options = route === "vibe" ? { targetTabId: "tab" } : {
      targetTabId: "tab", resumeTaskId: null, resumeRequested: false,
      ...(mode !== "loop" ? { schedulingMode: "event_driven" } : {}),
    };
    assert.deepEqual(dispatches, [{
      route, options,
      input: {
        displayPrompt: "执行", modelPrompt: "memory: context: 执行", contextTags: ["tag"],
        model: "codex-current-model", loopMainModel: "codex-current-main",
        loopSubtaskModel: "grok-current-subtask", loopSubtaskCli: "grok", loopSubtaskConfigId: "grok-current",
        imagePaths: ["image.png"], throwOnError: true, preloadedUserMessageId: "preloaded",
      },
    }]);
  }
});

test("scheduled execution creates a CLI-matched tab and restores the prior tab and CLI before dispatch", async () => {
  const task = scheduledTask("coding", "grok");
  task.attachments = [{ name: "attachment.txt", path: String.raw`C:\with space\a"b.txt` }];
  const fixture = scheduledTaskFixture({
    runPrompt: async (input, options) => {
      assert.equal(options.targetTabId, "created");
      options.onTaskHandoff();
      assert.equal(input.displayPrompt, '执行\n\n@"C:/with space/a\\"b.txt"');
      assert.equal(input.imagePaths, undefined);
      assert.equal(input.preloadedUserMessageId, "preloaded");
    },
  });
  assert.equal(await fixture.execute(task), "handed-off");
  assert.deepEqual(fixture.events, [
    "add-tab:grok:null", "restore-tab:previous", "restore-cli:grok", "wait:grok", "context", "memory",
    "preload:created:scheduled-task:scheduled",
  ]);
});

test("scheduled execution rejects a switched workspace, retired mode and disabled modes before side effects", async () => {
  for (const mode of ["loop", "loop_plus", "department"] as const) {
    const fixture = scheduledTaskFixture({
      readToolSettings: () => ({ loopEnabled: false, loopPlusEnabled: false }),
    });
    await assert.rejects(fixture.execute({ ...scheduledTask(mode), workspaceKey: "old-workspace" }), /workspace is no longer active/);
    await assert.rejects(fixture.execute(scheduledTask(mode)), mode === "department" ? /已退役/ : /已在工具设置中关闭/);
    assert.deepEqual(fixture.events, []);
  }
});

test("scheduled execution waits for configuration and rechecks mode after both wait and preload", async () => {
  const rejected = scheduledTaskFixture({ waitForConfiguration: async () => false });
  await assert.rejects(rejected.execute(scheduledTask("loop_plus")), /配置应用失败/);
  assert.deepEqual(rejected.events, []);

  let enabled = true;
  const changedWhileWaiting = scheduledTaskFixture({
    readToolSettings: () => ({ loopPlusEnabled: enabled }),
    waitForConfiguration: async () => { enabled = false; return true; },
  });
  await assert.rejects(changedWhileWaiting.execute(scheduledTask("loop_plus")), /已在工具设置中关闭/);
  assert.deepEqual(changedWhileWaiting.events, []);

  enabled = true;
  const changedWhilePreparing = scheduledTaskFixture({
    readToolSettings: () => ({ loopPlusEnabled: enabled }),
    preloadUserMessageForPrompt: (input) => { enabled = false; return input; },
  });
  await assert.rejects(changedWhilePreparing.execute(scheduledTask("loop_plus")), /已在工具设置中关闭/);
  assert.deepEqual(changedWhilePreparing.events, ["wait:codex", "context", "memory", "images"]);
});

test("reports a scheduled task as not started when the run returns before taking ownership", async () => {
  const fixture = scheduledTaskFixture({ runPrompt: async () => undefined });
  assert.equal(await fixture.execute(scheduledTask("coding")), "not-started");
});
