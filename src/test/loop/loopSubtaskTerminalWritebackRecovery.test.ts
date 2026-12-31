import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");

import { buildLoopSubtaskTerminalUpdate } from "../../extensionHost/loopTaskStateMachine";
import { prepareLoopSubtaskConversationTabClose } from "../../extensionHost/loopSubtaskTabs";
import { finalizeLoopSubtaskRun, type LoopSubtaskCompletionDeps } from "../../loopSubtaskLifecycle";
import type { LoopTaskRecord } from "../../loopTaskStore";

function taskFixture(): LoopTaskRecord {
  return {
    id: "task", cli: "codex", workspaceKey: "workspace", taskStoreFile: "/tmp/loop-task.json",
    communicationDir: "/tmp/loop-task", mainCommunicationFile: "/tmp/loop-task/main.md", rootPrompt: "完成子任务",
    status: "running", createdAt: 1, updatedAt: 2, maxRounds: 10, currentRound: 1,
    subTasks: [
      { id: "member", title: "成员", status: "running", classicAttemptId: "attempt-current" },
      { id: "other", title: "其它成员", status: "running", classicAttemptId: "attempt-other" },
    ],
    activeSubtaskId: "member", activeSubtaskIds: ["member", "other"],
    rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
}

test("matching terminal attempt commits completion and removes only its ID from the active set", () => {
  const result = buildLoopSubtaskTerminalUpdate(taskFixture(), "member", "attempt-current", "completed", {
    summary: "已完成", progressReportedAt: 10,
  });

  assert.equal(result.status, "committed");
  assert.deepEqual(result.activeSubtaskIds, ["other"]);
  assert.equal(result.activeSubtaskId, "other");
  assert.equal(result.subTasks[0]?.status, "completed");
  assert.equal(result.subTasks[0]?.summary, "已完成");
});

test("skip settlement releases only its member and normalizes the legacy active ID", () => {
  const task = taskFixture();
  task.activeSubtaskId = "member";
  task.activeSubtaskIds = ["other"];

  const first = buildLoopSubtaskTerminalUpdate(task, "member", undefined, "skipped", {
    summary: "主任务已取消",
  });
  const second = buildLoopSubtaskTerminalUpdate({
    ...task,
    activeSubtaskId: first.activeSubtaskId,
    activeSubtaskIds: first.activeSubtaskIds,
    subTasks: first.subTasks,
  }, "other", undefined, "skipped", { summary: "批次未启动" });

  assert.equal(first.status, "committed");
  assert.deepEqual(first.activeSubtaskIds, ["other"]);
  assert.equal(first.activeSubtaskId, "other");
  assert.equal(first.subTasks[0]?.status, "skipped");
  assert.equal(second.status, "committed");
  assert.deepEqual(second.activeSubtaskIds, []);
  assert.equal(second.activeSubtaskId, null);
  assert.equal(second.subTasks[1]?.summary, "批次未启动");
});

test("blocked settlement preserves an owned slot while an explicit reprompt can reserve its ID", () => {
  const task = taskFixture();
  task.subTasks[0] = { ...task.subTasks[0]!, status: "blocked" };
  task.activeSubtaskId = "member";
  task.activeSubtaskIds = ["member", "other"];

  const blocked = buildLoopSubtaskTerminalUpdate(task, "member", undefined, "blocked", { summary: "仍有执行者" });
  const repromptTask = { ...task, activeSubtaskId: "other", activeSubtaskIds: ["other"] };
  const reprompt = buildLoopSubtaskTerminalUpdate(repromptTask, "member", undefined, "blocked", { prompt: "调整后的提示词" }, "reserve");

  assert.deepEqual(blocked.activeSubtaskIds, ["member", "other"]);
  assert.equal(blocked.activeSubtaskId, "member");
  assert.deepEqual(reprompt.activeSubtaskIds, ["other", "member"]);
  assert.equal(reprompt.activeSubtaskId, "other");
  assert.equal(reprompt.subTasks[0]?.prompt, "调整后的提示词");
});

test("late attempt cannot overwrite a member that has been reused by a newer dispatch", () => {
  const task = taskFixture();
  task.subTasks[0] = { ...task.subTasks[0]!, classicAttemptId: "attempt-new", status: "running" };
  const result = buildLoopSubtaskTerminalUpdate(task, "member", "attempt-old", "completed", { summary: "旧结果" });

  assert.equal(result.status, "stale");
  assert.deepEqual(result.subTasks, task.subTasks);
  assert.deepEqual(result.activeSubtaskIds, ["member", "other"]);
});

test("identified completion stays unconfirmed when the current member has no matching attempt identity", () => {
  const task = taskFixture();
  task.subTasks[0] = { id: "member", title: "成员", status: "running" };
  const result = buildLoopSubtaskTerminalUpdate(task, "member", "attempt-old", "completed", { summary: "旧结果" });

  assert.equal(result.status, "stale");
  assert.deepEqual(result.activeSubtaskIds, ["member", "other"]);
});

test("a legacy member becomes completable after a legal start commits its fresh attempt identity", () => {
  const legacy = taskFixture();
  legacy.subTasks[0] = { id: "member", title: "成员", status: "pending" };
  const unregistered = buildLoopSubtaskTerminalUpdate(legacy, "member", "attempt-current", "completed", {});
  assert.equal(unregistered.status, "stale", "a terminal identity cannot be invented by the terminal writer");

  // runLoopRound persists this identity as part of its start transition before invoking the CLI.
  legacy.subTasks[0] = { ...legacy.subTasks[0]!, classicAttemptId: "attempt-current", status: "running" };
  const completed = buildLoopSubtaskTerminalUpdate(legacy, "member", "attempt-current", "completed", {
    summary: "历史成员合法续跑成功",
  });
  assert.equal(completed.status, "committed");
  assert.equal(completed.subTasks[0]?.status, "completed");
});

test("replaying the same successful terminal is idempotent while repairing a stale active ID", () => {
  const task = taskFixture();
  task.subTasks[0] = { ...task.subTasks[0]!, status: "completed", summary: "首次结果" };
  const result = buildLoopSubtaskTerminalUpdate(task, "member", "attempt-current", "completed", { summary: "重复结果" });

  assert.equal(result.status, "committed");
  assert.equal(result.alreadyCommitted, true);
  assert.equal(result.subTasks[0]?.summary, "首次结果");
  assert.deepEqual(result.activeSubtaskIds, ["other"]);
});

test("completion lifecycle forwards its attempt identity to the durable report writer", async () => {
  let receivedAttempt: string | undefined;
  const deps: LoopSubtaskCompletionDeps = {
    markSubtaskRunFinished: (_taskId, _subtaskId, _status, _content, _failure, attemptId) => {
      receivedAttempt = attemptId;
      return "committed";
    },
    closeSubtaskTab: async () => undefined,
    logSubtaskTabAutoClosed: () => undefined,
  };

  await finalizeLoopSubtaskRun({ taskId: "task", subtaskId: "member", round: 1, attemptId: "attempt-current",
    runStatus: "end", assistantContent: "完成", tabId: null }, deps);

  assert.equal(receivedAttempt, "attempt-current");
});

test("a stale attempt cannot close the replacement execution tab after its report is rejected", async () => {
  let preparedExpectedAttempt: string | undefined;
  let closed = false;
  const deps: LoopSubtaskCompletionDeps = {
    markSubtaskRunFinished: (_taskId, _subtaskId, _status, _content, _failure, attemptId) => {
      assert.equal(attemptId, "attempt-old");
      return "unconfirmed";
    },
    closeSubtaskTab: async () => { closed = true; },
    prepareSubtaskTabClose: (_tabId, options) => {
      preparedExpectedAttempt = options?.expected?.attemptId;
      return async () => { closed = true; };
    },
    logSubtaskTabAutoClosed: () => undefined,
  };

  await finalizeLoopSubtaskRun({ taskId: "task", subtaskId: "member", round: 1, attemptId: "attempt-old",
    runStatus: "end", assistantContent: "旧完成", tabId: "replacement-tab" }, deps);

  assert.equal(preparedExpectedAttempt, "attempt-old");
  assert.equal(closed, false);
});

test("the tab closer rejects an old attempt when the same Tab now belongs to a replacement attempt", async () => {
  let closeCount = 0;
  const tab = { id: "same-tab", cli: "codex", sessionId: "session", sessionIdByCli: { codex: "session" }, createdAt: 1 } as never;
  const close = prepareLoopSubtaskConversationTabClose({ taskId: "task", subtaskId: "member", attemptId: "attempt-old", tabId: "same-tab" }, {
    getTabs: () => [tab],
    resolveContext: () => ({ taskId: "task", subtaskId: "member", attemptId: "attempt-new" }),
    isTabRunActive: () => false,
    closeTab: async () => { closeCount += 1; },
  });

  await close();

  assert.equal(closeCount, 0);
});

test("automatic retry, manual continuation, and start registration carry one attempt identity through completion", () => {
  const orchestration = fs.readFileSync(path.join(process.cwd(), "src/extensionHost/loopOrchestration.ts"), "utf8");
  const runtime = fs.readFileSync(path.join(process.cwd(), "src/extensionHost/promptRunRuntime.ts"), "utf8");
  const automaticStart = orchestration.indexOf("const attemptId = randomUUID();");
  const automaticFinish = orchestration.indexOf("await finalizeLoopSubtaskRun({", automaticStart);
  assert.notEqual(automaticStart, -1);
  assert.notEqual(automaticFinish, -1);
  assert.match(orchestration.slice(automaticStart, automaticFinish + 500), /attemptId,/u);
  assert.match(orchestration.slice(orchestration.indexOf("const prepare = () =>", automaticStart),
    orchestration.indexOf("const readRun =", automaticStart)), /classicAttemptId: options\.attemptId/u);

  const manualStart = runtime.indexOf("async function maybeWakeLoopMainAfterSubtaskContinuation(");
  const manualEnd = runtime.indexOf("function getLoopTargetSessionId(", manualStart);
  const manualContinuation = runtime.slice(manualStart, manualEnd);
  assert.match(manualContinuation, /attemptId: context\.attemptId/u);
  assert.match(manualContinuation, /getLatestLoopRoundRunRecord\([\s\S]*?context\.attemptId/u);
});
