import type { LoopGroupChatBusinessProgress, LoopGroupChatPeerMessage } from "../loopGroupChat";
import type { LoopGroupChatPanelParticipant, LoopGroupChatPanelState } from "./loopGroupChatPanelTypes";
const MAX_PROGRESS_LENGTH = 160;

function isDisplayTime(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 8.64e15;
}

export function projectLoopPeerCommunication(
  state: LoopGroupChatPanelState,
  roster: readonly LoopGroupChatPanelParticipant[],
) {
  const members = new Map(roster.filter(member => member.role === "subtask")
    .map(member => [member.subtaskId ?? member.id, member]));
  const progressByMember = new Map<string, LoopGroupChatBusinessProgress>();
  const messagesById = new Map<string, LoopGroupChatPeerMessage>();
  const input = state.peerCommunication;
  const available = Boolean(input && state.task.workspaceKey && input.workspaceKey === state.task.workspaceKey
    && input.taskId === state.task.id && input.status === undefined
    && Array.isArray(input.progress) && Array.isArray(input.messages));
  if (input && available) {
    for (const item of input.progress) {
      if (!item || !members.has(item.subtaskId) || typeof item.attemptId !== "string" || !item.attemptId
        || members.get(item.subtaskId)?.executionAttemptId !== item.attemptId
        || !isDisplayTime(item.updatedAt) || typeof item.text !== "string") continue;
      const text = item.text.replace(/\s+/gu, " ").trim();
      if (!text || item.updatedAt < (progressByMember.get(item.subtaskId)?.updatedAt ?? 0)) continue;
      const characters = Array.from(text.slice(0, (MAX_PROGRESS_LENGTH + 1) * 2));
      progressByMember.set(item.subtaskId, {
        ...item,
        text: characters.length > MAX_PROGRESS_LENGTH ? characters.slice(0, MAX_PROGRESS_LENGTH).join("") + "…" : text,
      });
    }
    for (const message of input.messages) {
      if (!message || typeof message.id !== "string" || !message.id.trim() || messagesById.has(message.id)
        || !["question", "reply", "notify"].includes(message.kind) || !members.has(message.fromSubtaskId)
        || !Array.isArray(message.toSubtaskIds) || !message.toSubtaskIds.length
        || (message.kind !== "notify" && message.toSubtaskIds.length !== 1)
        || message.toSubtaskIds.some(id => !members.has(id) || id === message.fromSubtaskId)
        || typeof message.text !== "string" || !message.text.trim() || !isDisplayTime(message.createdAt)) continue;
      messagesById.set(message.id, message);
    }
  }
  return { available, members, progressByMember, messagesById };
}
