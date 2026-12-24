import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { createLoopOrchestrationHost, LOOP_SUBTASK_RETRY_DELAY_MS, LOOP_SUBTASK_RETRY_MAX_RETRIES } from "../../extensionHost/loopOrchestration";
import type { LoopMainDecision, LoopTaskRecord } from "../../loopTaskStore";
import type { TaskRunRecord, TaskRunStatus } from "../../promptRunState";
import type { TestContext } from "node:test";
import type { PromptRunInput } from "../../promptRunTypes";

function classicTask(overrides: Partial<LoopTaskRecord> = {}): LoopTaskRecord {
  return {
    id: "classic-recovery", cli: "codex", workspaceKey: "workspace", taskStoreFile: path.join(os.tmpdir(), "classic-recovery.json"),
    rootPrompt: "执行任务", status: "running", createdAt: 1, updatedAt: 1,
    maxRounds: 5, currentRound: 1, communicationDir: os.tmpdir(), mainCommunicationFile: path.join(os.tmpdir(), "classic-main.md"),
    sessionId: "parent-session", activeSubtaskId: "child", activeSubtaskIds: ["child"],
    subTasks: [{ id: "child", title: "子任务", prompt: "完成子任务", status: "running", writeFiles: ["src/child.ts"],
      classicAttemptId: "attempt-1", classicAttemptPhase: "running", lastStartedAt: 1_000, updatedAt: 1_000 }],
    rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
    ...overrides,
  };
}

function patrolHost(
  initial: LoopTaskRecord,
  receipt: TaskRunRecord | null,
  options: {
    runnerActive?: boolean;
    runningTab?: string | null;
    reread?: (current: LoopTaskRecord) => LoopTaskRecord;
  } = {},
) {
  let task = initial;
  let completions = 0;
  const host = createLoopOrchestrationHost({
    listPersistedTasks: () => [task],
    canInspectPersistedTask: () => true,
    resolveClassicMainTarget: (current: LoopTaskRecord) => ({ tabId: "parent-tab", cli: current.cli, sessionId: current.sessionId ?? null }),
    resolveRunningSubtaskTabId: () => options.runningTab ?? null,
    isSubtaskRunActive: () => options.runnerActive ?? false,
    getLatestLoopRoundRunRecord: () => receipt,
    readLoopTaskRecord: () => (task = options.reread?.(task) ?? task),
    updateLoopTaskRecord: (_id: string, patch: Partial<LoopTaskRecord>) => { task = { ...task, ...patch }; return task; },
    getActiveLoopSubtaskIds: (current: LoopTaskRecord) => current.activeSubtaskIds ?? [],
    markLoopSubtaskRunFinished: (_taskId: string, subtaskId: string, status: TaskRunStatus) => {
      completions++;
      const activeSubtaskIds = (task.activeSubtaskIds ?? []).filter(id => id !== subtaskId);
      task = { ...task, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
        subTasks: task.subTasks.map(item => item.id === subtaskId ? { ...item, status: status === "end" ? "completed" : "blocked" } : item) };
      return "committed";
    },
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    sendPanelMessage: () => undefined,
    logError: () => undefined,
    errorToMessage: String,
    t: () => "",
  } as never);
  return { host, task: () => task, completions: () => completions };
}

function waitingSummaryHost(initial: LoopTaskRecord) {
  let task = initial;
  let mainCalls = 0;
  let subtaskDispatches = 0;
  let wakes = 0;
  const decision: LoopMainDecision = {
    status: "waiting",
    estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 },
    batchDelivery: "all",
    finalSummary: "等待后续事项",
  };
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => 3,
    getLoopCommunicationPaths: () => ({ dir: "comm", mainFile: "main.md", subtasksDir: "subtasks" }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => task,
    updateLoopTaskRecord: (_taskId: string, patch: Partial<LoopTaskRecord>) => (task = { ...task, ...patch }),
    getActiveLoopSubtaskIds: (current: LoopTaskRecord) => current.activeSubtaskIds ?? [],
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input: PromptRunInput) => {
      if (input.loopSubtaskId) subtaskDispatches++;
      else mainCalls++;
    },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: (_taskId: string, record: LoopTaskRecord["rounds"][number]) => {
      task = { ...task, rounds: [...task.rounds, record], currentRound: record.round };
    },
    buildLoopRoundSummary: () => "主任务等待",
    getLastLoopAssistantContent: () => JSON.stringify(decision),
    onClassicTaskWake: () => { wakes++; },
  } as never);
  return {
    host,
    task: () => task,
    mainCalls: () => mainCalls,
    subtaskDispatches: () => subtaskDispatches,
    wakes: () => wakes,
  };
}

function completedDispatchReceipt(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
  return {
    id: "run-1", cli: "codex", prompt: "执行", sessionId: "child-session",
    startedAt: 1_500, endedAt: 2_000, durationMs: 500, status: "end",
    loopTaskId: "classic-recovery", loopRound: 1, taskRole: "subtask", loopSubtaskId: "child", loopAttemptId: "attempt-1",
    ...overrides,
  };
}

function completedDispatchTask(overrides: Partial<LoopTaskRecord> = {}): LoopTaskRecord {
  return classicTask({
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [{ id: "child", title: "子任务", prompt: "完成子任务", status: "pending", updatedAt: 1_000 }],
    rounds: [{ round: 1, role: "subtask", subtaskId: "child", status: "end", startedAt: 1_200, endedAt: 2_100 }],
    ...overrides,
  });
}

test("经典 Loop 用派发后的成功回执和结束回合恢复丢失身份的 pending，重复巡检只结算一次", () => {
  const env = patrolHost(completedDispatchTask(), completedDispatchReceipt());

  env.host.checkWaitingTasks();
  env.host.checkWaitingTasks();

  assert.equal(env.completions(), 1);
  assert.equal(env.task().subTasks[0].status, "completed");
  assert.equal(env.task().subTasks[0].classicAttemptId, "attempt-1");
  assert.equal(env.task().subTasks[0].lastStartedAt, 1_500);
  assert.deepEqual(env.task().activeSubtaskIds, []);
});

test("历史 pending 缺少匹配完成证据或已有后续回合时不能结算", () => {
  const cases: Array<{ name: string; task?: Partial<LoopTaskRecord>; receipt: TaskRunRecord | null }> = [
    { name: "只有报告文本", task: { rounds: [], subTasks: [{ ...completedDispatchTask().subTasks[0], summary: "已完成" }] }, receipt: null },
    { name: "只有结束回合", receipt: null },
    { name: "只有运行回执", task: { rounds: [] }, receipt: completedDispatchReceipt() },
    { name: "执行错误", receipt: completedDispatchReceipt({ status: "error" }) },
    { name: "执行中止", receipt: completedDispatchReceipt({ status: "stopped" }) },
    { name: "缺少 attempt", receipt: completedDispatchReceipt({ loopAttemptId: undefined }) },
    { name: "缺少会话", receipt: completedDispatchReceipt({ sessionId: null }) },
    { name: "任务身份不符", receipt: completedDispatchReceipt({ loopTaskId: "other-task" }) },
    { name: "成员身份不符", receipt: completedDispatchReceipt({ loopSubtaskId: "other-child" }) },
    { name: "角色不符", receipt: completedDispatchReceipt({ taskRole: "main" }) },
    { name: "CLI 不符", receipt: completedDispatchReceipt({ cli: "claude" }) },
    { name: "回合不符", receipt: completedDispatchReceipt({ loopRound: 2 }) },
    { name: "回执开始早于派发", receipt: completedDispatchReceipt({ startedAt: 999 }) },
    { name: "回执终态早于开始", receipt: completedDispatchReceipt({ endedAt: 1_499 }) },
    { name: "回执不在回合内", receipt: completedDispatchReceipt({ endedAt: 2_101 }) },
    { name: "回合终态不符", task: { rounds: [{ ...completedDispatchTask().rounds[0], status: "error" }] }, receipt: completedDispatchReceipt() },
    { name: "存在后续回合", task: { rounds: [...completedDispatchTask().rounds,
      { round: 2, role: "subtask", subtaskId: "child", status: "stopped", startedAt: 3_000, endedAt: 4_000 }] }, receipt: completedDispatchReceipt() },
    { name: "重复回合证据", task: { rounds: [...completedDispatchTask().rounds, ...completedDispatchTask().rounds] }, receipt: completedDispatchReceipt() },
  ];
  for (const scenario of cases) {
    const env = patrolHost(completedDispatchTask(scenario.task), scenario.receipt);
    env.host.checkWaitingTasks();
    assert.equal(env.completions(), 0, scenario.name);
    assert.equal(env.task().subTasks[0].status, "pending", scenario.name);
    assert.equal(env.task().subTasks[0].classicAttemptId, undefined, scenario.name);
  }
});

test("历史 pending 的同 ID 再派发、活动执行和停止门禁保护当前工作", () => {
  const original = completedDispatchTask().subTasks[0];
  for (const patch of [
    { updatedAt: 1_501 },
    { classicAttemptId: "attempt-new", classicAttemptPhase: "launching" as const },
    { lastStartedAt: 1_501 },
    { progressReportedAt: 1_501 },
    { executionSession: { cli: "codex" as const, sessionId: "replacement-session", configId: null } },
    { launchReservation: { attemptId: "attempt-new", state: "waiting" as const } },
  ]) {
    const env = patrolHost(completedDispatchTask({ subTasks: [{ ...original, ...patch }] }), completedDispatchReceipt());
    env.host.checkWaitingTasks();
    assert.equal(env.completions(), 0);
    assert.deepEqual(env.task().subTasks[0], { ...original, ...patch });
  }
  for (const options of [{ runnerActive: true }, { runningTab: "child-tab" }]) {
    const env = patrolHost(completedDispatchTask(), completedDispatchReceipt(), options);
    env.host.checkWaitingTasks();
    assert.equal(env.completions(), 0);
    assert.equal(env.task().subTasks[0].status, "pending");
  }
  for (const patch of [
    { status: "stopped" as const },
    { schedulingMode: "event_driven" as const },
    { userStopSource: "group-chat" as const },
    { runtimeInterrupted: true },
  ]) {
    const env = patrolHost(completedDispatchTask(patch), completedDispatchReceipt());
    env.host.checkWaitingTasks();
    assert.equal(env.completions(), 0);
    assert.equal(env.task().subTasks[0].status, "pending");
  }
});

test("历史 pending 在巡检交接宽限内保持原状", t => {
  t.mock.method(Date, "now", () => 5_000);
  const env = patrolHost(completedDispatchTask(), completedDispatchReceipt());
  env.host.checkWaitingTasks();
  assert.equal(env.completions(), 0);
  assert.deepEqual(env.task(), completedDispatchTask());
});

test("历史 pending 恢复在重读发现新派发、父状态或身份变化时保留竞争后的记录", () => {
  const initial = completedDispatchTask();
  for (const change of [
    { updatedAt: 2, subTasks: [{ ...initial.subTasks[0], updatedAt: 3_000 }] },
    { updatedAt: 2, status: "stopped" as const },
    { sessionId: "replacement-session" },
    { taskStoreFile: path.join(os.tmpdir(), "other-task.json") },
  ]) {
    const env = patrolHost(initial, completedDispatchReceipt(), { reread: task => ({ ...task, ...change }) });
    env.host.checkWaitingTasks();
    assert.equal(env.completions(), 0);
    assert.equal(env.task().subTasks[0].status, "pending");
    assert.equal(env.task().subTasks[0].classicAttemptId, undefined);
  }
});

function waitingSummaryTask(notices: NonNullable<LoopTaskRecord["loopOrphanNotices"]>): LoopTaskRecord {
  return classicTask({
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [
      { id: "not-started", title: "待启动工作", prompt: "原始工作", status: "pending" },
      { id: "finished", title: "已完成工作", prompt: "已完成", status: "completed" },
    ],
    loopOrphanNotices: notices,
  });
}

function deliveredUnstartedNotice(subtaskId: string, attemptId: string, overrides: Record<string, unknown> = {}) {
  return {
    key: `loop-unstarted:["classic-recovery","${subtaskId}","${attemptId}"]`,
    subtaskId,
    attemptId,
    sessionId: "parent-session",
    text: "未启动通知",
    state: "not-started" as const,
    delivered: true as const,
    ...overrides,
  };
}

test("经典 Loop 用同 attempt 的完成回执收敛 detached running 和 launching 成员", () => {
  const run = {
    id: "run-1", cli: "codex", prompt: "执行", sessionId: "child-session",
    startedAt: 999, endedAt: 2_000, durationMs: 1_001, status: "end",
    loopTaskId: "classic-recovery", loopRound: 1, taskRole: "subtask", loopSubtaskId: "child", loopAttemptId: "attempt-1",
  } as TaskRunRecord;
  for (const item of [
    { status: "running" as const, classicAttemptPhase: "running" as const, lastStartedAt: 1_000 },
    { status: "pending" as const, classicAttemptPhase: "launching" as const, lastStartedAt: undefined },
  ]) {
    const env = patrolHost(classicTask({ activeSubtaskId: null, activeSubtaskIds: [], subTasks: [{
      ...classicTask().subTasks[0], ...item,
    }] }), run);

    env.host.checkWaitingTasks();

    assert.equal(env.completions(), 1, item.status);
    assert.equal(env.task().subTasks[0].status, "completed", item.status);
    assert.deepEqual(env.task().activeSubtaskIds, [], item.status);
  }
});

test("经典 Loop 真实 runner 或当前 attempt 标签存在时保留 running 子任务", () => {
  for (const options of [{ runnerActive: true }, { runningTab: "child-tab" }]) {
    const env = patrolHost(classicTask(), null, options);
    env.host.checkWaitingTasks();
    assert.equal(env.completions(), 0);
    assert.equal(env.task().subTasks[0].status, "running");
  }
});

test("崩溃后巡检先结算完成回执并保留未结成员及已有报告，再唤醒原主任务", t => {
  t.mock.method(Date, "now", () => 700_000);
  const temporaryBase = path.join(os.homedir(), "work/tmp/20261216");
  fs.mkdirSync(temporaryBase, { recursive: true });
  const root = fs.mkdtempSync(path.join(temporaryBase, "classic-recovery-handoff-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "task.json");
  const openReport = "未完成成员已有的进度报告";
  const completedReport = "完成成员已有的最终报告";
  const completionReceipt = completedDispatchReceipt({
    id: "completed-child-run",
    loopSubtaskId: "finished",
    loopAttemptId: "attempt-finished",
    sessionId: "finished-session",
    startedAt: 1_500,
    endedAt: 2_000,
  });
  const initial = classicTask({
    activeSubtaskId: "open",
    activeSubtaskIds: ["open", "finished"],
    updatedAt: 1_000,
    subTasks: [
      { id: "open", title: "未结成员", prompt: "继续未完成工作", status: "running", summary: openReport,
        classicAttemptId: "attempt-open", classicAttemptPhase: "running", lastStartedAt: 1_000, updatedAt: 1_000 },
      { id: "finished", title: "已完成成员", prompt: "完成工作", status: "running", summary: completedReport,
        classicAttemptId: "attempt-finished", classicAttemptPhase: "running", lastStartedAt: 1_000, updatedAt: 1_000,
        executionSession: { cli: "codex", sessionId: "finished-session", configId: null } },
    ],
  });
  fs.writeFileSync(file, JSON.stringify(initial));
  let settlements = 0;
  let mainWakes = 0;
  let subtaskRuns = 0;
  const read = (): LoopTaskRecord => JSON.parse(fs.readFileSync(file, "utf8")) as LoopTaskRecord;
  const save = (task: LoopTaskRecord): LoopTaskRecord => {
    fs.writeFileSync(file, JSON.stringify(task));
    return read();
  };
  const host = createLoopOrchestrationHost({
    listPersistedTasks: () => [read()],
    canInspectPersistedTask: () => true,
    resolveClassicMainTarget: (current: LoopTaskRecord) => ({ tabId: "parent-tab", cli: current.cli, sessionId: current.sessionId ?? null }),
    resolveRunningSubtaskTabId: () => null,
    isSubtaskRunActive: () => false,
    getLatestLoopRoundRunRecord: (_taskId: string, _round?: number, _role?: string, subtaskId?: string) =>
      subtaskId === "finished" ? completionReceipt : null,
    readLoopTaskRecord: read,
    updateLoopTaskRecord: (_taskId: string, patch: Partial<LoopTaskRecord>, options?: { expectedOrdinaryRun?: { updatedAt?: number } }) => {
      const current = read();
      if (options?.expectedOrdinaryRun?.updatedAt !== current.updatedAt) return null;
      return save({ ...current, ...patch });
    },
    getActiveLoopSubtaskIds: (current: LoopTaskRecord) => current.activeSubtaskIds ?? [],
    markLoopSubtaskRunFinished: (_taskId: string, subtaskId: string, status: TaskRunStatus) => {
      settlements++;
      const current = read();
      const activeSubtaskIds = (current.activeSubtaskIds ?? []).filter(id => id !== subtaskId);
      save({ ...current, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
        subTasks: current.subTasks.map(item => item.id === subtaskId
          ? { ...item, status: status === "end" ? "completed" : "blocked", classicAttemptId: undefined,
            classicAttemptPhase: undefined, updatedAt: Date.now() } : item), updatedAt: Date.now() });
      return "committed";
    },
    onClassicTaskWake: () => { mainWakes++; },
    runPrompt: async (input: PromptRunInput) => { if (input.loopSubtaskId) subtaskRuns++; },
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    sendPanelMessage: () => undefined,
    logError: () => undefined,
    errorToMessage: String,
    t: () => "",
  } as never);

  host.checkWaitingTasks();
  const recovered = read();
  assert.equal(recovered.status, "running", "仍有未结工作时父任务保持可恢复状态");
  assert.deepEqual(recovered.subTasks.map(item => [item.id, item.status, item.summary]), [
    ["open", "blocked", openReport],
    ["finished", "completed", completedReport],
  ]);
  assert.ok(recovered.subTasks.find(item => item.id === "open")?.executionFailure);
  assert.deepEqual(recovered.activeSubtaskIds, []);
  assert.equal(recovered.activeSubtaskId, null);
  assert.equal(recovered.loopOrphanNotices?.length, 1, "未结成员保留为可供原主任务处理的恢复通知");
  assert.equal(recovered.loopOrphanNotices?.[0].subtaskId, "open");
  assert.equal(recovered.loopOrphanNotices?.[0].attemptId, "attempt-open");
  assert.deepEqual(recovered.rounds, initial.rounds, "巡检保留已存在的轮次报告");
  assert.equal(settlements, 1, "有权威成功回执的成员只结算一次");
  assert.equal(mainWakes > 0, true, "巡检变化唤醒原主任务交接");
  assert.equal(subtaskRuns, 0, "巡检只对账，不重跑未结成员");

  const wakesAfterRecovery = mainWakes;
  host.checkWaitingTasks();
  assert.equal(settlements, 1, "重复巡检不重复结算完成成员");
  assert.equal(mainWakes, wakesAfterRecovery, "已收敛记录不会重复唤醒主任务");
  assert.deepEqual(read().subTasks.map(item => [item.id, item.status, item.summary]), [
    ["open", "blocked", openReport],
    ["finished", "completed", completedReport],
  ]);
});

test("无活动成员的 waiting 快捷分支列出有效未启动通知并保留待办", async () => {
  const currentNotice = deliveredUnstartedNotice("not-started", "dispatch-current");
  const expiredNotice = deliveredUnstartedNotice("finished", "dispatch-finished");
  const env = waitingSummaryHost(waitingSummaryTask([currentNotice, expiredNotice]));

  const result = await env.host.runClassicLoopMainDecision({
    input: { displayPrompt: "执行任务", modelPrompt: "执行任务", contextTags: [] },
    target: { tabId: "parent-tab", cli: "codex", sessionId: "parent-session" },
    task: env.task(),
    round: 2,
  });

  assert.equal(result.status, "needs-review");
  assert.match(env.task().finalSummary ?? "", /not-started/u);
  assert.doesNotMatch(env.task().finalSummary ?? "", /finished/u);
  assert.deepEqual(env.task().loopOrphanNotices, [currentNotice, expiredNotice]);
  assert.equal(env.mainCalls(), 1);
  assert.equal(env.subtaskDispatches(), 0);
  assert.equal(env.wakes(), 0);
});

test("无有效未启动通知时 waiting 快捷分支保留原复核摘要", async () => {
  const historicalNotice = deliveredUnstartedNotice("not-started", "legacy", { state: undefined });
  const env = waitingSummaryHost(waitingSummaryTask([historicalNotice]));

  const result = await env.host.runClassicLoopMainDecision({
    input: { displayPrompt: "执行任务", modelPrompt: "执行任务", contextTags: [] },
    target: { tabId: "parent-tab", cli: "codex", sessionId: "parent-session" },
    task: env.task(),
    round: 2,
  });

  assert.equal(result.status, "needs-review");
  assert.equal(env.task().finalSummary, "当前没有可等待的活动子任务，请复核后继续。");
  assert.deepEqual(env.task().loopOrphanNotices, [historicalNotice]);
  assert.equal(env.subtaskDispatches(), 0);
  assert.equal(env.wakes(), 0);
});

test("runner 登记前失败会沿 retry 收敛为 blocked 并唤醒主任务", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  let task = classicTask({
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [{ id: "child", title: "子任务", prompt: "完成子任务", status: "blocked", writeFiles: ["src/child.ts"] }],
  });
  const invocations: PromptRunInput[] = [];
  let wakeCount = 0;
  const exits: string[] = [];
  const host = createLoopOrchestrationHost({
    sendRunStatusForTab: (tabId: string, status: string) => { exits.push(`${tabId}:${status}`); },
    readLoopTaskRecord: () => task,
    updateLoopTaskRecord: (_id: string, patch: Partial<LoopTaskRecord>) => { task = { ...task, ...patch }; return task; },
    getActiveLoopSubtaskIds: (current: LoopTaskRecord) => current.activeSubtaskIds ?? [],
    isLoopTaskExecutionInterrupted: () => false,
    isTabRunActive: () => false,
    createLoopSubtaskRunTarget: () => ({ tabId: "child-tab", cli: "codex", sessionId: null }),
    prepareLoopSubtaskCommunicationFile: () => path.join(os.tmpdir(), "classic-loop-retry-report.md"),
    ensureLoopMainSubChatTranscript: () => path.join(os.tmpdir(), "classic-loop-main-chat.md"),
    appendTextFileEnsuringDir: () => undefined,
    buildLoopSubtaskStartedText: () => "子任务启动",
    buildLoopSubtaskRetryText: () => "重试子任务",
    appendSystemMessageForLoop: () => undefined,
    getLoopSubtaskDisplayTitle: (_index: number, subtask: LoopTaskRecord["subTasks"][number]) => subtask.title,
    formatLoopGroupChatMemberName: (title: string) => title,
    createMessageId: () => "progress",
    getLoopMessagesForTarget: () => [],
    appendMessageToStore: () => undefined,
    persistLoopMessagesForTarget: () => undefined,
    sendPanelMessage: () => undefined,
    buildSubagentProgressLabels: () => ({} as never),
    createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined } as never),
    createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined } as never),
    mapLoopRunStatusToSubagentStatus: () => "failed",
    switchVisibleConversationTabForLoop: async () => { throw new Error("tab switch failed"); },
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    resolvePromptRunTargetSessionId: () => null,
    runPrompt: async (input: PromptRunInput) => {
      invocations.push(input);
      throw new Error("runner registration failed");
    },
    getLatestLoopRoundRunRecord: () => null,
    getLoopRoundRunStatus: () => null,
    finalizeLoopSubtaskRun: async ({ subtaskId, runStatus, failureDetail }: { subtaskId: string; runStatus: TaskRunStatus; failureDetail?: string }) => {
      const activeSubtaskIds = (task.activeSubtaskIds ?? []).filter(id => id !== subtaskId);
      task = { ...task, activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
        subTasks: task.subTasks.map(item => item.id === subtaskId ? {
          ...item, status: runStatus === "error" ? "blocked" : "pending", executionFailure: failureDetail,
        } : item) };
    },
    onClassicTaskWake: () => { wakeCount++; },
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    logError: () => undefined,
    errorToMessage: String,
    t: () => "等待",
  } as never);

  const pending = host.runLoopSubtasksBatchWithRetry({
    input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
    target: { tabId: "parent-tab", cli: "codex", sessionId: "parent-session" },
    task,
    round: 2,
    subtasks: [task.subTasks[0]],
  });
  for (let retry = 0; retry < LOOP_SUBTASK_RETRY_MAX_RETRIES; retry++) {
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(LOOP_SUBTASK_RETRY_DELAY_MS);
  }
  const results = await pending;

  assert.equal(invocations.length, LOOP_SUBTASK_RETRY_MAX_RETRIES + 1);
  assert.ok(invocations.every(input => input.loopSubtaskId === "child" && input.loopAttemptId));
  assert.equal(new Set(invocations.map(input => input.loopAttemptId)).size, invocations.length);
  assert.equal(results[0].status, "error");
  assert.equal(task.subTasks[0].status, "blocked");
  assert.match(task.subTasks[0].executionFailure ?? "", /runner registration failed/u);
  assert.deepEqual(exits, ["child-tab:error"]);
  assert.equal(wakeCount, 1);
});
