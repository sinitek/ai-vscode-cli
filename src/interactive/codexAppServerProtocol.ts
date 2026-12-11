import { normalizeCodexExecItemType } from "./codexAppServerEvents";
import { sanitizeCodexReasoningContent } from "../codexReasoningContent";

export type JsonRpcError = {
  code: number;
  message: string;
};

export type JsonRpcResolution = {
  result?: unknown;
  error?: JsonRpcError;
};

export type CodexTodoListItem = {
  text: string;
  done: boolean;
};

function normalizeTodoStatus(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function readTodoDoneFromStatus(value: unknown): boolean | null {
  const status = normalizeTodoStatus(value);
  if (!status) {
    return null;
  }
  if (["x", "done", "completed", "complete", "finished", "success", "succeeded"].includes(status)) {
    return true;
  }
  if (["完成", "已完成"].includes(status)) {
    return true;
  }
  if (["pending", "in_progress", "todo", "to_do", "not_started", "open", "running"].includes(status)) {
    return false;
  }
  if (["待办", "进行中", "处理中", "未开始"].includes(status)) {
    return false;
  }
  return null;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function extractCodexAgentMessageText(rawItem: unknown): string {
  const item = rawItem && typeof rawItem === "object" && !Array.isArray(rawItem)
    ? rawItem as Record<string, unknown>
    : {};
  if (typeof item.text === "string" && item.text) {
    return item.text;
  }
  if (typeof item.message === "string" && item.message) {
    return item.message;
  }
  if (!Array.isArray(item.content)) {
    return "";
  }
  return item.content
    .map((entry) => {
      if (typeof entry === "string") {
        return entry;
      }
      if (!entry || typeof entry !== "object") {
        return "";
      }
      const record = entry as Record<string, unknown>;
      return typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

export function extractDelta(previous: string, next: string): string {
  if (!next) {
    return "";
  }
  if (!previous) {
    return next;
  }
  if (next.startsWith(previous)) {
    return next.slice(previous.length);
  }
  const max = Math.min(previous.length, next.length);
  let index = 0;
  for (; index < max; index += 1) {
    if (previous.charCodeAt(index) !== next.charCodeAt(index)) {
      break;
    }
  }
  return next.slice(index);
}

export function codexAssistantItemIdentity(threadId: unknown, turnId: unknown, itemId: unknown): string {
  const normalizedItemId = String(itemId || "").trim();
  if (!normalizedItemId) return "";
  return JSON.stringify([
    String(threadId || "").trim(),
    String(turnId || "").trim(),
    normalizedItemId,
  ]);
}

function collectReasoningFragments(value: unknown, output: string[]): void {
  if (typeof value === "string") {
    const normalized = value.trim();
    if (normalized) {
      output.push(normalized);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectReasoningFragments(item, output));
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }
  const record = value as Record<string, unknown>;
  ["text", "summary", "summary_text", "summaryText", "content", "title"].forEach((key) => {
    if (key in record) {
      collectReasoningFragments(record[key], output);
    }
  });
}

export function extractReasoningText(item: Record<string, unknown>): string {
  const fragments: string[] = [];
  collectReasoningFragments(item.text, fragments);
  collectReasoningFragments(item.summary, fragments);
  collectReasoningFragments(item.summary_text, fragments);
  collectReasoningFragments(item.summaryText, fragments);
  collectReasoningFragments(item.content, fragments);
  if (!fragments.length) {
    return "";
  }
  const sanitizedFragments = fragments
    .map((value) => sanitizeCodexReasoningContent(value))
    .filter(Boolean);
  return sanitizedFragments
    .filter((value, index) => sanitizedFragments.indexOf(value) === index)
    .join("\n")
    .trim();
}

export function normalizeTodoListItems(items: unknown[]): CodexTodoListItem[] {
  return items
    .map((item) => {
      const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const text = typeof record.text === "string"
        ? record.text.trim()
        : typeof record.step === "string"
          ? record.step.trim()
          : typeof record.content === "string"
            ? record.content.trim()
            : "";
      if (!text) {
        return null;
      }
      const doneFromStatus = readTodoDoneFromStatus(record.status);
      const done = typeof record.done === "boolean"
        ? record.done
        : typeof record.completed === "boolean"
          ? record.completed
          : doneFromStatus === null
            ? false
            : doneFromStatus;
      return { text, done };
    })
    .filter((item): item is CodexTodoListItem => Boolean(item));
}

function isPrimaryThreadEvent(eventThreadId: unknown, primaryThreadId?: string | null): boolean {
  const normalizedEventThreadId = String(eventThreadId || "").trim();
  const normalizedPrimaryThreadId = String(primaryThreadId || "").trim();
  return !normalizedEventThreadId || !normalizedPrimaryThreadId || normalizedEventThreadId === normalizedPrimaryThreadId;
}

export function extractTaskListItemsFromForwardedCodexEvent(
  event: unknown,
  primaryThreadId?: string | null,
): CodexTodoListItem[] {
  const record = event && typeof event === "object"
    ? event as Record<string, unknown>
    : {};
  const type = String(record.type || "").trim();
  if (type === "turn.plan.updated") {
    if (!isPrimaryThreadEvent(record.threadId, primaryThreadId)) {
      return [];
    }
    return Array.isArray(record.plan) ? normalizeTodoListItems(record.plan) : [];
  }
  if (type !== "item.completed") {
    return [];
  }
  const item = record.item && typeof record.item === "object"
    ? record.item as Record<string, unknown>
    : {};
  const itemType = normalizeRawEventItemType(item.type);
  if (itemType !== "todo_list") {
    return [];
  }
  return Array.isArray(item.items) ? normalizeTodoListItems(item.items) : [];
}

export function extractItemErrorMessage(item: Record<string, unknown>): string {
  const error = item.error;
  if (typeof error === "string") {
    return error.trim();
  }
  if (error && typeof error === "object") {
    const details = error as Record<string, unknown>;
    const preferred = String(details.message || details.detail || details.reason || "").trim();
    if (preferred) {
      return preferred;
    }
    return safeStringify(details);
  }
  return "";
}

function toExecLikeWebSearchAction(action: unknown): unknown {
  if (!action || typeof action !== "object") {
    return action;
  }
  const normalized = action as Record<string, unknown>;
  const type = String(normalized.type || "").trim();
  if (type === "openPage") {
    return { type: "open_page", url: normalized.url ?? null };
  }
  if (type === "findInPage") {
    return { type: "find_in_page", url: normalized.url ?? null, pattern: normalized.pattern ?? null };
  }
  if (!type) {
    return normalized;
  }
  return {
    ...normalized,
    type: type === "other" ? "other" : "search",
  };
}

function toExecLikeItemType(type: unknown): string {
  return normalizeCodexExecItemType(type);
}

export function toExecLikeItem(item: unknown): Record<string, unknown> {
  const normalized = item && typeof item === "object"
    ? { ...(item as Record<string, unknown>) }
    : {};
  normalized.type = toExecLikeItemType(normalized.type);
  if (normalized.action) {
    normalized.action = toExecLikeWebSearchAction(normalized.action);
  }
  if (typeof normalized.aggregated_output === "undefined" && typeof normalized.aggregatedOutput !== "undefined") {
    normalized.aggregated_output = normalized.aggregatedOutput;
  }
  if (typeof normalized.exit_code === "undefined" && typeof normalized.exitCode !== "undefined") {
    normalized.exit_code = normalized.exitCode;
  }
  if (typeof normalized.duration_ms === "undefined" && typeof normalized.durationMs !== "undefined") {
    normalized.duration_ms = normalized.durationMs;
  }
  if (!normalized.error || typeof normalized.error !== "string") {
    const extractedError = extractItemErrorMessage(normalized);
    if (extractedError) {
      normalized.error = extractedError;
    }
  }
  return normalized;
}

export function shouldSuppressRawEvent(method: string): boolean {
  const normalized = method.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return normalized.endsWith("/delta") || normalized.endsWith("delta");
}

function normalizeRawEventItemType(type: unknown): string {
  return toExecLikeItemType(type).trim().toLowerCase();
}

function normalizeForwardedItem(rawItem: unknown): Record<string, unknown> {
  const item = toExecLikeItem(rawItem);
  const itemType = normalizeRawEventItemType(item.type);
  if (itemType === "reasoning") {
    const text = extractReasoningText(item);
    if (text) {
      item.text = text;
    }
  }
  return item;
}

export function buildForwardedRawEvent(message: Record<string, unknown>): Record<string, unknown> | null {
  const method = String(message.method || "").trim();
  if (!method || shouldSuppressRawEvent(method)) {
    return null;
  }

  if (method.startsWith("codex/event/")) {
    return null;
  }

  const params = message.params && typeof message.params === "object"
    ? message.params as Record<string, unknown>
    : {};

  if (method === "thread/started") {
    const thread = params.thread && typeof params.thread === "object"
      ? params.thread as Record<string, unknown>
      : {};
    const threadId = String(thread.id || "").trim();
    return threadId ? { type: "thread.started", thread_id: threadId } : { type: "thread.started" };
  }

  if (method === "turn/plan/updated") {
    return {
      type: "turn.plan.updated",
      turnId: String(params.turnId || "").trim(),
      threadId: String(params.threadId || "").trim(),
      explanation: params.explanation ?? null,
      plan: Array.isArray(params.plan) ? params.plan : [],
    };
  }

  if (method === "turn/completed") {
    const turn = params.turn && typeof params.turn === "object"
      ? params.turn as Record<string, unknown>
      : {};
    return {
      type: "turn.completed",
      status: String(turn.status || "").trim() || "completed",
      usage: turn.tokenUsage ?? params.tokenUsage ?? null,
    };
  }

  if (method === "error") {
    const msg = String(params.message || "").trim();
    if (!msg) {
      return null;
    }
    return { type: "error", message: msg };
  }

  if (method === "rawResponseItem/completed") {
    const rawItem = params.item && typeof params.item === "object"
      ? params.item as Record<string, unknown>
      : {};
    return {
      type: "raw_response_item.completed",
      item: rawItem,
    };
  }

  if (method !== "item/started" && method !== "item/completed") {
    return null;
  }

  const rawItem = params.item && typeof params.item === "object"
    ? params.item as Record<string, unknown>
    : {};
  const item = normalizeForwardedItem(rawItem);
  const itemType = normalizeRawEventItemType(item.type);

  const allowStarted = itemType === "command_execution"
    || itemType === "mcp_tool_call"
    || itemType === "web_search"
    || itemType === "file_change"
    || itemType === "todo_list"
    || itemType === "collab_agent_tool_call";
  const allowCompleted = itemType === "reasoning"
    || itemType === "agent_message"
    || itemType === "command_execution"
    || itemType === "mcp_tool_call"
    || itemType === "web_search"
    || itemType === "file_change"
    || itemType === "todo_list"
    || itemType === "error"
    || itemType === "collab_agent_tool_call"
    || itemType === "dynamic_tool_call";

  if (method === "item/started" && !allowStarted) {
    return null;
  }
  if (method === "item/completed" && !allowCompleted) {
    return null;
  }

  return {
    type: method === "item/started" ? "item.started" : "item.completed",
    item,
  };
}

export function buildTurnFailureMessage(params: unknown, fallbackMessage: string): string {
  const turn = params && typeof params === "object"
    ? (params as Record<string, unknown>).turn as Record<string, unknown> | undefined
    : undefined;
  const error = turn?.error && typeof turn.error === "object"
    ? turn.error as Record<string, unknown>
    : undefined;
  const preferred = String(error?.message || error?.additionalDetails || "").trim();
  return preferred || fallbackMessage;
}

export function buildAppServerRequestResolution(method: string, unsupportedMessage: string): JsonRpcResolution {
  switch (method) {
    case "item/commandExecution/requestApproval":
      return { result: { decision: "decline" } };
    case "item/fileChange/requestApproval":
      return { result: { decision: "decline" } };
    case "item/permissions/requestApproval":
      return { result: { permissions: {}, scope: "turn" } };
    case "item/tool/requestUserInput":
      return { result: { answers: {} } };
    case "mcpServer/elicitation/request":
      return { result: { action: "cancel", content: null, _meta: null } };
    case "applyPatchApproval":
      return { result: { decision: "denied" } };
    case "execCommandApproval":
      return { result: { decision: "denied" } };
    default:
      return {
        error: {
          code: -32601,
          message: unsupportedMessage,
        },
      };
  }
}
