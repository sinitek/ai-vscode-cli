import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import { createLoopOrchestrationOwnershipTracker } from "../../loopOrchestrationOwnership";
import type { LoopTaskRecord } from "../../loopTaskStore";

installVscodeMock();

const { createLoopGroupChatPanelCoordinator } = require("../../extensionHost/loopGroupChatPanelCoordinator") as typeof import("../../extensionHost/loopGroupChatPanelCoordinator");
const { buildLoopSubtaskTerminalUpdate, transitionLoopTaskStop } = require("../../extensionHost/loopTaskStateMachine") as typeof import("../../extensionHost/loopTaskStateMachine");

function createStoppedTask(): LoopTaskRecord {
  return {
    id: "isolated-stopped-loop",
    cli: "codex",
    workspaceKey: "isolated-workspace",
    taskStoreFile: "/isolated/loop-tasks.json",
    rootPrompt: "隔离的经典 Loop 回归场景",
    status: "stopped",
    userStopSource: "group-chat",
    createdAt: 10,
    updatedAt: 20,
    currentRound: 3,
    maxRounds: 10,
    communicationDir: "/isolated/communications",
    mainCommunicationFile: "/isolated/communications/main.md",
    sessionId: "old-main-session",
    activeSubtaskId: "member-finishing",
    activeSubtaskIds: ["member-finishing", "member-running"],
    subTasks: [
      { id: "member-finishing", title: "旧收尾痕迹", status: "blocked", classicAttemptId: "old-finishing-attempt", classicAttemptPhase: "finishing" },
      { id: "member-running", title: "旧成员记录", status: "running", classicAttemptId: "old-running-attempt", classicAttemptPhase: "running" },
    ],
    rounds: [],
    supplementalRequirements: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
  };
}

function createHarness() {
  const task = createStoppedTask();
  const ownership = createLoopOrchestrationOwnershipTracker();
  const notices: string[] = [];
  const createdTargetTabs: string[] = [];
  const dispatched: Array<{ options: Record<string, unknown> }> = [];
  const loadingErrors: string[] = [];
  let panelState: { task: { canContinue: boolean } } | undefined = { task: { canContinue: true } };
  const binding = { taskId: task.id, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: task.sessionId };
  const panel = {
    getState: () => panelState,
    setAskThread: () => undefined,
    update: (state: typeof panelState) => { panelState = state; },
    post: () => undefined,
    showLoading: async () => true,
    showLoadingError: (error: unknown) => { loadingErrors.push(error instanceof Error ? error.message : String(error)); },
    updateSessionBinding: (previous: typeof binding, sessionId: string) => {
      if (binding.taskId !== previous.taskId || binding.workspaceKey !== previous.workspaceKey
        || binding.cli !== previous.cli || binding.sessionId !== previous.sessionId || binding.sessionId === sessionId) return false;
      binding.sessionId = sessionId;
      return true;
    },
    binding,
  };
  type Deps = Parameters<typeof createLoopGroupChatPanelCoordinator>[0];
  const deps: Deps = {
    getExtensionUri: () => ({ fsPath: "/isolated/extension" } as never),
    panelsByTaskId: new Map([[task.id, panel as never]]),
    normalizeTaskId: value => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: existing => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (_taskId, requestedBinding) => {
      if (requestedBinding && (requestedBinding.taskId !== task.id || requestedBinding.workspaceKey !== task.workspaceKey
        || requestedBinding.cli !== task.cli || requestedBinding.sessionId !== (task.sessionId ?? null))) return null;
      return structuredClone(task);
    },
    updateTaskRecord: () => task,
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: ownership.collectTaskIds,
    readTextFileIfNonEmpty: () => null,
    fileExists: () => false,
    writeTextFileEnsuringDir: () => true,
    getActiveSubtaskIds: record => [...(record.activeSubtaskIds ?? [])],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: () => ({ tabId: "old-main-tab", cli: "codex" }),
    createNewMainPromptTarget: () => {
      const target = { tabId: "new-main-tab", cli: "codex" as const, sessionId: null };
      createdTargetTabs.push(target.tabId);
      return target;
    },
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    getActiveConfigIdForCli: () => null,
    getSelectedCliModel: () => "isolated-model",
    runLoopPrompt: async (_input, options) => { dispatched.push({ options }); options.onTaskStarted?.(); },
    confirmNewTaskContinue: async () => true,
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => task,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => task.id,
    showInformationMessage: message => { notices.push(message); },
    showWarningMessage: message => { notices.push(message); },
    pickTask: async () => task,
    t: ((key: string) => key) as Deps["t"],
  };
  return { task, ownership, notices, createdTargetTabs, dispatched, loadingErrors, panel, getPanelState: () => panelState,
    deps, coordinator: createLoopGroupChatPanelCoordinator(deps) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function observeWaitForIdle(env: ReturnType<typeof createHarness>) {
  const observed = deferred<void>();
  let confirmationFinished = false;
  env.deps.collectRunningTaskIds = () => {
    const runningTaskIds = env.ownership.collectTaskIds();
    if (confirmationFinished && runningTaskIds.has(env.task.id)) observed.resolve();
    return runningTaskIds;
  };
  env.deps.confirmNewTaskContinue = async () => {
    confirmationFinished = true;
    return true;
  };
  return observed.promise;
}

test("用户中止后的新会话执行忽略已释放执行权的旧成员和收尾记录", async () => {
  const env = createHarness();
  const before = structuredClone(env.task);

  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, env.panel as never);

  assert.deepEqual(env.notices, []);
  assert.equal(env.dispatched.length, 1);
  assert.equal(env.dispatched[0]?.options.targetTabId, "new-main-tab");
  assert.equal(env.dispatched[0]?.options.schedulingMode, "classic");
  assert.equal(Object.prototype.hasOwnProperty.call(env.dispatched[0]?.options ?? {}, "resumeTaskId"), false);
  assert.deepEqual(env.task, before, "新任务入口不得复活或清理旧任务记录");
  assert.deepEqual([...env.ownership.collectTaskIds()], []);
});

test("旧任务持续占有执行权至等待超时后拒绝创建新会话", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] } as never);
  const env = createHarness();
  const release = env.ownership.acquire(env.task.id);
  try {
    const waiting = observeWaitForIdle(env);
    const request = env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, env.panel as never);
    await waiting;
    assert.deepEqual(env.dispatched, []);
    t.mock.timers.tick(5_000);
    await request;
    assert.deepEqual(env.dispatched, []);
    assert.deepEqual(env.notices, ["当前任务状态已变化或仍在收尾，暂时不能新建接续任务。"]);
  } finally {
    release();
  }
});

test("点击时旧执行权仍在收尾，释放后同一请求只创建一次独立新会话", async () => {
  const env = createHarness();
  const release = env.ownership.acquire(env.task.id);
  const waiting = observeWaitForIdle(env);
  const request = env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, env.panel as never);
  await waiting;
  assert.equal(env.dispatched.length, 0, "收尾执行权仍在时不能提前创建新任务");
  release();
  await request;

  assert.equal(env.dispatched.length, 1);
  assert.equal(env.dispatched[0]?.options.targetTabId, "new-main-tab");
  assert.equal(env.dispatched[0]?.options.schedulingMode, "classic");
  assert.equal(Object.prototype.hasOwnProperty.call(env.dispatched[0]?.options ?? {}, "resumeTaskId"), false);
  assert.equal(env.task.status, "stopped");
  assert.deepEqual([...env.ownership.collectTaskIds()], []);
});

test("中止收尾写回父任务时间戳后仍接受同一停止来源的新会话请求", async () => {
  const env = createHarness();
  env.task.status = "running";
  env.task.userStopSource = undefined;
  env.task.subTasks[1] = {
    ...env.task.subTasks[1]!,
    status: "running",
    classicAttemptId: "active-member-attempt",
    classicAttemptPhase: "running",
  };
  const release = env.ownership.acquire(env.task.id);

  env.deps.updateTaskRecord = (_taskId, patch) => Object.assign(env.task, structuredClone(patch));
  env.deps.markTaskStoppedByUser = (taskId, source) => {
    const transition = transitionLoopTaskStop(env.task.schedulingMode, {
      task: structuredClone(env.task),
      userStopSource: source,
      now: env.task.updatedAt + 1,
      finalSummary: "用户已从 Loop 群聊 中止任务。",
      subtaskSummary: "用户已从 Loop 群聊 中止该子任务。",
    });
    return env.deps.updateTaskRecord(taskId, {
      ...transition.patch,
      runtimeInterrupted: undefined,
      userStopSource: source,
    });
  };

  await env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:stopTask" }, env.panel as never);

  assert.equal(env.task.status, "stopped");
  assert.equal(env.task.userStopSource, "group-chat");
  assert.deepEqual([...env.ownership.collectTaskIds()], [env.task.id], "中止写回后旧主调用仍持有执行权");
  const stoppedTask = structuredClone(env.task);

  const confirmationShown = deferred<void>();
  const acceptConfirmation = deferred<boolean>();
  const waitingForRelease = deferred<void>();
  let confirmationAccepted = false;
  env.deps.confirmNewTaskContinue = async () => {
    confirmationShown.resolve();
    confirmationAccepted = await acceptConfirmation.promise;
    return confirmationAccepted;
  };
  env.deps.collectRunningTaskIds = () => {
    const runningTaskIds = env.ownership.collectTaskIds();
    if (confirmationAccepted && runningTaskIds.has(env.task.id)) waitingForRelease.resolve();
    return runningTaskIds;
  };

  const request = env.coordinator.handleMessage(
    env.task.id,
    { type: "loopGroupChatChat:newTaskContinue" },
    env.panel as never,
  );
  await confirmationShown.promise;
  acceptConfirmation.resolve(true);
  await waitingForRelease.promise;
  assert.deepEqual(env.createdTargetTabs, [], "旧执行权仍在时不创建新会话");
  assert.equal(JSON.stringify(env.dispatched), "[]", "旧执行权仍在时不派发新任务");

  const finishedAt = stoppedTask.updatedAt + 1;
  const terminal = buildLoopSubtaskTerminalUpdate(
    stoppedTask,
    "member-running",
    "active-member-attempt",
    "blocked",
    { summary: "用户中止后完成子任务写回", updatedAt: finishedAt },
  );
  assert.equal(terminal.status, "committed");
  env.deps.updateTaskRecord(env.task.id, {
    subTasks: terminal.subTasks,
    activeSubtaskId: terminal.activeSubtaskId,
    activeSubtaskIds: terminal.activeSubtaskIds,
    updatedAt: finishedAt,
  });
  assert.equal(env.task.status, "stopped", "子任务收尾写回不能复活父任务");
  assert.equal(env.task.userStopSource, "group-chat");
  assert.notEqual(env.task.updatedAt, stoppedTask.updatedAt, "真实收尾终态写回会推进父任务 updatedAt");
  release();
  await request;

  assert.deepEqual(env.createdTargetTabs, ["new-main-tab"]);
  assert.equal(env.dispatched.length, 1);
  assert.equal(env.dispatched[0]?.options.targetTabId, "new-main-tab");
  assert.equal(env.dispatched[0]?.options.schedulingMode, "classic");
  assert.equal(Object.prototype.hasOwnProperty.call(env.dispatched[0]?.options ?? {}, "resumeTaskId"), false);
  assert.equal(env.task.status, "stopped");
  assert.equal(env.task.userStopSource, "group-chat");
  assert.equal(env.task.sessionId, stoppedTask.sessionId);
  assert.deepEqual([...env.ownership.collectTaskIds()], []);
});

for (const invalidation of ["status", "session"] as const) {
  test(`等待收尾期间原任务${invalidation === "status" ? "状态" : "来源身份"}失效时不创建新会话`, async () => {
    const env = createHarness();
    await env.coordinator.open(env.task.id);
    const release = env.ownership.acquire(env.task.id);
    const waiting = observeWaitForIdle(env);
    const request = env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, env.panel as never);
    await waiting;
    if (invalidation === "session") env.task.sessionId = "replacement-session";
    if (invalidation === "status") env.task.status = "running";
    release();
    await request;

    assert.equal(env.dispatched.length, 0);
    assert.deepEqual(env.createdTargetTabs, [], "失效的原任务身份不得创建新的主会话");
    assert.deepEqual(env.notices, ["当前任务状态已变化，请刷新群聊后重试。"]);
    if (invalidation === "session") {
      assert.equal(env.getPanelState()?.task.canContinue, false, "原任务来源无法核实时，群聊应关闭继续入口");
      assert.deepEqual(env.loadingErrors, [], "来源失效应由状态反馈处理，不能把测试替身异常伪装成加载错误");
    } else {
      assert.deepEqual(env.loadingErrors, [], "仅任务状态变化不应把页面刷新错误冒充来源身份失效");
    }
    assert.deepEqual([...env.ownership.collectTaskIds()], []);
  });
}

for (const releases of [true, false]) {
  test(releases
    ? "Loop+ 外部 claim 释放后，同一次新任务继续请求仅启动一个独立会话"
    : "Loop+ 外部 claim 持续占用至超时，不创建新会话", { timeout: 2_000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] } as never);
    const env = createHarness();
    env.task.schedulingMode = "event_driven";
    const before = structuredClone(env.task);
    const taskWrite = t.mock.method(env.deps, "updateTaskRecord");
    const claimObserved = deferred<boolean>();
    let foreignClaim = true;
    env.deps.hasForeignLoopPlusClaim = taskId => {
      assert.equal(taskId, env.task.id);
      if (foreignClaim) claimObserved.resolve(true);
      return foreignClaim;
    };

    const request = env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, env.panel as never);
    assert.equal(await Promise.race([claimObserved.promise, request.then(() => false)]), true, "协调器应查到外部 claim");
    assert.deepEqual(env.createdTargetTabs, [], "外部 claim 持有期间不能创建主 Tab");
    assert.equal(env.dispatched.length, 0, "外部 claim 持有期间不能派发");
    assert.deepEqual(env.notices, []);

    if (releases) {
      foreignClaim = false;
      t.mock.timers.tick(1_000);
      await request;
      assert.deepEqual(env.createdTargetTabs, ["new-main-tab"]);
      assert.equal(env.dispatched.length, 1);
      assert.equal(env.dispatched[0]?.options.targetTabId, "new-main-tab");
      assert.equal(env.dispatched[0]?.options.schedulingMode, "event_driven");
      assert.equal(Object.prototype.hasOwnProperty.call(env.dispatched[0]?.options ?? {}, "resumeTaskId"), false);
      assert.deepEqual(env.notices, []);
    } else {
      t.mock.timers.tick(5_000);
      await request;
      assert.deepEqual(env.createdTargetTabs, []);
      assert.deepEqual(env.dispatched, []);
      assert.deepEqual(env.notices, ["当前任务状态已变化或仍在收尾，暂时不能新建接续任务。"]);
    }
    assert.equal(taskWrite.mock.callCount(), 0);
    assert.deepEqual(env.task, before);
  });
}

test("恢复配置期间新主 Tab 转忙时，不向该 Tab 或旧主会话派发", { timeout: 2_000 }, async t => {
  const env = createHarness();
  env.task.originProfile = { configId: "isolated-config" };
  const before = structuredClone(env.task);
  const taskWrite = t.mock.method(env.deps, "updateTaskRecord");
  const restoreStarted = deferred<boolean>();
  const finishRestore = deferred<void>();
  let busyTabId: string | null = null;
  env.deps.isTabRunActive = tabId => tabId !== null && tabId === busyTabId;
  env.deps.restoreOriginalLoopRuntime = async (task, options) => {
    assert.deepEqual(task, before);
    assert.equal(options?.newTaskTabId, "new-main-tab");
    restoreStarted.resolve(true);
    await finishRestore.promise;
    return { ok: true, target: { tabId: "new-main-tab", cli: "codex" } };
  };

  const request = env.coordinator.handleMessage(env.task.id, { type: "loopGroupChatChat:newTaskContinue" }, env.panel as never);
  assert.equal(await Promise.race([restoreStarted.promise, request.then(() => false)]), true, "应开始恢复新主 Tab 的配置");
  assert.deepEqual(env.createdTargetTabs, ["new-main-tab"]);
  assert.deepEqual(env.dispatched, []);
  busyTabId = "new-main-tab";
  finishRestore.resolve();
  await request;

  assert.deepEqual(env.createdTargetTabs, ["new-main-tab"]);
  assert.deepEqual(env.dispatched, []);
  assert.deepEqual(env.notices, ["原任务主会话当前不可用或正在执行，未创建新任务。"]);
  assert.equal(taskWrite.mock.callCount(), 0);
  assert.deepEqual(env.task, before);
});
