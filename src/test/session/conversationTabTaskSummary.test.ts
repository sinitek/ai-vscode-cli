import test = require("node:test");
import assert = require("node:assert/strict");
import { attachConversationTabLoopMemberTitle } from "../../extensionHost/sessionTabs";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { ChatMessage, ConversationTabSummary } from "../../webview/types";

test("keeps the same numbered Loop subtask title for live and restored tabs", () => {
  const task: Pick<LoopTaskRecord, "id" | "subTasks"> = {
    id: "loop-task",
    subTasks: [
      { id: "undispatched", title: "尚未派发", status: "pending" },
      { id: "active-subtask", title: "验证接口", status: "running",
        executionSession: { cli: "codex", sessionId: "native-session", configId: null } },
    ],
  };
  const summary: ConversationTabSummary = {
    id: "subtask-tab", cli: "codex", sessionId: "native-session", createdAt: 1,
    loopTaskRole: "subtask", loopTaskId: task.id,
  };
  const liveMessages: ChatMessage[] = [{
    id: "work-message", role: "user", content: "验证接口", taskRole: "subtask",
    loopTaskId: task.id, loopSubtaskId: "active-subtask", loopRound: 1,
  }];

  const liveTab = { ...summary, sessionId: "local-session" };
  const explicitTab = { ...liveTab, loopSubtaskId: "active-subtask" };
  assert.equal(attachConversationTabLoopMemberTitle(liveTab, task, liveMessages).taskSummary, "子任务 2：验证接口");
  assert.equal(attachConversationTabLoopMemberTitle(explicitTab, task, []).taskSummary, "子任务 2：验证接口");
  assert.equal(attachConversationTabLoopMemberTitle(summary, task, []).taskSummary, "子任务 2：验证接口");
  assert.equal(attachConversationTabLoopMemberTitle({ ...summary, cli: "claude" }, task, []).taskSummary, undefined);

  const mainTab = { ...summary, loopTaskRole: "main" as const, taskSummary: "实现接口" };
  assert.equal(attachConversationTabLoopMemberTitle(mainTab, task, []).taskSummary, "实现接口");
});
