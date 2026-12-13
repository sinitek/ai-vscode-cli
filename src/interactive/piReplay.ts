import type { PiRpcRecord } from "./piRpcClient";

export type PiToolTrace = { toolCallId: string; content: string };

const sensitivePiToolArgumentKey = /(?:api.?key|authorization|credential|password|secret|token|headers?)/i;
const bulkyPiToolArgumentKey = /^(?:content|data|diff|newText|oldText|patch|text)$/i;
const shellToolNames = new Set(["bash", "shell", "terminal"]);

function redactPiToolText(value: string): string {
  return value
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/((?:api[-_]?key|token|secret|password)\s*(?:=|:)\s*)([^\s,;&]+)/gi, "$1[redacted]")
    .slice(0, 2000);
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

function safePiReplayValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactPiToolText(value);
  if (!value || typeof value !== "object") return value;
  if (depth >= 8) return "[nested value omitted]";
  if (Array.isArray(value)) return value.map((item) => safePiReplayValue(item, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !sensitivePiToolArgumentKey.test(key))
    .map(([key, item]) => [key, safePiReplayValue(item, depth + 1)]));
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

export function projectPiReplayEvent(event: PiRpcRecord): PiRpcRecord | undefined {
  switch (event.type) {
    case "message_end": {
      const message = event.message as PiRpcRecord | undefined;
      if (message?.role !== "assistant") return undefined;
      const content = (Array.isArray(message.content) ? message.content as PiRpcRecord[] : [])
        .filter((block) => block.type === "text")
        .map(({ type, text }) => ({ type, text }));
      if (!content.length && message.stopReason === "toolUse") return undefined;
      const { provider, model, stopReason, usage } = message;
      return { type: event.type, message: { role: "assistant", content, provider, model, stopReason, usage } };
    }
    case "tool_execution_start":
      return { ...event, args: safePiReplayValue(event.args) };
    case "tool_execution_end":
      return { ...event, result: safePiReplayValue(event.result) };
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
