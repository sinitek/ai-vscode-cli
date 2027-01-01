import test = require("node:test");
import assert = require("node:assert/strict");
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import { listRunningLoopSubtaskProgress } from "../../loopRunningSubtaskProgress";
import type { LoopPeerProgress } from "../../loopPeerCommunicationStore";

test("Classic Loop progress API returns only running attempts with matching progress", () => {
  const progress: LoopPeerProgress[] = [
    { subtaskId: "running", attemptId: "old", text: "旧进度", updatedAt: 1 },
    { subtaskId: "running", attemptId: "current", text: "当前进度", updatedAt: 2 },
    { subtaskId: "launching", attemptId: "launching-attempt", text: "启动中", updatedAt: 3 },
    { subtaskId: "finished", attemptId: "finished-attempt", text: "已完成", updatedAt: 4 },
  ];
  const result = listRunningLoopSubtaskProgress({
    id: "task-classic",
    status: "running",
    subTasks: [
      { id: "running", title: "正在执行", status: "running", classicAttemptId: "current", classicAttemptPhase: "running" },
      { id: "launching", title: "等待启动", status: "pending", classicAttemptId: "launching-attempt", classicAttemptPhase: "launching" },
      { id: "finished", title: "已结束", status: "completed" },
    ],
  }, progress);
  assert.deepEqual(result, [{
    subtaskId: "running", title: "正在执行", attemptId: "current",
    progress: { text: "当前进度", updatedAt: 2 },
  }]);
});

test("Loop+ progress API returns running scheduler entries and excludes pending or stale attempts", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const dispatched = scheduler.dispatch([
    { subtaskId: "running", attemptId: "current", title: "当前运行", writeFiles: ["src/a.ts"] },
    { subtaskId: "pending", attemptId: "pending-attempt", title: "等待启动", writeFiles: ["src/b.ts"] },
  ]);
  assert.equal(dispatched.started.length, 1);
  const result = listRunningLoopSubtaskProgress({
    id: "task-plus",
    status: "running",
    schedulingMode: "event_driven",
    loopPlus: scheduler.snapshot(),
    subTasks: [],
  }, [
    { subtaskId: "running", attemptId: "stale", text: "旧执行", updatedAt: 1 },
    { subtaskId: "running", attemptId: "current", text: "正在联调", updatedAt: 2 },
    { subtaskId: "pending", attemptId: "pending-attempt", text: "尚未启动", updatedAt: 3 },
  ]);
  assert.deepEqual(result, [{
    subtaskId: "running", title: "当前运行", attemptId: "current",
    progress: { text: "正在联调", updatedAt: 2 },
  }]);
});

test("progress API returns no running entries after the parent task stops", () => {
  const result = listRunningLoopSubtaskProgress({
    id: "task-stopped",
    status: "stopped",
    subTasks: [{ id: "running", title: "执行中", status: "running", classicAttemptId: "attempt", classicAttemptPhase: "running" }],
  }, [{ subtaskId: "running", attemptId: "attempt", text: "进度", updatedAt: 1 }]);
  assert.deepEqual(result, []);
});

test("running attempts remain listed with null progress when only stale progress exists", () => {
  const result = listRunningLoopSubtaskProgress({
    id: "task-no-current-progress",
    status: "running",
    subTasks: [{ id: "worker", title: "当前执行", status: "running", classicAttemptId: "current", classicAttemptPhase: "running" }],
  }, [{ subtaskId: "worker", attemptId: "retired", text: "历史进度", updatedAt: 1 }]);
  assert.deepEqual(result, [{
    subtaskId: "worker", title: "当前执行", attemptId: "current", progress: null,
  }]);
});

test("Classic Loop does not treat an inconsistent phase as a running member", () => {
  const result = listRunningLoopSubtaskProgress({
    id: "task-inconsistent-phase",
    status: "running",
    subTasks: [{ id: "worker", title: "已结束", status: "completed", classicAttemptId: "attempt", classicAttemptPhase: "running" }],
  }, [{ subtaskId: "worker", attemptId: "attempt", text: "旧状态", updatedAt: 1 }]);
  assert.deepEqual(result, []);
});
