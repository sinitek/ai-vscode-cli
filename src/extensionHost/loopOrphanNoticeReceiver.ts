import type { LoopOrphanNotice } from "../loopOrphanNotice";
import type { LoopTaskRecord } from "../loopTaskStore";
import type { ChatMessage } from "../webview/types";

/** Shared production receiver. The durable message ID closes the append/ack
 * crash window; a repeated delivery retries wake without adding a message. */
export function createLoopOrphanNoticeReceiver(deps: {
  eligible: (task: LoopTaskRecord) => boolean;
  readMessages: (task: LoopTaskRecord) => ChatMessage[];
  persistMessages: (task: LoopTaskRecord, messages: ChatMessage[]) => void;
  wake: (task: LoopTaskRecord, notice: LoopOrphanNotice) => boolean | Promise<boolean>;
}) {
  return async (task: LoopTaskRecord, notice: LoopOrphanNotice): Promise<boolean> => {
    if (!deps.eligible(task) || (task.sessionId ?? null) !== notice.sessionId) return false;
    const messages = deps.readMessages(task);
    if (!messages.some(message => message.id === notice.key)) {
      deps.persistMessages(task, [...messages, { id: notice.key, role: "system", content: notice.text,
        createdAt: Date.now(), taskRole: "main", loopTaskId: task.id, merge: false }]);
      if (!deps.readMessages(task).some(message => message.id === notice.key)) return false;
    }
    if (!deps.eligible(task)) return false;
    return deps.wake(task, notice);
  };
}
