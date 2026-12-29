import test = require("node:test");
import assert = require("node:assert/strict");
import type { ChatMessage } from "../../webview/types";
import {
  hasLoopMainSessionIdentityFromMessages,
  hasUnownedUserTurnAfterLoopMainFromMessages,
} from "../../loopMainSessionRecovery";

const message = (overrides: Partial<ChatMessage>): ChatMessage => ({
  id: String(Math.random()), role: "system", content: "marker", ...overrides,
});

test("classic recovery identity follows the latest message order and preserves the original marker", () => {
  const taskId = "original-task";
  const newerTaskId = "newer-task";
  const messages = [
    message({ taskRole: "main", loopTaskId: taskId }),
    message({ taskRole: "main", loopTaskId: newerTaskId }),
  ];

  assert.equal(hasLoopMainSessionIdentityFromMessages(taskId, messages), false);
  assert.equal(hasLoopMainSessionIdentityFromMessages(taskId, messages, {
    foreignTaskId: newerTaskId,
    idleProven: true,
  }), true);
  assert.equal(hasLoopMainSessionIdentityFromMessages(taskId, messages, {
    foreignTaskId: newerTaskId,
    idleProven: false,
  }), false);
});

test("ordinary user-turn ownership is only detected after a main Loop marker", () => {
  const taskId = "original-task";
  const main = message({ taskRole: "main", loopTaskId: taskId });
  const ordinary = message({ role: "user", content: "继续检查当前进度" });

  assert.equal(hasUnownedUserTurnAfterLoopMainFromMessages(taskId, [main, ordinary]), true);
  assert.equal(hasUnownedUserTurnAfterLoopMainFromMessages(taskId, [main, message({
    role: "user", content: "Loop continuation", taskRole: "main", loopTaskId: taskId,
  })]), false);
  assert.equal(hasUnownedUserTurnAfterLoopMainFromMessages(taskId, [ordinary]), false);
});
