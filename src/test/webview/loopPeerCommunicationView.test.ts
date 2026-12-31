import test = require("node:test");
import assert = require("node:assert/strict");

import type { LoopGroupChatPeerCommunication, LoopGroupChatPeerMessage } from "../../loopGroupChat";
import type { LoopGroupChatPanelParticipant, LoopGroupChatPanelState } from "../../webview/loopGroupChatPanelTypes";
import { projectLoopPeerCommunication } from "../../webview/loopPeerCommunicationView";

const scope = { taskId: "task", workspaceKey: "workspace" };
const roster: LoopGroupChatPanelParticipant[] = [
  { id: "panel-api", subtaskId: "api", role: "subtask", title: "接口", status: "running", executionAttemptId: "attempt-2" },
  { id: "test", role: "subtask", title: "验证", status: "pending" },
  { id: "doc", role: "subtask", title: "文档", status: "running" },
  { id: "main", role: "main", title: "主任务", status: "running" },
];

function project(peerCommunication?: LoopGroupChatPeerCommunication, stateScope = scope) {
  return projectLoopPeerCommunication({
    task: { id: stateScope.taskId, workspaceKey: stateScope.workspaceKey },
    peerCommunication,
  } as LoopGroupChatPanelState, roster);
}

test("business progress uses the newest valid report for the current execution attempt", () => {
  const progress = [
    { subtaskId: "api", attemptId: "attempt-2", text: "接口已实现，\n正在验证回滚", updatedAt: 20 },
    { subtaskId: "api", attemptId: "attempt-2", text: "过期进度", updatedAt: 10 },
    { subtaskId: "api", attemptId: "attempt-1", text: "上一尝试", updatedAt: 200 },
    { subtaskId: "api", attemptId: "attempt-2", text: "   ", updatedAt: 21 },
    { subtaskId: "api", attemptId: "attempt-2", text: "无效时间", updatedAt: Infinity },
    { subtaskId: "test", attemptId: "attempt-2", text: "未有尝试", updatedAt: 22 },
  ];
  const view = project({ ...scope, progress, messages: [] });
  assert.deepEqual([...view.progressByMember.keys()], ["api"]);
  assert.equal(view.progressByMember.get("api")?.text, "接口已实现， 正在验证回滚");
  const bounded = project({ ...scope, progress: [{ ...progress[0], text: "😀".repeat(250) }], messages: [] });
  assert.equal(bounded.progressByMember.get("api")?.text, "😀".repeat(160) + "…");
});

test("peer view isolates workspace and task and ignores malformed or duplicate messages", () => {
  const question: LoopGroupChatPeerMessage = { id: "question", kind: "question", fromSubtaskId: "api",
    toSubtaskIds: ["test"], createdAt: 11, text: "请问接口返回值？" };
  const notify: LoopGroupChatPeerMessage = { ...question, id: "notice", kind: "notify", toSubtaskIds: ["test", "doc"] };
  const snapshot = { ...scope, progress: [], messages: [
    question, notify, { ...question, text: "重复" },
    { ...question, id: "main", toSubtaskIds: ["main"] },
    { ...question, id: "self", toSubtaskIds: ["api"] },
    { ...question, id: "out-of-range", createdAt: Number.MAX_SAFE_INTEGER },
    { ...question, id: "malformed", kind: "constructor" },
    null,
  ] as LoopGroupChatPeerMessage[] };
  assert.deepEqual([...project(snapshot).messagesById.values()], [question, notify]);
  for (const stateScope of [{ ...scope, taskId: "other" }, { ...scope, workspaceKey: "other" }]) {
    const view = project(snapshot, stateScope);
    assert.equal(view.available, false);
    assert.equal(view.messagesById.size, 0);
  }
  assert.equal(project().available, false);
  assert.equal(project({ ...snapshot, status: "unavailable" }).available, false);
  assert.equal(project({ ...snapshot, messages: [] }).available, true);
});
