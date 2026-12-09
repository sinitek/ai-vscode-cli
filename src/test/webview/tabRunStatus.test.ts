import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  projectConversationTabRunningFlow,
  type ConversationTabRunningFlowCheck,
} from "../../conversationTabRunningFlow";
import { VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING } from "../../webview/viewContentScript/messageRendering";
import { createRunStatusHarness } from "./tabRunStatusHarness";

test("restored unfinished turns never inherit an earlier turn's completion summary", () => {
  const harness = createRunStatusHarness();
  const previousTurn = [
    { role: "user", content: "上一项任务" },
    { role: "system", content: "任务已完成，执行 00:10" },
  ];
  harness.hydrate("active", previousTurn);
  assert.equal(harness.runtime("active").lastRunStatusMessage, previousTurn[1].content);
  harness.hydrate("active", [...previousTurn,
    { role: "user", content: "继续下一项任务" },
    { role: "assistant", content: "仍在执行" },
  ]);
  assert.equal(harness.runtime("active").lastRunStatusMessage, "");
});

test("a new user message clears an earlier completion summary immediately", () => {
  const harness = createRunStatusHarness();
  harness.run("active", "end");
  harness.message("active", "appendMessage", "system", "任务已完成，执行 00:10");
  harness.message("active", "appendMessage", "user", "继续");
  assert.equal(harness.runtime("active").lastRunStatusMessage, "");
});

test("host reconciliation restores a live subtask without retaining a historical completion", () => {
  const harness = createRunStatusHarness();
  harness.setTabSummary("background", { loopTaskId: "parent", loopTaskRole: "subtask" });
  harness.hydrate("background", [{ role: "system", content: "任务已完成，执行 00:10" }]);
  harness.send({ type: "runningConversationTabsReconciled", tabs: [projectConversationTabRunningFlow({
    tabId: "background", loopTaskId: "parent", taskRole: "subtask", task: null, activeRun: { loopTaskId: "parent" },
  })] });
  assert.equal(harness.tabState("background").running, true);
  assert.equal(harness.runtime("background").lastRunStatus, "start");
  assert.equal(harness.runtime("background").lastRunStatusMessage, "");
});

test("host reconciliation restores a background main tab between CLI turns without selecting it", () => {
  const harness = createRunStatusHarness();
  const task = { id: "loop-task", status: "running" };
  const checks: ConversationTabRunningFlowCheck[] = [
    { tabId: "background", loopTaskId: task.id, task, taskRole: "main", hasLoopTaskOwner: true, activeRun: null },
    { tabId: "idle-subtask", task, taskRole: "subtask", hasLoopTaskOwner: true, activeRun: null },
  ];
  harness.setTabSummary("background", { loopTaskId: task.id, loopTaskRole: "main", loopTaskStatus: "stopped" });
  harness.setTabSummary("idle-subtask", { loopTaskId: task.id, loopTaskRole: "subtask" });
  const reconcile = () => harness.send({
    type: "runningConversationTabsReconciled",
    tabs: checks.map(projectConversationTabRunningFlow),
  });

  task.status = "stopped";
  reconcile();
  assert.equal(harness.tabState("background").running, false);
  task.status = "running";
  reconcile();
  assert.equal(harness.tabState("background").running, true);
  assert.equal(harness.tabState("active").running, false);
  assert.equal(harness.tabState("idle-subtask").running, false);

  harness.run("background", "start");
  harness.run("background", "end");
  assert.equal(harness.tabState("background").running, true);
  checks[0].task = null;
  reconcile();
  assert.equal(harness.tabState("background").running, true);
  assert.equal(harness.runtime("background").lastRunStatus, "end");
  assert.equal(harness.elements.stopRun.disabled, true);
  harness.activate("background");
  harness.run("background", "start");
  harness.run("background", "end");
  assert.equal(harness.elements.stopRun.disabled, false);

  checks[0].task = task;
  task.status = "completed";
  reconcile();
  assert.equal(harness.tabState("background").running, false);
  assert.equal(harness.elements.stopRun.disabled, true);
});

test("a delayed poll cannot stop a newer run but a fresh host push can", () => {
  const harness = createRunStatusHarness();
  harness.send({ type: "runStatus", tabId: "background", status: "start", startedAt: 200 });
  const stop = { type: "runningConversationTabsReconciled", tabs: [projectConversationTabRunningFlow({
    tabId: "background", task: null, activeRun: null,
  })] };
  harness.send({ ...stop, requestedAt: 100 });
  assert.equal(harness.tabState("background").running, true);
  harness.send(stop);
  assert.equal(harness.tabState("background").running, false);
});

test("a late parent projection cannot restart a tab rebound to a different task", () => {
  const harness = createRunStatusHarness();
  harness.setTabSummary("background", { loopTaskRole: "main", loopTaskId: "new", loopTaskRunning: false });
  harness.send({ type: "runningConversationTabsReconciled", tabs: [projectConversationTabRunningFlow({
    tabId: "background", loopTaskId: "old", taskRole: "main", hasLoopTaskOwner: true,
    task: null, activeRun: { loopTaskId: "old" },
  })] });
  assert.equal(harness.tabState("background").running, false);
});

test("a fresh main snapshot wins over an earlier idle check and missing message metadata", () => {
  const harness = createRunStatusHarness();
  const binding = { loopTaskId: "parent", loopTaskRole: "main" };
  harness.setTabSummary("background", { ...binding, loopTaskRunning: false });
  harness.send({ type: "runningConversationTabsReconciled", tabs: [projectConversationTabRunningFlow({
    tabId: "background", loopTaskId: binding.loopTaskId, taskRole: "main", task: null, activeRun: null,
  })] });
  harness.context.loopMetaByTabId.background = null;
  harness.setTabSummary("background", { ...binding, loopTaskRunning: true });
  assert.equal(harness.tabState("background").running, true);
  harness.setTabSummary("background", { ...binding, loopTaskRunning: false, loopTaskStatus: "running" });
  assert.equal(harness.tabState("background").running, false);
});

function createErrorSync() {
  const source = VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING;
  const start = source.indexOf("      function syncTabErrorFromMessage(");
  const end = source.indexOf("\n      function ", start + 1);
  assert.ok(start >= 0 && end > start);
  const tabs = new Map([
    ["active", { id: "active", running: true }],
    ["background", { id: "background", running: true }],
    ["idle", { id: "idle", running: false }],
  ]);
  const errored = new Set<string>();
  const sync = new Function(
    "isErrorMessage", "getConversationTabSummary", "isConversationTabRunning", "setTabErrored", "getConversationRuntimeState",
    `${source.slice(start, end)}; return syncTabErrorFromMessage;`,
  )(
    (message: { role?: string; error?: boolean } | null) => Boolean(message?.error),
    (tabId: string) => tabs.get(tabId) ?? null,
    (tab: { running: boolean } | null) => Boolean(tab?.running),
    (tabId: string, value: boolean) => { if (value) errored.add(tabId); else errored.delete(tabId); },
    () => null,
  ) as (tabId: string, message: unknown) => void;
  return { tabs, errored, sync };
}

test("intermediate trace and system errors do not fail active or background running tabs", () => {
  const { errored, sync } = createErrorSync();
  for (const tabId of ["active", "background"]) {
    for (const role of ["trace", "system"]) {
      sync(tabId, { role, error: true });
      assert.equal(errored.has(tabId), false);
    }
  }
});

for (const tabId of ["active", "background"]) {
  test(`successful ${tabId} tab ignores late error messages and retry notices`, () => {
    const harness = createRunStatusHarness();
    harness.run(tabId, "start");
    harness.run(tabId, "end");
    harness.message(tabId, "replaceMessage", "user", "历史用户消息元信息补齐");
    for (const type of ["appendMessage", "replaceMessage"]) {
      for (const role of ["trace", "system"]) {
        harness.message(tabId, type, role);
        assert.equal(harness.erroredTabIds.has(tabId), false, `${type}:${role}`);
      }
    }
    harness.send({ type: "traceSegment", tabId, content: "error: 迟到的流式错误" });
    assert.equal(harness.erroredTabIds.has(tabId), false);
    harness.message(tabId, "appendMessage", "system", "任务已中断，将在 1 秒后开始第 1 / 2 次自动重试。");
    assert.equal(harness.erroredTabIds.has(tabId), false);
  });
}

test("explicit errors still fail completed tabs and do not affect another tab", () => {
  const harness = createRunStatusHarness();
  harness.run("active", "end");
  harness.run("background", "end");
  harness.run("background", "error");
  assert.equal(harness.erroredTabIds.has("background"), true);
  assert.equal(harness.erroredTabIds.has("active"), false);
  harness.activate("background");
  harness.send({ type: "runStatus", status: "end" });
  harness.message("background");
  assert.equal(harness.erroredTabIds.has("background"), false);
});

test("a new user message or a reset releases the previous completion protection", () => {
  for (const tabId of ["active", "background"]) {
    for (const action of ["user", "reset", "prune"]) {
      const harness = createRunStatusHarness();
      harness.run(tabId, "end");
      if (action === "user") {
        harness.message(tabId, "appendMessage", "user", "开始下一项任务");
      } else if (action === "reset") {
        harness.reset(tabId);
      } else {
        harness.prune([]);
      }
      harness.message(tabId, "appendMessage", "system");
      assert.equal(harness.erroredTabIds.has(tabId), true, `${tabId}:${action}`);
    }
  }
});

test("stopping the next run does not retain an older success protection", () => {
  const harness = createRunStatusHarness();
  harness.run("active", "end");
  harness.run("active", "start");
  harness.run("active", "stopped");
  assert.equal(harness.erroredTabIds.has("active"), false);
  harness.message("active", "appendMessage", "system");
  assert.equal(harness.erroredTabIds.has("active"), true);
});

test("Vibe completion survives message hydration and clears when the next task starts", () => {
  const harness = createRunStatusHarness();
  const messages = [
    { role: "user", content: "上一项任务" },
    { role: "system", content: "任务已完成", vibeTaskCompleted: true },
  ];
  harness.hydrate("active", messages);
  assert.equal(harness.runtime("active").vibeTaskCompleted, true);

  harness.hydrate("active", [...messages, { role: "user", content: "下一项任务" }]);
  assert.equal(harness.runtime("active").vibeTaskCompleted, false);
  harness.send({ type: "appendMessage", tabId: "active", message: {
    role: "system", content: "失败", vibeTaskCompleted: true,
  } });
  assert.equal(harness.runtime("active").vibeTaskCompleted, true);
  harness.run("active", "start");
  assert.equal(harness.runtime("active").vibeTaskCompleted, false);
});

test("new runs clear old failures but later real failures remain visible", () => {
  const harness = createRunStatusHarness();
  harness.run("active", "end");
  harness.run("active", "start");
  harness.message("active");
  assert.equal(harness.erroredTabIds.has("active"), false);
  harness.run("active", "error");
  assert.equal(harness.erroredTabIds.has("active"), true);
  harness.run("active", "start");
  assert.equal(harness.erroredTabIds.has("active"), false);
});

test("an idle failure stays visible without letting unrelated or empty messages clear it", () => {
  const { errored, sync } = createErrorSync();
  sync("idle", { role: "system", error: true });
  assert.equal(errored.has("idle"), true);
  sync("idle", null);
  sync("idle", { role: "trace", error: false });
  assert.equal(errored.has("idle"), true);
  assert.equal(errored.has("active"), false);
});

for (const tabId of ["active", "background"]) {
  test(`completed ${tabId} tab preserves real compaction activity and rejects no new execution errors`, () => {
    const view = createRunStatusHarness();
    view.run("main-review", "start");
    view.run(tabId, "start");
    view.run(tabId, "end");
    view.send({ type: "appendMessage", tabId, message: {
      role: "system", content: "任务已完成", vibeTaskCompleted: true,
    } });
    const messagesBeforeCompaction = view.renderedMessages.length;
    view.send({ type: "contextTokenUsage", tabId, tokensInContextWindow: 1200,
      modelContextWindow: 8000, contextWindowSource: "zcode-projection" });
    const parent = JSON.stringify(view.tabState("main-review"));

    view.run(tabId, "start", "contextCompaction");
    assert.equal(view.runtime(tabId).vibeTaskCompleted, true);
    assert.deepEqual(view.tabState(tabId), {
      running: true, errored: false, activity: "contextCompaction", lastRunStatus: "start",
    });
    assert.equal(view.runtime(tabId).tokensInContextWindow, 1200, "compaction keeps the existing context counter");
    if (tabId === "active") {
      assert.equal(view.elements.runStatusText.textContent, "runStatusCompacting");
      assert.equal(view.elements.runStatusText.classes.has("compacting"), true);
    }
    // Exercise delayed message paths independently of the silent host's log-only failure path.
    for (const role of ["trace", "system"]) {
      view.message(tabId, "appendMessage", role, "error: CODEX_THREAD_HANDOFF_FAILED");
      view.message(tabId, "replaceMessage", role, "error: CODEX_THREAD_HANDOFF_FAILED");
      assert.equal(view.tabState(tabId).errored, false);
    }
    view.send({ type: "traceSegment", tabId, content: "error: CODEX_THREAD_HANDOFF_FAILED" });
    assert.equal(view.tabState(tabId).errored, false);
    view.run(tabId, "end");
    assert.equal(view.runtime(tabId).vibeTaskCompleted, true);
    assert.deepEqual(view.tabState(tabId), { running: false, errored: false, activity: "", lastRunStatus: "end" });
    for (const role of ["trace", "system"]) {
      view.message(tabId, "appendMessage", role, "error: late CODEX_THREAD_HANDOFF_FAILED");
      view.message(tabId, "replaceMessage", role, "error: late CODEX_THREAD_HANDOFF_FAILED");
    }
    view.send({ type: "traceSegment", tabId, content: "error: late CODEX_THREAD_HANDOFF_FAILED" });
    assert.equal(view.tabState(tabId).errored, false);
    assert.equal(JSON.stringify(view.tabState("main-review")), parent);
    if (tabId === "active") {
      assert.equal(view.elements.runStatusText.classes.has("compacting"), false);
      assert.equal(view.renderedTraces.length, 2, "error traces reach the active rendering port");
      assert.equal(view.renderedMessages.length - messagesBeforeCompaction, 4, "trace/system errors are delivered, not globally filtered");
    }

    view.message(tabId, "appendMessage", "user", "start a real new execution");
    assert.equal(view.runtime(tabId).vibeTaskCompleted, false);
    view.run(tabId, "start");
    assert.equal(view.runtime(tabId).tokensInContextWindow, null, "a normal run clears the old context counter");
    assert.equal(view.runtime(tabId).activeRunActivity, "");
    view.run(tabId, "error");
    assert.deepEqual(view.tabState(tabId), { running: false, errored: true, activity: "", lastRunStatus: "error" });
    view.message(tabId, "appendMessage", "system", "error: actual execution failure");
    assert.equal(view.tabState(tabId).errored, true);
    assert.equal(JSON.stringify(view.tabState("main-review")), parent);
  });
}
