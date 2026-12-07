import type { AcpRequestBroker } from "./acpRequestBroker";
import type { AcpJsonRpcMessage } from "./acpSessionProtocol";

type AcpParseResult<TMessage extends AcpJsonRpcMessage> =
  | { ok: true; message: TMessage }
  | { ok: false; reason: "empty" | "invalid"; error: string };

/** Shared inbound ACP frame routing; protocol policy remains with each runner. */
export async function dispatchAcpInbound(options: {
  lines: AsyncIterable<string>;
  parseLine: (line: string) => AcpParseResult<AcpJsonRpcMessage>;
  requestBroker: AcpRequestBroker;
  formatRpcError: (error: unknown) => Error;
  isClosed: () => boolean;
  onInvalidFrame: (error: string) => void;
  onReadError: (error: Error) => void;
  onUnexpectedEof: () => void;
  onServerRequest: (message: AcpJsonRpcMessage) => void | Promise<void>;
  onSessionUpdate: (message: AcpJsonRpcMessage) => void;
}): Promise<void> {
  try {
    for await (const line of options.lines) {
      if (options.isClosed()) {
        break;
      }
      const parsed = options.parseLine(line);
      if (!parsed.ok) {
        if (parsed.reason === "invalid") {
          options.onInvalidFrame(parsed.error);
        }
        continue;
      }

      const message = parsed.message;
      const hasId = message.id !== undefined && message.id !== null;
      const hasResponse = message.result !== undefined || message.error !== undefined;
      if (hasId && hasResponse) {
        // A response remains a response even when its ID is unknown, and takes
        // precedence over a coincidentally present method field.
        options.requestBroker.consumeResponse(message, options.formatRpcError);
        continue;
      }
      if (hasId && message.method) {
        // Permission callbacks may wait on user input. Keep later frames moving.
        void options.onServerRequest(message);
        continue;
      }
      if (message.method === "session/update") {
        options.onSessionUpdate(message);
      }
    }
    if (!options.isClosed()) {
      options.onUnexpectedEof();
    }
  } catch (error) {
    if (!options.isClosed()) {
      options.onReadError(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
