import test = require("node:test");
import assert = require("node:assert/strict");
import {
  buildLoopPeerProgressApiPromptLines,
  currentLoopPlusPeerAttempts,
  selectLoopPeerProgressForCurrentAttempts,
} from "../../loopPeerProgressPrompt";
import type { LoopPlusSchedulerSnapshot } from "../../loopPlusScheduler";

test("peer progress is selected only for the latest current attempt", () => {
  const progress = [
    { subtaskId: "worker-a", attemptId: "old", text: "旧执行状态", updatedAt: 1 },
    { subtaskId: "worker-a", attemptId: "current", text: "当前执行状态", updatedAt: 2 },
    { subtaskId: "worker-b", attemptId: "untracked", text: "没有当前 attempt", updatedAt: 3 },
  ];
  assert.deepEqual(selectLoopPeerProgressForCurrentAttempts(progress, new Map([["worker-a", "current"]])), [progress[1]]);
});

test("progress API prompt documents an optional read and never includes progress data", () => {
  assert.deepEqual(buildLoopPeerProgressApiPromptLines(null, "task-a"), []);
  const lines = buildLoopPeerProgressApiPromptLines("/extension/dist/loopPlusDecisionHelper.js", "task-a");
  const prompt = lines.join("\n");
  assert.match(prompt, /running-subtasks/u);
  assert.match(prompt, /"runningSubtasks"/u);
  assert.match(prompt, /没有运行中子任务时数组为空/u);
  assert.match(prompt, /loopMainDecisionHelper\.js/u);
  assert.match(prompt, /task-a/u);
  assert.match(prompt, /只有本轮确实需要了解子任务实时执行状态时才调用/u);
  assert.doesNotMatch(prompt, /当前执行状态/u);
});

test("Loop+ current attempt selection prefers active entries and latest registration", () => {
  const snapshot = {
    seenAttempts: [
      { subtaskId: "worker-a", attemptId: "old", disposition: "closed", outcome: "stopped" },
      { subtaskId: "worker-a", attemptId: "latest", disposition: "open" },
      { subtaskId: "worker-b", attemptId: "settled", disposition: "reviewed", outcome: "completed", acceptance: "passed" },
    ],
    pending: [{ subtaskId: "worker-b", attemptId: "pending", title: null, conflictGroup: null, writeFiles: [], state: "pending" }],
    running: [{ subtaskId: "worker-c", attemptId: "running", title: null, conflictGroup: null, writeFiles: [], state: "running" }],
  } as Pick<LoopPlusSchedulerSnapshot, "seenAttempts" | "pending" | "running">;
  assert.deepEqual([...currentLoopPlusPeerAttempts(snapshot)], [
    ["worker-a", "latest"], ["worker-b", "pending"], ["worker-c", "running"],
  ]);
});
