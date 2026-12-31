import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";
import * as ts from "typescript";
import { installVscodeMock } from "../vscodeMock";
import { buildLoopTaskStoreFile } from "../../loopTaskStore";
import { LOOP_GROUP_CHAT_VIEW_TYPE } from "../../loopGroupChatBinding";
import { LoopOwnerRecoveryError } from "../../extensionHost/loopOwnerRecovery";
import {
  loadPromptHistoryStore,
  recordPromptHistoryInStore,
  type PromptHistoryStore,
  type PromptHistoryStoreOptions,
} from "../../promptHistoryStore";

installVscodeMock();

const { buildLoopGroupChatPanelState, createLoopGroupChatPanelCoordinator } = require("../../panelDiagnostics") as typeof import("../../panelDiagnostics");
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { LoopGroupChatPanel } from "../../webview/loopGroupChatPanel";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import { loopPlusReviewVerdictFixture } from "../loopPlusAcceptFixture";
import { setTimeout as delay } from "node:timers/promises";

function createStoppedTask(): LoopTaskRecord {
  return {
    id: "task-1",
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: "/tmp/task-1/loop-tasks.json",
    rootPrompt: "Resume with the latest runtime selection.",
    status: "stopped",
    createdAt: 1,
    updatedAt: 2,
    maxRounds: 20,
    currentRound: 2,
    communicationDir: "/tmp/task-1",
    mainCommunicationFile: "/tmp/task-1/main-task.md",
    sessionId: "codex-session",
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    supplementalRequirements: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
  };
}

function createContinuationRecoveryHarness() {
  const task = createStoppedTask();
  task.schedulingMode = "event_driven";
  task.originProfile = { configId: "original-config" };
  task.modelRouting = { main: { model: "main-model" }, subtask: { model: "subtask-model" } };
  const messages: Array<{ type: string; canContinue?: boolean }> = [];
  const warnings: string[] = [];
  let runs = 0;
  let refreshes = 0;
  const panel = {
    getState: () => undefined,
    setAskThread: () => undefined,
    update: () => { refreshes += 1; },
    post: (message: { type: string; canContinue?: boolean }) => messages.push(message),
  };
  type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
  const deps: CoordinatorDeps = {
    getExtensionUri: () => ({ fsPath: "/extension" } as any),
    panelsByTaskId: new Map([[task.id, panel as never]]),
    normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: () => task,
    updateTaskRecord: () => task,
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: () => null,
    fileExists: () => false,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: () => ({ tabId: "main-tab", cli: "codex" }),
    createNewMainPromptTarget: () => ({ tabId: "new-main-tab", cli: "codex", sessionId: null }),
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    getActiveConfigIdForCli: () => "original-config",
    getSelectedCliModel: () => "main-model",
    restoreOriginalLoopRuntime: async () => ({ ok: true, target: { tabId: "main-tab", cli: "codex" } }),
    runLoopPrompt: async () => { runs += 1; },
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => task,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: () => undefined,
    showWarningMessage: (message) => { warnings.push(message); },
    pickTask: async () => task,
    t: ((key: string) => key) as CoordinatorDeps["t"],
  };
  return { task, deps, messages, warnings, coordinator: createLoopGroupChatPanelCoordinator(deps),
    get runs() { return runs; }, get refreshes() { return refreshes; } };
}

test("静默业务进度仅补丁更新同工作区同任务的群聊", () => {
  const env = createContinuationRecoveryHarness();
  const scope = { workspaceKey: env.task.workspaceKey, taskId: env.task.id };
  let state = buildLoopGroupChatPanelState(env.task, env.deps);
  let updates = 0;
  Object.assign(env.deps.panelsByTaskId.get(env.task.id)!, {
    binding: { ...scope, cli: env.task.cli, sessionId: env.task.sessionId },
    getState: () => state,
    update: (next: typeof state) => { state = next; updates += 1; },
  });
  env.deps.readTaskRecord = () => assert.fail("静默刷新不读取或协调任务运行状态");
  env.deps.showWarningMessage = () => assert.fail("静默刷新不通知");
  env.deps.readPeerCommunication = bound => ({
    ...bound, messages: [], progress: [{ subtaskId: "A", attemptId: "A1", updatedAt: 10, text: "已确认接口" }],
  });
  const before = state;
  env.coordinator.refreshPeerCommunication({ ...scope, workspaceKey: "foreign" });
  assert.equal(updates, 0);
  env.coordinator.refreshPeerCommunication(scope);
  env.coordinator.refreshPeerCommunication(scope);
  assert.equal(updates, 1);
  assert.equal(env.runs, 0);
  assert.equal(state.peerCommunication?.progress[0]?.text, "已确认接口");
  assert.strictEqual(state.task, before.task);
  assert.strictEqual(state.rounds, before.rounds);
});

test("group chat exports only the bound stopped task and settles after stale state or write failure", async () => {
  const env = createContinuationRecoveryHarness();
  const panel = env.deps.panelsByTaskId.get(env.task.id)!;
  Object.assign(panel, {
    binding: { taskId: env.task.id, workspaceKey: env.task.workspaceKey, cli: env.task.cli, sessionId: env.task.sessionId },
  });
  const exportRequest = { type: "loopGroupChatChat:exportLogs" } as const;
  let calls = 0;
  let finishChoosing!: () => void;
  const choosing = new Promise<void>((resolve) => { finishChoosing = resolve; });
  env.deps.exportTaskLogs = async (task, readCurrent) => {
    assert.equal(task, env.task);
    calls += 1;
    await choosing;
    assert.equal(readCurrent(), null, "a status change during the save dialog invalidates the snapshot");
  };

  const first = env.coordinator.handleMessage(env.task.id, exportRequest, panel);
  await env.coordinator.handleMessage(env.task.id, exportRequest, panel);
  assert.equal(calls, 1);
  assert.equal(env.messages.length, 0);
  env.task.status = "running";
  finishChoosing();
  await first;
  await env.coordinator.handleMessage(env.task.id, exportRequest, panel);
  assert.equal(calls, 1, "running tasks cannot open the save dialog");
  assert.equal(env.warnings.length, 1);

  env.task.status = "stopped";
  env.deps.exportTaskLogs = async () => { throw new Error("write error"); };
  await env.coordinator.handleMessage(env.task.id, exportRequest, panel);
  assert.match(env.warnings[env.warnings.length - 1]!, /导出日志失败/u);
  env.deps.exportTaskLogs = async (_, readCurrent) => { assert.equal(readCurrent(), env.task); calls += 1; };
  await env.coordinator.handleMessage(env.task.id, exportRequest, panel);
  assert.equal(calls, 2);
  assert.deepEqual(env.messages, Array.from({ length: 4 }, () => ({
    type: "loopGroupChatChat:exportLogsSettled", taskId: env.task.id,
  })));
});

test("new-task continuation confirms, preserves Loop mode and copies the original model configuration", async () => {
  for (const mode of ["classic", "event_driven"] as const) {
    const env = createContinuationRecoveryHarness();
    env.deps.createNewMainPromptTarget = cli => ({ tabId: "new-main-tab", cli, sessionId: null });
    env.deps.restoreOriginalLoopRuntime = async (_task, options) => ({
      ok: options?.newTaskTabId === "new-main-tab",
      target: { tabId: "new-main-tab", cli: "codex", sessionId: null },
    });
    env.task.schedulingMode = mode;
    env.task.loopSubtaskMode = mode === "event_driven" ? "split" : undefined;
    env.task.originProfile = {
      configId: "original-main-config",
      mainThinkingMode: "high",
      subtaskThinkingMode: "max",
      subtaskFrontendThinkingMode: "xhigh",
      subtaskFullstackThinkingMode: "medium",
    };
    env.task.modelRouting = {
      main: { cli: "codex", configId: "original-main-config", model: "original-main", fallback: "main-fallback" },
      subtask: { cli: "grok", configId: "original-backend-config", model: "original-backend" },
      subtaskFrontend: { cli: "claude", configId: "original-frontend-config", model: "original-frontend" },
      subtaskFullstack: { cli: "codex", configId: "original-main-config", model: "original-fullstack" },
    };
    const confirmations: string[] = [];
    const calls: Array<{ input: Record<string, unknown>; options: Record<string, unknown> }> = [];
    env.deps.confirmNewTaskContinue = async message => { confirmations.push(message); return true; };
    env.deps.runLoopPrompt = async (input, options) => { calls.push({ input, options }); };

    await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" });

    const modeLabel = mode === "event_driven" ? "Loop+" : "Loop";
    assert.deepEqual(confirmations, [`将新建一个 ${modeLabel} 任务，并接续当前任务继续完成。是否继续？`]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.input.displayPrompt, `${env.task.id} 请继续这个任务 (${modeLabel}) 执行，完成任务。`);
    assert.equal(calls[0]?.input.model, "original-main");
    assert.equal(calls[0]?.input.loopSubtaskModel, "original-backend");
    assert.equal(calls[0]?.input.loopSubtaskCli, "grok");
    assert.equal(calls[0]?.input.loopSubtaskFrontendModel, "original-frontend");
    assert.equal(calls[0]?.input.loopSubtaskFullstackModel, "original-fullstack");
    assert.equal(calls[0]?.input.loopMainThinkingMode, "high");
    assert.equal(calls[0]?.input.loopSubtaskFrontendThinkingMode, "xhigh");
    assert.equal(calls[0]?.options.targetTabId, "new-main-tab");
    assert.equal(calls[0]?.options.schedulingMode, mode);
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0]?.options ?? {}, "resumeTaskId"), false);
    assert.deepEqual(calls[0]?.options.newTaskExecutionSnapshot, {
      modelRouting: env.task.modelRouting,
      originProfile: env.task.originProfile,
      loopSubtaskMode: env.task.loopSubtaskMode,
    });
  }
});

test("new-task continuation creates an isolated main tab and preserves the old task", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = undefined;
  const panel = env.deps.panelsByTaskId.get(env.task.id)!;
  Object.assign(panel, {
    binding: { taskId: env.task.id, workspaceKey: env.task.workspaceKey, cli: env.task.cli, sessionId: env.task.sessionId },
    getState: () => ({
      task: { ...env.task, canContinue: true, canSupplement: false, canStop: false },
      rounds: [],
      chatMarkdown: "",
    }),
  });
  let newTargetCalls = 0;
  const restoreTargets: string[] = [];
  const runOptions: Array<{ targetTabId: string | null; resumeTaskId?: string }> = [];
  env.deps.createNewMainPromptTarget = cli => {
    newTargetCalls += 1;
    assert.equal(cli, env.task.cli);
    return { tabId: "brand-new-main", cli, sessionId: null };
  };
  env.deps.restoreOriginalLoopRuntime = async (_task, options) => {
    restoreTargets.push(options?.newTaskTabId ?? "");
    return { ok: options?.newTaskTabId === "brand-new-main", target: { tabId: "brand-new-main", cli: "codex", sessionId: null } };
  };
  env.deps.confirmNewTaskContinue = async () => true;
  env.deps.runLoopPrompt = async (_input, options) => { runOptions.push(options); };

  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, panel);

  assert.equal(newTargetCalls, 1);
  assert.deepEqual(restoreTargets, ["brand-new-main"]);
  assert.deepEqual(runOptions.map(({ targetTabId, resumeTaskId }) => [targetTabId, resumeTaskId]),
    [["brand-new-main", undefined]]);
  assert.equal(env.task.status, "stopped");
  assert.deepEqual(env.warnings, []);
});

test("new-task continuation honors cancellation and rechecks that the original task is still stopped", async () => {
  const cancelled = createContinuationRecoveryHarness();
  let cancelledRuns = 0;
  cancelled.deps.confirmNewTaskContinue = async () => false;
  cancelled.deps.runLoopPrompt = async () => { cancelledRuns += 1; };
  await cancelled.coordinator.handleMessage(cancelled.task.id, { type: "loopGroupChatChat:newTaskContinue" });
  assert.equal(cancelledRuns, 0);

  const stale = createContinuationRecoveryHarness();
  let staleRuns = 0;
  stale.deps.confirmNewTaskContinue = async () => {
    stale.task.status = "running";
    return true;
  };
  stale.deps.runLoopPrompt = async () => { staleRuns += 1; };
  await stale.coordinator.handleMessage(stale.task.id, { type: "loopGroupChatChat:newTaskContinue" });
  assert.equal(staleRuns, 0);
});

test("new-task continuation ignores duplicate clicks while confirmation is open", async () => {
  const env = createContinuationRecoveryHarness();
  let resolveConfirmation!: (confirmed: boolean) => void;
  const confirmation = new Promise<boolean>((resolve) => { resolveConfirmation = resolve; });
  let confirmationCount = 0;
  let runCount = 0;
  env.deps.confirmNewTaskContinue = () => {
    confirmationCount += 1;
    return confirmation;
  };
  env.deps.runLoopPrompt = async () => { runCount += 1; };

  const first = env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" });
  await Promise.resolve();
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" });
  resolveConfirmation(true);
  await first;

  assert.equal(confirmationCount, 1);
  assert.equal(runCount, 1);
});

function createCompactionContinuationHarness(compactionOwner?: string) {
  const harness = createContinuationRecoveryHarness();
  const queue = createLoopMainQuestionQueue();
  harness.task.status = "error";
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  void queue.runCompaction("main-tab", () => gate, undefined, compactionOwner ?? harness.task.id);
  let queued!: () => void;
  const waiting = new Promise<void>((resolve) => { queued = resolve; });
  harness.deps.showInformationMessage = (message) => { if (message.includes("已排队")) queued(); };
  harness.deps.isTabRunActive = (tabId) => Boolean(queue.getCompaction(tabId));
  harness.deps.getMainCompaction = (tabId) => {
    const flight = queue.getCompaction(tabId);
    return flight && { ready: flight.ready, isTargetCurrent: () => true };
  };
  harness.deps.hasMainCompactionForTask = queue.hasCompactionForTask;
  harness.deps.stopRunsForTask = (taskId, compactionOnly) => {
    assert.equal(compactionOnly, true);
    queue.cancelCompactionsForTask(taskId);
  };
  const click = (requestId: string) => harness.coordinator.handleMessage(harness.task.id, { type: "loopGroupChatChat:continueTask", requestId });
  return { harness, queue, finish, waiting, click };
}

test("group chat commands route acceptance plan payloads and keep their action-specific replies", async () => {
  const { task, deps, messages, coordinator } = createContinuationRecoveryHarness();
  const calls: Array<[string, unknown]> = [];
  const refused = { ok: false as const, error: "方案不可用" };
  deps.saveLoopPlusAcceptancePlan = (input) => { calls.push(["save", input]); return refused; };
  deps.selectLoopPlusAcceptancePlan = (id) => { calls.push(["select", id]); return refused; };
  deps.deleteLoopPlusAcceptancePlan = (id) => { calls.push(["delete", id]); return refused; };
  deps.applyLoopPlusAcceptancePlan = (id, plan) => { calls.push([id, plan]); return refused; };

  const template = { planId: "template-id", name: "测试方案", checks: {}, otherText: "审查说明", select: true };
  const snapshot = { name: "任务快照" };
  await coordinator.handleMessage(task.id, { type: "saveLoopPlusAcceptancePlan", ...template });
  await coordinator.handleMessage(task.id, { type: "selectLoopPlusAcceptancePlan", planId: template.planId });
  await coordinator.handleMessage(task.id, { type: "deleteLoopPlusAcceptancePlan", planId: template.planId });
  await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:updateAcceptancePlan", plan: snapshot });

  assert.deepEqual(calls, [["save", template], ["select", template.planId], ["delete", template.planId], [task.id, snapshot]]);
  assert.deepEqual(messages, [
    { type: "loopPlusAcceptancePlanSaved", error: refused.error },
    { type: "loopPlusAcceptancePlanSelected", error: refused.error },
    { type: "loopPlusAcceptancePlanSaved", error: refused.error },
    { type: "loopGroupChatChat:acceptancePlanUpdated", error: refused.error },
  ]);

  const failure = new Error("selection failed");
  deps.selectLoopPlusAcceptancePlan = () => { throw failure; };
  await assert.rejects(coordinator.handleMessage(task.id, { type: "selectLoopPlusAcceptancePlan" }), failure);
});

test("group chat commands ignore unknown, malformed and inherited table keys", async () => {
  const env = createContinuationRecoveryHarness();
  for (const message of [null, {}, { type: 1 }, ...[
    "loopGroupChatChat:unknown", "constructor", "__proto__", "toString", "hasOwnProperty",
  ].map((type) => ({ type }))]) {
    await env.coordinator.handleMessage(env.task.id, message as never);
  }
  assert.equal(env.runs, 0);
  assert.equal(env.refreshes, 0);
  assert.deepEqual(env.messages, []);
  assert.deepEqual(env.warnings, []);
});

test("one group chat continuation survives main compaction and duplicate clicks dispatch once", async () => {
  for (const restore of [true, false]) {
    const { harness, finish, waiting, click } = createCompactionContinuationHarness();
    if (!restore) harness.deps.restoreOriginalLoopRuntime = undefined;
    const first = click("continue-first");
    await waiting;
    await click("continue-duplicate");
    assert.equal(harness.runs, 0);
    finish();
    await first;
    assert.equal(harness.runs, 1);
  }
});

test("stopping, finishing, or rebinding the task while compaction runs invalidates the queued click", async () => {
  for (const change of ["group-stop", "panel-stop", "completed", "new-session", "new-tab", "other-work"]) {
    const { harness, queue, finish, waiting, click } = createCompactionContinuationHarness();
    const first = click("continue-original");
    await waiting;
    if (change === "group-stop") await harness.coordinator.handleMessage(harness.task.id, { type: "loopGroupChatChat:stopTask" });
    if (change === "panel-stop") queue.cancelCompaction("main-tab");
    if (change === "completed") harness.task.status = "completed";
    if (change === "new-session") harness.task.sessionId = "replacement";
    if (change === "new-tab") harness.deps.resolveMainPromptTarget = () => ({ tabId: "replacement", cli: "codex" });
    if (change === "other-work") harness.deps.isTabRunActive = () => true;
    if (change.endsWith("stop")) await first;
    finish();
    await first;
    assert.equal(harness.runs, 0, change);
  }
});

test("stopping a queued continuation releases the request while another task keeps compacting", async () => {
  const owner = "another-task";
  const { harness, queue, finish, waiting, click } = createCompactionContinuationHarness(owner);
  const first = click("continue-original");
  try {
    await waiting;
    await harness.coordinator.handleMessage(harness.task.id, { type: "loopGroupChatChat:stopTask" });
    assert.equal(await Promise.race([first.then(() => "settled"), delay(100, "still waiting", { ref: false })]), "settled");
    assert.equal(queue.hasCompactionForTask(owner), true);
    assert.equal(harness.runs, 0);
    assert.deepEqual(harness.warnings, []);
  } finally {
    finish();
    await first;
  }
});

test("group chat stops active and queued main compaction for the selected task only", async () => {
  const { harness, queue, finish } = createCompactionContinuationHarness();
  await Promise.resolve();
  const active = queue.getActiveCompaction("main-tab")!;
  assert.ok(active);
  const cancelled = queue.runCompaction("main-tab", async () => assert.fail("cancelled work ran"), undefined, harness.task.id);
  const queued = queue.getCompaction("main-tab")!;
  let otherRan = false;
  const other = queue.runCompaction("main-tab", async () => { otherRan = true; }, undefined, "another-task");
  let persistedStop = false;
  harness.deps.markTaskStoppedByUser = () => { persistedStop = true; return null; };
  const messages: string[] = [];
  harness.deps.showInformationMessage = (message) => { messages.push(message); };

  try {
    await harness.coordinator.handleMessage(harness.task.id, { type: "loopGroupChatChat:stopTask" });
    assert.equal(active.controller.signal.aborted, true);
    assert.equal(await queued.ready, false);
    assert.equal(queue.hasCompactionForTask("another-task"), true);
    assert.equal(otherRan, false);
    assert.equal(persistedStop, false);
    assert.deepEqual(messages, ["已停止主会话上下文压缩。"]);
  } finally {
    finish();
    await Promise.all([active.done, cancelled, other]);
  }
  assert.equal(otherRan, true);
});

function createRestoredEditor() {
  let receive: (message: unknown) => void = () => undefined;
  let disposeListener = () => {};
  const editor = {
    webview: { html: "", options: {}, cspSource: "self", postMessage: async (message: unknown) => { posted.push(message); return true; },
      onDidReceiveMessage: (listener: typeof receive) => { receive = listener; } },
    active: false, disposed: false, reveals: 0,
    reveal: () => { editor.reveals++; },
    onDidDispose: (listener: typeof disposeListener) => { disposeListener = listener; },
    dispose: () => { editor.disposed = true; disposeListener(); },
  };
  const posted: unknown[] = [];
  return { editor, posted, native: editor as unknown as import("vscode").WebviewPanel, send: (message: unknown) => receive(message) };
}

test("explicit reconnect verifies the original classic editor and saved binding before replacing it", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = "classic";
  env.task.runtimeInterrupted = true;
  env.task.sessionId = null;
  env.deps.panelsByTaskId.clear();
  let workspaceKey = env.task.workspaceKey;
  env.deps.groupChatRecovery = { workspaceKey: () => workspaceKey, confirm: async () => false };
  const vscode = require("vscode") as typeof import("vscode");
  const original = createRestoredEditor();
  const replacement = createRestoredEditor();
  const values = new Map<string, unknown>();
  const memento: import("vscode").Memento = {
    get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) : fallback) as T,
    keys: () => [...values.keys()],
    update: async (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
    },
  };
  class TabInputWebview {
    constructor(readonly viewType: string) {}
  }
  const group = { viewColumn: 2, tabs: [] as unknown[], activeTab: undefined as unknown };
  const closed: unknown[] = [];
  const tabGroups = {
    activeTabGroup: group, all: [group],
    close: async (tab: unknown) => { closed.push(tab); return true; },
  };
  let reconnect: (taskId: unknown, token: unknown) => Promise<void> = async () => assert.fail("command unregistered");
  const originalCreate = vscode.window.createWebviewPanel;
  const originalRegister = vscode.commands.registerCommand;
  const originalTabGroups = vscode.window.tabGroups;
  const originalTabClass = vscode.TabInputWebview;
  Object.assign(vscode, { TabInputWebview });
  Object.assign(vscode.window, { tabGroups });
  vscode.commands.registerCommand = (_command, callback) => {
    reconnect = callback;
    return { dispose: () => undefined };
  };
  vscode.window.createWebviewPanel = () => original.native;
  try {
    env.coordinator.registerReconnectCommand(memento);
    const opening = env.coordinator.open(env.task.id);
    await delay(0);
    original.send({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    const token = [...values.values()].map((entry) => (entry as { token: string }).token)[0];
    assert.ok(token);
    const stale = { group, input: new TabInputWebview(`mainThreadWebview-${LOOP_GROUP_CHAT_VIEW_TYPE}`), label: original.native.title };
    group.tabs = [stale];
    group.activeTab = stale;

    const newSession = "committed-native-session";
    let canRead = false;
    const bindings: unknown[] = [];
    const fresh = createLoopGroupChatPanelCoordinator({
      ...env.deps,
      panelsByTaskId: new Map(),
      readTaskRecord: (_taskId, binding) => {
        assert.ok(binding);
        bindings.push(binding.sessionId);
        return canRead ? { ...env.task, sessionId: newSession } : null;
      },
    });
    fresh.registerReconnectCommand(memento);
    vscode.window.createWebviewPanel = (_type, _title, options) => {
      assert.deepEqual(options, { viewColumn: 2, preserveFocus: false });
      return replacement.native;
    };

    await reconnect(env.task.id, "another-token");
    await reconnect("different-task", token);
    workspaceKey = "another-workspace";
    await reconnect(env.task.id, token);
    workspaceKey = env.task.workspaceKey;
    group.activeTab = { ...stale, input: {} };
    await reconnect(env.task.id, token);
    group.activeTab = { ...stale, input: new TabInputWebview("unrelated-webview") };
    await reconnect(env.task.id, token);
    group.activeTab = stale;
    group.tabs.push({ ...stale });
    await reconnect(env.task.id, token);
    group.tabs.pop();
    assert.deepEqual(bindings, []);
    await reconnect(env.task.id, token);
    assert.deepEqual(bindings, [null]);
    assert.deepEqual(closed, []);

    canRead = true;
    const recovering = reconnect(env.task.id, token);
    await reconnect(env.task.id, token);
    await delay(0);
    replacement.send({ type: "loopGroupChatChat:loadingReady" });
    await recovering;
    assert.deepEqual(closed, [stale]);
    assert.deepEqual(bindings, [null, null, newSession]);
    assert.match(replacement.editor.webview.html, /data-action="continueTask"/u);
    assert.equal(env.runs, 0);
    await reconnect(env.task.id, token);
    assert.deepEqual(closed, [stale]);
    replacement.send({ type: "loopGroupChatChat:continueTask", requestId: "after-reconnect", prompt: "继续" });
    replacement.send({ type: "loopGroupChatChat:continueTask", requestId: "duplicate", prompt: "继续" });
    await delay(0);
    assert.equal(env.runs, 1);
    assert.ok(bindings.slice(2).every((session) => session === newSession));
  } finally {
    original.editor.dispose();
    replacement.editor.dispose();
    Object.assign(vscode, { TabInputWebview: originalTabClass });
    Object.assign(vscode.window, { tabGroups: originalTabGroups, createWebviewPanel: originalCreate });
    vscode.commands.registerCommand = originalRegister;
  }
});

test("activation reconnects a uniquely bound surviving classic group-chat editor without resuming the task", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = "classic";
  env.task.runtimeInterrupted = true;
  env.deps.panelsByTaskId.clear();
  env.deps.groupChatRecovery = { workspaceKey: () => env.task.workspaceKey, confirm: async () => false };
  const values = new Map<string, unknown>();
  const memento: import("vscode").Memento = {
    get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) : fallback) as T,
    keys: () => [...values.keys()],
    update: async (key, value) => { if (value === undefined) values.delete(key); else values.set(key, value); },
  };
  const original = createRestoredEditor();
  const replacement = createRestoredEditor();
  const vscode = require("vscode") as typeof import("vscode");
  class TabInputWebview { constructor(readonly viewType: string) {} }
  const group = { viewColumn: 3, tabs: [] as unknown[], activeTab: undefined as unknown };
  const originalTabGroups = vscode.window.tabGroups;
  const originalTabClass = vscode.TabInputWebview;
  const originalCreate = vscode.window.createWebviewPanel;
  const originalRegister = vscode.commands.registerCommand;
  let restoring = false;
  const closed: unknown[] = [];
  Object.assign(vscode, { TabInputWebview });
  Object.assign(vscode.window, {
    tabGroups: { activeTabGroup: group, all: [group], close: async (tab: unknown) => { closed.push(tab); return true; } },
    createWebviewPanel: (_type: string, _title: string, options: { viewColumn: number; preserveFocus: boolean }) => {
      if (!restoring) return original.native;
      assert.deepEqual(options, { viewColumn: 3, preserveFocus: true });
      return replacement.native;
    },
  });
  vscode.commands.registerCommand = () => ({ dispose: () => undefined });
  try {
    const registration = env.coordinator.registerReconnectCommand(memento);
    const opening = env.coordinator.open(env.task.id);
    await delay(0);
    original.send({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    const stale = { group, input: new TabInputWebview(`mainThreadWebview-${LOOP_GROUP_CHAT_VIEW_TYPE}`), label: original.native.title, isActive: false };
    group.tabs = [stale];
    restoring = true;

    const restoredPanels = new Map();
    const fresh = createLoopGroupChatPanelCoordinator({ ...env.deps, panelsByTaskId: restoredPanels });
    const freshRegistration = fresh.registerReconnectCommand(memento);
    const recovering = fresh.reconnectOrphanedClassicGroupChats();
    await delay(0);
    assert.deepEqual(closed, [stale]);
    assert.equal(env.runs, 0);
    replacement.send({ type: "loopGroupChatChat:loadingReady" });
    await recovering;
    assert.equal(restoredPanels.has(env.task.id), true);
    assert.equal(env.runs, 0);
    assert.match(replacement.editor.webview.html, /data-action="continueTask"/u);
    freshRegistration.dispose();
    registration.dispose();
  } finally {
    original.editor.dispose();
    replacement.editor.dispose();
    Object.assign(vscode, { TabInputWebview: originalTabClass });
    Object.assign(vscode.window, { tabGroups: originalTabGroups, createWebviewPanel: originalCreate });
    vscode.commands.registerCommand = originalRegister;
  }
});

async function createOrphanReconnectScenario(options: {
  readTaskRecord?: (input: {
    task: LoopTaskRecord;
    panels: Map<string, InstanceType<typeof LoopGroupChatPanel>>;
  }) => LoopTaskRecord | null;
  closeTab?: (tab: unknown, tabs: unknown[]) => Promise<boolean>;
} = {}) {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = "classic";
  env.task.runtimeInterrupted = true;
  env.deps.panelsByTaskId.clear();
  env.deps.groupChatRecovery = { workspaceKey: () => env.task.workspaceKey, confirm: async () => false };

  const values = new Map<string, unknown>();
  const memento: import("vscode").Memento = {
    get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) : fallback) as T,
    keys: () => [...values.keys()],
    update: async (key, value) => { if (value === undefined) values.delete(key); else values.set(key, value); },
  };
  const original = createRestoredEditor();
  const replacement = createRestoredEditor();
  const vscode = require("vscode") as typeof import("vscode");
  class TabInputWebview { constructor(readonly viewType: string) {} }
  const group = { viewColumn: 4, tabs: [] as unknown[], activeTab: undefined as unknown };
  let closeAttempts = 0;
  const tabGroups = {
    activeTabGroup: group,
    all: [group],
    close: async (tab: unknown) => {
      closeAttempts += 1;
      if (options.closeTab) return options.closeTab(tab, group.tabs);
      const index = group.tabs.indexOf(tab);
      if (index < 0) return false;
      group.tabs.splice(index, 1);
      return true;
    },
  };
  const originalTabGroups = vscode.window.tabGroups;
  const originalTabClass = vscode.TabInputWebview;
  const originalCreate = vscode.window.createWebviewPanel;
  const originalRegister = vscode.commands.registerCommand;
  let restoring = false;
  let createCalls = 0;
  Object.assign(vscode, { TabInputWebview });
  Object.assign(vscode.window, {
    tabGroups,
    createWebviewPanel: () => {
      if (!restoring) return original.native;
      createCalls += 1;
      return replacement.native;
    },
  });
  vscode.commands.registerCommand = () => ({ dispose: () => undefined });

  const originalRegistration = env.coordinator.registerReconnectCommand(memento);
  const opening = env.coordinator.open(env.task.id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  original.send({ type: "loopGroupChatChat:loadingReady" });
  await opening;
  const entry = [...values.values()][0] as { token: string; loopGroupChat: import("../../loopGroupChatBinding").LoopGroupChatBinding };
  const stale = {
    group,
    input: new TabInputWebview(`mainThreadWebview-${LOOP_GROUP_CHAT_VIEW_TYPE}`),
    label: original.native.title,
    isActive: false,
  };
  group.tabs = [stale];
  group.activeTab = stale;
  restoring = true;

  const panels = new Map<string, InstanceType<typeof LoopGroupChatPanel>>();
  let reconnect: (taskId: unknown, token: unknown) => Promise<void> = async () => assert.fail("command unregistered");
  vscode.commands.registerCommand = (_command, callback) => {
    reconnect = callback;
    return { dispose: () => undefined };
  };
  const fresh = createLoopGroupChatPanelCoordinator({
    ...env.deps,
    panelsByTaskId: panels as Parameters<typeof createLoopGroupChatPanelCoordinator>[0]["panelsByTaskId"],
    readTaskRecord: (_taskId, binding) => {
      assert.ok(binding);
      return options.readTaskRecord ? options.readTaskRecord({ task: env.task, panels }) : env.task;
    },
  });
  const freshRegistration = fresh.registerReconnectCommand(memento);

  return {
    env, vscode, group, memento, stale, original, replacement, panels, fresh, entry, reconnect,
    originalRegistration, freshRegistration,
    get createCalls() { return createCalls; },
    get closeAttempts() { return closeAttempts; },
    scan: () => fresh.reconnectOrphanedClassicGroupChats(),
    cleanup: () => {
      original.editor.dispose();
      replacement.editor.dispose();
      originalRegistration.dispose();
      freshRegistration.dispose();
      Object.assign(vscode, { TabInputWebview: originalTabClass });
      Object.assign(vscode.window, { tabGroups: originalTabGroups, createWebviewPanel: originalCreate });
      vscode.commands.registerCommand = originalRegister;
    },
  };
}

test("automatic reconnect preserves a serializer-owned panel that appears during authoritative task lookup", async () => {
  let scenario: Awaited<ReturnType<typeof createOrphanReconnectScenario>> | undefined;
  const serializerPanel = {
    binding: undefined,
    getState: () => undefined,
    setAskThread: () => undefined,
    update: () => undefined,
    showLoadingError: () => undefined,
  };
  const serializerPanels = new Map<string, InstanceType<typeof LoopGroupChatPanel>>();
  try {
    scenario = await createOrphanReconnectScenario({
      readTaskRecord: ({ task, panels }) => {
        serializerPanels.set(task.id, serializerPanel as unknown as LoopGroupChatPanel);
        return null;
      },
    });
    const recovering = scenario.scan();
    await new Promise<void>((resolve) => setImmediate(resolve));
    scenario.replacement.send({ type: "loopGroupChatChat:loadingReady" });
    await recovering;
    assert.equal(serializerPanels.get(scenario.env.task.id), serializerPanel);
    assert.equal(scenario.group.tabs.includes(scenario.stale), true);
    assert.equal(scenario.createCalls, 0);
    assert.equal(scenario.env.runs, 0);
  } finally {
    scenario?.cleanup();
  }
});

test("automatic reconnect leaves a closed or replaced orphan tab and unrelated editors untouched", async (context) => {
  for (const change of ["closed", "replaced"] as const) {
    await context.test(change, async () => {
      let scenario: Awaited<ReturnType<typeof createOrphanReconnectScenario>> | undefined;
      const closeCalls: unknown[] = [];
      scenario = await createOrphanReconnectScenario({
        readTaskRecord: ({ task }) => {
          const unrelated = { label: "unrelated.txt" };
          const replacementTarget = { label: "replacement-editor" };
          scenario!.group.tabs = change === "closed" ? [unrelated] : [replacementTarget, unrelated];
          return task;
        },
        closeTab: async (tab, tabs) => { closeCalls.push({ tab, current: [...tabs] }); return false; },
      });
      try {
        const unrelated = { label: "unrelated.txt" };
        scenario.group.tabs = [scenario.stale, unrelated];
        const replacementTarget = { label: "replacement-editor" };
        if (change === "replaced") scenario.group.tabs.push(replacementTarget);
        await scenario.scan();
        assert.deepEqual(scenario.group.tabs, change === "closed" ? [unrelated] : [replacementTarget, unrelated]);
        assert.deepEqual(closeCalls, []);
        assert.equal(scenario.createCalls, 0);
        assert.equal(scenario.env.runs, 0);
      } finally {
        scenario.cleanup();
      }
    });
  }
});

test("explicit reconnect arriving during automatic reconnect does not close or rebuild the panel twice", async () => {
  let finishClose!: (closed: boolean) => void;
  const closePending = new Promise<boolean>((resolve) => { finishClose = resolve; });
  let scenario: Awaited<ReturnType<typeof createOrphanReconnectScenario>> | undefined;
  try {
    scenario = await createOrphanReconnectScenario({ closeTab: async () => closePending });
    const automatic = scenario.scan();
    assert.deepEqual(await Promise.race([automatic.then(() => "settled"), new Promise<string>((resolve) => setImmediate(() => resolve("pending")))]), "pending");
    await scenario.reconnect(scenario.env.task.id, scenario.entry.token);
    assert.equal(scenario.createCalls, 0);
    assert.equal(scenario.closeAttempts, 1);
    finishClose(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    scenario.replacement.send({ type: "loopGroupChatChat:loadingReady" });
    await automatic;
    assert.equal(scenario.createCalls, 1);
    assert.equal(scenario.panels.has(scenario.env.task.id), true);
    assert.equal(scenario.env.runs, 0);
  } finally {
    finishClose(false);
    scenario?.cleanup();
  }
});

test("automatic reconnect rejects unknown binding sources and duplicate matching tabs", async (context) => {
  for (const reason of ["unreadable", "duplicate"] as const) {
    await context.test(reason, async () => {
      let scenario: Awaited<ReturnType<typeof createOrphanReconnectScenario>> | undefined;
      scenario = await createOrphanReconnectScenario({
        readTaskRecord: ({ task }) => reason === "unreadable" ? null : task,
      });
      try {
        const duplicate = { ...scenario.stale };
        if (reason === "duplicate") scenario.group.tabs.push(duplicate);
        const initialTabs = [...scenario.group.tabs];
        await scenario.scan();
        assert.deepEqual(scenario.group.tabs, initialTabs);
        assert.equal(scenario.createCalls, 0);
        assert.equal(scenario.env.runs, 0);
      } finally {
        scenario.cleanup();
      }
    });
  }
});

// Run the current composition-root port: a coordinator-only mock would miss a dropped binding.
function readTaskPortFromExtension(sandbox: Record<string, unknown>) {
  const file = path.join(process.cwd(), "src/extension.ts");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let port = "";
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createLoopGroupChatPanelCoordinator") {
      const deps = node.arguments[0];
      if (ts.isObjectLiteralExpression(deps)) {
        const property = deps.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(source) === "readTaskRecord");
        if (property && ts.isPropertyAssignment(property)) port = property.initializer.getText(source);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(port);
  return vm.runInNewContext(ts.transpileModule(`(${port})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, sandbox) as Parameters<typeof createLoopGroupChatPanelCoordinator>[0]["readTaskRecord"];
}

for (const mode of ["classic", "event_driven"] as const) {
  test(`${mode}: restored chat continues through the persisted source before opening its main tab`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.schedulingMode = mode;
    env.deps.panelsByTaskId.clear();
    const binding = { workspaceKey: env.task.workspaceKey, taskId: env.task.id, cli: env.task.cli, sessionId: env.task.sessionId ?? null };
    const newerTask = { ...env.task, id: "newer-task-in-same-session", updatedAt: env.task.updatedAt + 1 };
    env.deps.getActiveConversationTaskId = () => newerTask.id;
    const knownReads: unknown[] = [];
    let discovered = false;
    env.deps.readTaskRecord = readTaskPortFromExtension({
      activeWorkspaceKey: env.task.workspaceKey,
      readLoopTaskRecord: (id: string) => id === newerTask.id ? newerTask : discovered && id === env.task.id ? env.task : null,
      readKnownOrdinaryLoopTaskRecord: (id: string, source: unknown, displayOnly?: boolean) => {
        assert.equal(id, env.task.id);
        assert.deepEqual(source, binding);
        assert.notEqual(displayOnly, true, "execution must use the writer-gated read");
        knownReads.push(source);
        discovered = true;
        return env.task;
      },
    });
    env.deps.readDisplaySnapshot = (id) => id === env.task.id ? env.task : id === newerTask.id ? newerTask : null;
    env.deps.restoreOriginalLoopRuntime = async (task, options) => {
      assert.equal(task.id, binding.taskId);
      assert.equal(task.sessionId, binding.sessionId);
      assert.equal(options?.reuseSharedMainSession, true);
      return { ok: true, target: { tabId: "main-tab", cli: task.cli } };
    };
    const dispatches: Array<{ taskId: string | undefined; tabId: string | null; prompt: string }> = [];
    env.deps.runLoopPrompt = async (input, options) => {
      dispatches.push({ taskId: options.resumeTaskId, tabId: options.targetTabId, prompt: input.displayPrompt });
    };
    const original = createRestoredEditor();
    try {
      env.coordinator.restore(original.native, { loopGroupChat: binding }, env.task.workspaceKey);
      original.send({ type: "loopGroupChatChat:loadingReady" });
      await delay(0);
      original.send({ type: "loopGroupChatChat:continueTask", requestId: "cold-continue", prompt: "继续原任务" });
      original.send({ type: "loopGroupChatChat:continueTask", requestId: "duplicate", prompt: "重复继续" });
      await delay(0);
      assert.deepEqual(dispatches, [{ taskId: env.task.id, tabId: "main-tab", prompt: "继续原任务" }]);
      assert.ok(knownReads.length > 0);
      assert.deepEqual(env.warnings, []);
      for (const requestId of ["cold-continue", "duplicate"]) {
        assert.equal(original.posted.filter((value: any) => value.type === "loopGroupChatChat:continueTaskSettled" && value.requestId === requestId).length, 1);
      }
      const panel = env.deps.panelsByTaskId.get(env.task.id);
      await env.coordinator.open(env.task.id, { focus: true });
      assert.equal(env.deps.panelsByTaskId.get(env.task.id), panel);
      assert.equal(original.editor.disposed, false);
    } finally { original.editor.dispose(); }
  });

  test(`${mode}: delayed serializer keeps the original editor and cancels the temporary panel`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.schedulingMode = mode;
    env.deps.panelsByTaskId.clear();
    const vscode = require("vscode") as typeof import("vscode");
    const previous = vscode.window.createWebviewPanel;
    const temporary = createRestoredEditor();
    const original = createRestoredEditor();
    vscode.window.createWebviewPanel = (() => temporary.native) as typeof vscode.window.createWebviewPanel;
    try {
      const opening = env.coordinator.open(env.task.id, { focus: true });
      await delay(0);
      const temporaryPanel = env.deps.panelsByTaskId.get(env.task.id);
      env.coordinator.restore(original.native, { loopGroupChat: {
        workspaceKey: env.task.workspaceKey, taskId: env.task.id, cli: env.task.cli, sessionId: env.task.sessionId,
      } }, env.task.workspaceKey);
      original.send({ type: "loopGroupChatChat:loadingReady" });
      assert.equal(original.editor.disposed, false);
      assert.equal(temporary.editor.disposed, true);
      await opening;
      await delay(0);
      assert.notEqual(env.deps.panelsByTaskId.get(env.task.id), temporaryPanel);
      temporary.send({ type: "loopGroupChatChat:continueTask", requestId: "stale" });
      original.send({ type: "loopGroupChatChat:continueTask", requestId: "original", prompt: "继续" });
      await delay(0);
      assert.equal(env.runs, 1);
      await env.coordinator.open(env.task.id, { focus: true });
      assert.equal(original.editor.reveals, 1);
    } finally {
      vscode.window.createWebviewPanel = previous;
      temporary.editor.dispose();
      original.editor.dispose();
    }
  });
}

test("refreshes a Loop panel when subtask completion arrives during its initial open", async () => {
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreateWebviewPanel = vscode.window.createWebviewPanel;
  const editor = createRestoredEditor();
  vscode.window.createWebviewPanel = (() => editor.native) as typeof vscode.window.createWebviewPanel;

  const task = createStoppedTask();
  task.status = "running";
  task.schedulingMode = "classic";
  task.loopProgressPercent = 0;
  task.subTasks = [{ id: "child", title: "子任务", status: "running", updatedAt: 3 }];
  let latestTask = task;
  let reads = 0;
  let coordinator: ReturnType<typeof createLoopGroupChatPanelCoordinator>;
  const deps: Parameters<typeof createLoopGroupChatPanelCoordinator>[0] = {
    getExtensionUri: () => ({ fsPath: "/extension" } as any),
    panelsByTaskId: new Map(),
    normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: () => {
      reads += 1;
      if (reads === 2) {
        queueMicrotask(() => {
          latestTask = { ...task, status: "completed", loopProgressPercent: 100, updatedAt: 4,
            subTasks: [{ id: "child", title: "子任务", status: "completed", updatedAt: 4 }] };
          coordinator.refreshOpenPanelForTask(task.id);
        });
      }
      return latestTask;
    },
    updateTaskRecord: () => latestTask,
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: () => "# transcript",
    fileExists: () => true,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "完成",
    resolveMainPromptTarget: () => ({ tabId: "main-tab", cli: "codex" }),
    getActiveConfigIdForCli: () => "config",
    getSelectedCliModel: () => "model",
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    runLoopPrompt: async () => undefined,
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => latestTask,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: () => undefined,
    showWarningMessage: () => undefined,
    pickTask: async () => task,
    t: ((key: string) => key) as Parameters<typeof createLoopGroupChatPanelCoordinator>[0]["t"],
  };
  coordinator = createLoopGroupChatPanelCoordinator(deps);

  try {
    const opening = coordinator.open(task.id);
    await delay(0);
    editor.send({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    await delay(0);
    assert.equal(deps.panelsByTaskId.get(task.id)?.getState()?.task.status, "completed");
    assert.equal(deps.panelsByTaskId.get(task.id)?.getState()?.task.progressPercent, 100);
  } finally {
    vscode.window.createWebviewPanel = previousCreateWebviewPanel;
  }
});

test("a cold Loop+ editor and a simultaneous task tab open share one panel and resume its original main", async () => {
  const { coordinator, deps, task, warnings } = createContinuationRecoveryHarness();
  deps.panelsByTaskId.clear();
  deps.getActiveConversationTaskId = () => assert.fail("restore must not use the active tab");
  const dispatches: unknown[] = [];
  deps.runLoopPrompt = async (_input, options) => { dispatches.push([options.targetTabId, options.resumeTaskId]); };
  const state = { loopGroupChat: { workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId } };
  const original = createRestoredEditor();
  coordinator.restore(original.native, state, task.workspaceKey);
  assert.equal(original.editor.reveals, 0);
  assert.match(original.editor.webview.html, /正在加载群聊/u);
  const current = deps.panelsByTaskId.get(task.id);
  assert.ok(current);
  const opening = coordinator.open(task.id);
  original.send({ type: "loopGroupChatChat:loadingReady" });
  await opening;
  assert.equal(current.getState()?.task.id, task.id);
  assert.equal(original.editor.reveals, 1);
  const duplicate = createRestoredEditor();
  coordinator.restore(duplicate.native, state, task.workspaceKey);
  assert.equal(duplicate.editor.disposed, true);
  assert.equal(deps.panelsByTaskId.get(task.id), current);
  assert.deepEqual(dispatches, []);
  original.send({ type: "loopGroupChatChat:continueTask", requestId: "continue-restart", prompt: "继续" });
  await delay(0);
  assert.deepEqual(dispatches, [["main-tab", task.id]]);
  original.editor.dispose();
  original.send({ type: "loopGroupChatChat:continueTask" });
  await delay(0);
  assert.equal(deps.panelsByTaskId.size, 0);
  assert.equal(dispatches.length, 1);
  assert.deepEqual(warnings, []);
});

test("Loop+ 恢复先展示任务，再异步读记录，刷新和关闭丢弃旧读取结果", async () => {
  const { coordinator, deps, task } = createContinuationRecoveryHarness();
  deps.panelsByTaskId.clear();
  const reads: Array<(text: string) => void> = [];
  let askReads = 0;
  let taskReads = 0;
  deps.readDisplaySnapshot = () => task;
  deps.readTaskRecord = () => { taskReads++; return task; };
  deps.fileExists = () => true;
  deps.readTextFileIfNonEmpty = () => assert.fail("已有文件应异步读取");
  deps.readGroupChatHistory = () => new Promise(resolve => { reads.push(resolve); });
  deps.readAskThread = () => { askReads++; return { version: 1, messages: [], running: false, dialogOpen: false, updatedAt: 1 }; };
  const editor = createRestoredEditor();
  coordinator.restore(editor.native, { loopGroupChat: { workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId } }, task.workspaceKey);
  editor.send({ type: "loopGroupChatChat:loadingReady" });
  await delay(0);
  const panel = deps.panelsByTaskId.get(task.id)!;
  assert.equal(panel.getState()?.historyLoading, true);
  assert.equal(panel.getState()?.task.rootPrompt, task.rootPrompt);
  await coordinator.open(task.id);
  await coordinator.refresh(task.id);
  assert.equal(reads.length, 0);
  assert.equal(askReads, 0);
  assert.equal(taskReads, 0);
  editor.send({ type: "loopGroupChatChat:domReady", generation: 1 });
  const refresh = Promise.all(Array.from({ length: 10 }, () => coordinator.refresh(task.id)));
  assert.equal(reads.length, 1);
  reads[0]("## 任务事件\n旧消息");
  await delay(0);
  assert.equal(reads.length, 2);
  reads[1]("## 任务事件\n最新消息");
  await refresh;
  assert.match(panel.getState()!.chatMarkdown, /最新消息/u);
  assert.equal(askReads, 1);
  const closing = coordinator.refresh(task.id);
  editor.editor.dispose();
  reads[2]("## 任务事件\n迟到消息");
  await closing;
  assert.equal(panel.getState(), undefined);
});

test("Loop+ 群聊历史读取失败可在原页面重试", async () => {
  const { coordinator, deps, task } = createContinuationRecoveryHarness();
  deps.panelsByTaskId.clear();
  let reads = 0;
  deps.fileExists = () => true;
  deps.readGroupChatHistory = async () => {
    if (++reads === 1) throw new Error("读取失败");
    return "## 任务事件\n成功重试";
  };
  const editor = createRestoredEditor();
  coordinator.restore(editor.native, { loopGroupChat: { workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId } }, task.workspaceKey);
  editor.send({ type: "loopGroupChatChat:loadingReady" });
  await delay(0);
  const panel = deps.panelsByTaskId.get(task.id)!;
  editor.send({ type: "loopGroupChatChat:domReady", generation: 1 });
  await delay(0);
  assert.match(panel.getState()!.error!, /请重试/u);
  await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:refresh" }, panel);
  assert.equal(panel.getState()!.error, null);
  assert.match(panel.getState()!.chatMarkdown, /成功重试/u);
  assert.equal(reads, 2);
  editor.editor.dispose();
});

test("普通群聊刷新在准备后只读取一次权威记录并沿用它初始化记录文件", async () => {
  const { task, deps, coordinator } = createContinuationRecoveryHarness();
  const events: string[] = [];
  deps.readDisplaySnapshot = () => { events.push("snapshot"); return task; };
  deps.prepareModelSwitchOptions = async () => { events.push("prepare"); };
  deps.readTaskRecord = () => { events.push("record"); return task; };
  deps.writeTextFileEnsuringDir = () => { events.push("transcript"); return true; };
  await coordinator.refresh(task.id);
  assert.deepEqual(events, ["snapshot", "prepare", "record", "transcript"]);
});

test("仅有快照或已退役的记录刷新时不写群聊文件和中断的提问线程", async () => {
  for (const retired of [false, true]) {
    const harness = createContinuationRecoveryHarness();
    const { task, deps, coordinator } = harness;
    const writes: string[] = [];
    if (retired) task.departmentInvalid = true;
    deps.readTaskRecord = () => retired ? task : null;
    deps.readDisplaySnapshot = () => task;
    deps.readAskThread = () => ({ version: 1, messages: [], running: true, dialogOpen: false, updatedAt: 1 });
    deps.writeAskThread = () => { writes.push("ask"); };
    deps.writeTextFileEnsuringDir = () => { writes.push("transcript"); return true; };
    await coordinator.refresh(task.id);
    assert.equal(harness.refreshes, 1);
    assert.deepEqual(writes, []);
  }
});

for (const mode of ["classic", "event_driven"] as const) {
test(`${mode}: 锁竞争时群聊用原绑定恢复并刷新已提交快照，继续仍须读到权威记录`, async () => {
  const harness = createContinuationRecoveryHarness();
  const { coordinator, deps, task } = harness;
  task.schedulingMode = mode;
  if (mode === "classic") task.status = "running";
  deps.panelsByTaskId.clear();
  const binding = { workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId ?? null };
  let busy = true;
  let knownSource = false;
  const owners = new Set<string>();
  deps.collectRunningTaskIds = () => new Set(owners);
  deps.reconcileInterruptedTask = (observed) => {
    assert.equal(observed.id, task.id);
    assert.equal(busy, false);
    assert.equal(owners.has(task.id), false);
    task.status = "stopped";
    task.runtimeInterrupted = true;
    return task;
  };
  deps.readTaskRecord = (id, source) => {
    if (busy || id !== task.id) return null;
    if (source?.workspaceKey === binding.workspaceKey && source.cli === binding.cli && source.sessionId === binding.sessionId) knownSource = true;
    return knownSource ? task : null;
  };
  deps.readDisplaySnapshot = (id, source) => id === task.id && source?.workspaceKey === binding.workspaceKey
    && source.cli === binding.cli && source.sessionId === binding.sessionId ? task : null;
  deps.groupChatRecovery = {
    workspaceKey: () => task.workspaceKey,
    confirm: async () => false,
    readIssue: () => "任务身份目录尚未提交或无法读取，请核实目录状态后重试。",
  };
  const original = createRestoredEditor();
  try {
    coordinator.restore(original.native, { loopGroupChat: binding }, task.workspaceKey);
    original.send({ type: "loopGroupChatChat:loadingReady" });
    await delay(0);
    const panel = deps.panelsByTaskId.get(task.id);
    assert.equal(panel?.getState()?.task.id, task.id);
    const canContinueBeforeRetry = panel?.getState()?.task.canContinue;
    task.rootPrompt = "已提交的新进度";
    await coordinator.refresh(task.id);
    assert.equal(panel?.getState()?.task.rootPrompt, task.rootPrompt);
    original.send({ type: "loopGroupChatChat:continueTask", requestId: "busy-continue" });
    await delay(0);
    assert.equal(harness.runs, 0);
    if (mode === "classic") assert.equal(panel?.getState()?.task.canContinue, false);
    assert.match(harness.warnings.at(-1) ?? "", /暂时无法确认任务归属/);
    assert.match(harness.warnings.at(-1) ?? "", /任务身份目录尚未提交/);
    const unavailableSettlement = original.posted.find((value: any) => value.type === "loopGroupChatChat:continueTaskSettled" && value.requestId === "busy-continue");
    busy = false;
    if (mode === "classic") {
      owners.add(task.id);
      original.send({ type: "loopGroupChatChat:continueTask", requestId: "owned-continue" });
      await delay(0);
      assert.equal(harness.runs, 0);
      assert.ok(original.posted.some((value: any) => value.type === "loopGroupChatChat:continueTaskSettled"
        && value.requestId === "owned-continue" && value.canContinue === false));
      owners.delete(task.id);
    }
    original.send({ type: "loopGroupChatChat:continueTask", requestId: "released-continue" });
    await delay(0);
    assert.deepEqual({ canContinueBeforeRetry, unavailableSettlement, runsAfterRetry: harness.runs }, {
      canContinueBeforeRetry: mode !== "classic",
      unavailableSettlement: { type: "loopGroupChatChat:continueTaskSettled", requestId: "busy-continue", canContinue: mode !== "classic" },
      runsAfterRetry: 1,
    });
    assert.equal(deps.panelsByTaskId.get(task.id), panel);
    assert.equal(original.editor.disposed, false);
  } finally { original.editor.dispose(); }
});
}

test("persisted-source port refuses a foreign workspace or task without discovering another source", () => {
  const task = createStoppedTask();
  const read = readTaskPortFromExtension({
    activeWorkspaceKey: task.workspaceKey,
    readLoopTaskRecord: () => assert.fail("must not discover a replacement task"),
    readKnownOrdinaryLoopTaskRecord: () => assert.fail("must reject before reading the source"),
  });
  const binding = { workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId ?? null };
  assert.equal(read(task.id, { ...binding, workspaceKey: "foreign" }), null);
  assert.equal(read(task.id, { ...binding, taskId: "other-task" }), null);
});

test("missing, legacy, foreign-workspace and mismatched restore identities cannot bind a different task", { timeout: 5000 }, async () => {
  const { coordinator, deps, task, warnings } = createContinuationRecoveryHarness();
  deps.panelsByTaskId.clear();
  deps.getActiveConversationTaskId = () => assert.fail("no implicit task");
  const binding = { taskId: task.id, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: null };
  for (const state of [null, { scroll: { top: 1 } }, { loopGroupChat: { ...binding, workspaceKey: "foreign" } },
    { loopGroupChat: { ...binding, taskId: "missing" } }, { loopGroupChat: { ...binding, sessionId: ".." } }]) {
    const { editor, native } = createRestoredEditor();
    coordinator.restore(native, state, task.workspaceKey);
    assert.equal(editor.disposed, true);
  }
  deps.readTaskRecord = () => null;
  const missing = createRestoredEditor();
  const disposed = new Promise<void>(resolve => {
    const dispose = missing.editor.dispose;
    missing.editor.dispose = () => { dispose(); resolve(); };
  });
  coordinator.restore(missing.native, { loopGroupChat: binding }, task.workspaceKey);
  await disposed;
  assert.equal(missing.editor.disposed, true);
  assert.equal(deps.panelsByTaskId.size, 0);
  assert.equal(warnings.length, 6);
});

for (const state of [{ scroll: { top: 1 } }, { loopGroupChat: null }]) {
test(`群聊绑定${"loopGroupChat" in state ? "为空" : "缺失"}时只展示当前工作区，经用户选定才打开`, async () => {
  const { coordinator, deps, task } = createContinuationRecoveryHarness();
  deps.panelsByTaskId.clear();
  deps.getActiveConversationTaskId = () => assert.fail("不能使用活动标签");
  deps.listTaskStoreFiles = () => [task.taskStoreFile!];
  deps.readTaskStoreTasks = () => [{ ...task, workspaceKey: "other", updatedAt: 99 }, task];
  const actions: string[] = [];
  deps.groupChatRecovery = { workspaceKey: () => task.workspaceKey, confirm: async (_message, action) => { actions.push(action); return true; } };
  deps.pickTask = async (tasks) => { assert.deepEqual(tasks, [task]); return tasks[0]; };
  let dispatches = 0;
  deps.runLoopPrompt = async (_input, options) => { assert.equal(options.resumeTaskId, task.id); dispatches++; };
  const restored = createRestoredEditor();
  coordinator.restore(restored.native, state, task.workspaceKey);
  await delay(0);
  restored.send({ type: "loopGroupChatChat:loadingReady" });
  await delay(0);
  assert.deepEqual(actions, ["选择任务"]);
  assert.equal(deps.panelsByTaskId.get(task.id)?.getState()?.task.id, task.id);
  assert.equal(dispatches, 0);
  restored.send({ type: "loopGroupChatChat:continueTask", prompt: "继续原任务", requestId: "manual" });
  await delay(0);
  assert.equal(dispatches, 1);
  restored.editor.dispose();
});

}

test("原任务暂不可读时只重试绑定的完整任务，切换工作区或关闭时终止", async () => {
  for (const outcome of ["retry", "cancel", "switch", "close"]) {
    const { coordinator, deps, task } = createContinuationRecoveryHarness();
    deps.panelsByTaskId.clear();
    deps.pickTask = async () => assert.fail("已有绑定不能重新选择任务");
    let workspaceKey = task.workspaceKey;
    let readable = false;
    const restored = createRestoredEditor();
    deps.readTaskRecord = (id) => { assert.equal(id, task.id); return readable ? task : null; };
    deps.groupChatRecovery = { workspaceKey: () => workspaceKey, confirm: async (_message, action) => {
      assert.equal(action, "重试原任务");
      if (outcome === "switch") workspaceKey = "other";
      if (outcome === "close") restored.editor.dispose();
      return outcome !== "cancel";
    }, retryLock: () => { assert.equal(outcome, "retry"); readable = true; } };
    coordinator.restore(restored.native, { loopGroupChat: { workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId } }, workspaceKey);
    await delay(350);
    assert.equal(deps.panelsByTaskId.has(task.id), outcome === "retry");
    if (outcome === "retry") {
      restored.send({ type: "loopGroupChatChat:loadingReady" });
      await delay(0);
      restored.editor.dispose();
    } else assert.equal(restored.editor.disposed, true);
  }
});

test("restoring an ordinary editor reconciles only its lost runtime before accepting input", async () => {
  for (const live of [false, true]) {
    const { task, deps, coordinator } = createContinuationRecoveryHarness();
    deps.panelsByTaskId.clear();
    task.status = "running";
    deps.collectRunningTaskIds = () => new Set(live ? [task.id] : []);
    const reconciled: string[] = [];
    deps.reconcileInterruptedTask = (observed) => { reconciled.push(observed.id); task.status = "stopped"; task.runtimeInterrupted = true; return task; };
    const { editor, native, send } = createRestoredEditor();
    coordinator.restore(native, { loopGroupChat: { taskId: task.id, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: task.sessionId ?? null } }, task.workspaceKey);
    send({ type: "loopGroupChatChat:loadingReady" });
    await delay(0);
    assert.deepEqual(reconciled, live ? [] : [task.id]);
    assert.equal(deps.panelsByTaskId.get(task.id)?.getState()?.task.status, live ? "running" : "stopped");
    editor.dispose();
  }
});

for (const mode of ["classic", "event_driven"] as const) {
  test(`${mode}: 群聊 serializer 确认宿主中断后沿现有继续路径自动续跑一次`, async () => {
    const env = createContinuationRecoveryHarness();
    const { task, deps, coordinator } = env;
    task.status = "running";
    task.schedulingMode = mode;
    deps.panelsByTaskId.clear();
    deps.collectRunningTaskIds = () => new Set();
    if (mode === "event_driven") {
      deps.readDisplaySnapshot = () => ({ ...task, status: "stopped", runtimeInterrupted: false });
    }
    let reconciliations = 0;
    deps.reconcileInterruptedTask = (observed) => {
      reconciliations += 1;
      assert.equal(observed.status, "running");
      task.status = "stopped";
      task.runtimeInterrupted = true;
      if (mode === "event_driven") {
        task.loopPlusInterruptedAt = Date.now();
        task.loopPlusInterruption = { phase: "idle", reason: "runtime-interrupted" };
      }
      return task;
    };
    const editor = createRestoredEditor();
    try {
      coordinator.restore(editor.native, { loopGroupChat: {
        workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId ?? null,
      } }, task.workspaceKey);
      editor.send({ type: "loopGroupChatChat:loadingReady" });
      await delay(0);
      await delay(0);
      assert.equal(reconciliations, 1);
      assert.equal(env.runs, 1);
      assert.equal(task.status, "stopped", "dispatch remains owned by the existing run coordinator");
      assert.deepEqual(deps.panelsByTaskId.get(task.id)?.binding, {
        workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId ?? null,
      });
    } finally {
      editor.editor.dispose();
    }
  });
}

test("Loop+ 群聊恢复不越过一小时、原主 Tab、用户停止和管理员阻塞门禁自动续跑", async () => {
  for (const obstacle of ["expired", "missing-main-tab", "user-stop", "admin-blocker"] as const) {
    const env = createContinuationRecoveryHarness();
    const { task, deps, coordinator } = env;
    task.schedulingMode = "event_driven";
    deps.panelsByTaskId.clear();
    deps.collectRunningTaskIds = () => new Set();
    if (obstacle === "user-stop") {
      task.status = "stopped";
      task.runtimeInterrupted = true;
      task.userStopSource = "group-chat";
      task.loopPlusInterruptedAt = Date.now();
      task.loopPlusInterruption = { phase: "stopped", reason: "user-stop" };
    } else if (obstacle === "admin-blocker") {
      task.status = "stopped";
      task.runtimeInterrupted = true;
      task.loopPlusInterruptedAt = Date.now();
      task.loopPlusInterruption = { phase: "idle", reason: "runtime-interrupted" };
      task.loopPlusBlockerKind = "admin_required";
    } else {
      task.status = "running";
      deps.reconcileInterruptedTask = () => {
        task.status = "stopped";
        task.runtimeInterrupted = true;
        task.loopPlusInterruptedAt = obstacle === "expired" ? Date.now() - 60 * 60 * 1000 - 1 : Date.now();
        task.loopPlusInterruption = { phase: "idle", reason: "runtime-interrupted" };
        return task;
      };
      if (obstacle === "missing-main-tab") deps.resolveMainPromptTarget = () => null;
    }
    const editor = createRestoredEditor();
    try {
      coordinator.restore(editor.native, { loopGroupChat: {
        workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId ?? null,
      } }, task.workspaceKey);
      editor.send({ type: "loopGroupChatChat:loadingReady" });
      await delay(0);
      await delay(0);
      assert.equal(env.runs, 0, obstacle);
    } finally {
      editor.editor.dispose();
    }
  }
});

test("群聊恢复在任务身份或失联对账仍不确定时不自动续跑", async () => {
  const env = createContinuationRecoveryHarness();
  const { task, deps, coordinator } = env;
  task.status = "running";
  task.schedulingMode = "classic";
  deps.panelsByTaskId.clear();
  deps.collectRunningTaskIds = () => new Set();
  deps.reconcileInterruptedTask = (observed) => observed;
  const editor = createRestoredEditor();
  try {
    coordinator.restore(editor.native, { loopGroupChat: {
      workspaceKey: task.workspaceKey, taskId: task.id, cli: task.cli, sessionId: task.sessionId ?? null,
    } }, task.workspaceKey);
    editor.send({ type: "loopGroupChatChat:loadingReady" });
    await delay(0);
    await delay(0);
    assert.equal(task.status, "running");
    assert.equal(env.runs, 0);
    assert.equal(deps.panelsByTaskId.get(task.id)?.getState()?.task.status, "running");
  } finally {
    editor.editor.dispose();
  }
});

for (const obstacle of ["task-record", "execution-claim"] as const) {
test(`按任务 ID 打开经典群聊在 ${obstacle} 暂不可用后刷新原页`, async () => {
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreateWebviewPanel = vscode.window.createWebviewPanel;
  const editor = createRestoredEditor();
  vscode.window.createWebviewPanel = (() => editor.native) as typeof vscode.window.createWebviewPanel;
  const { task, deps, coordinator } = createContinuationRecoveryHarness();
  task.status = "running";
  task.schedulingMode = "classic";
  deps.panelsByTaskId.clear();
  deps.getActiveConversationTaskId = () => assert.fail("显式任务 ID 不得依赖主任务标签");
  deps.readDisplaySnapshot = (taskId) => taskId === task.id ? task : null;
  let blocked = true;
  let taskReads = 0;
  deps.readTaskRecord = () => {
    taskReads += 1;
    return blocked && obstacle === "task-record" ? null : task;
  };
  let reconcileCalls = 0;
  deps.reconcileInterruptedTask = (observed) => {
    assert.equal(observed.id, task.id);
    reconcileCalls += 1;
    if (blocked) return observed;
    task.status = "stopped";
    task.runtimeInterrupted = true;
    return task;
  };

  try {
    const opening = coordinator.open(task.id);
    await delay(0);
    editor.send({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    const panel = deps.panelsByTaskId.get(task.id);
    assert.ok(panel);
    assert.equal(panel.getState()?.task.status, "running");
    assert.equal(panel.getState()?.task.canContinue, false);
    assert.equal(taskReads, 1);
    const firstPaintChecks = obstacle === "execution-claim" ? 1 : 0;
    assert.equal(reconcileCalls, firstPaintChecks);
    blocked = false;

    await delay(700);
    assert.equal(deps.panelsByTaskId.get(task.id), panel);
    const refreshed = panel.getState()?.task;
    assert.equal(taskReads, 2);
    assert.equal(reconcileCalls, firstPaintChecks + 1);
    assert.equal(refreshed?.status, "stopped");
    assert.equal(task.runtimeInterrupted, true);
    assert.equal(refreshed?.canContinue, true);
  } finally {
    editor.editor.dispose();
    vscode.window.createWebviewPanel = previousCreateWebviewPanel;
  }
});
}

test("有本地执行者的权威 running 记录不触发失联核对或短时重试", async () => {
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreateWebviewPanel = vscode.window.createWebviewPanel;
  const editor = createRestoredEditor();
  vscode.window.createWebviewPanel = (() => editor.native) as typeof vscode.window.createWebviewPanel;
  const { task, deps, coordinator } = createContinuationRecoveryHarness();
  task.status = "running";
  task.schedulingMode = "classic";
  deps.panelsByTaskId.clear();
  deps.getActiveConversationTaskId = () => assert.fail("显式任务 ID 不应查询主任务 Tab");
  deps.readDisplaySnapshot = () => task;
  let taskReads = 0;
  deps.readTaskRecord = () => { taskReads += 1; return task; };
  deps.collectRunningTaskIds = () => new Set([task.id]);
  deps.reconcileInterruptedTask = () => assert.fail("有执行者的任务无需核对");

  try {
    const opening = coordinator.open(task.id);
    await delay(0);
    editor.send({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    await delay(700);
    const displayed = deps.panelsByTaskId.get(task.id)?.getState()?.task;
    assert.equal(taskReads, 1);
    assert.equal(displayed?.status, "running");
    assert.equal(displayed?.canContinue, false);
  } finally {
    editor.editor.dispose();
    vscode.window.createWebviewPanel = previousCreateWebviewPanel;
  }
});

test("按 ID 打开和 serializer 在没有快照时重试暂时不可读的原任务", async () => {
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreateWebviewPanel = vscode.window.createWebviewPanel;
  const directEditor = createRestoredEditor();
  vscode.window.createWebviewPanel = (() => directEditor.native) as typeof vscode.window.createWebviewPanel;
  const direct = createContinuationRecoveryHarness();
  direct.task.schedulingMode = "classic";
  direct.deps.panelsByTaskId.clear();
  direct.deps.readDisplaySnapshot = () => null;
  let directReads = 0;
  direct.deps.readTaskRecord = () => ++directReads === 1 ? null : direct.task;
  try {
    const directOpening = direct.coordinator.open(direct.task.id);
    await delay(150);
    directEditor.send({ type: "loopGroupChatChat:loadingReady" });
    await directOpening;
    assert.ok(directReads >= 2);
    assert.equal(direct.deps.panelsByTaskId.get(direct.task.id)?.getState()?.task.id, direct.task.id);
  } finally {
    directEditor.editor.dispose();
    vscode.window.createWebviewPanel = previousCreateWebviewPanel;
  }

  const restored = createRestoredEditor();
  const serializer = createContinuationRecoveryHarness();
  serializer.task.schedulingMode = "classic";
  serializer.deps.panelsByTaskId.clear();
  serializer.deps.readDisplaySnapshot = () => null;
  let serializerReads = 0;
  serializer.deps.readTaskRecord = () => ++serializerReads === 1 ? null : serializer.task;
  serializer.coordinator.restore(restored.native, { loopGroupChat: {
    taskId: serializer.task.id,
    workspaceKey: serializer.task.workspaceKey,
    cli: serializer.task.cli,
    sessionId: serializer.task.sessionId ?? null,
  } }, serializer.task.workspaceKey);
  await delay(150);
  restored.send({ type: "loopGroupChatChat:loadingReady" });
  await delay(0);
  assert.ok(serializerReads >= 2);
  assert.equal(serializer.deps.panelsByTaskId.get(serializer.task.id)?.getState()?.task.id, serializer.task.id);
  assert.equal(restored.editor.disposed, false);
  restored.editor.dispose();
});

test("旧群聊绑定只在权威记录证明已提交会话迁移后更新", async () => {
  const task = createStoppedTask();
  task.schedulingMode = "classic";
  task.cli = "dsh";
  const oldBinding = { taskId: task.id, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: null };
  const nextSessionId = "dsh-native-session";
  const nextStoreFile = buildLoopTaskStoreFile(task.cli, task.workspaceKey, nextSessionId, task.id);
  const currentTask = { ...task, sessionId: nextSessionId, taskStoreFile: nextStoreFile };
  const { deps, coordinator } = createContinuationRecoveryHarness();
  deps.panelsByTaskId.clear();
  deps.getActiveConversationTaskId = () => assert.fail("恢复必须使用编辑器绑定");
  deps.readDisplaySnapshot = () => null;
  const boundReads: unknown[] = [];
  deps.readTaskRecord = readTaskPortFromExtension({
    activeWorkspaceKey: task.workspaceKey,
    readLoopTaskRecord: () => assert.fail("serializer must preserve its source binding"),
    readKnownOrdinaryLoopTaskRecord: (taskId: string, binding: unknown) => {
      assert.equal(taskId, task.id);
      boundReads.push(binding);
      return currentTask;
    },
  });
  const restored = createRestoredEditor();

  coordinator.restore(restored.native, { loopGroupChat: oldBinding }, task.workspaceKey);
  restored.send({ type: "loopGroupChatChat:loadingReady" });
  await delay(0);
  assert.deepEqual(boundReads, [oldBinding, { ...oldBinding, sessionId: nextSessionId }]);
  assert.equal(deps.panelsByTaskId.get(task.id)?.binding?.sessionId, nextSessionId);
  assert.equal(deps.panelsByTaskId.get(task.id)?.getState()?.task.id, task.id);
  assert.equal(restored.editor.disposed, false);
  restored.editor.dispose();

  const reused = createRestoredEditor();
  const reusable = createContinuationRecoveryHarness();
  reusable.task.schedulingMode = "classic";
  reusable.task.sessionId = null;
  reusable.task.cli = task.cli;
  const reusableBinding = {
    taskId: reusable.task.id,
    workspaceKey: reusable.task.workspaceKey,
    cli: reusable.task.cli,
    sessionId: reusable.task.sessionId ?? null,
  };
  reusable.deps.panelsByTaskId.clear();
  reusable.deps.readTaskRecord = () => reusable.task;
  reusable.deps.readDisplaySnapshot = () => reusable.task;
  reusable.coordinator.restore(reused.native, { loopGroupChat: reusableBinding }, reusable.task.workspaceKey);
  await delay(0);
  reused.send({ type: "loopGroupChatChat:loadingReady" });
  await delay(0);
  const existingPanel = reusable.deps.panelsByTaskId.get(reusable.task.id);
  assert.ok(existingPanel);
  Object.assign(reusable.task, { sessionId: nextSessionId, taskStoreFile: nextStoreFile });
  reusable.deps.readTaskRecord = (_taskId, binding) => {
    assert.ok(binding, "restored panel reads must retain their original binding");
    return reusable.task;
  };
  reusable.deps.readDisplaySnapshot = () => null;
  await reusable.coordinator.refresh(reusable.task.id);
  assert.equal(reusable.deps.panelsByTaskId.get(reusable.task.id), existingPanel);
  assert.equal(existingPanel.binding?.sessionId, nextSessionId);
  assert.ok(reused.posted.some((message: any) => message.type === "loopGroupChatChat:sessionBinding"
    && message.binding.sessionId === nextSessionId));
  let readable = true;
  let loseRecordDuringRestore = true;
  const resumedSessions: Array<string | null | undefined> = [];
  const continueReads: unknown[] = [];
  reusable.deps.readTaskRecord = (_taskId, binding) => {
    if (binding) continueReads.push(binding);
    return readable ? reusable.task : null;
  };
  reusable.deps.restoreOriginalLoopRuntime = async (task) => {
    resumedSessions.push(task.sessionId);
    if (loseRecordDuringRestore) readable = false;
    return { ok: true, target: { tabId: "main-tab", cli: task.cli } };
  };
  const continueOriginal = (requestId: string) => reusable.coordinator.handleMessage(reusable.task.id,
    { type: "loopGroupChatChat:continueTask", requestId }, existingPanel);
  await continueOriginal("record-unavailable");
  assert.equal(reusable.runs, 0);
  assert.equal(existingPanel.getState()?.task.canContinue, false);
  readable = true;
  loseRecordDuringRestore = false;
  await Promise.all([continueOriginal("retry"), continueOriginal("duplicate-retry")]);
  assert.equal(reusable.runs, 1);
  assert.deepEqual(resumedSessions, [nextSessionId, nextSessionId]);
  assert.ok(continueReads.length > 0);
  for (const binding of continueReads) assert.deepEqual(binding, { ...reusableBinding, sessionId: nextSessionId });
  reused.editor.dispose();
});

test("旧群聊绑定不会把 null 当通配符或接受未证明的任务身份", async () => {
  for (const mismatch of ["task-id", "workspace", "cli", "unproven", "unreadable"] as const) {
    const task = createStoppedTask();
    task.schedulingMode = "classic";
    const binding = { taskId: task.id, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: null };
    const migrated = {
      ...task,
      ...(mismatch === "task-id" ? { id: "another-task" } : {}),
      ...(mismatch === "workspace" ? { workspaceKey: "another-workspace" } : {}),
      ...(mismatch === "cli" ? { cli: "dsh" as const } : {}),
      sessionId: "dsh-native-session",
      taskStoreFile: buildLoopTaskStoreFile(mismatch === "cli" ? "dsh" : task.cli, task.workspaceKey, "dsh-native-session", task.id),
    };
    const { deps, coordinator } = createContinuationRecoveryHarness();
    deps.panelsByTaskId.clear();
    deps.readDisplaySnapshot = () => mismatch === "unproven" ? migrated : null;
    const sources: unknown[] = [];
    deps.readTaskRecord = (_taskId, source) => {
      sources.push(source);
      if (mismatch === "unreadable" || (mismatch === "unproven" && source)) return null;
      return migrated;
    };
    const restored = createRestoredEditor();
    coordinator.restore(restored.native, { loopGroupChat: binding }, task.workspaceKey);
    await delay(350);
    assert.equal(deps.panelsByTaskId.has(task.id), false, mismatch);
    assert.equal(restored.editor.disposed, true, mismatch);
    assert.ok(sources.length > 0);
    for (const source of sources) assert.deepEqual(source, binding, mismatch);
  }
});

test("group chat stop closes execution before recording its user stop source", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = "classic";
  env.task.status = "running";
  const effects: unknown[] = [];
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  env.deps.stopRunsForTask = (taskId) => { effects.push(["cancel", taskId]); };
  env.deps.markTaskStoppedByUser = (taskId, source) => {
    effects.push(["persist", taskId, source]);
    return null;
  };
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:stopTask" });
  assert.deepEqual(effects, [["cancel", env.task.id], ["persist", env.task.id, "group-chat"]]);
});

test("group chat rejects a stale stop request when continuation is available", async () => {
  const env = createContinuationRecoveryHarness();
  let stops = 0;
  env.deps.stopRunsForTask = () => { stops += 1; };
  env.deps.markTaskStoppedByUser = () => { stops += 1; return env.task; };

  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:stopTask" });

  assert.equal(stops, 0);
});

test("saving a Loop+ group chat template applies the stored template to the current task", async () => {
  const env = createContinuationRecoveryHarness();
  const old = { id: "release", name: "交付", checks: ["security" as const], otherText: "", systemDefault: false };
  const saved = { id: old.id, name: old.name, checks: ["other" as const], otherText: "核对变更记录", updatedAt: 3 };
  const snapshot = { id: saved.id, name: saved.name, checks: saved.checks, otherText: saved.otherText, systemDefault: false };
  env.task.loopPlusAcceptancePlan = old;
  env.deps.saveLoopPlusAcceptancePlan = () => ({ ok: true, plan: saved, plans: [saved], selection: saved.id });
  env.deps.applyLoopPlusAcceptancePlan = (taskId, plan) => {
    assert.equal(taskId, env.task.id);
    assert.deepEqual(plan, saved);
    env.task.loopPlusAcceptancePlan = snapshot;
    return { ok: true, plan: snapshot };
  };
  await env.coordinator.handleMessage(env.task.id, { type: "saveLoopPlusAcceptancePlan", ...saved });
  assert.deepEqual(buildLoopGroupChatPanelState(env.task, env.deps).acceptancePlan, snapshot);
  assert.deepEqual(env.messages.at(-1), {
    type: "loopPlusAcceptancePlanSaved", plan: saved, plans: [saved], selection: saved.id, taskAcceptancePlan: snapshot,
  });
});

test("group chat distinguishes a failed template save from a failed task update", async () => {
  const env = createContinuationRecoveryHarness();
  const saved = { id: "release", name: "交付", checks: [], otherText: "", updatedAt: 3 };
  const message = { type: "saveLoopPlusAcceptancePlan" as const, ...saved };
  let applications = 0;
  env.deps.applyLoopPlusAcceptancePlan = () => { applications += 1; return { ok: false, error: "任务写入失败" }; };
  env.deps.saveLoopPlusAcceptancePlan = () => ({ ok: false, error: "模板写入失败" });
  await env.coordinator.handleMessage(env.task.id, message);
  assert.equal(applications, 0);
  assert.deepEqual(env.messages.at(-1), { type: "loopPlusAcceptancePlanSaved", error: "模板写入失败" });
  env.deps.saveLoopPlusAcceptancePlan = () => ({ ok: true, plan: saved, plans: [saved], selection: saved.id });
  await env.coordinator.handleMessage(env.task.id, message);
  assert.equal(applications, 1);
  assert.deepEqual(env.messages.at(-1), {
    type: "loopPlusAcceptancePlanSaved", plan: saved, plans: [saved], selection: saved.id, applyError: "模板已保存。任务写入失败",
  });
});

for (const schedulingMode of ["classic", "event_driven"] as const) {
  for (const status of ["running", "needs-review", "error", "stopped", "completed"] as const) {
    test(`main member opens its conversation in ${schedulingMode} ${status}`, async () => {
      const env = createContinuationRecoveryHarness();
      env.task.schedulingMode = schedulingMode;
      env.task.status = status;
      const calls: string[] = [];
      const originalTask = JSON.stringify(env.task);
      env.deps.resolveMainPromptTarget = (task, options) => {
        assert.equal(task, env.task);
        assert.deepEqual(options, { createIfMissing: true });
        calls.push("resolve");
        return { tabId: "main-tab", cli: task.cli, sessionId: task.sessionId };
      };
      env.deps.isTabRunActive = () => { assert.fail("navigation must be available when idle"); };
      env.deps.revealPanelView = async () => { calls.push("reveal"); };
      env.deps.switchVisibleConversationTabForLoop = async tabId => { calls.push(`switch:${tabId}`); };
      await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:openMainConversation" });
      assert.deepEqual(calls, ["resolve", "reveal", "switch:main-tab"]);
      assert.equal(JSON.stringify(env.task), originalTask);
      assert.equal(env.runs, 0);
      assert.deepEqual(env.warnings, []);
    });
  }
}

test("main member navigation ignores missing tasks and reports unavailable conversations", async () => {
  const env = createContinuationRecoveryHarness();
  const notices: string[] = [];
  env.deps.readTaskRecord = taskId => taskId === env.task.id ? env.task : null;
  env.deps.resolveMainPromptTarget = () => null;
  env.deps.revealPanelView = async () => { assert.fail("must not reveal an unavailable task"); };
  env.deps.showInformationMessage = message => { notices.push(message); };
  await env.coordinator.handleMessage("missing-task", { type: "loopGroupChatChat:openMainConversation" });
  assert.deepEqual(notices, []);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:openMainConversation" });
  assert.deepEqual(notices, ["无法找到此主任务的对话标签页，请刷新群聊后重试。"]);
  assert.equal(env.runs, 0);
});

test("main member navigation reports a failed switch and allows retry", async () => {
  const env = createContinuationRecoveryHarness();
  env.deps.switchVisibleConversationTabForLoop = async () => { throw new Error("无法恢复会话配置"); };
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:openMainConversation" });
  assert.deepEqual(env.warnings, ["打开主任务对话失败：无法恢复会话配置"]);
  let switches = 0;
  env.deps.switchVisibleConversationTabForLoop = async () => { switches += 1; };
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:openMainConversation" });
  assert.equal(switches, 1);
  assert.equal(env.runs, 0);
});

for (const schedulingMode of ["classic", "event_driven"] as const) {
  test(`running member opens its existing AI conversation tab in ${schedulingMode}`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.schedulingMode = schedulingMode;
    env.task.status = "running";
    env.task.subTasks = [{ id: "subtask-1", title: "同名成员", status: "running" }];
    const calls: string[] = [];
    const originalTask = JSON.stringify(env.task);
    env.deps.resolveSubtaskConversationTabId = (task, subtaskId) => {
      assert.equal(task, env.task);
      assert.equal(subtaskId, "subtask-1");
      return "subtask-tab";
    };
    env.deps.isTabRunActive = (tabId) => tabId === "subtask-tab";
    env.deps.revealPanelView = async () => { calls.push("reveal"); };
    env.deps.switchVisibleConversationTabForLoop = async (tabId) => { calls.push(`switch:${tabId}`); };
    await env.coordinator.handleMessage(env.task.id, {
      type: "loopGroupChatChat:openSubtaskConversation", subtaskId: "subtask-1",
    });
    assert.deepEqual(calls, ["reveal", "switch:subtask-tab"]);
    assert.equal(JSON.stringify(env.task), originalTask);
    assert.equal(env.runs, 0);
    assert.deepEqual(env.warnings, []);
  });
}

test("member navigation ignores invalid, missing and foreign subtask identities", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.subTasks = [{ id: "subtask-1", title: "同名成员", status: "running" }];
  env.deps.readTaskRecord = (taskId) => taskId === env.task.id ? env.task : null;
  env.deps.resolveSubtaskConversationTabId = () => { throw new Error("must not resolve invalid identity"); };
  env.deps.revealPanelView = async () => { assert.fail("must not reveal"); };
  for (const subtaskId of [undefined, "", "  ", 5, "foreign-subtask"]) {
    await env.coordinator.handleMessage(env.task.id, {
      type: "loopGroupChatChat:openSubtaskConversation", subtaskId,
    } as never);
  }
  await env.coordinator.handleMessage("missing-parent", {
    type: "loopGroupChatChat:openSubtaskConversation", subtaskId: "subtask-1",
  });
  assert.deepEqual(env.warnings, []);
});

test("opening a missing explicit task ID does not fall through to a different recent task", async () => {
  const env = createContinuationRecoveryHarness();
  let picks = 0;
  env.deps.readTaskRecord = () => null;
  env.deps.getActiveConversationTaskId = () => "another-task";
  env.deps.pickTask = async () => { picks += 1; return env.task; };
  await env.coordinator.open(env.task.id);
  assert.equal(picks, 0);
  assert.equal(env.warnings[0], "loopGroupChatChat.taskMissing");
  assert.equal(env.warnings.length, 1);
});

for (const unavailable of ["missing", "finished", "finished-during-reveal"] as const) {
  test(`member navigation handles a ${unavailable} tab without switching`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.subTasks = [{ id: "subtask-1", title: "成员", status: "running" }];
    const notices: string[] = [];
    let active = unavailable !== "finished";
    env.deps.resolveSubtaskConversationTabId = () => unavailable === "missing" ? null : "subtask-tab";
    env.deps.isTabRunActive = () => active;
    env.deps.revealPanelView = async () => {
      assert.equal(unavailable, "finished-during-reveal");
      active = false;
    };
    env.deps.showInformationMessage = (message) => { notices.push(message); };
    env.deps.switchVisibleConversationTabForLoop = async () => { assert.fail("must not switch"); };
    await env.coordinator.handleMessage(env.task.id, {
      type: "loopGroupChatChat:openSubtaskConversation", subtaskId: "subtask-1",
    });
    assert.equal(notices.length, 1);
    assert.match(notices[0], /请刷新群聊/u);
    assert.equal(env.runs, 0);
  });
}

test("member navigation reports a failed panel switch without running a prompt", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.subTasks = [{ id: "subtask-1", title: "成员", status: "running" }];
  env.deps.resolveSubtaskConversationTabId = () => "subtask-tab";
  env.deps.isTabRunActive = () => true;
  env.deps.switchVisibleConversationTabForLoop = async () => { throw new Error("无法恢复会话配置"); };
  await env.coordinator.handleMessage(env.task.id, {
    type: "loopGroupChatChat:openSubtaskConversation", subtaskId: "subtask-1",
  });
  assert.deepEqual(env.warnings, ["打开子任务对话失败：无法恢复会话配置"]);
  assert.equal(env.runs, 0);
});

for (const running of [true, false]) {
  test(`switching task models ${running ? "does not interrupt running calls" : "automatically continues paused work"}`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.status = running ? "running" : "stopped";
    env.deps.isTabRunActive = () => running;
    let resumed = 0;
    env.deps.updateTaskRecord = (_taskId, patch) => Object.assign(env.task, patch);
    env.deps.collectRunningTaskIds = () => new Set(running ? [env.task.id] : []);
    env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
    env.deps.resumeLoopSubtasks = () => { resumed += 1; };
    const prompts: Array<Parameters<typeof env.deps.runLoopPrompt>[0]> = [];
    const runLoopPrompt = env.deps.runLoopPrompt;
    env.deps.runLoopPrompt = async (...args) => { prompts.push(args[0]); await runLoopPrompt(...args); };
    await env.coordinator.switchModels(env.task.id, { main: "new-model", fullstack: "new-model" }, { main: "xhigh", fullstack: "max" });
    await delay(0);
    assert.equal(env.task.modelRouting?.main.model, "new-model");
    assert.equal(env.task.modelRouting?.subtaskFullstack?.model, "new-model");
    assert.equal(env.task.originProfile?.mainThinkingMode, "xhigh");
    assert.equal(env.task.originProfile?.subtaskFullstackThinkingMode, "max");
    assert.equal(env.runs, running ? 0 : 1);
    if (!running) {
      assert.equal(prompts[0].loopMainThinkingMode, "xhigh");
      assert.equal(prompts[0].loopSubtaskFullstackThinkingMode, "max");
    }
    assert.equal(resumed, 0);
    assert.deepEqual(env.warnings, []);
    assert.ok(env.messages.some((message) => message.type === "loopGroupChatChat:switchModelsSettled"));
  });
}

for (const savedProfile of [true, false]) {
  test(`经典 Loop 继续先恢复子任务并在完成后保留继续说明，原档案=${savedProfile}`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.schedulingMode = "classic";
    if (!savedProfile) env.task.originProfile = undefined;
    const originalRouting = JSON.stringify(env.task.modelRouting);
    let resumed = 0;
    let resumeMain = () => undefined as void;
    const inputs: Array<Parameters<typeof env.deps.runLoopPrompt>[0]> = [];
    env.deps.resumeLoopSubtasks = (taskId, resume) => {
      assert.equal(taskId, env.task.id);
      resumed += 1;
      resumeMain = () => { void resume(() => undefined); };
      return true;
    };
    env.deps.runLoopPrompt = async (prompt) => { inputs.push(prompt); };

    await env.coordinator.handleMessage(env.task.id, {
      type: "loopGroupChatChat:continueTask", prompt: "继续完成剩余子任务",
    } as never);
    assert.equal(resumed, 1);
    assert.equal(inputs.length, 0);
    env.task.status = "running";
    env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
    resumeMain();
    await delay(0);
    assert.equal(resumed, 1);
    assert.equal(inputs[0]?.loopContinuePrompt, "继续完成剩余子任务");
    assert.equal(JSON.stringify(env.task.modelRouting), originalRouting);
    assert.deepEqual(env.warnings, []);
  });
}

test("Loop+ 继续在主任务恢复时一次提交消息与待验收结果", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.status = "running";
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  const messages: Array<string | undefined> = [];
  env.deps.resumeLoopSubtasks = () => assert.fail("继续应走父任务恢复");
  env.deps.notifyLoopPlusUserMessage = () => assert.fail("继续消息必须随恢复队列一起提交");
  env.deps.runLoopPrompt = async (_input, options) => { messages.push(options.resumeUserMessage); };
  const before = JSON.stringify(env.task);
  await env.coordinator.continueTask(env.task.id, "继续完成剩余子任务");
  assert.deepEqual(messages, ["继续完成剩余子任务"]);
  assert.deepEqual(env.warnings, []);
  assert.equal(JSON.stringify(env.task), before);
  assert.ok(env.messages.some((message) => message.type === "loopGroupChatChat:continueTaskSettled"));
});

for (const reason of ["completed", "busy", "classic-failure-limit", "restore-failed"] as const) {
  test(`继续执行在 ${reason} 时不启动子任务`, async () => {
    const env = createContinuationRecoveryHarness();
    let resumed = 0;
    env.deps.resumeLoopSubtasks = () => { resumed += 1; return true; };
    if (reason === "completed") env.task.status = "completed";
    if (reason === "busy") {
      env.task.status = "running";
      env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
      env.deps.isTabRunActive = () => true;
    }
    if (reason === "classic-failure-limit") {
      env.task.schedulingMode = "classic";
      env.task.mainAiFailureLimitReached = true;
    }
    if (reason === "restore-failed") {
      env.deps.restoreOriginalLoopRuntime = async () => ({ ok: false, message: "配置已失效" });
    }
    await env.coordinator.continueTask(env.task.id, "继续执行");
    assert.equal(resumed, 0);
    assert.equal(env.runs, 0);
    assert.ok(env.messages.some((message) => message.type === "loopGroupChatChat:continueTaskSettled"));
  });
}

test("子任务恢复异常后继续按钮收尾并允许重试", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = "classic";
  env.deps.resumeLoopSubtasks = () => { throw new Error("子任务恢复失败"); };
  await env.coordinator.continueTask(env.task.id, "继续执行");
  assert.deepEqual(env.warnings, ["子任务恢复失败"]);
  assert.equal(env.runs, 0);
  env.deps.resumeLoopSubtasks = () => false;
  await env.coordinator.continueTask(env.task.id, "重试继续");
  assert.equal(env.runs, 1);
});

test("opening reveals before model preparation, coalesces clicks and reads the latest task", async () => {
  const env = createContinuationRecoveryHarness();
  const events: string[] = [];
  let releasePaint!: (ready: boolean) => void;
  const paint = new Promise<boolean>((resolve) => { releasePaint = resolve; });
  let releaseModels!: () => void;
  const models = new Promise<void>((resolve) => { releaseModels = resolve; });
  let shownPrompt = "";
  const panel = {
    showLoading: () => { events.push("reveal"); return paint; },
    setAskThread: () => undefined,
    update: (state: import("../../webview/loopGroupChatPanel").LoopGroupChatPanelState) => {
      events.push("show"); shownPrompt = state.task.rootPrompt;
    },
  };
  env.deps.panelsByTaskId.set(env.task.id, panel as never);
  env.deps.prepareModelSwitchOptions = async () => { events.push("models"); await models; };
  const first = env.coordinator.open(env.task.id);
  const second = env.coordinator.open(env.task.id);
  await delay(0);
  assert.deepEqual(events, ["reveal", "reveal"]);
  releasePaint(true);
  await delay(0);
  assert.equal(events.filter((event) => event === "models").length, 1);
  await env.coordinator.refresh(env.task.id);
  env.task.rootPrompt = "加载期间更新后的任务";
  releaseModels();
  await Promise.all([first, second]);
  assert.equal(shownPrompt, "加载期间更新后的任务");
  assert.equal(events.filter((event) => event === "show").length, 1);
});

for (const outcome of ["closed-before-paint", "closed-during-models", "failed"] as const) {
  test(`opening handles ${outcome} without reviving a disposed page`, async () => {
    const env = createContinuationRecoveryHarness();
    let shown = 0;
    let failed = 0;
    const panel = {
      showLoading: async () => outcome !== "closed-before-paint",
      getState: () => undefined,
      setAskThread: () => undefined,
      update: () => { shown += 1; },
      showLoadingError: () => { failed += 1; },
    };
    env.deps.panelsByTaskId.set(env.task.id, panel as never);
    env.deps.prepareModelSwitchOptions = async () => {
      if (outcome === "failed") throw new Error("读取模型失败");
      env.deps.panelsByTaskId.delete(env.task.id);
    };
    await env.coordinator.open(env.task.id);
    assert.equal(shown, 0);
    assert.equal(failed, outcome === "failed" ? 1 : 0);
  });
}

test("invalid thinking switch does not persist or resume any role", async () => {
  const env = createContinuationRecoveryHarness();
  let writes = 0;
  let resumed = 0;
  env.deps.updateTaskRecord = () => { writes += 1; return env.task; };
  env.deps.resumeLoopSubtasks = () => { resumed += 1; };
  env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
  const before = JSON.stringify(env.task);
  await env.coordinator.switchModels(env.task.id, { main: "new-model", fullstack: "new-model" }, { main: "foreign", fullstack: "max" });
  assert.equal(writes, 0);
  assert.equal(resumed, 0);
  assert.equal(env.runs, 0);
  assert.equal(JSON.stringify(env.task), before);
  assert.match(env.warnings[0], /思考力度已不可用/u);
});

test("invalid model switch does not write or resume a task", async () => {
  const env = createContinuationRecoveryHarness();
  let writes = 0;
  env.deps.updateTaskRecord = () => { writes += 1; return env.task; };
  env.deps.getLoopModelSwitchOptions = () => [{ value: "available", label: "可用模型" }];
  await env.coordinator.switchModels(env.task.id, { main: "foreign", fullstack: "available" });
  assert.equal(writes, 0);
  assert.equal(env.runs, 0);
  assert.equal(env.warnings.length, 1);
});

test("duplicate model submissions save and resume only once while options load", async () => {
  const env = createContinuationRecoveryHarness();
  let writes = 0;
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  env.deps.prepareModelSwitchOptions = () => gate;
  env.deps.updateTaskRecord = (_taskId, patch) => { writes += 1; return Object.assign(env.task, patch); };
  env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
  const models = { main: "new-model", fullstack: "new-model" };
  const first = env.coordinator.switchModels(env.task.id, models);
  const second = env.coordinator.switchModels(env.task.id, models);
  release();
  await Promise.all([first, second]);
  await delay(0);
  assert.equal(writes, 1);
  assert.equal(env.runs, 1);
});

test("model switch resumes a cold task despite stale persisted running status", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.status = "running";
  env.deps.updateTaskRecord = (_taskId, patch) => Object.assign(env.task, patch);
  env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
  env.deps.resumeLoopSubtasks = () => false;
  await env.coordinator.switchModels(env.task.id, { main: "new-model", fullstack: "new-model" });
  await delay(0);
  await delay(0);
  assert.equal(env.runs, 1);
  assert.deepEqual(env.warnings, []);
});

test("model switch can resume paused Loop+ control while a sibling child remains active", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.status = "needs-review";
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  env.deps.updateTaskRecord = (_taskId, patch) => Object.assign(env.task, patch);
  env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
  env.deps.resumeLoopSubtasks = () => false;
  await env.coordinator.switchModels(env.task.id, { main: "new-model", fullstack: "new-model" });
  await delay(0);
  assert.equal(env.runs, 1);
  assert.deepEqual(env.warnings, []);
});

test("继续通过面板消息唤醒仍持有控制器但主模型空闲的 Loop+ 任务", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.status = "running";
  env.task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  let runOptions: Parameters<typeof env.deps.runLoopPrompt>[1] | undefined;
  env.deps.runLoopPrompt = async (_input, options) => { runOptions = options; };

  await env.coordinator.handleMessage(env.task.id, {
    type: "loopGroupChatChat:continueTask",
    prompt: "继续执行",
  } as never);

  assert.equal(env.runs, 0);
  assert.equal(runOptions?.resumeRequested, true);
  assert.equal(runOptions?.resumeUserMessage, "继续执行");
  assert.equal(env.messages.find((message) => message.type === "loopGroupChatChat:continueTaskSettled")?.canContinue, true);
  assert.deepEqual(env.warnings, []);
});

test("Loop+ 面板只在主模型空闲时显示继续入口，即使后台控制器仍存在", () => {
  const env = createContinuationRecoveryHarness();
  env.task.status = "running";
  env.task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  const idle = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.equal(idle.mainModelBusy, false);
  assert.equal(idle.loopPlus?.activity, "idle");
  assert.equal(idle.task.canContinue, true);
  assert.equal(idle.task.canStop, false);

  env.deps.isTabRunActive = () => true;
  env.deps.getActiveMainActivity = (task, tabId) => task.id === env.task.id && tabId === "main-tab" ? "deciding" : undefined;
  const busy = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.equal(busy.mainActivity, "deciding");
  assert.equal(busy.mainModelBusy, true);
  assert.equal(busy.task.canContinue, false);
  assert.equal(busy.loopPlus?.activity, "running");
  assert.equal(busy.rounds[0]?.participants[0]?.status, "running");

  env.deps.isTabRunActive = () => false;
  env.deps.resolveMainPromptTarget = () => null;
  const inactive = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.equal(inactive.loopPlus?.activity, "idle");
});

test("Loop+ 活动子任务执行时只显示中止，全部中断后显示继续", async () => {
  const env = createContinuationRecoveryHarness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([
    { subtaskId: "A", attemptId: "a-1", writeFiles: ["src/a.ts"] },
    { subtaskId: "B", attemptId: "b-1", writeFiles: ["src/b.ts"] },
  ]);
  env.task.status = "running";
  env.task.loopPlus = scheduler.snapshot();
  env.task.subTasks = ["A", "B"].map((id) => ({ id, title: id, status: "running" }));
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);

  const active = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.equal(active.loopPlus?.activity, "waiting");
  assert.equal(active.task.canStop, true);
  assert.equal(active.task.canContinue, false);
  env.deps.collectRunningTaskIds = () => new Set();
  assert.equal(buildLoopGroupChatPanelState(env.task, env.deps).task.canContinue, false);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:continueTask", prompt: "继续执行" });
  assert.equal(env.runs, 0);
  assert.equal(env.messages.at(-1)?.canContinue, false);

  env.task.subTasks[0].status = "blocked";
  const mixed = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.equal(mixed.task.canStop, true);
  assert.equal(mixed.task.canContinue, false);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:continueTask", prompt: "继续执行" });
  assert.equal(env.runs, 0);
  assert.equal(env.messages.at(-1)?.canContinue, false);

  env.task.subTasks[1].status = "blocked";
  const interrupted = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.equal(interrupted.task.canStop, false);
  assert.equal(interrupted.task.canContinue, true);
});

test("其他窗口仍持有 Loop+ 时，本窗口没有执行 Tab 不代表任务中断", () => {
  const env = createContinuationRecoveryHarness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "worker", attemptId: "attempt-1" }]);
  Object.assign(env.task, { status: "running", loopPlus: scheduler.snapshot(), activeSubtaskIds: ["worker"],
    subTasks: [{ id: "worker", title: "正在执行", status: "running" }] });
  env.deps.collectRunningTaskIds = () => new Set();
  env.deps.getLiveSubtaskRuns = () => [];
  env.deps.hasForeignLoopPlusClaim = () => true;
  assert.equal(buildLoopGroupChatPanelState(env.task, env.deps).task.status, "running");
});

function createOccupiedLoopPlus() {
  const env = createContinuationRecoveryHarness();
  const { task, deps } = env;
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "worker", attemptId: "attempt-1" }]);
  Object.assign(task, { status: "running", loopPlus: scheduler.snapshot(), activeSubtaskIds: ["worker"],
    subTasks: [{ id: "worker", title: "原子任务", status: "running" }] });
  let occupied = true;
  deps.getLiveSubtaskRuns = () => [];
  deps.hasForeignLoopPlusClaim = () => occupied;
  deps.reconcileInterruptedTask = observed => occupied ? observed : Object.assign(task, {
    status: "stopped" as const, runtimeInterrupted: true, updatedAt: task.updatedAt + 1,
    subTasks: task.subTasks.map(member => ({ ...member, status: "blocked" as const })),
  });
  deps.recoverLoopOwner = async () => { occupied = false; };
  return { env, release: () => { occupied = false; } };
}

test("Loop+ 遗留运行中的子任务允许核验旧宿主，释放后同一请求只续跑一次", async () => {
  const { env, release } = createOccupiedLoopPlus();
  const { task, deps, coordinator } = env;
  const projected = buildLoopGroupChatPanelState(task, deps).task;
  assert.equal(projected.status, "running");
  assert.equal(projected.canContinue, true);
  assert.equal(projected.canStop, false);
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  let checks = 0;
  deps.recoverLoopOwner = async (_, current) => {
    checks++;
    await waiting;
    assert.ok(current());
    release();
  };
  const calls: Parameters<typeof deps.runLoopPrompt>[1][] = [];
  deps.runLoopPrompt = async (_, options) => { calls.push(options); };
  const request = { type: "loopGroupChatChat:continueTask", requestId: "first", prompt: "保留原进度" } as const;
  const first = coordinator.handleMessage(task.id, request);
  await coordinator.handleMessage(task.id, { ...request, requestId: "duplicate" });
  assert.equal(calls.length, 0);
  finish();
  await first;
  assert.equal(checks, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].resumeTaskId, task.id);
  assert.equal(calls[0].schedulingMode, "event_driven");
  assert.equal(calls[0].resumeUserMessage, request.prompt);
  assert.equal(task.runtimeInterrupted, true);
  assert.equal(createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot().running[0].attemptId, "attempt-1");
});

test("Loop+ 补充唤醒等待超时保留队列与重试入口，重试不会重新提交", async () => {
  const { env, release } = createOccupiedLoopPlus();
  const { task, deps, coordinator } = env;
  const logs: Record<string, unknown>[] = [];
  deps.logEvent = (event, entry) => logs.push({ event, ...entry });
  deps.normalizeSupplementalRequirement = value => String(value);
  deps.submitLoopPlusSupplement = (_, text) => {
    const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    scheduler.enqueueUserMessage(text);
    task.loopPlus = scheduler.snapshot();
    task.updatedAt++;
    return "stored";
  };
  deps.recoverLoopOwner = async () => { throw new LoopOwnerRecoveryError("owner_exit_timeout", "原宿主尚未退出"); };
  await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:supplementTask", prompt: "PRIVATE_TEXT" });
  await delay(0);
  assert.equal(env.runs, 0);
  assert.match(env.warnings[0], /补充需求已保存.*原宿主/);
  assert.equal(env.messages.at(-1)?.canContinue, true);
  const failure = logs.find(row => row.stage === "recover_loop_plus_owner" && row.boundary === "end");
  assert.equal(failure?.path, "loop_plus");
  assert.equal(failure?.reason, "owner_exit_timeout");
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_TEXT/);
  deps.recoverLoopOwner = async () => { release(); };
  await coordinator.continueTask(task.id);
  assert.equal(env.runs, 1);
  assert.deepEqual(createLoopPlusScheduler({ snapshot: task.loopPlus }).snapshot().userMessageQueue, ["PRIVATE_TEXT"]);
});

test("Loop+ 等待期间主会话被占用、停止、版本变化或其他宿主接管时放弃旧请求", async () => {
  for (const change of ["busy", "stop", "version", "owner"]) {
    const { env, release } = createOccupiedLoopPlus();
    const { task, deps } = env;
    task.status = "stopped";
    let checked = false;
    deps.recoverLoopOwner = async (_, current) => {
      checked = current();
      if (change === "owner") return;
      release();
      if (change === "busy") deps.isTabRunActive = () => true;
      if (change === "stop") task.userStopSource = "group-chat";
      if (change === "version") task.updatedAt++;
      assert.equal(current(), false);
    };
    await env.coordinator.continueTask(task.id);
    assert.equal(checked, true, change);
    assert.equal(env.runs, 0, change);
    assert.match(env.warnings[0], /变化/);
  }
});

test("Loop+ 活动主任务、子任务、验收或无效快照不请求原宿主退出", async () => {
  for (const reason of ["local", "child", "review", "busy", "compacting", "invalid", "failure", "completed"]) {
    const { env } = createOccupiedLoopPlus();
    const { task, deps } = env;
    let checks = 0;
    deps.recoverLoopOwner = async () => { checks++; };
    if (reason === "local") deps.collectRunningTaskIds = () => new Set([task.id]);
    if (reason === "child") deps.getLiveSubtaskRuns = () => [{ taskRole: "subtask", loopTaskId: task.id,
      loopSubtaskId: "worker", loopAttemptId: "attempt-1", loopRound: 1, startedAt: 5, stopped: false }];
    if (reason === "review") deps.getParallelReviewPhase = () => "running";
    if (reason === "busy") deps.isTabRunActive = () => true;
    if (reason === "compacting") deps.getActiveMainActivity = () => "compacting";
    if (reason === "invalid") task.loopPlus = { invalid: true };
    if (reason === "failure") Object.assign(task, { status: "needs-review", mainAiFailureLimitReached: true });
    if (reason === "completed") task.status = "completed";
    assert.equal(buildLoopGroupChatPanelState(task, deps).task.canContinue, false, reason);
    await env.coordinator.continueTask(task.id);
    assert.equal(checks, 0, reason);
    assert.equal(env.runs, 0, reason);
  }
});

test("Loop+ 补充唤醒在释放后直接消费已存消息，恢复会话时被接管则停止", async () => {
  for (const replaced of [true, false]) {
    const { env } = createOccupiedLoopPlus();
    const { task, deps } = env;
    deps.normalizeSupplementalRequirement = value => String(value);
    let submissions = 0;
    deps.submitLoopPlusSupplement = () => { submissions++; return "stored"; };
    deps.restoreOriginalLoopRuntime = async () => {
      assert.equal(deps.hasForeignLoopPlusClaim?.(task.id), false);
      if (replaced) deps.hasForeignLoopPlusClaim = () => true;
      return { ok: true, target: { tabId: "main-tab", cli: "codex" } };
    };
    const calls: Parameters<typeof deps.runLoopPrompt>[1][] = [];
    deps.runLoopPrompt = async (_, options) => { calls.push(options); };
    await env.coordinator.handleMessage(task.id, { type: "loopGroupChatChat:supplementTask", prompt: "新要求" });
    await delay(0);
    assert.equal(submissions, 1);
    assert.equal(calls.length, replaced ? 0 : 1);
    if (replaced) assert.match(env.warnings[0], /补充需求已保存.*执行权已变化/);
    else assert.equal(calls[0].resumeUserMessage, undefined);
  }
});

test("普通 Loop+ 无控制器且无实际子任务时，遗留运行状态允许群聊继续验收", async () => {
  const env = createContinuationRecoveryHarness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([{ subtaskId: "A", attemptId: "a1" }, { subtaskId: "B", attemptId: "b1" }]);
  Object.assign(env.task, { status: "running", loopPlus: scheduler.snapshot(), activeSubtaskIds: ["A", "B"],
    subTasks: [{ id: "A", title: "已交付", status: "blocked" }, { id: "B", title: "遗留运行", status: "running" }] });
  const original = structuredClone(env.task);
  env.deps.collectRunningTaskIds = () => new Set();
  env.deps.getLiveSubtaskRuns = () => [];
  const state = buildLoopGroupChatPanelState(env.task, env.deps);
  assert.ok(state.loopPlus?.ok);
  assert.equal(state.loopPlus.runningCount, 0);
  assert.equal(state.task.canContinue, true);
  assert.equal(state.task.canStop, false);
  assert.deepEqual(env.task, original);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:continueTask", prompt: "验收原交付" });
  assert.equal(env.runs, 1);
  assert.deepEqual(env.warnings, []);
});

test("Loop+ 子任务对话续跑期间群聊立即切换状态，兄弟和旧尝试保持中断", async () => {
  const env = createContinuationRecoveryHarness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([{ subtaskId: "A", attemptId: "a1" }]);
  scheduler.finish({ subtaskId: "A", attemptId: "a1", outcome: "completed" });
  const failed = scheduler.snapshot().currentReview!;
  scheduler.submitReviewBatch([failed.eventId], [loopPlusReviewVerdictFixture(failed.eventId, "failed", "需要返工")]);
  scheduler.dispatch([{ subtaskId: "A", attemptId: "a2" }, { subtaskId: "B", attemptId: "b1" }]);
  env.task.status = "running";
  env.task.loopPlus = scheduler.snapshot();
  env.task.subTasks = ["A", "B"].map(id => ({ id, title: id, status: "blocked", updatedAt: 12 }));
  const run = (subtaskId: string, attemptId?: string, stopped = false) => ({ taskRole: "subtask" as const, loopTaskId: env.task.id,
    loopSubtaskId: subtaskId, loopAttemptId: attemptId, loopRound: 1, startedAt: 20, stopped });
  const live = [run("A", "a1"), run("A"), run("A", "a2", true)];
  env.deps.getLiveSubtaskRuns = () => live;
  const render = () => buildLoopGroupChatPanelState(env.task, env.deps);
  const statuses = () => render().rounds[0].participants.filter(member => member.role === "subtask").map(member => member.status);
  assert.deepEqual(statuses(), ["waiting_continuation", "waiting_continuation"]);
  live.push(run("B"));
  assert.deepEqual(statuses(), ["waiting_continuation", "running"]);
  live.pop();
  live.push(run("B", "b1"));
  assert.deepEqual(statuses(), ["waiting_continuation", "running"]);
  live.push(run("A", "a2"));
  assert.deepEqual(statuses(), ["repairing", "running"]);
  const active = render();
  assert.ok(active.loopPlus?.ok);
  assert.equal(active.loopPlus.runningCount, 2);
  assert.equal(active.task.canContinue, false);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:continueTask", prompt: "继续执行" });
  assert.equal(env.runs, 0);
  assert.equal(env.messages.at(-1)?.canContinue, false);
  live.splice(-2);
  assert.deepEqual(statuses(), ["waiting_continuation", "waiting_continuation"]);
  assert.equal(render().task.canContinue, true);
  assert.deepEqual(env.task.subTasks.map(member => member.status), ["blocked", "blocked"]);
  scheduler.finish({ subtaskId: "B", attemptId: "b1", outcome: "completed" });
  env.task.loopPlus = scheduler.snapshot();
  live.push(run("B", "b1"));
  assert.deepEqual(statuses(), ["waiting_continuation", "queued_review"]);
});

test("群聊巡检重读错过通知的续跑与失联状态", async () => {
  const env = createContinuationRecoveryHarness();
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "A", attemptId: "a1" }]);
  env.task.status = "running";
  env.task.loopPlus = scheduler.snapshot();
  env.task.subTasks = [{ id: "A", title: "A", status: "blocked" }];
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  const live = [{ taskRole: "subtask" as const, loopTaskId: env.task.id, loopSubtaskId: "A", loopAttemptId: "a1", loopRound: 1, startedAt: 20 }];
  env.deps.getLiveSubtaskRuns = () => live;
  const statuses: string[] = [];
  env.deps.panelsByTaskId.get(env.task.id)!.update = (state) => {
    statuses.push(state.rounds[0].participants.find(member => member.id === "A")?.status ?? "missing");
  };
  env.coordinator.refreshOpenPanels();
  await new Promise(resolve => setImmediate(resolve));
  live.pop();
  scheduler.finish({ subtaskId: "A", attemptId: "a1", outcome: "unconfirmed" });
  env.task.loopPlus = scheduler.snapshot();
  env.coordinator.refreshOpenPanels();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(statuses, ["running", "queued_review"]);
});

test("经典 Loop 只展示活动批次中当前轮次的真实续跑，停止后恢复等待", () => {
  const env = createContinuationRecoveryHarness();
  Object.assign(env.task, { schedulingMode: "classic", status: "stopped", runtimeInterrupted: true, activeSubtaskIds: ["A", "B"] });
  env.task.subTasks = ["A", "B", "C"].map(id => ({ id, title: id, status: "blocked" }));
  env.deps.getActiveSubtaskIds = () => ["A", "B"];
  const run = { taskRole: "subtask" as const, loopTaskId: env.task.id, loopSubtaskId: "A", loopRound: env.task.currentRound, startedAt: 20 };
  const live = [{ ...run, loopRound: run.loopRound - 1 }, { ...run, loopTaskId: "另一任务" }, { ...run, loopSubtaskId: "C" }];
  env.deps.getLiveSubtaskRuns = () => live;
  const render = () => buildLoopGroupChatPanelState(env.task, env.deps);
  const members = () => render().rounds[0].participants.filter(member => member.role === "subtask");
  assert.deepEqual(members().map(member => member.status), ["waiting_continuation", "waiting_continuation", "blocked"]);
  live.push(run);
  assert.deepEqual(members().map(member => member.status), ["running", "waiting_continuation", "blocked"]);
  assert.equal(members()[0].lastStartedAt, 20);
  assert.equal(render().task.canContinue, false);
  live.pop();
  assert.equal(members()[0].status, "waiting_continuation");
  assert.equal(render().task.canContinue, true);
  assert.equal(env.task.subTasks[0].status, "blocked");
});

for (const outcome of ["ready", "error", "stopped"] as const) {
  test(`Loop+ 提问开始立即更新主任务活动，${outcome} 后恢复空闲`, async () => {
    const env = createContinuationRecoveryHarness();
    env.task.status = "running";
    env.task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
    env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
    env.deps.normalizeSupplementalRequirement = (value) => typeof value === "string" ? value : null;
    let mainModelActive = false;
    env.deps.isTabRunActive = () => mainModelActive;
    type State = ReturnType<typeof buildLoopGroupChatPanelState>;
    const updates: State[] = [];
    const panel = env.deps.panelsByTaskId.get(env.task.id)!;
    panel.update = (state) => { updates.push(state); };
    panel.publishAskThread = () => undefined;
    let start: (() => void) | undefined;
    let finish: (() => void) | undefined;
    env.deps.askMainModel = async (_task, _question, hooks) => {
      start = () => hooks?.onStarted?.();
      await new Promise<void>((resolve) => { finish = resolve; });
      if (outcome === "error") throw new Error("回答失败");
      return { status: outcome, answer: "回答内容" };
    };
    const asking = env.coordinator.handleMessage(env.task.id, {
      type: "loopGroupChatChat:askMainModel", prompt: "当前进展如何？",
    } as never);
    await env.coordinator.refresh(env.task.id);
    assert.equal(updates.at(-1)?.loopPlus?.activity, "idle", "排队本身不代表模型正在回答");
    mainModelActive = true;
    start?.();
    assert.equal(updates.at(-1)?.loopPlus?.activity, "running");
    assert.equal(updates.at(-1)?.mainModelBusy, true);
    assert.equal(updates.at(-1)?.task.canContinue, false);
    await env.coordinator.refresh(env.task.id);
    assert.equal(updates.at(-1)?.rounds[0]?.participants[0]?.status, "running");
    mainModelActive = false;
    finish?.();
    await asking;
    assert.equal(updates.at(-1)?.loopPlus?.activity, "idle");
    assert.equal(updates.at(-1)?.mainModelBusy, false);
  });
}

test("切模型在没有可恢复子任务时直接恢复主任务调度", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.status = "running";
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  env.deps.updateTaskRecord = (_taskId, patch) => Object.assign(env.task, patch);
  env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
  env.deps.resumeLoopSubtasks = () => false;
  let runOptions: Parameters<typeof env.deps.runLoopPrompt>[1] | undefined;
  env.deps.runLoopPrompt = async (_input, options) => { runOptions = options; };

  await env.coordinator.switchModels(env.task.id, { main: "new-model", fullstack: "new-model" });
  await delay(0);

  assert.equal(runOptions?.resumeRequested, true);
  assert.equal(runOptions?.resumeUserMessage, undefined);
  assert.equal(runOptions?.wakeMainOnResume, true);
  assert.deepEqual(env.warnings, []);
});

for (const prompt of ["继续", "请按补充的验收条件检查"]) {
  test(`群聊继续仅将自定义指令写入 Loop+ 用户队列：${prompt}`, async () => {
    const env = createContinuationRecoveryHarness();
    env.deps.t = ((key: string) => key === "run.hiddenContinuePrompt" ? "继续" : key) as typeof env.deps.t;
    let runOptions: Parameters<typeof env.deps.runLoopPrompt>[1] | undefined;
    env.deps.runLoopPrompt = async (_input, options) => { runOptions = options; };
    await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:continueTask", prompt, requestId: "continue-test" });
    assert.equal(runOptions?.resumeRequested, true);
    assert.equal(runOptions?.resumeUserMessage, prompt === "继续" ? undefined : prompt);
  });
}

test("model switch waits for resumed children before starting their parent", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.schedulingMode = "classic";
  env.deps.updateTaskRecord = (_taskId, patch) => Object.assign(env.task, patch);
  env.deps.getLoopModelSwitchOptions = () => [{ value: "new-model", label: "新模型" }];
  let resumeMain = () => undefined as void;
  env.deps.resumeLoopSubtasks = (_taskId, resume) => { resumeMain = () => { void resume(() => undefined); }; return true; };
  await env.coordinator.switchModels(env.task.id, { main: "new-model", subtask: "new-model" });
  assert.deepEqual(env.warnings, []);
  assert.equal(env.runs, 0);
  env.task.status = "running";
  env.deps.collectRunningTaskIds = () => new Set([env.task.id]);
  resumeMain();
  await delay(0);
  assert.equal(env.runs, 1);
});

test("failed original-runtime restoration settles continuation and allows a second attempt", async () => {
  const harness = createContinuationRecoveryHarness();
  const restore = harness.deps.restoreOriginalLoopRuntime;
  harness.deps.restoreOriginalLoopRuntime = async () => ({ ok: false, message: "执行中的任务尚未结束" });
  await harness.coordinator.continueTask(harness.task.id, "继续执行", "original");
  assert.deepEqual(harness.warnings, ["执行中的任务尚未结束"]);
  assert.deepEqual(harness.messages, [{ type: "loopGroupChatChat:continueTaskSettled", canContinue: true }]);
  assert.equal(harness.runs, 0);
  assert.equal(harness.refreshes, 1);
  harness.deps.restoreOriginalLoopRuntime = restore;
  await harness.coordinator.continueTask(harness.task.id, "再次继续", "original");
  assert.equal(harness.runs, 1);
  assert.equal(harness.messages.length, 2);
});

for (const schedulingMode of ["classic", "event_driven"] as const) {
  test(`reports continuation start before the ${schedulingMode} run settles`, async () => {
    const harness = createContinuationRecoveryHarness();
    harness.task.schedulingMode = schedulingMode;
    let admit!: () => void;
    let finish!: () => void;
    let reportStarted!: () => void;
    const admission = new Promise<void>((resolve) => { admit = resolve; });
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const started = new Promise<void>((resolve) => { reportStarted = resolve; });
    harness.deps.runLoopPrompt = async (_input, options) => {
      await admission;
      options.onTaskStarted?.();
      reportStarted();
      await finished;
    };
    const requestId = "continue-client-test-1";
    const continuing = harness.coordinator.handleMessage(harness.task.id, {
      type: "loopGroupChatChat:continueTask", requestId, prompt: "继续执行",
    });
    await delay(0);
    const refreshPending = () => harness.coordinator.handleMessage(harness.task.id, { type: "loopGroupChatChat:refresh", continueRequestId: requestId });
    await refreshPending();
    assert.equal(harness.messages.length, 0);
    admit();
    await started;
    await refreshPending();
    assert.deepEqual(harness.messages, [{ type: "loopGroupChatChat:continueTaskStarted", requestId }]);
    finish();
    await continuing;
    assert.equal(harness.messages[1].type, "loopGroupChatChat:continueTaskSettled");
    await refreshPending();
    assert.deepEqual(harness.messages[2], harness.messages[1]);
  });
}

test("rejects an unavailable question with the original request ID", async () => {
  const harness = createContinuationRecoveryHarness();
  const requestId = "ask-client-test-1";
  await harness.coordinator.handleMessage(harness.task.id, {
    type: "loopGroupChatChat:askMainModel", requestId, prompt: "哪里需要确认？",
  });
  assert.deepEqual(harness.messages, [{
    type: "loopGroupChatChat:askSubmissionRejected", requestId, error: "loopGroupChatChat.askUnavailable",
  }]);
});

for (const failureStage of ["restore", "run"] as const) {
  test(`unexpected ${failureStage} errors settle continuation and remain retryable`, async () => {
    const harness = createContinuationRecoveryHarness();
    const { restoreOriginalLoopRuntime, runLoopPrompt } = harness.deps;
    const error = "续跑启动异常";
    const settlement = { type: "loopGroupChatChat:continueTaskSettled", canContinue: true };
    const failure = async (): Promise<never> => { throw new Error(error); };
    if (failureStage === "restore") harness.deps.restoreOriginalLoopRuntime = failure;
    else harness.deps.runLoopPrompt = failure;
    await harness.coordinator.continueTask(harness.task.id, "继续执行", "original");
    assert.deepEqual(harness.warnings, [error]);
    assert.deepEqual(harness.messages, [settlement]);
    assert.equal(harness.runs, 0);
    assert.equal(harness.refreshes, 1);

    harness.deps.restoreOriginalLoopRuntime = restoreOriginalLoopRuntime;
    harness.deps.runLoopPrompt = runLoopPrompt;
    await harness.coordinator.continueTask(harness.task.id, "再次继续", "original");
    assert.equal(harness.runs, 1);
    assert.deepEqual(harness.messages.slice(1), [settlement]);
  });
}

test("missing and already-running tasks still acknowledge continuation requests", async () => {
  const missing = createContinuationRecoveryHarness();
  missing.deps.readTaskRecord = () => null;
  await missing.coordinator.continueTask(missing.task.id, "继续执行", "original");
  assert.deepEqual(missing.messages, [{ type: "loopGroupChatChat:continueTaskSettled", canContinue: false }]);
  const running = createContinuationRecoveryHarness();
  running.task.status = "running";
  running.deps.collectRunningTaskIds = () => new Set([running.task.id]);
  running.deps.isTabRunActive = () => true;
  await running.coordinator.continueTask(running.task.id, "继续执行", "original");
  assert.deepEqual(running.messages, [{ type: "loopGroupChatChat:continueTaskSettled", canContinue: false }]);
  assert.equal(running.runs, 0);
});

test("continues a persisted-running Loop+ task despite a legacy failure-limit marker", async () => {
  const orphaned = createContinuationRecoveryHarness();
  orphaned.task.status = "running";
  orphaned.task.mainAiFailureLimitReached = true;
  orphaned.deps.collectRunningTaskIds = () => new Set();
  await orphaned.coordinator.continueTask(orphaned.task.id, "继续执行");
  assert.equal(orphaned.runs, 1);

  const active = createContinuationRecoveryHarness();
  active.task.status = "running";
  active.deps.collectRunningTaskIds = () => new Set([active.task.id]);
  active.deps.isTabRunActive = () => true;
  await active.coordinator.continueTask(active.task.id, "继续执行");
  assert.equal(active.runs, 0);
  assert.deepEqual(active.warnings, []);
});

test("duplicate continuation requests cannot start a task twice while original runtime restoration is pending", async () => {
  const harness = createContinuationRecoveryHarness();
  let releaseRestore!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRestore = resolve; });
  harness.deps.restoreOriginalLoopRuntime = async () => {
    await gate;
    return { ok: true, target: { tabId: "main-tab", cli: "codex" } };
  };
  const first = harness.coordinator.continueTask(harness.task.id, "继续执行", "original");
  await harness.coordinator.continueTask(harness.task.id, "重复继续", "original");
  assert.equal(harness.runs, 0);
  assert.equal(harness.messages.length, 0);
  releaseRestore();
  await first;
  assert.equal(harness.runs, 1);
  assert.equal(harness.messages.length, 1);
test("经典 Loop 群聊用当前执行身份投影同 ID 重派与父任务停止", () => {
  const { task, deps } = createContinuationRecoveryHarness();
  task.schedulingMode = "classic";
  task.status = "running";
  const child: LoopTaskRecord["subTasks"][number] = { id: "child", title: "重派成员", status: "pending" };
  task.subTasks = [child];
  deps.getActiveSubtaskIds = () => task.activeSubtaskIds ?? [];
  deps.isTabRunActive = tabId => tabId === "presented"; // 建 Tab 时也可能显示启动中。
  deps.fileExists = () => true;
  deps.readTextFileIfNonEmpty = () => "## 子任务加入：重派成员（child）\n- 时间：2026-12-15T00:00:00Z\n- 状态：running";
  const live = { taskRole: "subtask" as const, loopTaskId: task.id, loopSubtaskId: child.id, loopRound: task.currentRound, startedAt: 50 };
  const oldRun = { ...live, loopAttemptId: "old" };
  deps.getLiveSubtaskRuns = () => [oldRun, live];
  const oldTab = { tabId: "old-tab", subtaskId: child.id, attemptId: "old" };
  deps.getRunningSubtaskTabs = () => [oldTab, { tabId: "legacy-tab", subtaskId: child.id }];
  const render = () => {
    const original = structuredClone(task);
    const state = buildLoopGroupChatPanelState(task, deps);
    assert.deepEqual(task, original);
    return state.rounds[0];
  };
  const check = (status: string, lastStartedAt: number | null, activeSpeaker?: string) => {
    const round = render();
    assert.deepEqual(round.participants.slice(1).map(row => [row.title, row.status, row.lastStartedAt]),
      [["子任务 1：重派成员", status, lastStartedAt]]);
    assert.equal(round.activeSpeaker?.id, activeSpeaker);
  };

  task.activeSubtaskIds = [child.id];
  check("pending", null);
  child.status = "running";
  check("running", 50, child.id);
  deps.getLiveSubtaskRuns = () => [oldRun, { ...live, loopRound: task.currentRound - 1 }];
  check("pending", null);
  child.status = "pending";
  Object.assign(child, { classicAttemptId: "new", classicAttemptPhase: "launching" });
  check("pending", null);
  child.classicAttemptPhase = "finishing";
  check("pending", null);
  Object.assign(child, { status: "running", classicAttemptPhase: "running", lastStartedAt: 51 });
  check("awaiting_patrol", 51);

  deps.getRunningSubtaskTabs = () => [oldTab, { tabId: "current-tab", subtaskId: child.id, attemptId: "new" }];
  check("running", 51, child.id);
  task.activeSubtaskIds = [];
  check("awaiting_patrol", 51);
  task.activeSubtaskIds = [child.id];
  child.classicAttemptPhase = "finishing";
  check("reporting", 51);
  task.activeSubtaskIds = [];
  check("pending", 51);
  task.activeSubtaskIds = [child.id];
  task.status = "needs-review";
  check("stopped", 51);
  task.status = "stopped";
  task.userStopSource = "group-chat";
  check("stopped", 51);
});

});

test("continuation stages identify an open loop wait and a rejected restore", async () => {
  const logs: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const remember = (env: ReturnType<typeof createContinuationRecoveryHarness>) => {
    env.deps.logEvent = (event, payload) => logs.push({ event, payload });
  };
  const stages = (requestId: string) => logs.filter((item) => item.event === "loop-group-chat-continue-stage" && item.payload.requestId === requestId);
  const classic = createContinuationRecoveryHarness();
  remember(classic);
  classic.task.schedulingMode = "classic";
  delete classic.task.originProfile;
  let releaseRun!: () => void;
  const running = new Promise<void>((resolve) => { releaseRun = resolve; });
  classic.deps.runLoopPrompt = async () => { await running; };
  const classicRequest = classic.coordinator.handleMessage(classic.task.id, {
    type: "loopGroupChatChat:continueTask", requestId: "continue-loop-1", prompt: "SECRET_PROMPT",
  });
  await delay(0);
  assert.deepEqual(stages("continue-loop-1").filter((item) => item.payload.stage === "run_loop_prompt").map((item) => item.payload.boundary), ["start"]);
  assert.equal(stages("continue-loop-1").some((item) => item.payload.stage === "settled_refresh"), false);
  assert.equal(stages("continue-loop-1").every((item) => item.payload.path === "loop"), true);
  releaseRun();
  await classicRequest;
  const classicEnd = stages("continue-loop-1").find((item) => item.payload.stage === "run_loop_prompt" && item.payload.boundary === "end");
  assert.equal(classicEnd?.payload.result, "ok");
  assert.equal(typeof classicEnd?.payload.elapsedMs, "number");
  assert.equal(stages("continue-loop-1").some((item) => item.payload.stage === "settled_refresh" && item.payload.boundary === "end"), true);

  const restored = createContinuationRecoveryHarness();
  remember(restored);
  let releaseRestore!: (value: { ok: false; message: string }) => void;
  const restoration = new Promise<{ ok: false; message: string }>((resolve) => { releaseRestore = resolve; });
  restored.deps.restoreOriginalLoopRuntime = () => restoration;
  const unsafeRequest = restored.coordinator.handleMessage(restored.task.id, {
    type: "loopGroupChatChat:continueTask", requestId: "continue bad id", prompt: "SECRET_PROMPT",
  });
  await delay(0);
  assert.equal(stages("invalid-id").some((item) => item.payload.stage === "restore_original_runtime" && item.payload.boundary === "start" && item.payload.path === "loop_plus"), true);
  assert.equal(stages("invalid-id").some((item) => item.payload.stage === "restore_original_runtime" && item.payload.boundary === "end"), false);
  assert.equal(stages("invalid-id").some((item) => item.payload.stage === "settled_refresh"), false);
  releaseRestore({ ok: false, message: "执行中的任务尚未结束" });
  await unsafeRequest;
  assert.equal(stages("invalid-id").find((item) => item.payload.stage === "restore_original_runtime" && item.payload.boundary === "end")?.payload.result, "rejected");
  assert.equal(JSON.stringify(logs).includes("SECRET_PROMPT"), false);
  assert.equal(JSON.stringify(logs).includes("continue bad id"), false);

});

test("a resolved runLoopPrompt that leaves the task interrupted or needing review is not a successful handoff", async () => {
  const logs: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const stageEnd = (requestId: string) => logs.find((item) => item.event === "loop-group-chat-continue-stage"
    && item.payload.requestId === requestId && item.payload.stage === "run_loop_prompt" && item.payload.boundary === "end");
  const continueWith = async (requestId: string, apply: (task: ReturnType<typeof createStoppedTask>) => void) => {
    const env = createContinuationRecoveryHarness();
    env.deps.logEvent = (event, payload) => logs.push({ event, payload });
    env.task.schedulingMode = "classic";
    delete env.task.originProfile;
    env.deps.runLoopPrompt = async () => { apply(env.task); };
    await env.coordinator.handleMessage(env.task.id, {
      type: "loopGroupChatChat:continueTask", requestId, prompt: "SECRET_PROMPT",
    });
    return stageEnd(requestId)?.payload;
  };

  const interrupted = await continueWith("continue-interrupted-1", (task) => {
    task.status = "needs-review";
    task.runtimeInterrupted = true;
    task.finalSummary = "SECRET_FAILURE_TEXT";
    task.sessionId = "SECRET_SESSION";
  });
  const errored = await continueWith("continue-error-1", (task) => {
    task.status = "error";
    task.loopPlusInterruption = { phase: "reviewing", reason: "execution-error" };
    task.finalSummary = "SECRET_FAILURE_TEXT";
  });
  const running = await continueWith("continue-running-1", (task) => {
    task.status = "running";
    task.runtimeInterrupted = undefined;
    task.loopPlusInterruption = undefined;
  });

  assert.equal(interrupted?.result, "failed");
  assert.equal(interrupted?.reason, "task_interrupted");
  assert.equal(interrupted?.path, "loop");
  assert.equal(errored?.result, "failed");
  assert.equal(errored?.reason, "task_interrupted");
  assert.notEqual(interrupted?.result, running?.result);
  assert.equal(running?.result, "ok");
  assert.equal(running?.reason, "none");
  assert.equal(JSON.stringify(logs).includes("SECRET_PROMPT"), false);
  assert.equal(JSON.stringify(logs).includes("SECRET_FAILURE_TEXT"), false);
  assert.equal(JSON.stringify(logs).includes("SECRET_SESSION"), false);
});

test("does not recreate a closed main tab while rendering a terminal Loop panel", () => {
  const task = createStoppedTask();
  let createOptions: { createIfMissing?: boolean } | undefined;
  type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
  const deps: CoordinatorDeps = {
    getExtensionUri: () => ({ fsPath: "/extension" } as any),
    panelsByTaskId: new Map(),
    normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (taskId) => taskId === task.id ? task : null,
    updateTaskRecord: () => task,
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: () => null,
    fileExists: () => false,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: (_task, options) => {
      createOptions = options;
      return null;
    },
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    getActiveConfigIdForCli: () => "current-config",
    getSelectedCliModel: () => "current-model",
    runLoopPrompt: async () => undefined,
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => task,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: () => undefined,
    showWarningMessage: () => undefined,
    pickTask: async () => task,
    t: ((key: string) => key) as CoordinatorDeps["t"],
  };

  assert.equal(buildLoopGroupChatPanelState(task, deps).messageLimit, undefined);
  deps.getMessageLimit = () => 320;
  assert.equal(buildLoopGroupChatPanelState(task, deps).messageLimit, 320);
  deps.getMessageLimit = () => 100;
  assert.equal(buildLoopGroupChatPanelState(task, deps).messageLimit, 100);
  assert.deepEqual(createOptions, { createIfMissing: false });
});

for (const originalMode of ["split", "fullstack"] as const) {
  test(`Loop+ model switch preserves task ${originalMode} instead of current UI mode`, () => {
    const task = createStoppedTask();
    task.schedulingMode = "event_driven";
    task.loopSubtaskMode = originalMode;
    task.originProfile = { configId: "original-config" };
    task.modelRouting = {
      main: { model: "original-main" },
      subtask: { model: "original-backend" },
      subtaskFrontend: { cli: "claude", model: "original-frontend" },
      subtaskFullstack: { cli: "grok", model: "original-fullstack" },
    };
    const currentMode = originalMode === "split" ? "fullstack" : "split";

    const state = buildLoopGroupChatPanelState(task, {
      getExtensionUri: () => ({ fsPath: "/extension" } as any),
      panelsByTaskId: new Map(),
      normalizeTaskId: () => task.id,
      normalizeSupplementalRequirement: () => null,
      appendSupplementalRequirement: () => [],
      appendSupplementalRequirementToCommunication: () => undefined,
      recordPromptHistory: () => undefined,
      readTaskRecord: () => task,
      updateTaskRecord: () => task,
      listTaskStoreFiles: () => [],
      readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => new Set(),
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      getActiveSubtaskIds: () => [],
      buildCompletedConclusionAndSummaryMarkdown: () => "",
      resolveMainPromptTarget: () => null,
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      isTabRunActive: () => false,
      getActiveConfigIdForCli: (cli) => `${cli}-config`,
      getSelectedCliModel: () => "current-main",
      getSelectedLoopCliModel: (_cli, role) => role === "main" ? "current-main" : "current-backend",
      getSelectedLoopFrontendCli: () => "claude",
      getSelectedLoopFullstackCli: () => "grok",
      getSelectedLoopSubtaskMode: () => currentMode,
      getLoopRoleExplicitModel: (_configId, role) => ({ configured: true, model: `current-${role}` }),
      runLoopPrompt: async () => undefined,
      stopRunsForTask: () => undefined,
      markTaskStoppedByUser: () => task,
      postPanelState: async () => undefined,
      getActiveConversationTaskId: () => task.id,
      showInformationMessage: () => undefined,
      showWarningMessage: () => undefined,
      pickTask: async () => task,
      t: ((key: string) => key) as Parameters<typeof buildLoopGroupChatPanelState>[1]["t"],
    });

    assert.deepEqual(state.modelSwitch?.fields.map((field) => field.role), originalMode === "split"
      ? ["main", "subtask", "frontend"] : ["main", "fullstack"]);
    assert.equal(state.modelSwitch?.fields[0].model, "original-main");
  });
}

test("Loop group chat continuation uses the main tab current CLI config and model", async () => {
  const task = createStoppedTask();
  const configCalls: string[] = [];
  const modelCalls: Array<{ cli: string; configId: string | null }> = [];
  const runCalls: Array<{ input: Record<string, unknown>; options: Record<string, unknown> }> = [];
  let continueTargetOptions: { createIfMissing?: boolean } | undefined;
  type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
  const deps: CoordinatorDeps = {
    getExtensionUri: () => ({ fsPath: "/extension" } as any),
    panelsByTaskId: new Map(),
    normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (taskId) => taskId === task.id ? task : null,
    updateTaskRecord: () => task,
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: () => null,
    fileExists: () => false,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: (_task, options) => {
      continueTargetOptions = options;
      return { tabId: "main-tab", cli: "opencode" };
    },
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    getActiveConfigIdForCli: (cli) => {
      configCalls.push(cli);
      return `${cli}-active-config`;
    },
    getSelectedCliModel: (cli, configId) => {
      modelCalls.push({ cli, configId: configId ?? null });
      return `${cli}-latest-model`;
    },
    runLoopPrompt: async (input, options) => {
      runCalls.push({ input, options });
    },
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => task,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: () => undefined,
    showWarningMessage: () => undefined,
    pickTask: async () => task,
    t: ((key: string) => key) as CoordinatorDeps["t"],
  };

  const coordinator = createLoopGroupChatPanelCoordinator(deps);
  await coordinator.continueTask(task.id, "继续执行");

  assert.deepEqual(configCalls, ["opencode"]);
  assert.deepEqual(modelCalls, [{ cli: "opencode", configId: "opencode-active-config" }]);
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0]?.input.model, "opencode-latest-model");
  assert.equal(runCalls[0]?.options.targetTabId, "main-tab");
  assert.equal(runCalls[0]?.options.resumeTaskId, task.id);
  assert.equal(runCalls[0]?.options.resumeRequested, true);
  assert.deepEqual(continueTargetOptions, { createIfMissing: true });
});

test("legacy tasks without a runtime profile continue without choosing a model source", async () => {
  const task = createStoppedTask();
  task.modelRouting = {
    main: { model: "original-main" },
    subtask: { model: "original-subtask" },
  };
  const patches: Array<Partial<LoopTaskRecord>> = [];
  const warnings: string[] = [];
  const runCalls: Array<Record<string, unknown>> = [];
  type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
  const deps: CoordinatorDeps = {
    getExtensionUri: () => ({ fsPath: "/extension" } as any),
    panelsByTaskId: new Map(),
    normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (taskId) => taskId === task.id ? task : null,
    updateTaskRecord: (_taskId, patch) => {
      patches.push(patch);
      return task;
    },
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: () => null,
    fileExists: () => false,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: () => ({ tabId: "main-tab", cli: "codex" }),
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    getActiveConfigIdForCli: () => "codex-active-config",
    getSelectedCliModel: () => "selected-model",
    getSelectedLoopCliModel: (_cli, role) => role === "main" ? "current-main" : "current-subtask",
    runLoopPrompt: async (input) => {
      runCalls.push(input);
    },
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => task,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: () => undefined,
    showWarningMessage: (message) => { warnings.push(message); },
    pickTask: async () => task,
    t: ((key: string) => key) as CoordinatorDeps["t"],
  };

  const coordinator = createLoopGroupChatPanelCoordinator(deps);
  await coordinator.continueTask(task.id, "继续", "original");

  assert.deepEqual(warnings, []);
  assert.equal(runCalls.length, 1);

  await coordinator.continueTask(task.id, "继续", "current");

  assert.equal(patches.length, 0);
  assert.equal(runCalls[0]?.model, "current-main");
  assert.equal(runCalls[0]?.loopSubtaskModel, "current-subtask");
});

test("Loop group chat original runtime restores recorded selections and rejects restoration failures", async () => {
  const task = createStoppedTask();
  task.modelRouting = {
    main: { model: "original-main" },
    subtask: { model: "original-subtask" },
  };
  task.originProfile = {
    configId: "original-config",
    mainThinkingMode: "high",
    subtaskThinkingMode: "low",
  };
  const runCalls: Array<{ input: Record<string, unknown>; options: Record<string, unknown> }> = [];
  const restored: string[] = [];
  const warnings: string[] = [];
  const sideEffects: string[] = [];
  type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
  const deps: CoordinatorDeps = {
    getExtensionUri: () => ({ fsPath: "/extension" } as any),
    panelsByTaskId: new Map(),
    normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (taskId) => taskId === task.id ? task : null,
    updateTaskRecord: () => { sideEffects.push("update"); return task; },
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: () => null,
    fileExists: () => false,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: () => ({ tabId: "current-tab", cli: "opencode" }),
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => { sideEffects.push("switch"); },
    isTabRunActive: () => false,
    getActiveConfigIdForCli: () => "current-config",
    getSelectedCliModel: () => "current-model",
    restoreOriginalLoopRuntime: async (restoredTask) => {
      restored.push(restoredTask.id);
      return { ok: true, target: { tabId: "origin-tab", cli: "codex" } };
    },
    runLoopPrompt: async (input, options) => {
      runCalls.push({ input, options });
    },
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => task,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: () => undefined,
    showWarningMessage: (message) => { warnings.push(message); },
    pickTask: async () => task,
    t: ((key: string) => key) as CoordinatorDeps["t"],
  };

  const coordinator = createLoopGroupChatPanelCoordinator(deps);
  await coordinator.continueTask(task.id, "继续", "original");

  assert.deepEqual(restored, [task.id]);
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0]?.input.model, "original-main");
  assert.equal(runCalls[0]?.input.loopMainModel, "original-main");
  assert.equal(runCalls[0]?.input.loopSubtaskModel, "original-subtask");
  assert.equal(runCalls[0]?.input.loopMainThinkingMode, "high");
  assert.equal(runCalls[0]?.input.loopSubtaskThinkingMode, "low");
  assert.equal(runCalls[0]?.options.targetTabId, "origin-tab");
  assert.equal(runCalls[0]?.options.preserveLoopOrigin, true);
  assert.equal(runCalls[0]?.options.resumeTaskId, task.id);

  const previousSideEffects = [...sideEffects];
  deps.restoreOriginalLoopRuntime = async () => ({ ok: false, message: "recorded config missing" });
  await coordinator.continueTask(task.id, "继续", "original");
  assert.deepEqual(warnings, ["recorded config missing"]);
  assert.equal(runCalls.length, 1);
  assert.deepEqual(sideEffects, previousSideEffects);

  deps.restoreOriginalLoopRuntime = async () => ({ ok: true, target: { tabId: null, cli: "codex" } });
  await coordinator.continueTask(task.id, "继续", "original");
  assert.deepEqual(warnings, ["recorded config missing", "loopGroupChatChat.originalRuntimeUnavailable"]);
  assert.equal(runCalls.length, 1);
  assert.deepEqual(sideEffects, previousSideEffects);
});

test("previews a communication file from the open Loop group chat", async () => {
  const fs = require("fs") as typeof import("fs");
  const os = require("os") as typeof import("os");
  const path = require("path") as typeof import("path");
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreate = vscode.window.createWebviewPanel;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loop-chat-preview-"));
  const posted: unknown[] = [];
  let messageHandler: ((message: unknown) => void) | undefined;
  (vscode.window as { createWebviewPanel: (...args: unknown[]) => unknown }).createWebviewPanel = () => ({
    title: "",
    webview: {
      cspSource: "self",
      html: "",
      postMessage(message: unknown) {
        posted.push(message);
      },
      onDidReceiveMessage(handler: (message: unknown) => void) {
        messageHandler = handler;
        return { dispose: () => undefined };
      },
    },
    reveal() {
      return undefined;
    },
    onDidDispose() {
      return { dispose: () => undefined };
    },
  });
  try {
    const task = createStoppedTask();
    const communicationDir = path.join(root, task.id);
    const filePath = path.join(communicationDir, "subtasks", "round-1-demo.md");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "# 标题\n\n- 一条\n<script>alert(1)</script>\n", "utf8");
    task.communicationDir = communicationDir;
    task.mainCommunicationFile = path.join(communicationDir, "main-task.md");
    type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
    const deps: CoordinatorDeps = {
      getExtensionUri: () => ({ fsPath: "/extension" } as any),
      panelsByTaskId: new Map(),
      normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
      normalizeSupplementalRequirement: () => null,
      appendSupplementalRequirement: (existing) => [...(existing ?? [])],
      appendSupplementalRequirementToCommunication: () => undefined,
      recordPromptHistory: () => undefined,
      readTaskRecord: (taskId) => taskId === task.id ? task : null,
      updateTaskRecord: () => task,
      listTaskStoreFiles: () => [],
      readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => new Set(),
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      getActiveSubtaskIds: () => [],
      buildCompletedConclusionAndSummaryMarkdown: () => "",
      resolveMainPromptTarget: () => null,
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      isTabRunActive: () => false,
      getActiveConfigIdForCli: () => "current-config",
      getSelectedCliModel: () => "current-model",
      runLoopPrompt: async () => undefined,
      stopRunsForTask: () => undefined,
      markTaskStoppedByUser: () => task,
      postPanelState: async () => undefined,
      getActiveConversationTaskId: () => task.id,
      showInformationMessage: () => undefined,
      showWarningMessage: () => undefined,
      pickTask: async () => task,
      t: ((key: string) => key) as CoordinatorDeps["t"],
    };
    const coordinator = createLoopGroupChatPanelCoordinator(deps);
    const opening = coordinator.open(task.id);
    await delay(0);
    messageHandler?.({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    assert.equal(typeof messageHandler, "function");
    messageHandler?.({ type: "loopGroupChatChat:openCommunicationFile", requestId: " ", path: filePath });
    messageHandler?.({ type: "loopGroupChatChat:openCommunicationFile", requestId: "x".repeat(81), path: filePath });
    messageHandler?.({ type: "loopGroupChatChat:openCommunicationFile", requestId: "req-1", path: filePath });
    assert.equal(posted.length, 1);
    const message = posted[0] as { ok?: boolean; html?: string; error?: string };
    assert.equal(message.ok, true);
    assert.match(message.html ?? "", /<h1>标题<\/h1>/u);
    assert.match(message.html ?? "", /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
    assert.doesNotMatch(message.html ?? "", /<script>/u);
  } finally {
    vscode.window.createWebviewPanel = previousCreate;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("persists Loop and Loop+ supplements in prompt history while busy and queues only Loop+ messages", async (context) => {
  const historyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-loop-supplement-history-"));
  context.after(() => fs.rmSync(historyRoot, { recursive: true, force: true }));
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreate = vscode.window.createWebviewPanel;
  let messageHandler: ((message: unknown) => void) | undefined;
  (vscode.window as { createWebviewPanel: (...args: unknown[]) => unknown }).createWebviewPanel = () => ({
    title: "",
    webview: {
      cspSource: "self",
      html: "",
      postMessage() {
        return undefined;
      },
      onDidReceiveMessage(handler: (message: unknown) => void) {
        messageHandler = handler;
        return { dispose: () => undefined };
      },
    },
    reveal() {
      return undefined;
    },
    onDidDispose() {
      return { dispose: () => undefined };
    },
  });
  try {
    const task = createStoppedTask();
    task.status = "running";
    task.schedulingMode = "event_driven";
    const notices: string[] = [];
    const communication: string[] = [];
    const classicWakeups: string[] = [];
    const appendCalls: string[] = [];
    const appendReceipts: Array<(value: boolean) => void> = [];
    const historyCalls: Array<{ prompt: string; cli: string }> = [];
    const historyOptions: PromptHistoryStoreOptions = {
      promptHistoryDir: path.join(historyRoot, "prompt-history"),
      legacyPromptHistoryFile: path.join(historyRoot, "prompt-history.json"),
      workspaceKey: task.workspaceKey,
      workspaceKeyFallback: "no-workspace",
      promptHistoryLimit: 200,
      currentCli: "codex",
      isCliName: (value): value is "codex" | "claude" => value === "codex" || value === "claude",
      isTimestampWithinHistoryRetention: () => true,
    };
    let historyStore: PromptHistoryStore = { items: [] };
    let historyRefreshes = 0;
    type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
    const deps: CoordinatorDeps = {
      getExtensionUri: () => ({ fsPath: "/extension" } as any),
      panelsByTaskId: new Map(),
      normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
      normalizeSupplementalRequirement: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
      appendSupplementalRequirement: (existing, nextItem) => [...(existing ?? []), nextItem],
      appendSupplementalRequirementToCommunication: (_task, requirement) => { communication.push(requirement); },
      recordPromptHistory: (prompt, cli) => {
        historyCalls.push({ prompt, cli });
        historyStore = recordPromptHistoryInStore(historyStore, prompt, cli, historyOptions);
      },
      readTaskRecord: (taskId) => taskId === task.id ? task : null,
      updateTaskRecord: (_taskId, patch) => Object.assign(task, patch),
      wakeClassicLoop: (taskId) => { classicWakeups.push(taskId); },
      appendSupplementToActiveMain: async (taskId, text) => {
        assert.equal(taskId, task.id);
        assert.equal(task.supplementalRequirements?.slice(-1)[0], text, "requirement is durable before native send");
        assert.equal(communication.slice(-1)[0], text, "communication is recorded once before native send");
        assert.equal(historyCalls.slice(-1)[0]?.prompt, text, "history is recorded once before native send");
        appendCalls.push(text);
        return new Promise<boolean>(resolve => appendReceipts.push(resolve));
      },
      listTaskStoreFiles: () => [],
      readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => new Set([task.id]),
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      getActiveSubtaskIds: () => [],
      buildCompletedConclusionAndSummaryMarkdown: () => "",
      resolveMainPromptTarget: () => ({ tabId: "main-tab", cli: "codex" }),
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      isTabRunActive: () => true,
      getActiveConfigIdForCli: () => "current-config",
      getSelectedCliModel: () => "current-model",
      runLoopPrompt: async () => { assert.fail("补充需求不应启动并发主模型调用"); },
      stopRunsForTask: () => undefined,
      markTaskStoppedByUser: () => task,
      postPanelState: async () => { historyRefreshes += 1; },
      getActiveConversationTaskId: () => task.id,
      showInformationMessage: () => undefined,
      showWarningMessage: () => undefined,
      pickTask: async () => task,
      submitLoopPlusSupplement: (_taskId, text) => {
        notices.push(text);
        task.supplementalRequirements = [...(task.supplementalRequirements ?? []), text];
        return "live";
      },
      t: ((key: string) => key) as CoordinatorDeps["t"],
    };
    const coordinator = createLoopGroupChatPanelCoordinator(deps);
    const opening = coordinator.open(task.id);
    await delay(0);
    messageHandler?.({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    assert.equal(typeof messageHandler, "function");
    messageHandler?.({ type: "loopGroupChatChat:supplementTask", prompt: "  please check the running subtask  " });
    messageHandler?.({ type: "loopGroupChatChat:supplementTask", prompt: "then check another requirement" });
    messageHandler?.({ type: "loopGroupChatChat:supplementTask", prompt: "   " });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(notices, ["please check the running subtask", "then check another requirement"]);
    assert.deepEqual(task.supplementalRequirements, notices);
    assert.deepEqual(communication, notices);
    assert.deepEqual(historyCalls, notices.map((prompt) => ({ prompt, cli: "codex" })));
    assert.equal(historyRefreshes, 2);
    assert.deepEqual(appendCalls, notices, "both submissions proceed while receipts are pending");
    assert.deepEqual(loadPromptHistoryStore(historyOptions).items.map((item) => item.prompt).sort(), [...notices].sort());
    const originalHistoryId = historyStore.items.find((item) => item.prompt === notices[0])?.id;

    notices.length = 0;
    task.schedulingMode = "classic";
    task.cli = "claude";
    messageHandler?.({ type: "loopGroupChatChat:supplementTask", prompt: "classic only" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(notices, []);
    assert.deepEqual(task.supplementalRequirements, ["please check the running subtask", "then check another requirement", "classic only"]);
    assert.deepEqual(communication, task.supplementalRequirements);
    assert.deepEqual(classicWakeups, [task.id]);

    messageHandler?.({ type: "loopGroupChatChat:supplementTask", prompt: "  please check the running subtask  " });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(classicWakeups, [task.id, task.id]);
    const reloadedHistory = loadPromptHistoryStore(historyOptions);
    assert.equal(reloadedHistory.items.length, 3);
    assert.deepEqual(historyCalls.slice(2), [
      { prompt: "classic only", cli: "claude" },
      { prompt: "please check the running subtask", cli: "claude" },
    ]);
    assert.equal(reloadedHistory.items.find((item) => item.prompt === "classic only")?.cli, "claude");
    assert.equal(reloadedHistory.items[0].id, originalHistoryId);
    assert.equal(reloadedHistory.items[0].cli, "claude");
    assert.equal(historyRefreshes, 4);
    assert.deepEqual(notices, []);
    assert.deepEqual(appendCalls, task.supplementalRequirements, "both original mode entries use the injected append port");
    appendReceipts.forEach((resolve, index) => resolve(index % 2 === 0));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(historyCalls.length, 4, "native success/fallback never records history twice");
    assert.equal(communication.length, 4);

    deps.readTaskRecord = () => null;
    messageHandler?.({ type: "loopGroupChatChat:supplementTask", prompt: "missing task" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(historyCalls.length, 4);
    assert.equal(historyRefreshes, 4);
  } finally {
    vscode.window.createWebviewPanel = previousCreate;
  }
});

test("resumes a stored Loop+ supplement on an administrator blocker without adding a duplicate continue message", async () => {
  const harness = createContinuationRecoveryHarness();
  const task = harness.task;
  task.status = "needs-review";
  task.schedulingMode = "event_driven";
  task.loopPlusBlockerKind = "admin_required";
  task.mainAiFailureLimitReached = true;
  task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const communication: string[] = [];
  const history: string[] = [];
  let runOptions: Parameters<typeof harness.deps.runLoopPrompt>[1] | undefined;
  harness.deps.normalizeSupplementalRequirement = value => typeof value === "string" && value.trim() ? value.trim() : null;
  harness.deps.appendSupplementalRequirementToCommunication = (_task, requirement) => { communication.push(requirement); };
  harness.deps.recordPromptHistory = prompt => { history.push(prompt); };
  harness.deps.submitLoopPlusSupplement = (_taskId, requirement) => {
    const scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    assert.equal(scheduler.enqueueUserMessage(requirement).queued, true);
    task.loopPlus = scheduler.snapshot();
    task.supplementalRequirements = [...(task.supplementalRequirements ?? []), requirement];
    return "stored";
  };
  harness.deps.runLoopPrompt = async (_input, options) => { runOptions = options; };

  await harness.coordinator.handleMessage(task.id, {
    type: "loopGroupChatChat:supplementTask",
    prompt: "补充后立即恢复主任务",
  } as never);
  for (let index = 0; index < 10; index += 1) await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual((task.loopPlus as { userMessageQueue: string[] }).userMessageQueue, ["补充后立即恢复主任务"]);
  assert.deepEqual(task.supplementalRequirements, ["补充后立即恢复主任务"]);
  assert.deepEqual(communication, ["补充后立即恢复主任务"]);
  assert.deepEqual(history, ["补充后立即恢复主任务"]);
  assert.equal(task.loopPlusBlockerKind, "admin_required");
  assert.equal(runOptions?.resumeTaskId, task.id);
  assert.equal(runOptions?.resumeRequested, true);
  assert.equal(runOptions?.resumeUserMessage, undefined);
});

test("automatically resumes a persisted supplement for stopped Loop and Loop+ tasks, but not live tasks", async () => {
  for (const schedulingMode of ["classic", "event_driven"] as const) {
    const stopped = createContinuationRecoveryHarness();
    stopped.task.schedulingMode = schedulingMode;
    stopped.deps.normalizeSupplementalRequirement = value => typeof value === "string" && value.trim() ? value.trim() : null;
    stopped.deps.appendSupplementalRequirement = (existing, requirement) => [...(existing ?? []), requirement];
    stopped.deps.updateTaskRecord = (_taskId, patch) => Object.assign(stopped.task, patch);
    let persistedQueue: string[] = [];
    let starts = 0;
    if (schedulingMode === "event_driven") {
      stopped.deps.submitLoopPlusSupplement = (_taskId, requirement) => {
        persistedQueue.push(requirement);
        stopped.task.supplementalRequirements = [...(stopped.task.supplementalRequirements ?? []), requirement];
        return "stored";
      };
    }
    stopped.deps.runLoopPrompt = async (_input, options) => {
      starts += 1;
      stopped.task.status = "running";
      options.onTaskStarted?.();
    };

    await stopped.coordinator.handleMessage(stopped.task.id, {
      type: "loopGroupChatChat:supplementTask",
      prompt: "保存后启动一次",
    } as never);

    assert.deepEqual(stopped.task.supplementalRequirements, ["保存后启动一次"]);
    assert.equal(stopped.task.status, "running");
    assert.equal(starts, 1, `${schedulingMode} should start exactly once`);
    if (schedulingMode === "event_driven") assert.deepEqual(persistedQueue, ["保存后启动一次"]);

    const live = createContinuationRecoveryHarness();
    live.task.status = "running";
    live.task.schedulingMode = schedulingMode;
    live.deps.normalizeSupplementalRequirement = value => typeof value === "string" && value.trim() ? value.trim() : null;
    live.deps.appendSupplementalRequirement = (existing, requirement) => [...(existing ?? []), requirement];
    live.deps.collectRunningTaskIds = () => new Set([live.task.id]);
    live.deps.updateTaskRecord = (_taskId, patch) => Object.assign(live.task, patch);
    let liveWakeups = 0;
    live.deps.wakeClassicLoop = () => { liveWakeups += 1; };
    if (schedulingMode === "event_driven") {
      live.deps.submitLoopPlusSupplement = (_taskId, requirement) => {
        live.task.supplementalRequirements = [...(live.task.supplementalRequirements ?? []), requirement];
        return "live";
      };
    }

    await live.coordinator.handleMessage(live.task.id, {
      type: "loopGroupChatChat:supplementTask",
      prompt: "运行中只追加",
    } as never);

    assert.deepEqual(live.task.supplementalRequirements, ["运行中只追加"]);
    assert.equal(live.runs, 0, `${schedulingMode} live task must not start again`);
    assert.equal(liveWakeups, schedulingMode === "classic" ? 1 : 0);
  }
});

test("does not record or resume a rejected Loop+ supplement", async () => {
  const harness = createContinuationRecoveryHarness();
  harness.task.schedulingMode = "event_driven";
  harness.task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const communication: string[] = [];
  const history: string[] = [];
  harness.deps.appendSupplementalRequirementToCommunication = (_task, requirement) => { communication.push(requirement); };
  harness.deps.recordPromptHistory = prompt => { history.push(prompt); };
  harness.deps.submitLoopPlusSupplement = () => "rejected";

  await harness.coordinator.handleMessage(harness.task.id, {
    type: "loopGroupChatChat:supplementTask",
    prompt: "不能提交的补充",
  } as never);

  assert.deepEqual(communication, []);
  assert.deepEqual(history, []);
  assert.equal(harness.runs, 0);
  assert.deepEqual(harness.task.supplementalRequirements, []);
});

test("keeps a stored Loop+ supplement queued when the real main Tab is busy", async () => {
  const harness = createContinuationRecoveryHarness();
  harness.task.status = "needs-review";
  harness.task.loopPlusBlockerKind = "admin_required";
  harness.task.mainAiFailureLimitReached = true;
  harness.task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  harness.deps.normalizeSupplementalRequirement = value => typeof value === "string" && value.trim() ? value.trim() : null;
  harness.deps.isTabRunActive = () => true;
  harness.deps.submitLoopPlusSupplement = (_taskId, requirement) => {
    const scheduler = createLoopPlusScheduler({ snapshot: harness.task.loopPlus });
    assert.equal(scheduler.enqueueUserMessage(requirement).queued, true);
    harness.task.loopPlus = scheduler.snapshot();
    harness.task.supplementalRequirements = [...(harness.task.supplementalRequirements ?? []), requirement];
    return "stored";
  };

  await harness.coordinator.handleMessage(harness.task.id, {
    type: "loopGroupChatChat:supplementTask",
    prompt: "主会话忙时仍保存需求",
  } as never);

  assert.deepEqual((harness.task.loopPlus as { userMessageQueue: string[] }).userMessageQueue, ["主会话忙时仍保存需求"]);
  assert.equal(harness.runs, 0);
});


test("asks the current main model session and shows the answer without supplementing the task", async () => {
  const vscode = require("vscode");
  const previousCreate = vscode.window.createWebviewPanel;
  let messageHandler: ((message: unknown) => void) | undefined;
  const posted: Array<{ type?: string; thread?: { messages?: Array<{ content?: string; role?: string; queued?: boolean }>; running?: boolean; queued?: boolean } }> = [];
  const webview = {
    cspSource: "self",
    html: "",
    postMessage(message: { type?: string; thread?: { messages?: Array<{ content?: string; role?: string; queued?: boolean }>; running?: boolean; queued?: boolean } }) {
      posted.push(message);
      return undefined;
    },
    onDidReceiveMessage(handler: (message: unknown) => void) {
      messageHandler = handler;
      return { dispose: () => undefined };
    },
  };
  (vscode.window as { createWebviewPanel: (...args: unknown[]) => unknown }).createWebviewPanel = () => ({
    title: "",
    webview,
    reveal() {
      return undefined;
    },
    onDidDispose() {
      return { dispose: () => undefined };
    },
  });
  try {
    const task = createStoppedTask();
    task.schedulingMode = "event_driven";
    const notices: string[] = [];
    const questions: string[] = [];
    const savedThreads: string[] = [];
    let mainModelBusy = true;
    let supplementalCount = 0;
    let aborts = 0;
    let holdAnswer = false;
    const questionQueue = createLoopMainQuestionQueue({ pollIntervalMs: 1 });
    type CoordinatorDeps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
    const deps: CoordinatorDeps = {
      getExtensionUri: () => ({ fsPath: "/extension" } as any),
      panelsByTaskId: new Map(),
      normalizeTaskId: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
      normalizeSupplementalRequirement: (value) => typeof value === "string" && value.trim() ? value.trim() : null,
      appendSupplementalRequirement: (existing, nextItem) => {
        supplementalCount += 1;
        return [...(existing ?? []), nextItem];
      },
      appendSupplementalRequirementToCommunication: () => undefined,
      recordPromptHistory: () => undefined,
      readTaskRecord: (taskId) => taskId === task.id ? task : null,
      updateTaskRecord: () => task,
      listTaskStoreFiles: () => [],
      readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => new Set([task.id]),
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      getActiveSubtaskIds: () => [],
      buildCompletedConclusionAndSummaryMarkdown: () => "",
      resolveMainPromptTarget: () => ({ tabId: "main-tab", cli: "codex" }),
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      isTabRunActive: () => mainModelBusy,
      getActiveConfigIdForCli: () => "current-config",
      getSelectedCliModel: () => "current-model",
      runLoopPrompt: async () => undefined,
      stopRunsForTask: () => undefined,
      markTaskStoppedByUser: () => task,
      postPanelState: async () => undefined,
      getActiveConversationTaskId: () => task.id,
      showInformationMessage: () => undefined,
      showWarningMessage: () => undefined,
      pickTask: async () => task,
      notifyLoopPlusUserMessage: (_taskId, text) => {
        notices.push(text);
      },
      askMainModel: async (_task, question, hooks) => await questionQueue.runQuestion("main-tab", {
        canRun: () => !mainModelBusy,
        isAborted: hooks?.isAborted,
        signal: hooks?.signal,
      }, async () => {
        hooks?.onStarted?.();
        questions.push(question);
        if (question === "失败的问题") {
          throw new Error("answer failed");
        }
        hooks?.onProgress?.({
          before: [],
          current: [{
            id: "think",
            role: "assistant",
            content: "thinking 先看冲突",
            kind: "thinking",
            createdAt: 1,
          }],
        });
        if (holdAnswer) {
          await new Promise<void>((resolve) => {
            hooks?.signal?.addEventListener("abort", () => { aborts += 1; resolve(); }, { once: true });
          });
        }
        return { status: "ready" as const, answer: "可以先合并冲突文件。" };
      }) ?? { status: "stopped" as const },
      readAskThread: () => ({
        version: 1,
        messages: [{ id: "old", role: "user", content: "上次的问题", createdAt: 1 }],
        running: false,
        dialogOpen: false,
        updatedAt: 1,
      }),
      writeAskThread: (_task, thread) => {
        savedThreads.push(thread.messages.map((message) => message.content).join("|"));
      },
      t: ((key: string) => key) as CoordinatorDeps["t"],
    };
    const coordinator = createLoopGroupChatPanelCoordinator(deps);
    const opening = coordinator.open(task.id);
    await delay(0);
    messageHandler?.({ type: "loopGroupChatChat:loadingReady" });
    await opening;
    const installedHtml = webview.html;
    assert.match(installedHtml, /上次的问题/u);
    assert.doesNotMatch(installedHtml, /id="askChatSend"[^>]*disabled/u);
    messageHandler?.({ type: "loopGroupChatChat:domReady", generation: 1 });
    const savedCount = savedThreads.length;
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "  可以合并吗  ", requestId: "ask-client-test-1" });
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "再确认当前进度", requestId: "ask-client-test-2" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(questions.length, 0);
    assert.ok(savedThreads.length > savedCount);
    const panelWhileBusy = deps.panelsByTaskId.get(task.id);
    assert.equal(panelWhileBusy?.getState()?.mainModelBusy, true);
    assert.deepEqual(panelWhileBusy?.getAskThread().messages.map((message) => message.content), ["上次的问题", "可以合并吗", "再确认当前进度"]);
    assert.deepEqual(panelWhileBusy?.getAskThread().messages.map((message) => message.id), ["old", "ask-client-test-1", "ask-client-test-2"]);
    assert.equal(panelWhileBusy?.getAskThread().running, true);
    assert.equal(panelWhileBusy?.getAskThread().queued, true);
    assert.deepEqual(panelWhileBusy?.getAskThread().messages.filter((message) => message.queued).map((message) => message.content), ["可以合并吗", "再确认当前进度"]);
    mainModelBusy = false;
    await coordinator.refresh(task.id);
    assert.equal(panelWhileBusy?.getState()?.mainModelBusy, false);
    await delay(15);
    assert.deepEqual(questions, ["可以合并吗", "再确认当前进度"]);
    assert.equal(supplementalCount, 0);
    assert.equal(webview.html, installedHtml);
    const askThreads = posted.filter((message) => message.type === "loopGroupChatChat:askThread");
    const latestAsk = askThreads.at(-1)?.thread;
    const answeringFirst = askThreads.find((message) => message.thread?.running && !message.thread.queued);
    assert.deepEqual(answeringFirst?.thread?.messages?.filter((message) => message.queued).map((message) => message.content), ["再确认当前进度"]);
    const askText = latestAsk?.messages?.map((message) => message.content ?? "").join("\n") ?? "";
    assert.match(askText, /可以合并吗/u);
    assert.doesNotMatch(askText, /先看冲突/u);
    assert.equal(latestAsk?.running, false);
    assert.equal(panelWhileBusy?.getAskThread().messages.some((message) => message.queued), false);
    assert.match(askText, /可以先合并冲突文件。/u);
    assert.doesNotMatch(installedHtml, /ask-chat-thinking/u);
    assert.ok(savedThreads.every((entry) => !entry.includes("先看冲突")));
    const panel = deps.panelsByTaskId.get(task.id);
    assert.equal(panel?.getAskThread().dialogOpen, true);
    assert.equal(panel?.getAskThread().running, false);
    assert.equal(notices.length, 0);
    assert.ok(savedThreads.some((entry) => entry.includes("可以先合并冲突文件。")));

    messageHandler?.({ type: "loopGroupChatChat:dismissMainModelAnswer" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(panel?.getAskThread().dialogOpen, false);
    assert.match(panel?.getAskThread().messages.map((message) => message.content).join("\n") ?? "", /上次的问题/u);
    assert.match(panel?.getAskThread().messages.map((message) => message.content).join("\n") ?? "", /可以先合并冲突文件。/u);
    mainModelBusy = true;
    messageHandler?.({ type: "loopGroupChatChat:openAskDialog" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(panel?.getState()?.mainModelBusy, true);
    assert.equal(panel?.getAskThread().dialogOpen, true);
    assert.deepEqual(questions, ["可以合并吗", "再确认当前进度"]);

    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "取消排队的问题" });
    messageHandler?.({ type: "loopGroupChatChat:abortMainModelQuestion" });
    await delay(5);
    assert.equal(aborts, 0);
    assert.equal(panel?.getAskThread().running, false);
    assert.doesNotMatch(questions.join("\n"), /取消排队的问题/u);
    assert.equal(panel?.getAskThread().messages.some((message) => message.queued), false);

    mainModelBusy = false;
    holdAnswer = true;
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "中止正在回答的问题" });
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "同时清空后续问题" });
    await delay(5);
    assert.deepEqual(panel?.getAskThread().messages.filter((message) => message.queued).map((message) => message.content), ["同时清空后续问题"]);
    messageHandler?.({ type: "loopGroupChatChat:abortMainModelQuestion" });
    await delay(5);
    assert.equal(aborts, 1);
    assert.equal(panel?.getAskThread().running, false);
    assert.doesNotMatch(questions.join("\n"), /同时清空后续问题/u);
    assert.equal(panel?.getAskThread().messages.some((message) => message.queued), false);

    holdAnswer = false;
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "失败的问题" });
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "失败后继续" });
    const review = questionQueue.runMain("main-tab", async () => { questions.push("后到的验收"); });
    messageHandler?.({ type: "loopGroupChatChat:askMainModel", prompt: "验收之后的问题" });
    const settled = questionQueue.runMain("main-tab", async () => undefined);
    await Promise.all([review, settled]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(questions.slice(-4), ["失败的问题", "失败后继续", "后到的验收", "验收之后的问题"]);
    assert.equal(panel?.getAskThread().running, false);
    assert.equal(panel?.getAskThread().messages.some((message) => message.queued), false);
  } finally {
    vscode.window.createWebviewPanel = previousCreate;
  }
});


test("dispatch messages use bound task identity, reject invalid values and publish authoritative state", async () => {
  const env = createContinuationRecoveryHarness();
  const other = { ...env.task, id: "other-task", dispatchLimit: 21 };
  const records = new Map([[env.task.id, env.task], [other.id, other]]);
  let global = 9;
  const updates: import("../../webview/loopGroupChatPanelTypes").LoopGroupChatPanelState[] = [];
  const notifications: string[] = [];
  const posted: unknown[] = [];
  const panel = env.deps.panelsByTaskId.get(env.task.id)!;
  Object.assign(panel, { binding: { taskId: env.task.id, workspaceKey: env.task.workspaceKey, cli: env.task.cli, sessionId: env.task.sessionId },
    getState: () => updates.at(-1), update: (state: typeof updates[number]) => updates.push(state), post: (message: unknown) => posted.push(message) });
  env.deps.getGlobalDispatchLimit = () => global;
  env.deps.readTaskRecord = id => records.get(id) ?? null;
  env.deps.updateTaskRecord = (id, patch) => {
    assert.deepEqual(Object.keys(patch), ["dispatchLimit"]);
    const latest = records.get(id)!;
    Object.assign(latest, { finalSummary: "scheduler-concurrent-write" }, patch);
    return latest;
  };
  env.deps.notifyDispatchLimitChanged = id => notifications.push(id);
  assert.deepEqual(buildLoopGroupChatPanelState(env.task, env.deps).dispatchLimit, { effective: 9, overridden: false });
  global = 12;
  assert.deepEqual(buildLoopGroupChatPanelState(env.task, env.deps).dispatchLimit, { effective: 12, overridden: false });
  await Promise.all([1, 21, 30].map(value => env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setDispatchLimit", requestId: `valid-${value}`, value }, panel)));
  assert.equal(env.task.dispatchLimit, 30);
  assert.equal(other.dispatchLimit, 21);
  assert.equal(env.task.finalSummary, "scheduler-concurrent-write");
  assert.deepEqual(updates.at(-1)?.dispatchLimit, { effective: 30, overridden: true });
  assert.deepEqual(posted.filter((message: any) => message.type === "loopGroupChatChat:dispatchLimitSettled")
    .map((message: any) => message.requestId).sort(), ["valid-1", "valid-21", "valid-30"]);
  for (const value of [0, 31, 1.1, "21", null, NaN, Infinity]) {
    await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setDispatchLimit", requestId: `invalid-${value}`, value } as never, panel);
    assert.equal(env.task.dispatchLimit, 30);
    assert.deepEqual(updates.at(-1)?.dispatchLimit, { effective: 30, overridden: true });
  }
  env.deps.updateTaskRecord = () => null;
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setDispatchLimit", requestId: "save-failure", value: 1 }, panel);
  assert.match(env.warnings.at(-1) ?? "", /保存失败/);
  assert.deepEqual(updates.at(-1)?.dispatchLimit, { effective: 30, overridden: true });
  assert.ok(posted.some((message: any) => message.type === "loopGroupChatChat:dispatchLimitSettled" && message.requestId === "save-failure"
    && message.taskId === env.task.id && message.effective === 30 && message.overridden === true));
  const before = notifications.length;
  await env.coordinator.handleMessage(other.id, { type: "loopGroupChatChat:setDispatchLimit", requestId: "wrong-task", value: 1 }, panel);
  assert.equal(notifications.length, before);
  assert.equal(other.dispatchLimit, 21);
  assert.equal(env.runs, 0, "editing a stopped parent never starts it");
});


test("parallel review switch persists globally, refreshes state and reports a failed save", async () => {
  const env = createContinuationRecoveryHarness();
  env.task.loopPlus = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  let enabled = true;
  let fail = false;
  const writes: boolean[] = [];
  env.deps.parallelReviewEnabled = () => enabled;
  env.deps.supportsParallelReview = () => true;
  env.deps.setParallelReviewEnabled = value => {
    writes.push(value);
    if (fail) return false;
    enabled = value;
    return true;
  };
  const projection = () => buildLoopGroupChatPanelState(env.task, env.deps).loopPlus;
  const initial = projection();
  assert.ok(initial?.ok && initial.parallelReviewEnabled);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setParallelReviewEnabled", value: false });
  const off = projection();
  assert.ok(off?.ok && off.parallelReviewEnabled === false && off.parallelReviewSupported);
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setParallelReviewEnabled", value: true });
  assert.equal(enabled, true);
  fail = true;
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setParallelReviewEnabled", value: false });
  assert.equal(enabled, true);
  assert.match(env.warnings.at(-1) ?? "", /保存并行验收设置失败/u);
  assert.deepEqual(env.messages.at(-1), { type: "loopGroupChatChat:parallelReviewEnabledSettled", taskId: env.task.id, value: true });
  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:setParallelReviewEnabled", value: "false" } as never);
  assert.deepEqual(writes, [false, true, false]);
  assert.equal(env.runs, 0);
});

test("经典 Loop 续跑日志区分原宿主退出超时，不记录错误正文或用户输入", async () => {
  const { deps, task, coordinator } = createContinuationRecoveryHarness();
  task.schedulingMode = "classic";
  deps.hasForeignLoopPlusClaim = () => true;
  deps.recoverLoopOwner = async () => { throw new LoopOwnerRecoveryError("owner_exit_timeout", "PRIVATE_ERROR"); };
  const logs: Record<string, unknown>[] = [];
  deps.logEvent = (event, entry) => logs.push({ event, ...entry });
  await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:continueTask", requestId: "slow", prompt: "PRIVATE_PROMPT" });
  const failure = logs.find(row => row.stage === "recover_classic_owner" && row.boundary === "end");
  assert.equal(failure?.reason, "owner_exit_timeout");
  assert.equal(logs.find(row => row.event === "loop-group-chat-continue-failed")?.reason, "owner_exit_timeout");
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_/);
});

test("经典 Loop 旧宿主占用时保留补充和重试入口，释放后同一次继续只启动一次", async () => {
  const env = createContinuationRecoveryHarness();
  const { deps, task, coordinator } = env;
  task.schedulingMode = "classic";
  task.status = "running";
  task.activeSubtaskIds = ["child"];
  task.subTasks = [{ id: "child", title: "待恢复", status: "blocked" }];
  deps.normalizeSupplementalRequirement = value => String(value);
  deps.appendSupplementalRequirement = (items, text) => [...(items ?? []), text];
  deps.updateTaskRecord = (_id, patch) => Object.assign(task, patch);
  let occupied = true;
  deps.hasForeignLoopPlusClaim = () => occupied;
  deps.reconcileInterruptedTask = observed => occupied ? observed : Object.assign(task, {
    status: "stopped" as const, runtimeInterrupted: true, updatedAt: task.updatedAt + 1,
  });
  deps.recoverLoopOwner = async () => { throw new Error("旧宿主仍占用任务"); };
  const projected = buildLoopGroupChatPanelState(task, deps);
  assert.equal(projected.task.canContinue, true);
  assert.equal(projected.task.canStop, false);
  await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:supplementTask", prompt: "补充内容" });
  await delay(0);
  assert.deepEqual(task.supplementalRequirements, ["补充内容"]);
  assert.match(env.warnings[0], /补充需求已保存.*仍占用/);
  assert.equal(env.runs, 0);
  assert.equal(env.messages.at(-1)?.canContinue, true);

  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  deps.recoverLoopOwner = async (_, current) => {
    await waiting;
    assert.ok(current());
    occupied = false;
  };
  const request = { type: "loopGroupChatChat:continueTask", requestId: "retry" } as const;
  const first = coordinator.handleMessage(task.id, request);
  await coordinator.handleMessage(task.id, { ...request, requestId: "duplicate" });
  assert.equal(env.runs, 0);
  release();
  await first;
  assert.equal(env.runs, 1);
  assert.deepEqual(task.supplementalRequirements, ["补充内容"]);
  assert.equal(env.warnings.length, 1);
});

test("经典 Loop 补充保存后原配置不可用，告知保存结果且允许按原任务重试", async () => {
  const env = createContinuationRecoveryHarness();
  const { deps, task, coordinator } = env;
  task.schedulingMode = "classic";
  deps.normalizeSupplementalRequirement = value => String(value);
  deps.appendSupplementalRequirement = (items, text) => [...(items ?? []), text];
  deps.updateTaskRecord = (_id, patch) => Object.assign(task, patch);
  deps.restoreOriginalLoopRuntime = async () => ({ ok: false, message: "原配置不可用" });
  await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:supplementTask", prompt: "保留本次补充" });
  await delay(0);
  assert.deepEqual(task.supplementalRequirements, ["保留本次补充"]);
  assert.match(env.warnings[0], /补充需求已保存.*原配置不可用/);
  assert.equal(env.messages.at(-1)?.canContinue, true);
  assert.equal(env.runs, 0);
});

test("经典 Loop 等待旧宿主退出期间再次停止或切换绑定时放弃续跑", async () => {
  for (const changed of [{ userStopSource: "group-chat" as const }, { sessionId: "replacement" }]) {
    const { deps, task, coordinator, warnings } = createContinuationRecoveryHarness();
    task.schedulingMode = "classic";
    deps.hasForeignLoopPlusClaim = () => true;
    deps.recoverLoopOwner = async (_, current) => {
      assert.ok(current());
      Object.assign(task, changed);
      assert.equal(current(), false);
    };
    deps.runLoopPrompt = async () => assert.fail("旧请求不能执行");
    await coordinator.handleMessage(task.id, { type: "loopGroupChatChat:continueTask", requestId: "stale" });
    assert.match(warnings[0], /已变化/);
  }
});

test("经典 Loop 冷恢复未收到启动回调时释放预留并拒绝误报成功", async () => {
  const env = createContinuationRecoveryHarness();
  const { deps, task } = env;
  task.schedulingMode = "classic";
  task.runtimeInterrupted = true;
  task.subTasks = [{ id: "child", title: "待恢复", status: "blocked" }];
  const { createLoopModelSwitchResumeCoordinator } = await import("../../extensionHost/loopModelSwitchResume");
  const resume = createLoopModelSwitchResumeCoordinator({
    readTask: () => task, updateTask: () => assert.fail("执行前不能写成运行中"),
    resumeEventDrivenSubtasks: () => false, hasClassicController: () => false,
    waitForClassicIdle: async () => undefined, isSubtaskRunning: () => false,
    runClassicSubtask: async () => assert.fail("主控制器尚未接手"),
    onError: error => assert.fail(String(error)),
  });
  deps.collectRunningTaskIds = resume.collectRunningTaskIds;
  deps.resumeLoopSubtasks = resume.resume;
  const stages: Record<string, unknown>[] = [];
  deps.logEvent = (_, entry) => { if (entry.stage === "run_loop_prompt" && entry.boundary === "end") stages.push(entry); };
  await env.coordinator.handleMessage(task.id, { type: "loopGroupChatChat:continueTask", requestId: "rejected" });
  assert.deepEqual([...deps.collectRunningTaskIds()], []);
  assert.equal(stages[0].result, "failed");
  assert.equal(task.status, "stopped");
  assert.ok(task.runtimeInterrupted);
  assert.match(env.warnings[0], /未能接管/);
  assert.equal(env.messages.at(-1)?.canContinue, true);
  deps.runLoopPrompt = async (_, options) => {
    assert.deepEqual(options.recoveredClassicBatch?.activeSubtaskIds, ["child"]);
    task.runtimeInterrupted = undefined;
    task.status = "running";
    options.onTaskStarted?.();
  };
  await env.coordinator.handleMessage(task.id, { type: "loopGroupChatChat:continueTask", requestId: "accepted" });
  assert.equal(stages[1].result, "ok");
  assert.equal(env.warnings.length, 1);
});

for (const childStatus of ["none", "pending", "running", "blocked"] as const) {
  test(`经典 Loop 外部执行权核验与成员形态无关，原成员状态 ${childStatus}`, async () => {
    const { task, deps, coordinator } = createContinuationRecoveryHarness();
    task.schedulingMode = undefined;
    task.status = "running";
    if (childStatus === "none") task.originProfile = undefined;
    if (childStatus !== "none") task.subTasks = [{ id: "worker", title: "子任务", status: childStatus }];
    let busy = true;
    deps.hasForeignLoopPlusClaim = () => busy;
    deps.reconcileInterruptedTask = () => {
      if (!busy) { task.status = "stopped"; task.runtimeInterrupted = true; }
      return task;
    };
    deps.recoverLoopOwner = async () => { busy = false; };
    deps.collectRunningTaskIds = () => new Set([task.id]);
    assert.equal(buildLoopGroupChatPanelState(task, deps).task.canContinue, false);
    deps.collectRunningTaskIds = () => new Set();
    deps.isTabRunActive = () => true;
    assert.equal(buildLoopGroupChatPanelState(task, deps).task.canContinue, false);
    deps.isTabRunActive = () => false;
    assert.equal(buildLoopGroupChatPanelState(task, deps).task.canContinue, true);
    let attempts = 0;
    deps.runLoopPrompt = async (_input, options) => {
      attempts++;
      assert.equal(options.classicResumeSource?.status, "stopped");
      assert.equal(options.resumeTaskId, task.id);
    };
    await coordinator.continueTask(task.id);
    assert.equal(attempts, 1);
  });
}
