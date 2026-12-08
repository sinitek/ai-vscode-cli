import type { LoopTaskRole, TaskRunRecord } from "../promptRunState";
import type { ChatMessage } from "../webview/types";

// Pure selection over the supplied snapshot. The adapter owns all I/O and handoffs.
export type LoopPlusInvocationBoundary = {
  messageIds: ReadonlySet<string>;
  runIds: ReadonlySet<string>;
  startedAt: number;
};

export type LoopPlusInvocationQuery = {
  taskId: string;
  round: number;
  role: LoopTaskRole;
  subtaskId?: string;
  displayPrompt: string;
  attemptId?: string;
};

export function selectLoopPlusInvocationRun(
  runs: readonly TaskRunRecord[],
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
): TaskRunRecord | null {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (!isInvocationRun(run, boundary, query)) {
      continue;
    }
    return run;
  }
  return null;
}

export function selectLoopPlusInvocationAssistant(
  messages: readonly ChatMessage[],
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
): string | null {
  if (!hasUsableInvocationWindow(run)) {
    return null;
  }
  const duplicates = duplicatedMessageIds(messages);
  const userAnchor = findInvocationUserAnchor(messages, boundary, query, run, duplicates);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (userAnchor !== null && index <= userAnchor) {
      break;
    }
    const message = messages[index];
    if (!isInvocationAssistant(message, boundary, query, run, duplicates)) {
      continue;
    }
    if (message.kind === "thinking" || message.subagentId) {
      continue;
    }
    return message.content;
  }
  return null;
}

export function selectLoopPlusContinuationDetail(
  messages: readonly ChatMessage[],
  run: TaskRunRecord | null,
  query: Omit<LoopPlusInvocationQuery, "displayPrompt">,
): string | null {
  if (
    !run
    || run.status !== "end"
    || !matchesInvocationIdentity(run, query)
  ) {
    return null;
  }
  return selectLoopPlusInvocationAssistant(messages, {
    messageIds: new Set<string>(),
    runIds: new Set<string>(),
    startedAt: run.startedAt,
  }, {
    ...query,
    displayPrompt: run.prompt,
  }, run);
}

type InvocationIdentity = Pick<TaskRunRecord, "loopTaskId" | "loopRound" | "taskRole" | "loopAttemptId" | "loopSubtaskId">;

function matchesInvocationIdentity(
  value: InvocationIdentity,
  query: Omit<LoopPlusInvocationQuery, "displayPrompt">,
): boolean {
  return value.loopTaskId === query.taskId
    && value.loopRound === query.round
    && value.taskRole === query.role
    && (query.attemptId === undefined || value.loopAttemptId === query.attemptId)
    && (query.role !== "subtask" || value.loopSubtaskId === query.subtaskId);
}

export function hasUsableInvocationWindow(run: TaskRunRecord): boolean {
  return Number.isFinite(run.startedAt)
    && Number.isFinite(run.endedAt)
    && run.endedAt >= run.startedAt;
}

export function isInvocationRun(
  run: TaskRunRecord,
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
): boolean {
  return hasUsableInvocationWindow(run)
    && !boundary.runIds.has(run.id)
    && run.startedAt >= boundary.startedAt
    && run.prompt === query.displayPrompt
    && matchesInvocationIdentity(run, query);
}

function invocationAssistantEarliestAt(boundary: LoopPlusInvocationBoundary, run: TaskRunRecord): number {
  return Math.max(boundary.startedAt, run.startedAt);
}

function isInvocationAssistant(
  message: ChatMessage,
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
  duplicates: ReadonlySet<string>,
): boolean {
  return message.role === "assistant"
    && !boundary.messageIds.has(message.id)
    && !duplicates.has(message.id)
    && typeof message.createdAt === "number"
    && Number.isFinite(message.createdAt)
    && message.createdAt >= invocationAssistantEarliestAt(boundary, run)
    && message.createdAt <= run.endedAt
    && matchesInvocationIdentity(message, query)
    && (query.role === "main" || Boolean(message.content.trim()));
}

function findInvocationUserAnchor(
  messages: readonly ChatMessage[],
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
  duplicates: ReadonlySet<string>,
): number | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isInvocationUserAnchor(message, boundary, query, run, duplicates)) {
      continue;
    }
    return index;
  }
  return null;
}

function isInvocationUserAnchor(
  message: ChatMessage,
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
  duplicates: ReadonlySet<string>,
): boolean {
  return message.role === "user"
    && !boundary.messageIds.has(message.id)
    && !duplicates.has(message.id)
    && typeof message.createdAt === "number"
    && Number.isFinite(message.createdAt)
    // A preloaded prompt can precede run.startedAt; assistants cannot.
    && message.createdAt >= boundary.startedAt
    && message.createdAt <= run.endedAt
    && message.content === query.displayPrompt
    && matchesInvocationIdentity(message, query);
}

function duplicatedMessageIds(messages: readonly ChatMessage[]): Set<string> {
  const counts = new Map<string, number>();
  const duplicates = new Set<string>();
  for (const message of messages) {
    const count = (counts.get(message.id) ?? 0) + 1;
    counts.set(message.id, count);
    if (count > 1) {
      duplicates.add(message.id);
    }
  }
  return duplicates;
}
