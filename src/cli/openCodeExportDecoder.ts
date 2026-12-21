type OpenCodeRecord = Record<string, unknown>;

export type OpenCodeExportDecodeResult = {
  records: Iterable<OpenCodeRecord>;
};

function readStringProperty(record: OpenCodeRecord, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return null;
}

function normalizeOpenCodeJsonType(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

function parseOpenCodeExportDocument(stdout: string): OpenCodeRecord | null {
  const start = stdout.indexOf("{");
  if (start < 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(stdout.slice(start)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const document = parsed as OpenCodeRecord;
    return Array.isArray(document.messages) ? document : null;
  } catch {
    return null;
  }
}

function readOpenCodeExportInfo(message: unknown): OpenCodeRecord | null {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return null;
  }
  const info = (message as OpenCodeRecord).info;
  return info && typeof info === "object" && !Array.isArray(info)
    ? info as OpenCodeRecord
    : null;
}

function readOpenCodeExportMessageId(message: unknown): string | null {
  return readStringProperty(readOpenCodeExportInfo(message) ?? {}, ["id", "messageID", "messageId"]);
}

function isOpenCodeExportAssistantMessage(message: unknown): boolean {
  return (readStringProperty(readOpenCodeExportInfo(message) ?? {}, ["role"]) ?? "").toLowerCase() === "assistant";
}

function openCodeExportAssistantHasStop(message: unknown): boolean {
  const info = readOpenCodeExportInfo(message);
  if (!info) {
    return false;
  }
  if ((readStringProperty(info, ["finish"]) ?? "").toLowerCase() === "stop") {
    return true;
  }
  const parts = Array.isArray((message as OpenCodeRecord).parts)
    ? (message as OpenCodeRecord).parts as unknown[]
    : [];
  return parts.some((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      return false;
    }
    const partRecord = part as OpenCodeRecord;
    const partType = normalizeOpenCodeJsonType(partRecord.type);
    return (partType === "step-finish" || partType === "step_finish")
      && (readStringProperty(partRecord, ["reason"]) ?? "").toLowerCase() === "stop";
  });
}

function openCodeExportAssistantVisibleText(message: unknown): string {
  const parts = Array.isArray((message as OpenCodeRecord).parts)
    ? (message as OpenCodeRecord).parts as unknown[]
    : [];
  return parts.flatMap((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      return [];
    }
    const partRecord = part as OpenCodeRecord;
    if (normalizeOpenCodeJsonType(partRecord.type) !== "text") {
      return [];
    }
    const text = readStringProperty(partRecord, ["text"]);
    return text ? [text] : [];
  }).join("");
}

function isOpenCodeExportStopAnswer(message: unknown): boolean {
  return openCodeExportAssistantHasStop(message) && openCodeExportAssistantVisibleText(message).trim().length > 0;
}

function selectOpenCodeExportAssistantMessage(
  messages: readonly unknown[],
  messageIds: readonly string[],
): unknown | null {
  if (messageIds.length === 0) {
    let onlyAssistant: unknown = null;
    for (const message of messages) {
      if (!isOpenCodeExportAssistantMessage(message)) {
        continue;
      }
      if (onlyAssistant !== null) {
        return null;
      }
      onlyAssistant = message;
    }
    return onlyAssistant;
  }

  const knownMessageIds = new Set(messageIds);
  let assistantCount = 0;
  let onlyAssistant: unknown = null;
  let lastKnownIndex = -1;
  let assistantIndex = 0;
  for (const message of messages) {
    if (!isOpenCodeExportAssistantMessage(message)) {
      continue;
    }
    assistantCount += 1;
    onlyAssistant = message;
    const messageId = readOpenCodeExportMessageId(message);
    if (messageId && knownMessageIds.has(messageId)) {
      lastKnownIndex = assistantIndex;
    }
    assistantIndex += 1;
  }
  if (lastKnownIndex < 0) {
    return assistantCount === 1 ? onlyAssistant : null;
  }

  let lastKnownStopAnswer: unknown | null = null;
  let laterStopAnswer: unknown | null = null;
  assistantIndex = 0;
  for (const message of messages) {
    if (!isOpenCodeExportAssistantMessage(message)) {
      continue;
    }
    const messageId = readOpenCodeExportMessageId(message);
    const isKnownMessage = Boolean(messageId && knownMessageIds.has(messageId));
    if (isKnownMessage && isOpenCodeExportStopAnswer(message)) {
      lastKnownStopAnswer = message;
    }
    if (
      lastKnownStopAnswer === null
      && laterStopAnswer === null
      && !isKnownMessage
      && assistantIndex > lastKnownIndex
      && isOpenCodeExportStopAnswer(message)
    ) {
      laterStopAnswer = message;
    }
    assistantIndex += 1;
  }
  return lastKnownStopAnswer ?? laterStopAnswer;
}

function* iterateOpenCodeExportRecords(message: unknown): IterableIterator<OpenCodeRecord> {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return;
  }
  const record = message as OpenCodeRecord;
  const info = readOpenCodeExportInfo(record) ?? {};
  const messageId = readStringProperty(info, ["id", "messageID", "messageId"]);
  const sessionId = readStringProperty(info, ["sessionID", "sessionId"]);
  const parts = Array.isArray(record.parts) ? record.parts : [];
  let sawStop = false;
  for (const part of parts) {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      continue;
    }
    const partRecord = part as OpenCodeRecord;
    const normalizedType = normalizeOpenCodeJsonType(partRecord.type);
    let eventType = "";
    if (normalizedType === "text") {
      eventType = "text";
    } else if (normalizedType === "reasoning") {
      eventType = "reasoning";
    } else if (normalizedType === "step-start" || normalizedType === "step_start") {
      eventType = "step_start";
    } else if (normalizedType === "step-finish" || normalizedType === "step_finish") {
      eventType = "step_finish";
    } else if (normalizedType === "tool" || normalizedType === "tool-use" || normalizedType === "tool_use") {
      eventType = "tool_use";
    } else {
      continue;
    }
    const partMessageId = readStringProperty(partRecord, ["messageID", "messageId"]) ?? messageId;
    const partSessionId = readStringProperty(partRecord, ["sessionID", "sessionId"]) ?? sessionId;
    if (eventType === "step_finish" && (readStringProperty(partRecord, ["reason"]) ?? "").toLowerCase() === "stop") {
      sawStop = true;
    }
    yield {
      type: eventType,
      sessionID: partSessionId,
      part: {
        ...partRecord,
        messageID: partMessageId,
        sessionID: partSessionId,
      },
    };
  }
  if (!sawStop && (readStringProperty(info, ["finish"]) ?? "").toLowerCase() === "stop" && messageId) {
    yield {
      type: "step_finish",
      sessionID: sessionId,
      part: {
        type: "step-finish",
        reason: "stop",
        messageID: messageId,
        sessionID: sessionId,
      },
    };
  }
}

export function decodeOpenCodeExport(
  stdout: string,
  messageIds: readonly string[] = [],
): OpenCodeExportDecodeResult | null {
  const document = parseOpenCodeExportDocument(stdout);
  if (!document) {
    return null;
  }
  const messages = Array.isArray(document.messages) ? document.messages : [];
  const selectedMessage = selectOpenCodeExportAssistantMessage(messages, messageIds);
  return {
    records: selectedMessage ? iterateOpenCodeExportRecords(selectedMessage) : [],
  };
}
