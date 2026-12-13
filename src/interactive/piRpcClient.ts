import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

export type PiRpcRecord = Record<string, unknown>;
export const PI_RPC_MAX_FRAME_BYTES = 16 * 1024 * 1024;
export type PiRpcChild = {
  stdin: { write(data: string): boolean; end(): unknown; once(event: "drain", listener: () => void): unknown; destroyed?: boolean; writableEnded?: boolean } | null;
  stdout: Readable | null;
  stderr: Readable | null;
  pid?: number;
  exitCode: number | null;
  signalCode?: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "spawn" | "error" | "exit" | "close", listener: (...args: unknown[]) => void): unknown;
  on(event: "error" | "exit" | "close", listener: (...args: unknown[]) => void): unknown;
};

export type PiRpcClientPorts = {
  child: PiRpcChild;
  requestTimeoutMs: number;
  maxFrameBytes?: number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  onEvent: (event: PiRpcRecord) => void;
  onFailure: (error: Error) => void;
};

type PendingRequest = {
  method: string;
  resolve: (value: PiRpcRecord) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class PiRpcTimeoutError extends Error {
  constructor(readonly method: string) {
    super(`Pi RPC ${method} timed out.`);
    this.name = "PiRpcTimeoutError";
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** Pi JSONL is LF framed. U+2028 and U+2029 are valid characters inside JSON. */
export class PiRpcClient {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";
  private bufferedBytes = 0;
  private readonly maxFrameBytes: number;
  private nextId = 1;
  private failed: Error | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;

  constructor(private readonly ports: PiRpcClientPorts) {
    this.setTimer = ports.setTimer ?? setTimeout;
    this.clearTimer = ports.clearTimer ?? clearTimeout;
    this.maxFrameBytes = ports.maxFrameBytes ?? PI_RPC_MAX_FRAME_BYTES;
    if (!Number.isSafeInteger(this.maxFrameBytes) || this.maxFrameBytes < 1) {
      throw new Error("Pi RPC frame limit must be a positive safe integer.");
    }
    const { child } = ports;
    if (!child.stdout) throw new Error("Pi RPC requires piped stdout.");
    if (!child.stdin) throw new Error("Pi RPC requires piped stdin.");
    child.stdout.on("data", (chunk: Buffer | string) => this.readChunk(chunk));
    child.stdout.on("end", () => this.finishStdout());
    child.stdout.on("error", (error: Error) => this.fail(error));
    // Drain diagnostics continuously, and never parse them as protocol records.
    child.stderr?.resume();
    child.on("error", (...args) => this.fail(asError(args[0])));
    child.on("exit", (...args) => this.fail(new Error(`Pi RPC process exited (code=${String(args[0])}, signal=${String(args[1])}).`)));
    child.on("close", (...args) => this.fail(new Error(`Pi RPC process closed (code=${String(args[0])}, signal=${String(args[1])}).`)));
  }

  request(method: string, params: PiRpcRecord = {}, timeoutMs = this.ports.requestTimeoutMs): Promise<PiRpcRecord> {
    if (this.failed) return Promise.reject(this.failed);
    const id = String(this.nextId++);
    const pending = {} as PendingRequest;
    const promise = new Promise<PiRpcRecord>((resolve, reject) => {
      pending.method = method;
      pending.resolve = resolve;
      pending.reject = reject;
      pending.timer = this.setTimer(() => {
        if (!this.pending.delete(id)) return;
        reject(new PiRpcTimeoutError(method));
      }, timeoutMs);
    });
    this.pending.set(id, pending);
    const line = `${JSON.stringify({ id, type: method, ...params })}\n`;
    this.writeChain = this.writeChain.then(async () => {
      if (this.failed || !this.pending.has(id)) return;
      const stdin = this.ports.child.stdin;
      if (!stdin || stdin.destroyed || stdin.writableEnded) throw new Error("Pi RPC stdin is closed.");
      if (!stdin.write(line)) await new Promise<void>((resolve, reject) => {
        const timer = this.setTimer(() => reject(new Error(`Pi RPC ${method} write timed out.`)), this.ports.requestTimeoutMs);
        stdin.once("drain", () => { this.clearTimer(timer); resolve(); });
      });
    }).catch((error: unknown) => this.fail(asError(error)));
    return promise;
  }

  dispose(error = new Error("Pi RPC client disposed.")): void {
    this.fail(error, false);
  }

  private readChunk(chunk: Buffer | string): void {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let start = 0;
    for (let newline = bytes.indexOf(0x0a, start); newline !== -1; newline = bytes.indexOf(0x0a, start)) {
      const segment = bytes.subarray(start, newline);
      const frameBytes = this.bufferedBytes + segment.length;
      if (frameBytes > this.maxFrameBytes) {
        this.fail(this.frameLimitError());
        return;
      }
      const line = this.buffer + this.decoder.write(segment);
      this.buffer = "";
      this.bufferedBytes = 0;
      start = newline + 1;
      this.readLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      if (this.failed) return;
    }
    const remainder = bytes.subarray(start);
    const frameBytes = this.bufferedBytes + remainder.length;
    if (frameBytes > this.maxFrameBytes) {
      this.fail(this.frameLimitError());
      return;
    }
    this.buffer += this.decoder.write(remainder);
    this.bufferedBytes = frameBytes;
  }

  private finishStdout(): void {
    this.buffer += this.decoder.end();
    if (this.bufferedBytes > this.maxFrameBytes) this.fail(this.frameLimitError());
    else if (this.buffer) this.readLine(this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer);
    this.buffer = "";
    this.bufferedBytes = 0;
    this.fail(new Error("Pi RPC stdout ended."));
  }

  private frameLimitError(): Error {
    return new Error(`Pi RPC JSONL frame exceeded ${this.maxFrameBytes} bytes.`);
  }

  private readLine(line: string): void {
    if (!line.trim()) return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch (error) {
      this.fail(new Error(`Invalid Pi RPC JSONL record: ${asError(error).message}`));
      return;
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      this.fail(new Error("Invalid Pi RPC JSONL record shape."));
      return;
    }
    const value = record as PiRpcRecord;
    if (value.type === "response" && typeof value.id === "string") {
      const pending = this.pending.get(value.id);
      if (!pending) return;
      if (value.command !== pending.method) {
        this.fail(new Error(`Pi RPC response command mismatch for ${pending.method}.`));
        return;
      }
      this.pending.delete(value.id);
      this.clearTimer(pending.timer);
      if (value.success !== true) {
        pending.reject(new Error(typeof value.error === "string" ? value.error : `Pi RPC ${pending.method} failed.`));
      } else {
        pending.resolve(value);
      }
      return;
    }
    try {
      this.ports.onEvent(value);
    } catch (error) {
      this.fail(asError(error));
    }
  }

  private fail(error: Error, notify = true): void {
    if (this.failed) return;
    this.failed = error;
    for (const pending of this.pending.values()) {
      this.clearTimer(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (notify) this.ports.onFailure(error);
  }
}
