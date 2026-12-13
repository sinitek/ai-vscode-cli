import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import { loopSubtaskAutoCompactions } from "../../loopSubtaskAutoCompact";

import {
  finalizeLoopSubtaskRun,
  hasCurrentLoopSubtaskExecutionReport,
  hasLoopSubtaskExecutionReport,
  shouldDelegateSubtaskContinuationToLoopPlus,
  shouldWakeLoopMainAfterSubtaskCompletion,
  type LoopSubtaskCompletionDeps,
} from "../../loopSubtaskLifecycle";
import {
  getLoopSubtaskLaunchDelayMs,
  LOOP_SUBTASK_LAUNCH_INTERVAL_MS,
} from "../../extensionHost/loopOrchestration";

type CompletionHarness = {
  deps: LoopSubtaskCompletionDeps;
  calls: string[];
};

test("经典子任务报告识别会忽略空模板并要求当前执行写入", t => {
  const template = [
    "# 子任务沟通文件",
    "## 执行报告",
    "请在本节写清：完成情况、实际修改/操作、涉及文件、结果、遗留问题和给主任务的建议。",
    "## 待主任务确认",
    "- 当前状态：无",
  ].join("\n");
  assert.equal(hasLoopSubtaskExecutionReport(template), false);
  assert.equal(hasLoopSubtaskExecutionReport(`${template}\n`), false);
  assert.equal(hasLoopSubtaskExecutionReport(template.replace(
    "请在本节写清：完成情况、实际修改/操作、涉及文件、结果、遗留问题和给主任务的建议。",
    "### 完成情况",
  )), false);
  assert.equal(hasLoopSubtaskExecutionReport("# 子任务沟通文件\n没有执行报告章节"), false);

  const root = path.join(os.homedir(), "work/tmp/20261213");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "loop-subtask-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "subtask.md");
  const report = template.replace(
    "请在本节写清：完成情况、实际修改/操作、涉及文件、结果、遗留问题和给主任务的建议。",
    "### 完成情况\n已完成实现并记录实际结果。",
  );
  fs.writeFileSync(file, report);
  const mtime = fs.statSync(file).mtimeMs;
  assert.equal(hasLoopSubtaskExecutionReport(fs.readFileSync(file, "utf8")), true);
  assert.equal(hasCurrentLoopSubtaskExecutionReport(file, mtime - 1), true);
  assert.equal(hasCurrentLoopSubtaskExecutionReport(file, mtime + 1), false);
  assert.equal(hasCurrentLoopSubtaskExecutionReport(path.join(dir, "missing.md"), mtime), false);
});

function createCompletionHarness(): CompletionHarness {
  const calls: string[] = [];
  return {
    deps: {
      markSubtaskRunFinished: (_taskId, _subtaskId, status) => {
        calls.push(`mark:${status}`);
        return "committed";
      },
      closeSubtaskTab: async (tabId) => {
        calls.push(`close:${tabId}`);
      },
      logSubtaskTabAutoClosed: ({ tabId }) => {
        calls.push(`log:${tabId}`);
      },
    },
    calls,
  };
}

function extractAsyncFunctionSection(source: string, name: string, nextFunctionName: string): string {
  const start = source.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1, `${name} should exist in source`);
  const end = source.indexOf(`function ${nextFunctionName}(`, start);
  assert.notEqual(end, -1, `${nextFunctionName} should follow ${name}`);
  return source.slice(start, end);
}

test("records success and closes the Loop subtask tab when no context compaction was scheduled", async () => {
  const harness = createCompletionHarness();
  const closeOptions: Parameters<NonNullable<LoopSubtaskCompletionDeps["prepareSubtaskTabClose"]>>[1][] = [];
  harness.deps.prepareSubtaskTabClose = (tabId, options) => {
    closeOptions.push(options);
    harness.calls.push(`capture:${tabId}`);
    return async () => { harness.calls.push(`prepared-close:${tabId}`); };
  };

  await finalizeLoopSubtaskRun({
    taskId: "task-1",
    round: 2,
    subtaskId: "subtask-1",
    runStatus: "end",
    assistantContent: "completed result",
    tabId: "subtask-tab-1",
  }, harness.deps);

  assert.deepEqual(harness.calls, [
    "capture:subtask-tab-1",
    "mark:end",
    "prepared-close:subtask-tab-1",
    "log:subtask-tab-1",
  ]);
  assert.deepEqual(closeOptions, [{
    completed: true, expected: { taskId: "task-1", subtaskId: "subtask-1", round: 2, attemptId: undefined },
  }]);
});

test("passes the originating classic execution identity through the shared completion boundary", async () => {
  const harness = createCompletionHarness();
  let identity!: Parameters<LoopSubtaskCompletionDeps["markSubtaskRunFinished"]>[5];
  harness.deps.markSubtaskRunFinished = (_taskId, _subtaskId, _status, _content, _failure, received) => {
    identity = received;
    return "committed";
  };
  await finalizeLoopSubtaskRun({
    taskId: "task", subtaskId: "worker", round: 7, attemptId: "attempt-7", source: "continuation",
    runStatus: "end", assistantContent: "done", tabId: null,
  }, harness.deps);
  assert.deepEqual(identity, {
    taskId: "task", subtaskId: "worker", round: 7, attemptId: "attempt-7", source: "continuation",
  });
});

test("does not close a tab when persisting the completion report fails", async () => {
  const harness = createCompletionHarness();
  harness.deps.markSubtaskRunFinished = () => { throw new Error("report persistence failed"); };

  await assert.rejects(finalizeLoopSubtaskRun({
    taskId: "task-1", round: 1, subtaskId: "subtask-1", runStatus: "end",
    assistantContent: "completed result", tabId: "subtask-tab-1",
  }, harness.deps), /report persistence failed/);

  assert.deepEqual(harness.calls, []);
});

test("only automatic completion can clean up after a replayed classic report", async t => {
  const logger = require("../../logger") as typeof import("../../logger");
  const diagnostics = t.mock.method(logger, "logError", async () => undefined);
  for (const source of ["continuation", "automatic"] as const) {
    const harness = createCompletionHarness();
    harness.deps.markSubtaskRunFinished = () => "replayed";
    const target = { tabId: "child-tab", cli: "codex" as const, sessionId: `replay-${source}` };
    const taskId = "replay-task";
    const subtaskId = "worker";
    const attemptId = "worker-attempt";
    loopSubtaskAutoCompactions.defer({
      taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: subtaskId, loopAttemptId: attemptId,
      displayPrompt: "continue", modelPrompt: "continue", contextTags: [],
    }, target, async () => { harness.calls.push("compact"); });

    const report = await finalizeLoopSubtaskRun({ taskId, subtaskId, round: 1, attemptId, source,
      runStatus: "end", assistantContent: "done", tabId: target.tabId }, harness.deps);
    await loopSubtaskAutoCompactions.wait(target.cli, target.sessionId);
    assert.equal(report, "replayed");
    assert.deepEqual(harness.calls, source === "automatic" ? ["close:child-tab", "log:child-tab", "compact"] : []);
  }
  assert.equal(diagnostics.mock.callCount(), 0);
});

test("manual completion waits for deferred tab cleanup while compaction stays in the background", async () => {
  const harness = createCompletionHarness();
  const taskId = "deferred-classic-task";
  const subtaskId = "worker";
  const target = { tabId: "child-tab", cli: "codex" as const, sessionId: "deferred-child-session" };
  let finishClose!: () => void;
  let finishCompaction!: () => void;
  const closeGate = new Promise<void>(resolve => { finishClose = resolve; });
  const compactionGate = new Promise<void>(resolve => { finishCompaction = resolve; });
  harness.deps.closeSubtaskTab = async () => { harness.calls.push("close"); await closeGate; };
  loopSubtaskAutoCompactions.defer({ taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: subtaskId,
    displayPrompt: "continue", modelPrompt: "continue", contextTags: [] }, target, () => compactionGate);
  let returned = false;
  const report = finalizeLoopSubtaskRun({ taskId, subtaskId, round: 1, source: "continuation", runStatus: "end",
    assistantContent: "done", tabId: target.tabId }, harness.deps).then(result => { returned = true; return result; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(harness.calls, ["mark:end", "close"]);
    assert.equal(returned, false);
    finishClose();
    assert.equal(await report, "committed");
    assert.deepEqual(harness.calls, ["mark:end", "close", "log:child-tab"]);
    assert.equal(loopSubtaskAutoCompactions.has(target.cli, target.sessionId), true);
  } finally {
    finishClose();
    finishCompaction();
    await loopSubtaskAutoCompactions.wait(target.cli, target.sessionId);
  }
});

test("records a diagnostic when a completed child could not be committed", async t => {
  const logger = require("../../logger") as typeof import("../../logger");
  const errors: Array<{ event: string; data: unknown }> = [];
  t.mock.method(logger, "logError", async (event: string, data: unknown) => { errors.push({ event, data }); });
  const harness = createCompletionHarness();
  harness.deps.markSubtaskRunFinished = (_taskId, _subtaskId, status) => {
    harness.calls.push(`mark:${status}`);
    return "unconfirmed";
  };

  await finalizeLoopSubtaskRun({
    taskId: "task-1", round: 3, subtaskId: "child-1", attemptId: "attempt-1",
    runStatus: "end", assistantContent: "completed result", tabId: "child-tab",
  }, harness.deps);
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(harness.calls, ["mark:end"]);
  assert.equal(errors[0]?.event, "loop-subtask-completion-unconfirmed");
  assert.deepEqual(errors[0]?.data, {
    taskId: "task-1", round: 3, subtaskId: "child-1", attemptId: "attempt-1", report: "unconfirmed",
  });
});

test("does not automatically close a successful Loop subtask without a tab id", async () => {
  const harness = createCompletionHarness();

  await finalizeLoopSubtaskRun({
    taskId: "task-1",
    round: 2,
    subtaskId: "subtask-1",
    runStatus: "end",
    assistantContent: "completed result",
    tabId: null,
  }, harness.deps);

  assert.deepEqual(harness.calls, ["mark:end"]);
});

test("关页准备或执行失败不影响经典 Loop 完成回报且不伪报关闭", async (t) => {
  const logger = require("../../logger") as typeof import("../../logger");
  const errors: Array<{ event: string; data: unknown }> = [];
  t.mock.method(logger, "logError", async (event: string, data: unknown) => { errors.push({ event, data }); });
  for (const phase of ["prepare", "close"] as const) {
    const harness = createCompletionHarness();
    const failure = () => { throw new Error(`受控 ${phase} 失败`); };
    if (phase === "prepare") harness.deps.prepareSubtaskTabClose = failure;
    else harness.deps.closeSubtaskTab = async () => failure();
    await finalizeLoopSubtaskRun({
      taskId: "task", subtaskId: "child", round: 1, runStatus: "end", assistantContent: "已完成", tabId: "child-tab",
    }, harness.deps);
    assert.deepEqual(harness.calls, ["mark:end"]);
  }
  assert.equal(errors.length, 2);
  assert.equal(errors.every((item) => item.event === "loop-subtask-tab-auto-close-error"), true);
});

test("does not automatically close stopped or failed Loop subtask tabs", async () => {
  const stopped = createCompletionHarness();
  const failed = createCompletionHarness();

  await finalizeLoopSubtaskRun({
    taskId: "task-1",
    round: 2,
    subtaskId: "subtask-stopped",
    runStatus: "stopped",
    assistantContent: null,
    tabId: "subtask-tab-stopped",
  }, stopped.deps);
  await finalizeLoopSubtaskRun({
    taskId: "task-1",
    round: 2,
    subtaskId: "subtask-failed",
    runStatus: "error",
    assistantContent: null,
    tabId: "subtask-tab-failed",
  }, failed.deps);

  assert.deepEqual(stopped.calls, ["mark:stopped"]);
  assert.deepEqual(failed.calls, ["mark:error"]);
});

test("starting a replacement parent controller requires all active children to finish", () => {
  const base = {
    status: "running" as const,
    activeSubtaskIds: ["subtask-1"],
    mainAiFailureCount: 0,
    mainAiFailureLimitReached: false,
  };

  assert.equal(shouldWakeLoopMainAfterSubtaskCompletion(base), false);
  assert.equal(shouldWakeLoopMainAfterSubtaskCompletion({ ...base, activeSubtaskIds: [] }), true);
  assert.equal(shouldWakeLoopMainAfterSubtaskCompletion({ ...base, activeSubtaskIds: [], status: "stopped" }), false);
  assert.equal(shouldWakeLoopMainAfterSubtaskCompletion({ ...base, activeSubtaskIds: [], mainAiFailureLimitReached: true }), false);
});

test("Loop/Loop+ 首次派发不等待，后续子任务按一秒间隔启动", () => {
  assert.equal(LOOP_SUBTASK_LAUNCH_INTERVAL_MS, 1000);
  assert.equal(getLoopSubtaskLaunchDelayMs(null, 1_000), 0);
  assert.equal(getLoopSubtaskLaunchDelayMs(1_000, 1_000), LOOP_SUBTASK_LAUNCH_INTERVAL_MS);
  assert.equal(getLoopSubtaskLaunchDelayMs(1_000, 1_400), 600);
  assert.equal(getLoopSubtaskLaunchDelayMs(1_000, 2_000), 0);
  assert.equal(getLoopSubtaskLaunchDelayMs(1_000, 2_500), 0);
});

test("uses the same completion lifecycle for automatic retries and manual subtask resumes", () => {
  const loopOrchestrationSource = fs.readFileSync(
    path.join(process.cwd(), "src", "extensionHost", "loopOrchestration.ts"),
    "utf8",
  );
  const promptRuntimeSource = fs.readFileSync(
    path.join(process.cwd(), "src", "extensionHost", "promptRunRuntime.ts"),
    "utf8",
  );
  const automaticRetrySource = extractAsyncFunctionSection(
    loopOrchestrationSource,
    "runLoopSubtasksBatchWithRetry",
    "markUndispatchedLoopSubtasksSkipped",
  );
  const automaticSubtaskEntrySource = extractAsyncFunctionSection(
    loopOrchestrationSource,
    "runLoopSubtaskWithRetry",
    "executeLoopSubtaskWithRetry",
  );
  const automaticSubtaskRetrySource = extractAsyncFunctionSection(
    loopOrchestrationSource,
    "executeLoopSubtaskWithRetry",
    "waitForLoopSubtaskLaunchDelay",
  );
  const manualResumeSource = extractAsyncFunctionSection(
    promptRuntimeSource,
    "maybeWakeLoopMainAfterSubtaskContinuation",
    "getLoopTargetSessionId",
  );

  assert.match(automaticSubtaskEntrySource, /executeLoopSubtaskWithRetry\(\{ \.\.\.options, signal \}, execution\)/);
  assert.match(automaticSubtaskRetrySource, /await finalizeLoopSubtaskRun\(\{[\s\S]*tabId: subtaskTarget\.tabId/);
  assert.match(automaticRetrySource, /markUndispatchedLoopSubtasksSkipped\(task, executionPlan\.groups\.slice\(groupIndex \+ 1\)\)/);
  assert.match(automaticRetrySource, /await waitForLoopSubtaskLaunchDelay\(launchDelayMs\)/);
  assert.match(automaticRetrySource, /const groupRuns: Array<Promise<LoopSubtaskRunResult>> = \[\]/);
  assert.match(automaticRetrySource, /const groupResults = await Promise\.all\(groupRuns\)/);
  assert.match(manualResumeSource, /await finalizeLoopSubtaskRun\(\{[\s\S]*tabId: subtaskTarget\?\.tabId \?\? null/);
  assert.match(manualResumeSource, /shouldWakeLoopMainAfterSubtaskCompletion\(latestTask\)/);
});

test("delegates only event_driven continuations to Loop+ and still wakes classic batches", () => {
  assert.equal(shouldDelegateSubtaskContinuationToLoopPlus({ schedulingMode: "event_driven" }), true);
  assert.equal(shouldDelegateSubtaskContinuationToLoopPlus({ schedulingMode: "classic" }), false);
  assert.equal(shouldDelegateSubtaskContinuationToLoopPlus({}), false);
  assert.equal(shouldDelegateSubtaskContinuationToLoopPlus(null), false);
  assert.equal(shouldWakeLoopMainAfterSubtaskCompletion({
    status: "running",
    activeSubtaskIds: ["other"],
    mainAiFailureCount: 0,
    mainAiFailureLimitReached: false,
  }), false);
});
