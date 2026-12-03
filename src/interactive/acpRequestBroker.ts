import type { AcpJsonRpcMessage } from "./acpSessionProtocol";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/** Correlates outbound ACP requests without depending on a runner's transport or policy. */
export class AcpRequestBroker {
  private readonly pending = new Map<string, PendingRequest>();
  private nextRequestId = 1;

  public allocateId(): number {
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    return id;
  }

  public request(write: (id: number) => void): Promise<unknown> {
    const id = this.allocateId();
    const key = this.requestKey(id);
    return new Promise((resolve, reject) => {
      this.pending.set(key, { resolve, reject });
      try {
        write(id);
      } catch (error) {
        this.pending.delete(key);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  public consumeResponse(
    message: AcpJsonRpcMessage,
    formatError: (error: unknown) => Error,
  ): boolean {
    if (message.id === undefined || message.id === null) {
      return false;
    }
    const key = this.requestKey(message.id);
    const pending = this.pending.get(key);
    if (!pending) {
      return false;
    }
    this.pending.delete(key);
    if (message.error !== undefined) {
      pending.reject(formatError(message.error));
    } else {
      pending.resolve(message.result);
    }
    return true;
  }

  public rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }

  public get pendingCount(): number {
    return this.pending.size;
  }

  private requestKey(id: unknown): string {
    return typeof id === "number" ? `#n:${id}` : `#s:${String(id)}`;
  }
}
