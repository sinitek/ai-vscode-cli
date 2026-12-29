import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import vm = require("node:vm");
import ts = require("typescript");
import { spawn } from "node:child_process";
import { once } from "node:events";
import { installVscodeMock } from "../vscodeMock";
import { loopPlusReviewVerdictFixture } from "../loopPlusAcceptFixture";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { ConversationTabRecord } from "../../sessionTabs";
import type { TaskStore } from "../../promptRunState";
import type { ChatMessage } from "../../webview/types";
import type { LoopGroupChatPanelMessage, LoopGroupChatPanelState } from "../../webview/loopGroupChatPanelTypes";
import { readLoopGroupChatBinding, type LoopGroupChatBinding } from "../../loopGroupChatBinding";
import { isLocalSessionId } from "../../interactive/sessionHistoryRepair";

installVscodeMock();
const taskHome = fs.mkdtempSync(path.join(os.tmpdir(), "loop-crash-recovery-"));
const homeMock = test.mock.method(os, "homedir", () => taskHome);
const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
homeMock.mock.restore();
const { createLoopPlusOrchestrationHost } = require("../../extensionHost/loopPlusOrchestration") as typeof import("../../extensionHost/loopPlusOrchestration");
const { createLoopPlusScheduler, buildLoopPlusFinishEventId } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
const { projectLoopPlusPanel } = require("../../loopPlusPanelProjection") as typeof import("../../loopPlusPanelProjection");
const { LoopGroupChatPanel } = require("../../webview/loopGroupChatPanel") as typeof import("../../webview/loopGroupChatPanel");
const { createLoopModelSwitchResumeCoordinator } = require("../../extensionHost/loopModelSwitchResume") as typeof import("../../extensionHost/loopModelSwitchResume");
const { isLoopTaskRunOrphaned } = require("../../loopGroupChat") as typeof import("../../loopGroupChat");
const { resolveLoopConversationTabContextFromMessages } = require("../../loopConversationPresentation") as typeof import("../../loopConversationPresentation");
test.after(() => fs.rmSync(taskHome, { recursive: true, force: true }));

let sequence = 0;
test("冷恢复条件写回只重置同版本开放 attempt，普通旧投影仍保留活动 claim", () => {
  const env = harness("event_driven");
  const original = env.read();
  original.subTasks = original.subTasks.map(row => ({ ...row,
    launchReservation: { attemptId: `${row.id}-1`, state: "claimed" as const },
  }));
  const records = createLoopPlusScheduler({ snapshot: original.loopPlus }).snapshot().running;
  const patch: Partial<LoopTaskRecord> = { status: "running", loopPlus: original.loopPlus,
    subTasks: original.subTasks.map(row => ({ ...row,
      launchReservation: { attemptId: `${row.id}-1`, state: "waiting" },
    })),
  };
  assert.ok(store.mergeLoopTaskRecordPatch(original, patch).subTasks.every(row => row.launchReservation?.state === "claimed"));
  const recovery = store.withLoopPlusColdAttemptRecovery(patch, original, records);
  const saved = store.mergeLoopTaskRecordPatch(original, recovery);
  assert.ok(saved.subTasks.every(row => row.launchReservation?.state === "waiting"));
  assert.deepEqual(Object.getOwnPropertySymbols(saved), [], "the conditional write must not escape into the saved record");
  assert.deepEqual(saved.loopPlus, original.loopPlus);
  assert.deepEqual(saved.subTasks.map(row => row.communicationFile), original.subTasks.map(row => row.communicationFile));
  // A concurrent writer, completion or stop invalidates the entire conditional write.
  for (const current of [
    { ...original, updatedAt: original.updatedAt + 1 },
    { ...original, taskStoreFile: `${original.taskStoreFile}.moved` },
    { ...original, status: "stopped" as const },
    { ...original, userStopSource: "ai-panel" as const },
    { ...original, loopPlusAttemptCompletionReceipts: [{ ...records[0], detail: "已完成" }] },
    { ...original, loopPlus: { ...createLoopPlusScheduler({ snapshot: original.loopPlus }).snapshot(), running: [] } },
    { ...original, subTasks: original.subTasks.map(row => ({ ...row,
      launchReservation: { attemptId: `${row.id}-new`, state: "claimed" as const },
    })) },
  ]) assert.throws(() => store.mergeLoopTaskRecordPatch(current, recovery), store.OrdinaryUpdateVersionChanged);
  // Failed persistence has not consumed the instruction; the same version can retry.
  assert.ok(store.mergeLoopTaskRecordPatch(original, recovery).subTasks.every(row => row.launchReservation?.state === "waiting"));
});

function harness(mode: "classic" | "event_driven" = "classic", resumeWaitingClassicBatch?: (taskId: string) => boolean) {
  const id = `recovery-${++sequence}`;
  const dir = path.join(taskHome, id);
  fs.mkdirSync(dir, { recursive: true });
  const task: LoopTaskRecord = {
    id, cli: "codex", workspaceKey: "workspace", taskStoreFile: store.buildLoopTaskStoreFile("codex", "workspace", "main", id),
    rootPrompt: "完成两项独立工作", schedulingMode: mode, status: "running", createdAt: Date.now(), updatedAt: Date.now(),
    maxRounds: 20, currentRound: 1, communicationDir: dir, mainCommunicationFile: path.join(dir, "main.md"), sessionId: "main",
    activeSubtaskId: "alpha", activeSubtaskIds: ["alpha", "beta"],
    subTasks: ["alpha", "beta"].map((child) => ({ id: child, title: child, status: "running", communicationFile: path.join(dir, `${child}.md`) })),
    rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  if (mode === "event_driven") {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
    scheduler.dispatch(["alpha", "beta"].map((child) => ({ subtaskId: child, attemptId: `${child}-1`, writeFiles: [`${child}.ts`] })));
    task.loopPlus = scheduler.snapshot();
  }
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const tabs: ConversationTabRecord[] = ["main", "alpha", "beta"].map((tabId) => ({
    id: tabId, cli: "codex", sessionId: tabId, sessionIdByCli: { codex: tabId }, createdAt: 1,
  }));
  const messages = new Map<string, ChatMessage[]>();
  const sessionMessageLoads = new Map<string, number>();
  messages.set("main", [{ id, role: "user", content: task.rootPrompt, taskRole: "main", loopTaskId: id }]);
  for (const child of ["alpha", "beta"]) messages.set(child, [{
    id: child, role: "assistant", content: `${child} 已完成，修改和结果已写入沟通文件。`,
    taskRole: "subtask", loopTaskId: id, loopRound: 1, loopSubtaskId: child,
  }]);
  const taskStore: TaskStore = { runs: [] };
  const reports: string[] = [];
  const wakeups: string[] = [];
  let releaseWake: (() => void) | undefined;
  const wakeGate = new Promise<void>((resolve) => { releaseWake = resolve; });
  let reconcileOnClose = false;
  let host: ReturnType<typeof createPromptRunRuntimeHost>;
  const createHost = (overrides?: Partial<Parameters<typeof createPromptRunRuntimeHost>[0]>) => createPromptRunRuntimeHost({
    resumeWaitingClassicBatch,
    getActiveWorkspaceKey: () => "workspace", getConversationTabById: (tabId) => tabs.find((tab) => tab.id === tabId) ?? null,
    getConversationTabs: () => tabs, createConversationTabId: () => "restored-main", persistConversationTabsToWorkspaceSettings: () => undefined,
    postPanelState: async () => undefined, loadSessionMessages: (_cli, sessionId) => {
      sessionMessageLoads.set(sessionId, (sessionMessageLoads.get(sessionId) ?? 0) + 1);
      return messages.get(sessionId) ?? [];
    },
    persistMessagesForTab: (_cli, sessionId, tabId, next) => { messages.set(sessionId ?? tabId, next); },
    getPendingSessionDraft: () => ({ messages: [] }), updatePendingSessionDraft: () => undefined,
    sendPanelMessage: () => undefined, createMessageId: () => "notice", readTaskStore: () => taskStore,
    writeTaskStore: () => undefined, appendLoopMainSubChatMainDecision: () => undefined,
    buildLoopGroupChatMessageAction: () => ({ type: "openLoopGroupChat", taskId: id }),
    runLoopPrompt: async (_input, options) => { wakeups.push(options?.resumeTaskId ?? ""); await wakeGate; },
    isTabRunActive: () => false, refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolveConversationTabLoopContext: (tab) => ({ taskRole: tab.id === "main" ? "main" : "subtask", loopTaskId: id }),
    resolveLoopTaskSessionId: (target) => target.sessionId, isLoopTaskBlockedByMainAiFailureLimit: () => false,
    appendLoopMainSubChatSubtaskFinished: (_task, child) => { reports.push(child.id); },
    closeConversationTabAndRefreshPanel: async () => { if (reconcileOnClose) host.markLoopTaskStoppedAfterRuntimeEnded(store.readLoopTaskRecord(id)); },
    ...overrides,
  });
  host = createHost();
  return {
    id, task, tabs, messages, reports, wakeups, taskStore, createHost, read: () => store.readLoopTaskRecord(id)!, host,
    sessionMessageLoads: (sessionId: string) => sessionMessageLoads.get(sessionId) ?? 0,
    reconcileOnClose: () => { reconcileOnClose = true; }, releaseWake: () => releaseWake!(),
    finish: (child: string, runtime = host) => {
      taskStore.runs.push({ id: `${child}-run`, cli: "codex", sessionId: child, prompt: "继续", startedAt: 10, endedAt: 20,
        durationMs: 10, status: "end", taskRole: "subtask", loopTaskId: id, loopRound: 1, loopSubtaskId: child });
      return runtime.maybeWakeLoopMainAfterSubtaskContinuation({ taskId: id, round: 1, subtaskId: child }, { tabId: child, previousRunEndedAt: 0 });
    },
  };
}

function loadMainSessionMigration(scope: Record<string, unknown>) {
  const file = path.resolve(__dirname, "../../../src/extension.ts");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let callback: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source).includes("createPromptInteractiveRuntimeHost")) {
      const options = node.arguments[0];
      assert.ok(ts.isObjectLiteralExpression(options));
      const property = options.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(source) === "bindOrdinaryLoopMainSession");
      if (property && ts.isPropertyAssignment(property)) callback = property.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(callback);
  return vm.runInNewContext(`(${callback.getText(source)})`, scope) as
    (taskId: string, cli: string, previousSessionId: string | null, sessionId: string) => void;
}

function loadOriginalLoopRuntimeRestorer(scope: Record<string, unknown>) {
  const file = path.resolve(__dirname, "../../../src/extension.ts");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const restore = source.statements.find((statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === "restoreOriginalLoopRuntime");
  assert.ok(restore);
  const javascript = ts.transpileModule(`${restore.getText(source)}\n({ restoreOriginalLoopRuntime });`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(javascript, scope) as {
    restoreOriginalLoopRuntime: (task: LoopTaskRecord) => Promise<{ ok: boolean; target?: { tabId: string | null; cli: string }; message?: string }>;
  };
}

function loadStoppedLoopTaskForSessionCheck(readLoopTaskRecord: (taskId: string) => LoopTaskRecord | null) {
  const file = path.resolve(__dirname, "../../../src/extension.ts");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const runtime = source.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations)
    .find(declaration => declaration.name.getText(source) === "promptRunRuntimeHost")?.initializer;
  assert.ok(runtime && ts.isCallExpression(runtime));
  const options = runtime.arguments[0];
  assert.ok(ts.isObjectLiteralExpression(options));
  const check = options.properties.filter(ts.isPropertyAssignment)
    .find(property => property.name.getText(source) === "isStoppedLoopTaskForSession");
  assert.ok(check);
  return vm.runInNewContext(`(${check.initializer.getText(source)})`, { readLoopTaskRecord }) as
    NonNullable<Parameters<typeof createPromptRunRuntimeHost>[0]["isStoppedLoopTaskForSession"]>;
}

test("显式恢复可定位被较新已停止主任务消息覆盖的原任务 session，普通推断仍拒绝", async () => {
  const env = harness();
  const original = {
    ...env.read(),
    cli: "dsh" as const,
    sessionId: "dsh-native-session",
    status: "stopped" as const,
    runtimeInterrupted: true,
    originProfile: { configId: "dsh-profile" },
    modelRouting: { main: { cli: "dsh" as const, model: "main-model" }, subtask: { cli: "dsh" as const, model: "subtask-model" } },
  };
  const mainTab = env.tabs[0];
  mainTab.cli = "dsh";
  mainTab.sessionId = original.sessionId;
  mainTab.sessionIdByCli = { dsh: original.sessionId };
  env.messages.set(original.sessionId, []);
  let newerTaskStopped = true;
  const newerTaskId = `${original.id}-newer`;
  const runtime = env.createHost({
    isStoppedLoopTaskForSession: (taskId, workspaceKey, cli, sessionId) => newerTaskStopped
      && taskId === newerTaskId && workspaceKey === original.workspaceKey
      && cli === original.cli && sessionId === original.sessionId,
    isSharedLoopMainSessionBusy: () => false,
  });
  const configApplications: string[] = [];
  const restorer = loadOriginalLoopRuntimeRestorer({
    normalizeLoopTaskOriginProfile: (profile: unknown) => profile,
    configService: { getConfigById: async (_cli: string, configId: string) => ({ id: configId }) },
    applyConfigById: async (cli: string, configId: string) => {
      configApplications.push(`${cli}:${configId}`);
      return "applied";
    },
    prepareLoopOriginContinuationTarget: (task: LoopTaskRecord, options: unknown) =>
      runtime.prepareLoopOriginContinuationTarget(task, options as { reuseSharedMainSession?: boolean }),
    getConversationTabById: (tabId: string) => env.tabs.find((tab) => tab.id === tabId),
    resolveInteractiveMappedId: () => null,
    switchVisibleConversationTabForLoop: async () => undefined,
    activeWorkspaceKey: "workspace",
    t: (key: string) => key,
    errorToMessage: (error: Error) => error.message,
  });

  const missingIdentity = await restorer.restoreOriginalLoopRuntime(original);
  assert.deepEqual(configApplications, ["dsh:dsh-profile"]);
  assert.equal(missingIdentity.ok, false);
  assert.equal(missingIdentity.message, "loopGroupChatChat.continueUnavailable");
  assert.equal(env.tabs[0].sessionId, original.sessionId);

  const originalMainMessage = {
    id: "main-task-marker", role: "system", content: "Loop 主任务已启动", taskRole: "main", loopTaskId: original.id,
  } satisfies ChatMessage;
  const newerMainMessage = {
    id: "newer-main-task-marker", role: "user", content: "较新任务", taskRole: "main", loopTaskId: newerTaskId,
  } satisfies ChatMessage;
  env.messages.set(original.sessionId, [originalMainMessage, newerMainMessage]);
  assert.equal(runtime.prepareLoopOriginContinuationTarget(original), null,
    "ordinary session inference follows the newer main-task identity");
  assert.deepEqual(runtime.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true }), {
    tabId: "main", cli: original.cli, sessionId: original.sessionId,
  });
  const restored = await restorer.restoreOriginalLoopRuntime(original);
  assert.ok(restored.ok, restored.message);
  assert.equal(restored.target?.tabId, "main");
  assert.equal(restored.target?.cli, original.cli);
  assert.equal(configApplications.length, 2);

  newerTaskStopped = false;
  assert.equal(runtime.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true }), null,
    "a later task that is not stopped cannot authorize reuse");
  newerTaskStopped = true;
  mainTab.loopTaskId = newerTaskId;
  assert.equal(runtime.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true }), null,
    "a tab explicitly owned by another task cannot be borrowed");
  mainTab.loopTaskId = undefined;
  env.messages.set(original.sessionId, [newerMainMessage]);
  assert.equal(runtime.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true }), null,
    "the later control message without the exact original main identity remains insufficient");

  const ordinaryUserTurn = {
    id: "ordinary-user-turn", role: "user", content: "检查当前进度并告诉我阻塞原因",
  } satisfies ChatMessage;
  env.taskStore.runs.push({
    id: "interrupted-original-main-run", cli: original.cli, sessionId: original.sessionId, prompt: original.rootPrompt,
    startedAt: original.createdAt, endedAt: original.updatedAt, durationMs: 1, status: "end",
    taskRole: "main", loopTaskId: original.id,
  });
  env.messages.set(original.sessionId, [originalMainMessage, ordinaryUserTurn, {
    id: "ordinary-assistant-reply", role: "assistant", content: "当前会话已由普通对话接管。",
  }]);
  const isolatedTarget = runtime.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true });
  assert.deepEqual(isolatedTarget, { tabId: "restored-main", cli: original.cli, sessionId: null },
    "a stopped task resumes in a task-bound blank session after an ordinary user turn changes session context");
  assert.equal(mainTab.sessionId, original.sessionId, "the user's existing conversation remains untouched");
  assert.equal(env.tabs.at(-1)?.pendingLoopMainTaskId, original.id);
  assert.equal(env.tabs.at(-1)?.sessionId, null);

  const tabsAfterRecovery = env.tabs.length;
  const isolatedRestore = await restorer.restoreOriginalLoopRuntime(original);
  assert.equal(isolatedRestore.ok, true, isolatedRestore.message);
  assert.equal(isolatedRestore.target?.tabId, "restored-main");
  assert.equal(env.tabs.length, tabsAfterRecovery);
  assert.deepEqual(runtime.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true }), isolatedTarget,
    "a retry reuses the task-bound blank session instead of creating another main tab");
  assert.equal(env.tabs.length, tabsAfterRecovery);

  const activeEnv = harness();
  const activeTask = { ...activeEnv.read(), cli: "dsh" as const, sessionId: "active-native-session", status: "stopped" as const,
    runtimeInterrupted: true };
  activeEnv.tabs[0].cli = activeTask.cli;
  activeEnv.tabs[0].sessionId = activeTask.sessionId;
  activeEnv.tabs[0].sessionIdByCli = { dsh: activeTask.sessionId };
  activeEnv.messages.set(activeTask.sessionId, [{ ...originalMainMessage, loopTaskId: activeTask.id }, ordinaryUserTurn]);
  const activeSessionRuntime = activeEnv.createHost({ isTabRunActive: (tabId) => tabId === activeEnv.tabs[0].id });
  const activeTabCount = activeEnv.tabs.length;
  assert.equal(activeSessionRuntime.prepareLoopOriginContinuationTarget(activeTask, { recoverInterruptedTaskMainSession: true }), null,
    "an active original session cannot be bypassed by starting a fresh main session");
  assert.equal(activeEnv.tabs.length, activeTabCount);
  assert.equal(runtime.prepareLoopOriginContinuationTarget({ ...original, userStopSource: "group-chat" }, {
    recoverInterruptedTaskMainSession: true,
  }), null, "an explicit user stop cannot use the interrupted-session fallback");
  assert.equal(env.tabs.length, tabsAfterRecovery);

  const otherWorkspaceEnv = harness();
  const otherWorkspaceTask = { ...otherWorkspaceEnv.read(), cli: "dsh" as const, sessionId: "other-workspace-session",
    status: "stopped" as const, runtimeInterrupted: true };
  otherWorkspaceEnv.tabs[0].cli = otherWorkspaceTask.cli;
  otherWorkspaceEnv.tabs[0].sessionId = otherWorkspaceTask.sessionId;
  otherWorkspaceEnv.tabs[0].sessionIdByCli = { dsh: otherWorkspaceTask.sessionId };
  otherWorkspaceEnv.messages.set(otherWorkspaceTask.sessionId, [{ ...originalMainMessage, loopTaskId: otherWorkspaceTask.id }, ordinaryUserTurn]);
  const otherWorkspaceRuntime = otherWorkspaceEnv.createHost({ getActiveWorkspaceKey: () => "other-workspace" });
  const otherWorkspaceTabCount = otherWorkspaceEnv.tabs.length;
  assert.equal(otherWorkspaceRuntime.prepareLoopOriginContinuationTarget(otherWorkspaceTask, { recoverInterruptedTaskMainSession: true }), null,
    "an interrupted task cannot create a fresh session in another workspace");
  assert.equal(otherWorkspaceEnv.tabs.length, otherWorkspaceTabCount);

  const duplicateEnv = harness();
  const duplicateTask = { ...duplicateEnv.read(), cli: "dsh" as const, sessionId: "duplicate-native-session", status: "stopped" as const,
    runtimeInterrupted: true };
  duplicateEnv.tabs[0].cli = duplicateTask.cli;
  duplicateEnv.tabs[0].sessionId = duplicateTask.sessionId;
  duplicateEnv.tabs[0].sessionIdByCli = { dsh: duplicateTask.sessionId };
  duplicateEnv.tabs.push({ ...duplicateEnv.tabs[0], id: "duplicate-main-label" });
  duplicateEnv.messages.set(duplicateTask.sessionId, [{ ...originalMainMessage, loopTaskId: duplicateTask.id }, ordinaryUserTurn]);
  const duplicateRuntime = duplicateEnv.createHost();
  const duplicateTabCount = duplicateEnv.tabs.length;
  assert.equal(duplicateRuntime.prepareLoopOriginContinuationTarget(duplicateTask, { recoverInterruptedTaskMainSession: true }), null,
    "duplicate tabs for the old session are ambiguous and cannot trigger a fresh main session");
  assert.equal(duplicateEnv.tabs.length, duplicateTabCount);

  const foreignOwnerEnv = harness();
  const foreignOwnerTask = { ...foreignOwnerEnv.read(), cli: "dsh" as const, sessionId: "foreign-owned-session", status: "stopped" as const,
    runtimeInterrupted: true };
  foreignOwnerEnv.tabs[0].cli = foreignOwnerTask.cli;
  foreignOwnerEnv.tabs[0].sessionId = foreignOwnerTask.sessionId;
  foreignOwnerEnv.tabs[0].sessionIdByCli = { dsh: foreignOwnerTask.sessionId };
  foreignOwnerEnv.tabs[0].loopTaskId = `${foreignOwnerTask.id}-another`;
  foreignOwnerEnv.messages.set(foreignOwnerTask.sessionId, [{ ...originalMainMessage, loopTaskId: foreignOwnerTask.id }, ordinaryUserTurn]);
  const foreignOwnerRuntime = foreignOwnerEnv.createHost();
  const foreignOwnerTabCount = foreignOwnerEnv.tabs.length;
  assert.equal(foreignOwnerRuntime.prepareLoopOriginContinuationTarget(foreignOwnerTask, { recoverInterruptedTaskMainSession: true }), null,
    "a tab owned by another task cannot be bypassed with a fresh session");
  assert.equal(foreignOwnerEnv.tabs.length, foreignOwnerTabCount);
});

test("经典恢复在多个候选 Tab 中只读取一次同一 session 消息快照", () => {
  const env = harness();
  const original = {
    ...env.read(),
    sessionId: "shared-classic-session",
    status: "stopped" as const,
    runtimeInterrupted: true,
  };
  const [firstTab, secondTab] = env.tabs;
  for (const tab of [firstTab, secondTab]) {
    tab.sessionId = original.sessionId;
    tab.sessionIdByCli = { codex: original.sessionId };
    tab.loopTaskId = undefined;
    tab.pendingLoopMainTaskId = undefined;
    tab.loopSubtaskId = undefined;
    tab.loopReview = undefined;
  }
  env.messages.set(original.sessionId, [{
    id: `${original.id}-main`, role: "system", content: "原任务主消息", taskRole: "main", loopTaskId: original.id,
  }]);

  assert.equal(env.host.prepareLoopOriginContinuationTarget(original, { recoverInterruptedTaskMainSession: true }), null);
  assert.equal(env.sessionMessageLoads(original.sessionId), 1);
});

test("显式恢复在共享会话占用或停止记录无法精确确认时不借用或新建主标签", () => {
  const env = harness();
  const original = {
    ...env.read(),
    cli: "dsh" as const,
    sessionId: "dsh-native-session",
    status: "stopped" as const,
    runtimeInterrupted: true,
  };
  const [mainTab, ...otherTabs] = env.tabs;
  mainTab.cli = original.cli;
  mainTab.sessionId = original.sessionId;
  mainTab.sessionIdByCli = { [original.cli]: original.sessionId };
  assert.equal(mainTab.loopTaskId, undefined);
  assert.equal(mainTab.pendingLoopMainTaskId, undefined);

  const newerTaskId = `${original.id}-newer`;
  const matchingRecord: LoopTaskRecord = { ...original, id: newerTaskId, runtimeInterrupted: undefined };
  env.messages.set(original.sessionId, [
    { id: `${original.id}-main`, role: "system", content: "原任务主消息", taskRole: "main", loopTaskId: original.id },
    { id: `${newerTaskId}-main`, role: "user", content: "较新任务主消息", taskRole: "main", loopTaskId: newerTaskId },
  ]);

  const options = { recoverInterruptedTaskMainSession: true };
  for (const { name, record, busy } of [
    { name: "shared-busy", record: matchingRecord, busy: true },
    { name: "shared-idle-unknown", record: matchingRecord, busy: undefined },
    { name: "stopped-record-unreadable", record: null, busy: false },
    { name: "stopped-record-workspace-mismatch", record: { ...matchingRecord, workspaceKey: "other-workspace" }, busy: false },
    { name: "stopped-record-cli-mismatch", record: { ...matchingRecord, cli: "codex" as const }, busy: false },
    { name: "stopped-record-session-mismatch", record: { ...matchingRecord, sessionId: "other-native-session" }, busy: false },
  ]) {
    const isStoppedLoopTaskForSession = loadStoppedLoopTaskForSessionCheck((taskId) => {
      assert.equal(taskId, newerTaskId, name);
      return record;
    });
    const runtime = env.createHost({
      isStoppedLoopTaskForSession,
      // Keep the missing-tab idle gate open when testing invalid stopped-task records.
      isLoopMainSessionIdle: busy === false ? () => true : undefined,
      isSharedLoopMainSessionBusy: busy === undefined ? undefined : (tabId, taskId) => {
        assert.equal(tabId, mainTab.id, name);
        assert.equal(taskId, newerTaskId, name);
        return busy;
      },
    });

    assert.equal(runtime.prepareLoopOriginContinuationTarget(original, options), null, `${name}: reject the existing unowned tab`);
    assert.deepEqual(env.tabs, [mainTab, ...otherTabs], name);
    env.tabs.shift();
    assert.equal(runtime.prepareLoopOriginContinuationTarget(original, options), null, `${name}: reject creating a replacement tab`);
    assert.deepEqual(env.tabs, otherTabs, name);
    env.tabs.unshift(mainTab);
  }
});

test("经典 Loop 主会话迁移提交后让原群聊写入 serializer 绑定", async (context) => {
  for (const stage of ["display", "loading", "before-loading-ready", "before-dom-ready", "closed", "foreign-binding", "rejected-write", "loop-plus"] as const) {
    await context.test(stage, async () => {
      const env = harness(stage === "loop-plus" ? "event_driven" : "classic");
      const original = { ...env.read(), id: `${env.id}-migration`, cli: "dsh" as const, sessionId: stage === "loading" ? "local_fixture" : null };
      const sourceFile = store.buildLoopTaskStoreFile(original.cli, original.workspaceKey, original.sessionId, original.id);
      store.writeLoopTaskStore(sourceFile, { tasks: [{ ...original, taskStoreFile: sourceFile }] });
      const readSession = () => store.readLoopTaskRecord(original.id)?.sessionId ?? null;
      const binding = { taskId: original.id, workspaceKey: original.workspaceKey, cli: original.cli, sessionId: original.sessionId };
      const nativeSessionId = `native-${original.id}`;
      const committedBinding = { ...binding, sessionId: nativeSessionId };
      let receive!: (message: LoopGroupChatPanelMessage) => Promise<void>;
      let dispose!: () => void;
      let deliver: ((event: { data: unknown }) => void) | undefined;
      let persisted: { loopGroupChat?: LoopGroupChatBinding; scrollTop: number } = { scrollTop: 42 };
      let refreshes = 0;
      let reveals = 0;
      const publishedSessions: Array<string | null | undefined> = [];
      const native = {
        webview: { html: "", cspSource: "'self'", onDidReceiveMessage: (handler: typeof receive) => { receive = handler; },
          postMessage: async (message: { type: string; binding?: LoopGroupChatBinding }) => {
            if (message.type === "loopGroupChatChat:sessionBinding") {
              publishedSessions.push(store.readKnownOrdinaryLoopTaskRecord(original.id, committedBinding)?.sessionId);
            }
            deliver?.({ data: message });
            return deliver !== undefined;
          },
        },
        reveal: () => { reveals += 1; },
        onDidDispose: (handler: typeof dispose) => { dispose = handler; },
      };
      const panel = new LoopGroupChatPanel({ fsPath: process.cwd() } as import("vscode").Uri, { onMessage: () => undefined },
        stage === "foreign-binding" ? { ...binding, sessionId: "other-session" } : binding);
      const mount = (html: string) => {
        const script = html.match(/const vscode = acquireVsCodeApi\(\);[\s\S]*?(?=const retry =|const escapeHtml = askEscape)/)?.[0];
        assert.ok(script);
        vm.runInNewContext(script, {
          acquireVsCodeApi: () => ({ getState: () => persisted, setState: (state: typeof persisted) => { persisted = structuredClone(state); } }),
          window: { addEventListener: (_type: string, listener: typeof deliver) => { deliver = listener; } },
        });
      };
      const state: LoopGroupChatPanelState = {
        task: { ...original, canSupplement: true, canContinue: false, canStop: true }, rounds: [], chatMarkdown: "",
      };
      const ready = panel.showLoading(original.id, stage === "loop-plus", true, native as unknown as import("vscode").WebviewPanel);
      mount(native.webview.html);
      const loading = stage === "loading" || stage === "before-loading-ready";
      if (stage !== "before-loading-ready") {
        await receive({ type: "loopGroupChatChat:loadingReady" });
        assert.equal(await ready, true);
      }
      if (!loading) {
        panel.update(state);
        mount(native.webview.html);
        if (stage !== "before-dom-ready") await receive({ type: "loopGroupChatChat:domReady", generation: 1 });
      }
      if (stage === "closed") dispose();
      const originalBinding = panel.binding;
      const initialHtml = native.webview.html;
      const migrate = loadMainSessionMigration({
        activeWorkspaceKey: original.workspaceKey, isLocalSessionId,
        readLoopTaskRecord: store.readLoopTaskRecord, buildLoopTaskStoreFile: store.buildLoopTaskStoreFile,
        updateLoopTaskRecord: stage === "rejected-write" ? () => null : store.updateLoopTaskRecord,
        loopGroupChatChatPanelsByTaskId: new Map([[original.id, panel]]),
        refreshOpenLoopGroupChatPanelForTask: (taskId: string) => {
          assert.equal(taskId, original.id);
          assert.deepEqual(panel.binding, committedBinding);
          refreshes += 1;
          if (!loading) panel.update(state);
        },
      });
      if (stage === "rejected-write") {
        assert.throws(() => migrate(original.id, original.cli, binding.sessionId, nativeSessionId), /主任务会话未能保存/u);
        assert.equal(readSession(), binding.sessionId);
      } else {
        if (stage === "before-loading-ready" || stage === "before-dom-ready") deliver = undefined;
        migrate(original.id, original.cli, binding.sessionId, nativeSessionId);
        assert.equal(readSession(), nativeSessionId);
      }
      assert.equal(reveals, 0);
      assert.equal(native.webview.html, initialHtml);
      if (stage === "closed" || stage === "foreign-binding" || stage === "rejected-write" || stage === "loop-plus") {
        assert.equal(refreshes, 0);
        assert.deepEqual(publishedSessions, []);
        assert.equal(panel.binding, originalBinding);
        assert.deepEqual(readLoopGroupChatBinding(persisted, original.workspaceKey), originalBinding);
        return;
      }
      if (!deliver) {
        mount(initialHtml);
        await receive(stage === "before-loading-ready"
          ? { type: "loopGroupChatChat:loadingReady" } : { type: "loopGroupChatChat:domReady", generation: 1 });
      }
      assert.deepEqual(readLoopGroupChatBinding(persisted, original.workspaceKey), committedBinding);
      assert.equal(refreshes, 1);
      mount(initialHtml);
      assert.deepEqual(readLoopGroupChatBinding(persisted, original.workspaceKey), committedBinding);
      if (loading) {
        panel.update(state);
        mount(native.webview.html);
        assert.deepEqual(readLoopGroupChatBinding(persisted, original.workspaceKey), committedBinding);
      }
      assert.equal(persisted.scrollTop, 42);
      assert.ok(publishedSessions.length > 0);
      assert.ok(publishedSessions.every(session => session === nativeSessionId));
    });
  }
});

test("经典 Loop 恢复缺失的主标签时沿用原会话，并遵守同会话新任务的执行权", () => {
  const env = harness();
  const original = env.read();
  assert.ok(original.sessionId);
  assert.equal(original.status, "running");
  const newerTaskId = `${original.id}-newer`;
  const mainHistory = env.messages.get(original.sessionId);
  assert.ok(mainHistory);
  env.tabs.shift();
  const owners = new Set<string>();
  const host = env.createHost({
    resolveConversationTabLoopContext: (tab) => tab.sessionId === original.sessionId
      ? resolveLoopConversationTabContextFromMessages(mainHistory) : { taskRole: "subtask", loopTaskId: original.id },
    isSharedLoopMainSessionBusy: (_tabId, taskId) => owners.has(taskId),
  });
  const options = { reuseSharedMainSession: true };

  assert.equal(host.resolveLoopMainPromptTarget(original, { createIfMissing: false }), null);
  const restored = host.prepareLoopOriginContinuationTarget(original, options);
  assert.deepEqual(restored, { tabId: "restored-main", cli: original.cli, sessionId: original.sessionId });
  const matchingTabs = env.tabs.filter((tab) => tab.sessionId === original.sessionId);
  assert.equal(matchingTabs.length, 1);
  const [tab] = matchingTabs;
  assert.equal(tab.sessionIdByCli?.[original.cli], original.sessionId);
  assert.equal(tab.pendingLoopMainTaskId, undefined);

  mainHistory.push({ id: newerTaskId, role: "user", content: "新任务", taskRole: "main", loopTaskId: newerTaskId });
  owners.add(newerTaskId);
  assert.equal(host.prepareLoopOriginContinuationTarget(original, options), null);
  assert.deepEqual(env.tabs.filter((item) => item.sessionId === original.sessionId), [tab]);

  env.tabs.splice(env.tabs.indexOf(tab), 1);
  owners.delete(newerTaskId);
  assert.equal(host.prepareLoopOriginContinuationTarget(original, options), null);
  assert.equal(env.tabs.some((item) => item.sessionId === original.sessionId), false);
  assert.deepEqual(env.read(), original);
});

test("原主标签缺失且主标记被较新已停止任务遮蔽时只重建原会话标签", async (context) => {
  const env = harness();
  const id = `${env.id}-native`;
  const cli = "dsh";
  const sessionId = `dsh-native-${env.id}`;
  const taskStoreFile = store.buildLoopTaskStoreFile(cli, env.task.workspaceKey, sessionId, id);
  const interruptedTask: LoopTaskRecord = {
    ...env.task,
    id, cli, sessionId, taskStoreFile,
    status: "stopped",
    runtimeInterrupted: true,
    originProfile: { configId: "dsh-profile" },
  };
  const newerTaskId = `${id}-newer`;
  const newerStoppedTask: LoopTaskRecord = {
    ...interruptedTask,
    id: newerTaskId,
    createdAt: interruptedTask.updatedAt + 1,
    updatedAt: interruptedTask.updatedAt + 1,
    runtimeInterrupted: undefined,
  };
  store.writeLoopTaskStore(taskStoreFile, { tasks: [interruptedTask, newerStoppedTask] });
  const original = store.readLoopTaskRecord(id);
  const newer = store.readLoopTaskRecord(newerTaskId);
  assert.ok(original && newer);
  assert.equal(original.status, "stopped");
  assert.equal(original.runtimeInterrupted, true);
  assert.equal(original.userStopSource, undefined);
  assert.equal(newer.status, "stopped");

  env.tabs.shift();
  const otherTabs = structuredClone(env.tabs);
  const mainHistory = [
    { id: `${id}-main`, role: "system", content: "原任务主消息", taskRole: "main", loopTaskId: id },
    { id: `${newerTaskId}-main`, role: "user", content: "较新任务主消息", taskRole: "main", loopTaskId: newerTaskId },
  ] satisfies ChatMessage[];
  env.messages.set(sessionId, mainHistory);

  type CheckSessionIdle = NonNullable<Parameters<typeof createPromptRunRuntimeHost>[0]["isLoopMainSessionIdle"]>;
  const isStoppedLoopTaskForSession = loadStoppedLoopTaskForSessionCheck(store.readLoopTaskRecord);
  const createRecovery = (isLoopMainSessionIdle?: CheckSessionIdle) => {
    const createTabId = context.mock.fn(() => "restored-main");
    const persistTabs = context.mock.fn(() => undefined);
    const switchedTabs: string[] = [];
    const runtime = env.createHost({
      resolveConversationTabLoopContext: (tab) => resolveLoopConversationTabContextFromMessages(env.messages.get(tab.sessionId ?? "") ?? []),
      isStoppedLoopTaskForSession,
      isSharedLoopMainSessionBusy: () => false,
      isLoopMainSessionIdle,
      createConversationTabId: createTabId,
      persistConversationTabsToWorkspaceSettings: persistTabs,
    });
    const restorer = loadOriginalLoopRuntimeRestorer({
      normalizeLoopTaskOriginProfile: (profile: unknown) => profile,
      configService: { getConfigById: async (_cli: string, configId: string) => ({ id: configId }) },
      applyConfigById: async () => "applied",
      prepareLoopOriginContinuationTarget: runtime.prepareLoopOriginContinuationTarget,
      getConversationTabById: (tabId: string) => env.tabs.find((tab) => tab.id === tabId),
      resolveInteractiveMappedId: () => null,
      switchVisibleConversationTabForLoop: async (tabId: string) => { switchedTabs.push(tabId); },
      activeWorkspaceKey: interruptedTask.workspaceKey,
      t: (key: string) => key,
      errorToMessage: (error: Error) => error.message,
    });
    return { runtime, restorer, createTabId, persistTabs, switchedTabs };
  };

  const idleCheckArgs = [cli, sessionId, newerTaskId];
  const refusedCases: Array<[name: string, checkIdle?: CheckSessionIdle]> = [
    ["无会话空闲回调"],
    ["原会话忙碌", () => false],
    // Simulate a wired callback that cannot establish the session's state.
    ["原会话空闲未知", () => undefined as unknown as boolean],
  ];
  for (const [name, checkIdle] of refusedCases) {
    await context.test(name, async (scenario) => {
      const checkSessionIdle = checkIdle && scenario.mock.fn(checkIdle);
      const { restorer, createTabId, persistTabs, switchedTabs } = createRecovery(checkSessionIdle);
      const refused = await restorer.restoreOriginalLoopRuntime(original);
      assert.equal(refused.ok, false);
      assert.equal(refused.message, "loopGroupChatChat.continueUnavailable");
      assert.equal(refused.target, undefined);
      if (checkSessionIdle) assert.deepEqual(checkSessionIdle.mock.calls.map(call => call.arguments), [idleCheckArgs]);
      assert.equal(createTabId.mock.callCount(), 0);
      assert.equal(persistTabs.mock.callCount(), 0);
      assert.deepEqual(switchedTabs, []);
      assert.deepEqual(env.tabs, otherTabs);
      assert.deepEqual(store.readLoopTaskRecord(id), original);
      assert.deepEqual(store.readLoopTaskRecord(newerTaskId), newer);
    });
  }

  const checkSessionIdle = context.mock.fn<CheckSessionIdle>(() => true);
  const { runtime, restorer, createTabId, switchedTabs } = createRecovery(checkSessionIdle);
  assert.deepEqual(resolveLoopConversationTabContextFromMessages(mainHistory), { taskRole: "main", loopTaskId: newerTaskId });
  assert.equal(runtime.prepareLoopOriginContinuationTarget(original), null, "ordinary inference must not create a tab for the older task");
  assert.equal(checkSessionIdle.mock.callCount(), 0);
  assert.deepEqual(env.tabs, otherTabs);

  const restored = await restorer.restoreOriginalLoopRuntime(original);
  assert.ok(restored.ok, restored.message);
  assert.deepEqual(checkSessionIdle.mock.calls.map(call => call.arguments), [idleCheckArgs]);
  assert.equal(createTabId.mock.callCount(), 1);
  assert.equal(restored.target?.tabId, "restored-main");
  assert.equal(restored.target?.cli, cli);
  assert.deepEqual(switchedTabs, ["restored-main"]);
  const matchingTabs = env.tabs.filter((tab) => tab.sessionIdByCli?.[cli] === sessionId);
  assert.equal(matchingTabs.length, 1);
  const [restoredTab] = matchingTabs;
  assert.equal(restoredTab.id, restored.target.tabId);
  assert.equal(restoredTab.cli, cli);
  assert.equal(restoredTab.sessionId, sessionId);
  assert.deepEqual(env.tabs, [...otherTabs, restoredTab]);
  assert.deepEqual(store.readLoopTaskRecord(id), original);
  assert.deepEqual(store.readLoopTaskRecord(newerTaskId), newer);
  assert.deepEqual(resolveLoopConversationTabContextFromMessages(env.messages.get(sessionId) ?? []), { taskRole: "main", loopTaskId: newerTaskId });
});

test("disk recovery preserves classic child links and wakes the parent after both manual continuations", async () => {
  const env = harness();
  env.host.markLoopTaskStoppedAfterRuntimeEnded(env.read());
  assert.equal(env.read().runtimeInterrupted, true);
  assert.deepEqual(env.read().activeSubtaskIds, ["alpha", "beta"]);
  assert.deepEqual(env.read().subTasks.map((child) => child.status), ["blocked", "blocked"]);
  const restored = env.createHost();
  await env.finish("alpha", restored);
  const alphaReport = env.read().subTasks.find(item => item.id === "alpha")?.progressReportedAt;
  assert.ok(alphaReport, "manual completion commits its report before the parent resumes");
  assert.equal(env.read().status, "stopped");
  assert.deepEqual(env.read().activeSubtaskIds, ["beta"]);
  assert.equal(env.wakeups.length, 0);
  const finished = env.finish("beta", restored);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(env.wakeups, [env.id]);
  assert.equal(env.read().status, "running");
  assert.equal(env.read().runtimeInterrupted, undefined);
  assert.deepEqual(env.reports, ["alpha", "beta"]);
  assert.ok((env.read().subTasks.find(item => item.id === "beta")?.progressReportedAt ?? 0) > alphaReport);
  env.releaseWake();
  await finished;
});
test("经典 Loop 中断后继续在子任务准备、收尾和主任务接手期间维持运行态", async () => {
  const env = harness();
  env.host.markLoopTaskStoppedAfterRuntimeEnded(env.read());
  const starts: string[] = [];
  const finish = new Map<string, () => void>();
  let mainOwned = false;
  const errors: unknown[] = [];
  function refresh() {
    const owners = coordinator.collectRunningTaskIds();
    if (mainOwned) owners.add(env.id);
    const record = env.read();
    if (isLoopTaskRunOrphaned(record, owners)) env.host.markLoopTaskStoppedAfterRuntimeEnded(record);
    assert.equal(env.read().status, "running");
  }
  const coordinator = createLoopModelSwitchResumeCoordinator({
    readTask: store.readLoopTaskRecord,
    updateTask: (id, patch) => {
      const updated = store.updateLoopTaskRecord(id, patch);
      refresh();
      return updated;
    },
    resumeEventDrivenSubtasks: () => false,
    hasClassicController: () => mainOwned,
    waitForClassicIdle: async () => { refresh(); },
    isSubtaskRunning: () => false,
    runClassicSubtask: async (task, child) => {
      starts.push(child.id);
      refresh();
      await new Promise<void>(resolve => finish.set(child.id, resolve));
      await env.host.finalizeLoopSubtaskRun({
        taskId: task.id, subtaskId: child.id, round: 1, runStatus: "end", assistantContent: "已交付", tabId: null,
      });
      refresh();
      return "end";
    },
    onError: error => errors.push(error),
  });
  const batch = await coordinator.resume(env.id, () => assert.fail("不应额外启动主任务"));
  assert.ok(typeof batch === "object" && batch.isCurrent(env.read()));
  assert.deepEqual(batch.subtaskIds, ["alpha", "beta"]);
  assert.deepEqual(starts, []);
  assert.equal(coordinator.resume(env.id, () => assert.fail("重复继续")), true);
  const source = env.read();
  assert.equal(source.status, "stopped", "跨宿主交接前不得改变原状态");
  assert.ok(store.updateLoopTaskRecord(env.id, {
    status: "running", runtimeInterrupted: undefined, userStopSource: undefined,
    activeSubtaskIds: batch.activeSubtaskIds, activeSubtaskId: batch.activeSubtaskIds[0],
  }, { expectedOrdinaryRun: { ...source, explicitResumeFrom: source.status } }));
  refresh();
  mainOwned = true;
  batch.release();
  assert.equal(coordinator.collectRunningTaskIds().size, 0);
  refresh();
  assert.deepEqual(errors, []);
});

test("Loop+ 对账只允许停止观察到的版本，父记录不可读或已更新时保留运行态", () => {
  const env = harness("event_driven");
  const observed = env.read();
  const changed = store.updateLoopTaskRecord(env.id, { loopPlusProgressPercent: 70 });
  assert.ok(changed && changed.updatedAt > observed.updatedAt);
  assert.equal(env.host.markLoopTaskStoppedAfterRuntimeEnded(null), null);
  assert.equal(env.host.markLoopTaskStoppedAfterRuntimeEnded(observed), null);
  assert.equal(env.read().status, "running");
  assert.equal(env.read().runtimeInterrupted, undefined);
  assert.equal(env.read().loopPlusProgressPercent, 70);
});

test("classic completion survives the close-tab refresh gap and concurrent duplicate notifications", async () => {
  const env = harness();
  store.updateLoopTaskRecord(env.id, { activeSubtaskId: "alpha", activeSubtaskIds: ["alpha"] });
  env.reconcileOnClose();
  const first = env.finish("alpha");
  await new Promise((resolve) => setImmediate(resolve));
  const second = env.finish("alpha");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(env.wakeups, [env.id]);
  assert.deepEqual(env.reports, ["alpha"]);
  env.releaseWake();
  await Promise.all([first, second]);
});

test("a manual child completion does not revive an explicitly stopped classic parent", async () => {
  const env = harness();
  env.host.markLoopTaskStoppedAfterRuntimeEnded(env.read());
  assert.equal(env.read().userStopSource, undefined);
  env.host.markLoopTaskStoppedByUser(env.id, "group-chat");
  assert.equal(env.read().runtimeInterrupted, undefined);
  assert.equal(env.read().userStopSource, "group-chat");
  await env.finish("alpha");
  assert.equal(env.read().status, "stopped");
  assert.equal(env.wakeups.length, 0);
});

test("a resumed classic parent still receives a subsequent active child's completion", async () => {
  const env = harness();
  store.updateLoopTaskRecord(env.id, { activeSubtaskId: "alpha", activeSubtaskIds: ["alpha"] });
  const first = env.finish("alpha");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(env.wakeups, [env.id]);
  store.updateLoopTaskRecord(env.id, { activeSubtaskId: "beta", activeSubtaskIds: ["beta"] });
  await env.finish("beta");
  assert.deepEqual(env.reports, ["alpha", "beta"]);
  assert.deepEqual(env.read().activeSubtaskIds, []);
  assert.equal(env.read().subTasks.find((item) => item.id === "beta")?.status, "completed");
  assert.deepEqual(env.wakeups, [env.id]);
  env.releaseWake();
  await first;
});

function plusHost(env: ReturnType<typeof harness>) {
  const mains: import("../../extensionHost/loopPlusOrchestration").LoopPlusMainRequest[] = [];
  const reports: string[] = [];
  const starts: import("../../extensionHost/loopPlusOrchestration").LoopPlusAttemptRequest[] = [];
  const completions = new Map<string, (result: import("../../extensionHost/loopPlusOrchestration").LoopPlusAttemptResult) => void>();
  const commit = (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
    const current = store.readLoopTaskRecord(expected.id);
    if (!current || current.updatedAt !== expected.updatedAt || current.taskStoreFile !== expected.taskStoreFile
      || current.status !== expected.status || current.userStopSource) return null;
    return store.updateLoopTaskRecord(expected.id, patch);
  };
  const host = createLoopPlusOrchestrationHost({
    readTask: store.readLoopTaskRecord, updateTask: store.updateLoopTaskRecord,
    createTask: () => { throw new Error("不能创建另一个父任务"); }, appendMessage: () => undefined,
    commitOrdinaryRun: commit,
    durableWake: {
      openMainTabs: () => new Map([[env.id, { tabId: "main", cli: "codex" as const, sessionId: "main" }]]),
      isTabBusy: () => false,
      acquire: () => true,
      release: () => undefined,
      commit,
    },
    recordAttempt: (input) => { reports.push(input.attemptId); },
    runMain: (request) => { mains.push(request); return { promise: new Promise(() => undefined), abort: () => undefined }; },
    startAttempt: (request) => {
      starts.push(request);
      return {
        promise: new Promise<import("../../extensionHost/loopPlusOrchestration").LoopPlusAttemptResult>(resolve => completions.set(request.attemptId, resolve)),
        isActive: () => true,
        abort: () => undefined,
      };
    },
  });
  return { host, mains, reports, starts, completions, recovery: { target: { tabId: "main", cli: "codex" as const, sessionId: "main" }, input: { displayPrompt: env.task.rootPrompt } } };
}

test("Loop+ reconstructs from disk on child completion, reports once and preserves its interrupted sibling", async () => {
  const env = harness("event_driven");
  env.host.markLoopTaskStoppedAfterRuntimeEnded(env.read());
  const plus = plusHost(env);
  assert.equal(plus.host.notifySubtaskContinuation(env.id, "alpha", "completed", "恢复后的真实结果", plus.recovery), true);
  await new Promise((resolve) => setImmediate(resolve));
  const snapshot = createLoopPlusScheduler({ snapshot: env.read().loopPlus }).snapshot();
  assert.equal(snapshot.currentReview?.eventId, buildLoopPlusFinishEventId("alpha", "alpha-1"));
  assert.deepEqual(snapshot.running.map((attempt) => attempt.subtaskId), ["beta"]);
  assert.equal(env.read().subTasks.find((child) => child.id === "beta")?.status, "running");
  assert.equal(env.read().subTasks.find((child) => child.id === "alpha")?.summary, "恢复后的真实结果");
  assert.match(plus.mains[0].modelPrompt, /Still running count: 1[\s\S]*beta attempt=beta-1 state=running/);
  assert.deepEqual(plus.host.collectRunningTaskIds(), [env.id]);
  assert.equal(plus.host.notifySubtaskContinuation(env.id, "alpha", "completed", "重复", plus.recovery), false);
  assert.deepEqual(plus.reports, ["alpha-1"]);
});

test("Loop+ can receive a cold completion before panel state reconciliation", () => {
  const env = harness("event_driven");
  const plus = plusHost(env);
  assert.equal(plus.host.notifySubtaskContinuation(env.id, "alpha", "completed", "已完成", plus.recovery), true);
  assert.equal(env.read().subTasks.find((child) => child.id === "alpha")?.status, "completed");
});

test("explicit Loop+ parent continuation resumes persisted running reservations with their original attempt ids", async () => {
  const env = harness("event_driven");
  env.host.markLoopTaskStoppedAfterRuntimeEnded(env.read());
  store.updateLoopTaskRecord(env.id, { subTasks: env.read().subTasks.map(child => ({ ...child,
    launchReservation: { attemptId: `${child.id}-1`, state: "waiting" as const },
  })) });
  const plus = plusHost(env);
  plus.host.tryRun(plus.recovery.input, plus.recovery.target, { resumeTaskId: env.id, resumeRequested: true });
  for (let index = 0; index < 40 && plus.starts.length < 2; index += 1) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  const snapshot = createLoopPlusScheduler({ snapshot: env.read().loopPlus }).snapshot();
  assert.deepEqual(snapshot.running.map(item => [item.subtaskId, item.attemptId]), [["alpha", "alpha-1"], ["beta", "beta-1"]]);
  assert.deepEqual(plus.starts.map(item => [item.subtaskId, item.attemptId]), [["alpha", "alpha-1"], ["beta", "beta-1"]]);
  assert.ok(plus.starts.every(item => (item as { resumeAttempt?: boolean }).resumeAttempt === true));
  assert.deepEqual([snapshot.currentReview, ...snapshot.reviewQueue].filter(Boolean), []);
  assert.deepEqual(plus.reports, []);
  assert.deepEqual(env.read().subTasks.map((child) => child.status), ["running", "running"]);
  const projection = projectLoopPlusPanel(env.read());
  assert.ok(projection?.ok && projection.running.map(item => item.subtaskId).sort().join(",") === "alpha,beta");
});

test("explicit Loop+ disk repair claim changes waiting to repairing and reviews only actual delivery", { timeout: 8000 }, async context => {
  const env = harness("event_driven");
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([{ subtaskId: "repair", attemptId: "repair-1" }]);
  scheduler.finish({ subtaskId: "repair", attemptId: "repair-1", outcome: "completed" });
  const failedEvent = scheduler.snapshot().currentReview!.eventId;
  scheduler.submitReviewBatch([failedEvent], [loopPlusReviewVerdictFixture(failedEvent, "failed", "需要返修")]);
  scheduler.dispatch([{ subtaskId: "repair", attemptId: "repair-2" }, { subtaskId: "plain", attemptId: "plain-1" }]);
  const communicationFile = path.join(env.task.communicationDir, "repair.md");
  store.updateLoopTaskRecord(env.id, {
    loopPlus: scheduler.snapshot(), status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: Date.now(),
    activeSubtaskId: "repair", activeSubtaskIds: ["repair", "plain"],
    subTasks: ["repair", "plain"].map(id => ({ id, title: id, status: "running",
      communicationFile: id === "repair" ? communicationFile : path.join(env.task.communicationDir, "plain.md"), summary: "保留的原报告" })),
    loopPlusAttemptCompletionReceipts: [{ subtaskId: "plain", attemptId: "plain-1", detail: "匹配完成回执" }],
  });
  const plus = plusHost(env);
  context.after(plus.host.dispose);
  plus.host.tryRun(plus.recovery.input, plus.recovery.target, { resumeTaskId: env.id, resumeRequested: true });
  for (let index = 0; index < 40 && !plus.starts.length; index++) await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(plus.starts.map(item => item.attemptId), ["repair-2"]);
  const request = plus.starts[0];
  assert.equal(request.resumeAttempt, true);
  assert.equal(request.communicationFile, communicationFile);
  const waiting = env.read();
  assert.deepEqual(waiting.subTasks.find(item => item.id === "repair")?.launchReservation, { attemptId: "repair-2", state: "waiting" });
  const waitingPanel = projectLoopPlusPanel(waiting);
  assert.ok(waitingPanel?.ok);
  assert.equal(waitingPanel.running[0]?.attemptId, "repair-2");
  assert.equal(waitingPanel.running[0]?.waitingForStorage, true);
  assert.equal(waitingPanel.running[0]?.repairing, undefined);
  assert.ok(request.claimExecution);
  assert.equal(await request.claimExecution(new AbortController().signal), true);
  const claimed = env.read();
  assert.ok(claimed.updatedAt > waiting.updatedAt, "claim must commit through the disk store");
  assert.deepEqual(claimed.subTasks.find(item => item.id === "repair")?.launchReservation, { attemptId: "repair-2", state: "claimed" });
  const claimedPanel = projectLoopPlusPanel(claimed);
  assert.ok(claimedPanel?.ok);
  assert.equal(claimedPanel.running[0]?.attemptId, "repair-2");
  assert.equal(claimedPanel.running[0]?.waitingForStorage, undefined);
  assert.equal(claimedPanel.running[0]?.repairing, true, "the first display transition follows the persisted claim");
  plus.host.checkDurableMainTasks();
  plus.host.checkWaitingTasks();
  const beforeDelivery = createLoopPlusScheduler({ snapshot: env.read().loopPlus }).snapshot();
  assert.deepEqual([beforeDelivery.currentReview, ...beforeDelivery.reviewQueue].filter(item => item !== null)
    .map(item => [item.attemptId, item.outcome]), [["plain-1", "completed"]]);
  assert.equal(beforeDelivery.seenAttempts.find(item => item.attemptId === "repair-2")?.disposition, "open");
  assert.deepEqual(plus.reports, []);
  assert.equal(plus.starts.length, 1);
  assert.equal(plus.mains.length, 1);

  plus.completions.get("repair-2")!({ outcome: "completed", detail: "返修实际交付" });
  for (let index = 0; index < 40 && !plus.reports.length; index++) await new Promise<void>(resolve => setImmediate(resolve));
  const delivered = env.read();
  const deliveredSnapshot = createLoopPlusScheduler({ snapshot: delivered.loopPlus }).snapshot();
  assert.deepEqual([deliveredSnapshot.currentReview, ...deliveredSnapshot.reviewQueue].filter(item => item !== null)
    .map(item => [item.attemptId, item.outcome]), [["plain-1", "completed"], ["repair-2", "completed"]]);
  const deliveredPanel = projectLoopPlusPanel(delivered);
  assert.ok(deliveredPanel?.ok);
  assert.deepEqual(deliveredPanel.running, []);
  assert.equal(deliveredSnapshot.seenAttempts.find(item => item.attemptId === "repair-1")?.acceptance, "failed");
  assert.deepEqual(plus.reports, ["repair-2"]);
  assert.equal(plus.mains.length, 1, "repair delivery preserves the frozen sibling review");
});

test("cold Loop+ notifications refuse explicit stops, completed parents, invalid snapshots and closed attempts", () => {
  for (const scenario of ["stopped", "completed", "invalid", "closed"] as const) {
    const env = harness("event_driven");
    if (scenario === "stopped") env.host.markLoopTaskStoppedByUser(env.id, "group-chat");
    if (scenario === "completed") store.updateLoopTaskRecord(env.id, { status: "completed" });
    if (scenario === "invalid") store.updateLoopTaskRecord(env.id, { loopPlus: { version: "invalid" } });
    if (scenario === "closed") {
      const scheduler = createLoopPlusScheduler({ snapshot: env.read().loopPlus });
      scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
      store.updateLoopTaskRecord(env.id, { loopPlus: scheduler.snapshot() });
    }
    const plus = plusHost(env);
    assert.equal(plus.host.notifySubtaskContinuation(env.id, "alpha", "completed", "迟到的结果", plus.recovery), false, scenario);
    assert.deepEqual(plus.reports, []);
    assert.deepEqual(plus.mains, []);
  }
});

test("cold Loop+ notifications ignore a legacy main failure-limit marker", async () => {
  const env = harness("event_driven");
  store.updateLoopTaskRecord(env.id, { mainAiFailureLimitReached: true });
  const plus = plusHost(env);
  assert.equal(plus.host.notifySubtaskContinuation(env.id, "alpha", "completed", "已完成", plus.recovery), true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(plus.reports, ["alpha-1"]);
  assert.equal(plus.mains.length, 1);
});

test("a real host process killed after dispatch leaves recoverable Loop+ completion and sibling state", { timeout: 10_000 }, async () => {
  const env = harness("event_driven");
  const worker = spawn(process.execPath, ["-e", `
    const os = require('node:os');
    os.homedir = () => process.env.LOOP_RECOVERY_TEST_HOME;
    require(process.env.LOOP_RECOVERY_VSCODE_MOCK).installVscodeMock();
    const store = require(process.env.LOOP_RECOVERY_TASK_STORE);
    store.writeLoopTaskStore(process.env.LOOP_RECOVERY_FILE, { tasks: [JSON.parse(process.env.LOOP_RECOVERY_TASK)] });
    process.send('persisted');
    setInterval(() => {}, 1000);
  `], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...process.env,
      LOOP_RECOVERY_TEST_HOME: taskHome,
      LOOP_RECOVERY_VSCODE_MOCK: require.resolve("../vscodeMock"),
      LOOP_RECOVERY_TASK_STORE: require.resolve("../../loopTaskStore"),
      LOOP_RECOVERY_FILE: env.task.taskStoreFile,
      LOOP_RECOVERY_TASK: JSON.stringify(env.task),
    },
  });
  let errors = "";
  worker.stderr?.on("data", (chunk) => { errors += String(chunk); });
  const exited = once(worker, "exit");
  try {
    const ready = await Promise.race([
      once(worker, "message").then(([message]) => message),
      exited.then(() => { throw new Error(`恢复夹具提前退出：${errors}`); }),
    ]);
    assert.equal(ready, "persisted");
    worker.kill("SIGKILL");
    await exited;
    const restored = env.createHost();
    restored.markLoopTaskStoppedAfterRuntimeEnded(env.read());
    const plus = plusHost(env);
    assert.equal(plus.host.notifySubtaskContinuation(env.id, "alpha", "completed", "强制退出后继续完成", plus.recovery), true);
    assert.equal(env.read().subTasks.find((child) => child.id === "alpha")?.status, "completed");
    assert.equal(env.read().subTasks.find((child) => child.id === "beta")?.status, "running");
    assert.deepEqual(plus.reports, ["alpha-1"]);
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
    await exited;
  }
});


test("经典手动续跑交回已有等待控制器，不重复启动主任务", async () => {
  const resumed: string[] = [];
  const env = harness("classic", (taskId) => { resumed.push(taskId); return true; });
  await env.finish("alpha");
  assert.deepEqual(resumed, [env.id]);
  await env.finish("beta");
  assert.deepEqual(resumed, [env.id, env.id]);
  assert.deepEqual(env.wakeups, []);
  assert.deepEqual(env.reports, ["alpha", "beta"]);
  assert.deepEqual(env.read().activeSubtaskIds, []);
});
