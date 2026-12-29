import type { ChatMessage } from "./webview/types";
import { normalizeLoopTaskId, resolveLoopConversationTabContextFromMessages } from "./loopConversationPresentation";

export type LoopMainSessionIdentityRecoveryEvidence = {
  foreignTaskId?: string | null;
  idleProven?: boolean;
};

/** Evaluate Loop main-session identity from one stable message sequence. */
export function hasLoopMainSessionIdentityFromMessages(
  taskId: string,
  messages: readonly ChatMessage[],
  evidence: LoopMainSessionIdentityRecoveryEvidence = {},
): boolean {
  const context = resolveLoopConversationTabContextFromMessages(messages);
  if (context.taskRole === "main" && context.loopTaskId === taskId) return true;
  if (!evidence.foreignTaskId || evidence.foreignTaskId === taskId || evidence.idleProven !== true) return false;

  let laterControlIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message?.loopAsk && message?.taskRole === "main" && message.loopTaskId === evidence.foreignTaskId) {
      laterControlIndex = index;
      break;
    }
    if (message?.role === "user" && String(message.content || "").trim()) break;
  }
  return laterControlIndex > 0 && messages.slice(0, laterControlIndex)
    .some((message) => message.taskRole === "main" && message.loopTaskId === taskId);
}

/** Detect a later ordinary user turn that took ownership of the session. */
export function hasUnownedUserTurnAfterLoopMainFromMessages(
  taskId: string,
  messages: readonly ChatMessage[],
): boolean {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.loopAsk || message?.role !== "user" || !String(message.content || "").trim()) continue;
    lastUserIndex = index;
    break;
  }
  if (lastUserIndex < 1) return false;

  const latestUser = messages[lastUserIndex];
  if (latestUser.taskRole === "main" || latestUser.taskRole === "subtask" || normalizeLoopTaskId(latestUser.loopTaskId)) {
    return false;
  }
  for (let index = lastUserIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.loopAsk || message?.taskRole !== "main") continue;
    const loopTaskId = normalizeLoopTaskId(message.loopTaskId);
    if (loopTaskId) return loopTaskId === taskId;
  }
  return false;
}
