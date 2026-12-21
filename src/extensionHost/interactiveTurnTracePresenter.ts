import { normalizeRawStreamContent } from "../promptRunState";
import type { TraceMessageKind } from "../traceDisplay";
import type { InteractiveTurnAttemptPort } from "./interactiveTurnStrategy";

export type InteractiveTurnTracePresenterPort = Pick<InteractiveTurnAttemptPort,
  | "tabId"
  | "appendAssistantChunkForTab"
  | "appendTraceMessageForTab"
  | "appendTraceLog"
  | "appendDebugEvent"
  | "sendPanelMessage"
  | "createMessageId"
>;

export type InteractiveTurnTracePresenter = {
  onTrace(content: string, kind?: TraceMessageKind | "error", meta?: { toolCallId?: string }): void;
  onEvent(event: unknown): void;
};

/** Create once per prompt. The strategy supplies its live ownership/stop-flush predicate. */
export function createInteractiveTurnTracePresenter(
  port: InteractiveTurnTracePresenterPort,
  canEmitPresentation: () => boolean,
): InteractiveTurnTracePresenter {
  const toolMessageIds = new Map<string, string>();
  return {
    onTrace: (content, kind, meta) => {
      if (!canEmitPresentation()) {
        return;
      }
      if (kind === "thinking") {
        port.appendAssistantChunkForTab(content, "thinking");
        port.appendTraceLog(content);
        return;
      }
      let id: string | undefined;
      if (meta?.toolCallId) {
        id = toolMessageIds.get(meta.toolCallId) ?? port.createMessageId();
        toolMessageIds.set(meta.toolCallId, id);
      }
      port.appendTraceMessageForTab(content, undefined, { id, merge: false });
      port.appendTraceLog(content);
    },
    onEvent: (event) => {
      if (!canEmitPresentation()) {
        return;
      }
      const content = normalizeRawStreamContent(event);
      port.sendPanelMessage({
        type: "rawStreamDelta",
        content: content + (content.endsWith("\n") ? "" : "\n"),
        stream: "event",
        tabId: port.tabId,
      });
      port.appendDebugEvent(event);
    },
  };
}
