import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { TaskRunRecord } from "../../promptRunState";
import type { PromptRunInput } from "../../promptRunTypes";
import { finalizeLoopSubtaskRun } from "../../loopSubtaskLifecycle";
import { buildLoopSubtaskTerminalUpdate } from "../../extensionHost/loopTaskStateMachine";

type StoreModule = typeof import("../../loopTaskStore");
type OrchestrationHost = typeof import("../../extensionHost/loopOrchestration")["createLoopOrchestrationHost"];

const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
fs.mkdirSync(path.join(os.homedir(), "work", "tmp", "20261215"), { recursive: true });
const temporaryHome = fs.mkdtempSync(path.join(os.homedir(), "work", "tmp", "20261215", "classic-loop-stuck-"));
process.env.HOME = temporaryHome;
process.env.USERPROFILE = temporaryHome;
assert.equal(os.homedir(), temporaryHome);

const store = require("../../loopTaskStore") as StoreModule;
const { createLoopOrchestrationHost } = require("../../extensionHost/loopOrchestration") as { createLoopOrchestrationHost: OrchestrationHost };

test.after(() => {
  fs.rmSync(temporaryHome, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
});

function createTask(): LoopTaskRecord {
  const communication = store.getLoopCommunicationPaths("classic-regression");
  return {
    id: "classic-regression", cli: "codex", workspaceKey: "isolated-workspace", taskStoreFile: "",
    rootPrompt: "隔离经典 Loop 子任务恢复回归", status: "running", createdAt: 1, updatedAt: 1,
    maxRounds: 10, currentRound: 1, communicationDir: communication.dir,
    mainCommunicationFile: communication.mainFile, sessionId: "main-session",
    activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: [{ id: "child", title: "子任务", prompt: "完成隔离回归夹具", status: "pending",
      writeFiles: ["src/fixture.ts"], communicationFile: path.join(communication.subtasksDir, "round-1-child.md") }],
    rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
}

function createHarness(options: {
  now?: () => number;
  updateLoopTaskRecord?: (taskId: string, patch: Partial<LoopTaskRecord>, commit: (patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null) => LoopTaskRecord | null;
  finalizeLoopSubtaskRun?: (result: { taskId: string; subtaskId: string; runStatus: "end" | "error" | "stopped"; attemptId?: string }) => Promise<void>;
  runPrompt?: (input: PromptRunInput, runOptions?: { onStarted?: () => void }) => Promise<void>;
  getLatestLoopRoundRunRecord?: () => TaskRunRecord | null;
} = {}) {
  const taskFile = path.join(temporaryHome, "isolated-task.json");
  const readTask = () => JSON.parse(fs.readFileSync(taskFile, "utf8")) as LoopTaskRecord;
  let task = { ...createTask(), taskStoreFile: taskFile };
  fs.mkdirSync(path.dirname(taskFile), { recursive: true });
  fs.writeFileSync(taskFile, JSON.stringify(task));
  let now = options.now?.() ?? 1000;
  const runnerCalls: Array<{ input: PromptRunInput; start: () => void; finish: () => void }> = [];
  const wakes: string[] = [];
  const groupEvents: string[] = [];
  let messageSequence = 0;
  const commit = (_id: string, patch: Partial<LoopTaskRecord>) => {
    const updated = { ...readTask(), ...patch, updatedAt: Math.max(now, task.updatedAt + 1) };
    fs.writeFileSync(taskFile, JSON.stringify(updated));
    task = updated;
    return task;
  };
  const update = (taskId: string, patch: Partial<LoopTaskRecord>) => options.updateLoopTaskRecord
    ? options.updateLoopTaskRecord(taskId, patch, next => commit(taskId, next))
    : commit(taskId, patch);
  const host = createLoopOrchestrationHost({
    ...store,
    decisionSubtaskMax: () => 2,
    readLoopTaskRecord: id => id === task.id ? readTask() : null,
    updateLoopTaskRecord: (id, patch) => {
      const updated = update(id, patch);
      if (updated) task = updated;
      return updated;
    },
    getActiveLoopSubtaskIds: record => record.activeSubtaskIds ?? [],
    isSubtaskRunActive: () => false,
    isLoopTaskExecutionInterrupted: () => task.status !== "running",
    listPersistedTasks: () => [readTask()!],
    markLoopSubtaskRunFinished: (taskId, subtaskId, runStatus, _assistantContent, _failureDetail, attemptId) => {
      const current = readTask();
      const terminal = buildLoopSubtaskTerminalUpdate(current, subtaskId, attemptId,
        runStatus === "end" ? "completed" : "blocked", { updatedAt: now });
      if (terminal.status !== "committed") return "unconfirmed";
      const updated = update(taskId, { subTasks: terminal.subTasks, activeSubtaskId: terminal.activeSubtaskId,
        activeSubtaskIds: terminal.activeSubtaskIds, updatedAt: now });
      return updated?.subTasks.some(item => item.id === subtaskId && item.status === (runStatus === "end" ? "completed" : "blocked"))
        ? "committed" : "unconfirmed";
    },
    canInspectPersistedTask: () => true,
    resolveClassicMainTarget: () => ({ tabId: "main-tab", cli: "codex", sessionId: "main-session" }),
    resolveRunningSubtaskTabId: () => null,
    getLatestLoopRoundRunRecord: options.getLatestLoopRoundRunRecord ?? (() => null),
    onClassicTaskWake: id => { wakes.push(id); },
    appendLoopRound: () => undefined,
    appendMessageToStore: (messages, message) => { messages.push(message); },
    appendSystemMessageForLoop: () => undefined,
    applyLoopMainDecision: () => null,
    bindLoopTaskToSession: () => null,
    buildLoopCompletedConclusionAndSummaryMarkdown: () => "",
    buildLoopMainSubSubtaskTurnBody: () => "",
    buildLoopRoundSummary: () => "",
    buildLoopSubtaskBatchCompletedText: () => "批次完成",
    buildLoopSubtaskBatchStartedText: () => "批次启动",
    buildLoopSubtaskCommunicationFile: store.buildLoopSubtaskCommunicationFile,
    buildLoopSubtaskExecutionGroupStartedText: () => "执行组启动",
    buildLoopSubtaskExecutionPlan: require("../../loopParallel").buildLoopSubtaskExecutionPlan,
    buildLoopSubtaskRetryText: () => "重试",
    buildLoopSubtaskStartedText: () => "子任务启动",
    buildLoopSupplementalRequirementsLines: () => [],
    buildSubagentProgressLabels: () => ({} as never),
    closeConversationTabAndRefreshPanel: async () => undefined,
    createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined, dispose: () => undefined } as never),
    createLoopSubtaskRunTarget: () => ({ tabId: "child-tab", cli: "codex", sessionId: null }),
    createMessageId: () => `message-${++messageSequence}`,
    createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined } as never),
    ensureLoopMainSubChatTranscript: () => path.join(temporaryHome, "main.md"),
    errorToMessage: String,
    finalizeLoopSubtaskRun: options.finalizeLoopSubtaskRun ?? (async result => {
      const current = readTask()!;
      const activeSubtaskIds = result.runStatus === "end" ? (current.activeSubtaskIds ?? []).filter(id => id !== result.subtaskId) : current.activeSubtaskIds ?? [];
      const updated = update(result.taskId, {
        activeSubtaskId: activeSubtaskIds[0] ?? null, activeSubtaskIds,
        subTasks: current.subTasks.map(item => item.id === result.subtaskId ? {
          ...item, status: result.runStatus === "end" ? "completed" : "blocked",
          progressReportedAt: result.runStatus === "end" ? now : item.progressReportedAt,
          classicAttemptId: undefined, classicAttemptPhase: undefined, updatedAt: now,
        } : item), updatedAt: now,
      });
      if (updated && result.runStatus === "end") groupEvents.push(`completed:${result.subtaskId}`);
    }),
    formatLoopEstimatedRemainingRounds: () => "",
    formatLoopGroupChatMemberName: value => value ?? "子任务",
    getActiveConversationTabId: () => "main-tab",
    getActiveConfigIdForCli: () => null,
    getLastLoopAssistantContent: () => "CLI 执行成功，已完成隔离测试。",
    getLoopCommunicationPaths: store.getLoopCommunicationPaths,
    getLoopMainSubChatMainTitle: () => "主任务",
    getLoopMessagesForTarget: () => [],
    getLoopRoundRunStatus: () => "end",
    getLoopSubtaskDisplayTitle: (_index, subtask) => subtask.title,
    logError: () => undefined,
    mapLoopRunStatusToSubagentStatus: status => status === "end" ? "completed" : "failed",
    normalizeLoopContinuePromptForPrompt: () => null,
    persistLoopMessagesForTarget: () => undefined,
    prepareLoopSubtaskCommunicationFile: store.prepareLoopSubtaskCommunicationFile,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolveLoopAnswerConclusion: () => "",
    resolveLoopTaskSessionId: target => target.sessionId,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunTargetSessionId: target => target.tabId === "child-tab" ? "child-session" : target.sessionId,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: options.runPrompt ?? ((input, runOptions) => new Promise<void>(resolve => {
      runnerCalls.push({ input, start: () => runOptions?.onStarted?.(), finish: resolve });
    })),
    sendPanelMessage: () => undefined,
    switchVisibleConversationTabForLoop: async () => null,
    t: () => "等待",
  });
  return {
    host,
    file: taskFile,
    runnerCalls,
    wakes,
    groupEvents,
    read: () => readTask()!,
    setTask: (patch: Partial<LoopTaskRecord>) => {
      const current = readTask()!;
      task = update(task.id, { ...patch, updatedAt: now }) ?? current;
    },
    run: (subtasks = [task.subTasks[0]]) => host.runLoopSubtasksBatchWithRetry({
      input: { displayPrompt: "隔离", modelPrompt: "隔离", contextTags: [] },
      target: { tabId: "main-tab", cli: "codex", sessionId: "main-session" }, task: readTask()!, round: 1,
      subtasks: subtasks.filter((item): item is NonNullable<typeof item> => Boolean(item)),
    }),
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise<void>(resolve => setImmediate(resolve));
}

test("经典 Loop 的无 runner 持久待启动成员会被巡检释放并唤醒", t => {
  const env = createHarness({ now: () => 601_001 });
  t.mock.method(Date, "now", () => 601_001);
  env.setTask({ activeSubtaskId: "child", activeSubtaskIds: ["child"],
    subTasks: [{ ...env.read().subTasks[0], status: "pending", updatedAt: 1_000 }] });

  env.host.checkWaitingTasks();

  const recovered = env.read();
  assert.equal(recovered.status, "running");
  assert.equal(recovered.subTasks[0].status, "pending");
  assert.equal(recovered.activeSubtaskId, null);
  assert.deepEqual(recovered.activeSubtaskIds, []);
  assert.equal(env.runnerCalls.length, 0, "巡检只释放旧槽位，不重复启动已脱离内存的 runner");
  assert.equal(env.wakes.length, 1, "持久恢复通知唤醒原主循环重新派发");
  assert.equal(recovered.loopOrphanNotices?.[0].state, "not-started");
});

test("经典 Loop 从磁盘 pending 和成功回执恢复原 attempt，结算写入失败后继续对账且不启动 CLI", t => {
  const now = 602_001;
  t.mock.method(Date, "now", () => now);
  for (const failFirstCompletion of [false, true]) {
    let rejectCompletion = failFirstCompletion;
    const receipt: TaskRunRecord = {
      id: "run-1", cli: "codex", sessionId: "child-session", prompt: "隔离回归",
      startedAt: 1_500, endedAt: 2_000, durationMs: 500, status: "end", taskRole: "subtask",
      loopTaskId: "classic-regression", loopSubtaskId: "child", loopRound: 27, loopAttemptId: "original-success-attempt",
    };
    const env = createHarness({
      now: () => now,
      getLatestLoopRoundRunRecord: () => receipt,
      updateLoopTaskRecord: (_taskId, patch, commit) => {
        if (rejectCompletion && patch.subTasks?.some(item => item.status === "completed")) {
          rejectCompletion = false;
          return null;
        }
        return commit(patch);
      },
    });
    env.setTask({
      currentRound: 27,
      subTasks: [{ id: "child", title: "子任务", prompt: "隔离回归", status: "pending", updatedAt: 1_000 }],
      rounds: [{ round: 27, role: "subtask", subtaskId: "child", status: "end", startedAt: 1_200, endedAt: 2_100 }],
    });

    env.host.checkWaitingTasks();
    if (failFirstCompletion) {
      const finishing = env.read().subTasks[0];
      assert.equal(finishing.status, "running");
      assert.equal(finishing.classicAttemptPhase, "finishing");
      assert.equal(finishing.classicAttemptId, receipt.loopAttemptId);
      assert.equal(env.wakes.length, 0);
    }
    env.host.checkWaitingTasks();
    env.host.checkWaitingTasks();

    const completed = env.read();
    assert.equal(completed.subTasks[0].status, "completed");
    assert.equal(completed.subTasks[0].classicAttemptId, receipt.loopAttemptId);
    assert.equal(completed.subTasks[0].lastStartedAt, receipt.startedAt);
    assert.equal(completed.activeSubtaskId, null);
    assert.deepEqual(completed.activeSubtaskIds, []);
    assert.equal(env.runnerCalls.length, 0);
    assert.equal(env.wakes.length, 1);
  }
});

test("经典 Loop 子任务成功回执提交时保留成员记录、移除活动槽位并记录群聊完成", async () => {
  const env = createHarness();
  const original = env.read();
  env.setTask({ activeSubtaskId: "child", activeSubtaskIds: ["child"], subTasks: [{
    ...original.subTasks[0], status: "running", classicAttemptId: "attempt-1", classicAttemptPhase: "running",
  }] });
  const receipt: TaskRunRecord = { id: "run-1", cli: "codex", prompt: "隔离", sessionId: "child-session", startedAt: 1, endedAt: 2,
    durationMs: 1, status: "end", taskRole: "subtask", loopTaskId: original.id, loopSubtaskId: "child", loopRound: 1, loopAttemptId: "attempt-1" };
  const receipts = [receipt];
  let runnerStarts = 1;
  const report = await finalizeLoopSubtaskRun({ taskId: original.id, subtaskId: "child", round: 1, attemptId: "attempt-1",
    runStatus: receipt.status, assistantContent: "CLI 执行成功，已完成隔离测试。", tabId: "child-tab" }, {
    markSubtaskRunFinished: (taskId, subtaskId, runStatus) => {
      const activeSubtaskIds = env.read().activeSubtaskIds!.filter(id => id !== subtaskId);
      const saved = taskId === original.id && runStatus === "end";
      if (saved) {
        const current = env.read();
        env.setTask({ activeSubtaskId: null, activeSubtaskIds,
          subTasks: current.subTasks.map(item => item.id === subtaskId ? { ...item, status: "completed", progressReportedAt: 2,
            classicAttemptId: undefined, classicAttemptPhase: undefined } : item) });
        env.groupEvents.push(`completed:${subtaskId}`);
      }
      return saved ? "committed" : "unconfirmed";
    },
    closeSubtaskTab: async () => undefined,
    logSubtaskTabAutoClosed: () => undefined,
  });
  assert.equal(report, undefined);

  const completed = env.read();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].loopAttemptId, "attempt-1");
  assert.equal(completed.subTasks.length, 1, "终态成员仍可供群聊和后续报告读取");
  assert.equal(completed.subTasks[0].status, "completed");
  assert.ok(completed.subTasks[0].progressReportedAt);
  assert.deepEqual(completed.activeSubtaskIds, []);
  assert.equal(completed.activeSubtaskId, null);
  assert.deepEqual(env.groupEvents, ["completed:child"]);
  assert.equal(runnerStarts, 1, "完成回调没有再次启动同一成员");
});

test("执行后会话身份写入失败不归类为 CLI 错误或自动重复启动", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  const failures: string[] = [];
  let injected = false;
  let cliInvocations = 0;
  const env = createHarness({
    updateLoopTaskRecord: (taskId, patch, commit) => {
      if (!injected && patch.subTasks?.some(item => item.executionSession?.sessionId === "child-session")) {
        injected = true;
        failures.push("executionSession commit failed");
        throw new Error("isolated identity catalog write failure");
      }
      return commit(patch);
    },
    runPrompt: async (_input, runOptions) => {
      cliInvocations += 1;
      runOptions?.onStarted?.();
    },
  });
  const original = env.read();
  env.setTask({ activeSubtaskId: "child", activeSubtaskIds: ["child"], subTasks: [{
    ...original.subTasks[0], status: "running", classicAttemptId: "attempt-1", classicAttemptPhase: "running",
  }] });
  const pending = env.run();
  await flush();

  for (let retry = 0; retry < 5; retry += 1) {
    t.mock.timers.tick(60 * 1000);
    await flush();
  }
  await pending;
  assert.equal(injected, true, "fixture injects failure only at the durable session-identity update");
  assert.equal(cliInvocations, 1, "持久身份写入异常不能触发 CLI 重试");
  assert.equal(env.read().subTasks[0].status, "completed", "存储身份故障不能覆盖成功执行回执");
  assert.equal(env.read().subTasks[0].executionFailure, undefined);
  assert.match(fs.readFileSync(original.subTasks[0].communicationFile!, "utf8"), /子任务启动/u);
  assert.equal(failures.length, 1);
});

test("成功回执与结算抛错后由巡检对账同一 attempt，保留成功成员并清空活动 ID", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] } as never);
  let now = 301_000;
  t.mock.method(Date, "now", () => now);
  let cliInvocations = 0;
  let receipt: TaskRunRecord | null = null;
  const pending = createHarness({
    getLatestLoopRoundRunRecord: () => receipt,
    runPrompt: async (input, runOptions) => {
      cliInvocations += 1;
      runOptions?.onStarted?.();
      receipt = { id: "run-settlement", cli: "codex", prompt: input.displayPrompt, sessionId: "child-session",
        startedAt: now, endedAt: now + 1, durationMs: 1, status: "end", taskRole: "subtask",
        loopTaskId: input.loopTaskId!, loopRound: input.loopRound!, loopSubtaskId: input.loopSubtaskId!, loopAttemptId: input.loopAttemptId! };
    },
    finalizeLoopSubtaskRun: async () => { throw new Error("settlement bookkeeping failed"); },
  });
  const run = pending.run();
  await flush();
  await run;
  const settledSnapshot = pending.read();
  assert.equal(cliInvocations, 1);
  const successfulReceipt = receipt as unknown as TaskRunRecord;
  assert.ok(successfulReceipt.loopAttemptId);
  assert.equal(settledSnapshot.subTasks[0].classicAttemptId, successfulReceipt.loopAttemptId);
  assert.equal(settledSnapshot.subTasks[0].classicAttemptPhase, "finishing");
  assert.deepEqual(settledSnapshot.activeSubtaskIds, ["child"]);
  assert.equal(settledSnapshot.activeSubtaskId, "child");
  now += 600_001;
  pending.host.checkWaitingTasks();
  const reconciled = pending.read();
  assert.equal(successfulReceipt.loopTaskId, reconciled.id);
  assert.equal(successfulReceipt.loopSubtaskId, reconciled.subTasks[0].id);
  assert.equal(successfulReceipt.loopRound, reconciled.currentRound);
  assert.equal(reconciled.subTasks[0].classicAttemptId, successfulReceipt.loopAttemptId,
    "the durable terminal member retains the attempt identity that produced its success receipt");
  assert.ok(reconciled.updatedAt > settledSnapshot.updatedAt,
    `durable reconciliation advances the task version (${settledSnapshot.updatedAt} -> ${reconciled.updatedAt})`);
  assert.equal(reconciled.subTasks[0].status, "completed", "finishing attempt with the matching successful TaskRunRecord must reconcile its durable member");
  assert.deepEqual(reconciled.activeSubtaskIds, []);
  assert.equal(reconciled.activeSubtaskId, null);
  assert.equal(cliInvocations, 1, "结算异常不会启动第二次 CLI");
});
