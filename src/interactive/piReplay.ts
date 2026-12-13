import type { PiRpcRecord } from "./piRpcClient";

export type PiToolTrace = { toolCallId: string; content: string };

const sensitivePiToolArgumentKey = /(?:api.?key|authorization|credential|password|secret|token|headers?)/i;
const bulkyPiToolArgumentKey = /^(?:content|data|diff|newText|oldText|patch|text)$/i;
const shellToolNames = new Set(["bash", "shell", "terminal"]);

function redactPiToolText(value: string, maxLength = 2000): string {
  return value
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/((?:api[-_]?key|token|secret|password)\s*(?:=|:)\s*)([^\s,;&]+)/gi, "$1[redacted]")
    .slice(0, maxLength);
}

function safePiToolArguments(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactPiToolText(value);
  if (!value || typeof value !== "object") return value;
  if (depth >= 5) return "[nested arguments omitted]";
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => safePiToolArguments(item, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !sensitivePiToolArgumentKey.test(key) && !bulkyPiToolArgumentKey.test(key))
    .slice(0, 30)
    .map(([key, item]) => [key, safePiToolArguments(item, depth + 1)]));
}

const PI_REPLAY_VALUE_MAX_BYTES = 6 * 1024;
const PI_REPLAY_SHELL_PREVIEW_BYTES = 512;
const PI_REPLAY_COLLECTION_MAX_ITEMS = 30;
const PI_REPLAY_TRUNCATION_MARKER = "…[truncated]";
const PI_REPLAY_OMITTED_ITEMS_MARKER = "[additional items omitted]";
const bulkyPiReplayValueKey = /^(?:content|data|diff|newText|oldText|output|patch|stderr|stdout|text)$/i;
type PiReplayBudget = { remainingBytes: number };

function safePiReplayValue(
  value: unknown,
  depth = 0,
  budget: PiReplayBudget = { remainingBytes: PI_REPLAY_VALUE_MAX_BYTES },
): unknown {
  if (typeof value === "string") {
    const safe = redactPiToolText(value, Number.POSITIVE_INFINITY);
    const serializedBytes = Buffer.byteLength(JSON.stringify(safe), "utf8");
    const availableBytes = Math.max(0, budget.remainingBytes);
    if (serializedBytes <= availableBytes) {
      budget.remainingBytes -= serializedBytes;
      return safe;
    }
    const markerBytes = Buffer.byteLength(JSON.stringify(PI_REPLAY_TRUNCATION_MARKER), "utf8");
    const textBudget = Math.max(0, availableBytes - markerBytes);
    let preview = "";
    let previewBytes = 0;
    for (const character of safe) {
      const characterBytes = Buffer.byteLength(JSON.stringify(character).slice(1, -1), "utf8");
      if (previewBytes + characterBytes > textBudget) break;
      preview += character;
      previewBytes += characterBytes;
    }
    budget.remainingBytes = 0;
    return `${preview}${PI_REPLAY_TRUNCATION_MARKER}`;
  }
  if (!value || typeof value !== "object") {
    budget.remainingBytes = Math.max(0, budget.remainingBytes - Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8"));
    return value;
  }
  if (depth >= 8 || budget.remainingBytes <= 0) return "[nested value omitted]";
  if (Array.isArray(value)) {
    const items = value.slice(0, PI_REPLAY_COLLECTION_MAX_ITEMS)
      .map((item) => safePiReplayValue(item, depth + 1, budget));
    budget.remainingBytes = Math.max(0, budget.remainingBytes - items.length - 2);
    if (value.length > items.length && budget.remainingBytes > PI_REPLAY_OMITTED_ITEMS_MARKER.length) {
      items.push(PI_REPLAY_OMITTED_ITEMS_MARKER);
      budget.remainingBytes -= PI_REPLAY_OMITTED_ITEMS_MARKER.length;
    }
    return items;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !sensitivePiToolArgumentKey.test(key))
    .sort(([left], [right]) => Number(bulkyPiReplayValueKey.test(left)) - Number(bulkyPiReplayValueKey.test(right)))
    .slice(0, PI_REPLAY_COLLECTION_MAX_ITEMS);
  const result: Record<string, unknown> = {};
  for (const [key, item] of entries) {
    const keyBytes = Buffer.byteLength(key, "utf8");
    if (budget.remainingBytes <= keyBytes + 4) break;
    result[key] = safePiReplayValue(item, depth + 1, budget);
    budget.remainingBytes = Math.max(0, budget.remainingBytes - keyBytes - 4);
  }
  if (Object.keys(value as Record<string, unknown>).length > entries.length
    && budget.remainingBytes > PI_REPLAY_OMITTED_ITEMS_MARKER.length + 8) {
    result._omitted = PI_REPLAY_OMITTED_ITEMS_MARKER;
  }
  budget.remainingBytes = Math.max(0, budget.remainingBytes - Object.keys(result).length - 2);
  return result;
}


function formatPiToolInstruction(toolName: string, args: unknown): string {
  const name = toolName.trim() || "tool";
  const safeArgs = safePiToolArguments(args);
  const record = safeArgs && typeof safeArgs === "object" && !Array.isArray(safeArgs)
    ? safeArgs as Record<string, unknown> : {};
  const command = record.command;
  if (shellToolNames.has(name.toLowerCase()) && typeof command === "string" && command.trim()) {
    return `exec ${redactPiToolText(command.trim())}`;
  }
  const serialized = JSON.stringify(safeArgs, null, 2);
  return serialized && serialized !== "{}"
    ? `tool: ${name}\nInput:\n${serialized.slice(0, 2000)}`
    : `tool: ${name}`;
}

export function projectPiToolInstruction(event: PiRpcRecord): PiToolTrace | undefined {
  if (event.type === "tool_execution_start") {
    const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
    if (!toolCallId) return undefined;
    return { toolCallId, content: formatPiToolInstruction(String(event.toolName ?? ""), event.args) };
  }
  if (event.type !== "message_update") return undefined;
  const update = event.assistantMessageEvent as PiRpcRecord | undefined;
  if (update?.type !== "toolcall_end") return undefined;
  const toolCall = update.toolCall as PiRpcRecord | undefined;
  const toolCallId = typeof toolCall?.id === "string" ? toolCall.id : "";
  if (!toolCallId) return undefined;
  return {
    toolCallId,
    content: formatPiToolInstruction(String(toolCall?.name ?? ""), toolCall?.arguments),
  };
}

export function projectPiToolCompletion(event: PiRpcRecord, instruction: string): PiToolTrace | undefined {
  if (event.type !== "tool_execution_end" || typeof event.toolCallId !== "string" || !event.toolCallId) {
    return undefined;
  }
  const duration = typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs >= 0
    ? `\nduration: ${Math.round(event.durationMs)} ms` : "";
  const status = event.isError === true ? "failed" : "completed";
  return {
    toolCallId: event.toolCallId,
    content: `${instruction}\nstatus: ${status}${duration}`,
  };
}

function asReplayRecord(value: unknown): PiRpcRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as PiRpcRecord : undefined;
}

function compactRepeatedToolResult(event: PiRpcRecord): PiRpcRecord | undefined {
  if (event.isError !== false || (event.toolName !== "read" && event.toolName !== "bash")) return undefined;
  const result = asReplayRecord(event.result);
  if (!result || result.isError === true || !Array.isArray(result.content) || result.content.length !== 1) return undefined;
  const block = asReplayRecord(result.content[0]);
  if (block?.type !== "text" || typeof block.text !== "string" || Object.keys(block).length !== 2) return undefined;
  const { content, structuredContent, ...metadata } = result;
  if (event.toolName === "read" && structuredContent === block.text) {
    return { ...metadata, outputOmitted: true };
  }
  const shell = asReplayRecord(structuredContent);
  if (event.toolName === "bash" && shell?.exit_code === 0 && shell.output === block.text) {
    return { ...metadata, structuredContent: {
      ...shell, output: safePiReplayValue(shell.output, 0, { remainingBytes: PI_REPLAY_SHELL_PREVIEW_BYTES }),
    } };
  }
  return undefined;
}

export function projectPiReplayEvent(event: PiRpcRecord): PiRpcRecord | undefined {
  switch (event.type) {
    case "message_end": {
      const message = event.message as PiRpcRecord | undefined;
      if (message?.role !== "assistant") return undefined;
      const content = (Array.isArray(message.content) ? message.content as PiRpcRecord[] : [])
        .filter((block) => block.type === "text")
        .map(({ type, text }) => ({ type, text }));
      if (!content.some((block) => typeof block.text === "string" && block.text.trim())
        && (message.stopReason === "toolUse" || message.stopReason === "stop")) return undefined;
      const { provider, model, stopReason, usage } = message;
      return { type: event.type, message: { role: "assistant", content, provider, model, stopReason, usage } };
    }
    case "tool_execution_start":
      return { ...event, args: safePiReplayValue(event.args) };
    case "tool_execution_end":
      return { ...event, result: safePiReplayValue(compactRepeatedToolResult(event) ?? event.result) };
    case "agent_start":
    case "agent_settled":
    case "auto_retry_start":
    case "auto_retry_end":
    case "compaction_start":
      return event;
    case "compaction_end": {
      const result = event.result as PiRpcRecord | undefined;
      const { type, reason, aborted, willRetry } = event;
      return { type, reason, aborted, willRetry, completed: result != null,
        tokensBefore: result?.tokensBefore, estimatedTokensAfter: result?.estimatedTokensAfter };
    }
    default:
      return undefined;
  }
}

const PI_REPLAY_TOOL_BATCH_TYPE = "tool_execution_batch";
const PI_REPLAY_TOOL_BATCH_MAX_EVENTS = 16;
const PI_REPLAY_TOOL_BATCH_MAX_BYTES = 32 * 1024;
const PI_REPLAY_TOOL_BATCH_DELAY_MS = 250;
const PI_REPLAY_TOOL_BATCH_OVERHEAD = Buffer.byteLength(JSON.stringify({ type: PI_REPLAY_TOOL_BATCH_TYPE, events: [] }));

function isBatchablePiToolEvent(event: PiRpcRecord): boolean {
  if (event.type === "tool_execution_start") return true;
  if (event.type !== "tool_execution_end" || event.isError !== false) return false;
  const result = asReplayRecord(event.result);
  const exitCode = asReplayRecord(result?.structuredContent)?.exit_code;
  return result?.isError !== true && !(typeof exitCode === "number" && exitCode !== 0);
}

export function createPiReplayStream(emit: (event: PiRpcRecord) => void) {
  let pending: PiRpcRecord[] = [];
  const pendingStarts = new Map<string, number>();
  let pendingBytes = PI_REPLAY_TOOL_BATCH_OVERHEAD;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const events = pending;
    pending = [];
    pendingStarts.clear();
    pendingBytes = PI_REPLAY_TOOL_BATCH_OVERHEAD;
    if (events.length === 1) emit(events[0]);
    else if (events.length > 1) emit({ type: PI_REPLAY_TOOL_BATCH_TYPE, events });
  };
  return {
    push(event: PiRpcRecord): void {
      const replay = projectPiReplayEvent(event);
      if (!replay) return;
      if (!isBatchablePiToolEvent(event)) {
        // Failures and non-tool events are standalone, in order with the buffered tools.
        flush();
        emit(replay);
        return;
      }
      const previousIndex = typeof replay.toolCallId === "string" ? pendingStarts.get(replay.toolCallId) : undefined;
      const previous = previousIndex === undefined ? undefined : pending[previousIndex];
      const merge = replay.type === "tool_execution_end" && previous?.type === "tool_execution_start"
        && typeof replay.toolCallId === "string" && !!replay.toolCallId && previous.toolCallId === replay.toolCallId
        && typeof replay.toolName === "string" && previous.toolName === replay.toolName;
      const next = merge ? { ...previous, ...replay } : replay;
      // Count the serialized bytes, including a conservative extra comma per event.
      const nextBytes = Buffer.byteLength(JSON.stringify(next)) + 1;
      const replacedBytes = merge ? Buffer.byteLength(JSON.stringify(previous)) + 1 : 0;
      if (pendingBytes - replacedBytes + nextBytes > PI_REPLAY_TOOL_BATCH_MAX_BYTES) {
        flush();
        // Keep oversized events standalone instead of making the whole JSON batch too large.
        emit(replay);
        return;
      }
      pendingBytes += nextBytes - replacedBytes;
      if (merge && previousIndex !== undefined) {
        pending[previousIndex] = next;
        pendingStarts.delete(String(replay.toolCallId));
      } else {
        const index = pending.push(next) - 1;
        if (replay.type === "tool_execution_start" && typeof replay.toolCallId === "string" && replay.toolCallId) {
          pendingStarts.set(replay.toolCallId, index);
        }
      }
      if (pending.length >= PI_REPLAY_TOOL_BATCH_MAX_EVENTS) flush();
      // Anchor to the first pending event so continuous activity never extends the wait.
      else if (!timer) {
        timer = setTimeout(flush, PI_REPLAY_TOOL_BATCH_DELAY_MS);
        timer.unref();
      }
    },
    flush,
  };
}
