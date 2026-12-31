import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { performance } from "node:perf_hooks";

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
  onLifecycle?: (event: PiPromptLifecycleEvent) => void;
};

export type PiPromptLifecycleEvent = {
  method: "prompt" | "compact" | "unknown";
  phase: "written" | "ack" | "timeout" | "late-response" | "unmatched-response" | "command-mismatch"
    | "event" | "agent-settled" | "settled" | "process-exit" | "process-error" | "rpc-failure";
  correlationId?: string;
  elapsedMs?: number;
  lastStopElapsedMs?: number;
  disposition?: "started" | "handled" | "invalid";
  reason?: "manual" | "threshold" | "overflow" | "unknown";
  result?: "started" | "success" | "aborted" | "error" | "missing-result";
  stopReason?: "stop" | "aborted" | "error" | "length" | "toolUse" | "unknown";
  errorKind?: "timeout" | "rpc-rejected" | "process-error" | "stdout-ended" | "stdout-error" | "stdin-write"
    | "invalid-frame" | "frame-limit" | "busy";
  exitCode?: number;
  signal?: string;
  aborted?: boolean;
  teardownStarted?: boolean;
};

export type PiPromptRequestTrace = { correlationId: string; startedAt: number };

type PendingRequest = {
  method: string;
  resolve: (value: PiRpcRecord) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  trace?: PiPromptRequestTrace;
};

export function readPiPromptDisposition(response: PiRpcRecord): "started" | "handled" | "invalid" {
  // Current Pi RPC returns an acknowledgement-only success response after
  // prompt preflight. Older Pi versions included data.disposition, so keep
  // accepting both shapes while treating the official no-data success as an
  // admitted, running prompt.
  if (response.command === "prompt" && response.success === true && response.data === undefined) return "started";
  const disposition = (response.data as PiRpcRecord | undefined)?.disposition;
  return disposition === "started" || disposition === "handled" ? disposition : "invalid";
}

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
  private timedOutPrompt?: PiPromptRequestTrace & { id: string };
  private traceUnmatchedPrompt = false;
  private reportedExit = false;
  private reportedProcessError = false;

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
    child.stdout.on("error", (error: Error) => this.fail(error, true, "stdout-error"));
    // Drain diagnostics continuously, and never parse them as protocol records.
    child.stderr?.resume();
    child.on("error", (...args) => {
      if (!this.reportedProcessError) {
        this.reportedProcessError = true;
        this.reportLifecycle({ method: "unknown", phase: "process-error", errorKind: "process-error" });
      }
      this.fail(asError(args[0]));
    });
    child.on("exit", (code, signal) => this.processEnded("exited", code, signal));
    child.on("close", (code, signal) => this.processEnded("closed", code, signal));
  }

  request(method: string, params: PiRpcRecord = {}, timeoutMs = this.ports.requestTimeoutMs, trace?: PiPromptRequestTrace): Promise<PiRpcRecord> {
    if (this.failed) return Promise.reject(this.failed);
    const id = String(this.nextId++);
    const pending = {} as PendingRequest;
    const promise = new Promise<PiRpcRecord>((resolve, reject) => {
      pending.method = method;
      if (method === "prompt" && trace) {
        pending.trace = trace;
        this.traceUnmatchedPrompt = true;
      }
      pending.resolve = resolve;
      pending.reject = reject;
      pending.timer = this.setTimer(() => {
        if (!this.pending.delete(id)) return;
        if (pending.trace) {
          this.timedOutPrompt = { id, ...pending.trace };
          this.reportPromptResponse(pending.trace, "timeout", { errorKind: "timeout" });
        }
        reject(new PiRpcTimeoutError(method));
      }, timeoutMs);
    });
    this.pending.set(id, pending);
    const line = `${JSON.stringify({ id, type: method, ...params })}\n`;
    this.writeChain = this.writeChain.then(async () => {
      if (this.failed || !this.pending.has(id)) return;
      const stdin = this.ports.child.stdin;
      if (!stdin || stdin.destroyed || stdin.writableEnded) throw new Error("Pi RPC stdin is closed.");
      // Record the write invocation before entering the stream. A reply may arrive
      // before drain, and this does not establish that Pi read the request.
      if (pending.trace) this.reportPromptResponse(pending.trace, "written");
      if (!stdin.write(line)) await new Promise<void>((resolve, reject) => {
        const timer = this.setTimer(() => reject(new Error(`Pi RPC ${method} write timed out.`)), this.ports.requestTimeoutMs);
        stdin.once("drain", () => { this.clearTimer(timer); resolve(); });
      });
    }).catch((error: unknown) => this.fail(asError(error), true, "stdin-write"));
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
        this.fail(this.frameLimitError(), true, "frame-limit");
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
      this.fail(this.frameLimitError(), true, "frame-limit");
      return;
    }
    this.buffer += this.decoder.write(remainder);
    this.bufferedBytes = frameBytes;
  }

  private finishStdout(): void {
    this.buffer += this.decoder.end();
    if (this.bufferedBytes > this.maxFrameBytes) this.fail(this.frameLimitError(), true, "frame-limit");
    else if (this.buffer) this.readLine(this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer);
    this.buffer = "";
    this.bufferedBytes = 0;
    this.fail(new Error("Pi RPC stdout ended."), true, "stdout-ended");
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
      this.fail(new Error(`Invalid Pi RPC JSONL record: ${asError(error).message}`), true, "invalid-frame");
      return;
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      this.fail(new Error("Invalid Pi RPC JSONL record shape."), true, "invalid-frame");
      return;
    }
    const value = record as PiRpcRecord;
    if (value.type === "response" && value.id === undefined && value.success === false
      && value.command === "get_available_thinking_levels"
      && value.error === "Unknown command: get_available_thinking_levels") {
      // Pi 0.73.1 omits the request ID on this unsupported discovery command.
      // The process-wide rejection applies only to this optional capability probe.
      for (const [id, pending] of this.pending) {
        if (pending.method !== value.command) continue;
        this.pending.delete(id);
        this.clearTimer(pending.timer);
        pending.reject(new Error(value.error));
      }
      return;
    }
    if (value.type === "response" && (typeof value.id !== "string" || !this.pending.has(value.id))) {
      const late = this.timedOutPrompt;
      if (late && value.id === late.id) {
        this.timedOutPrompt = undefined;
        if (value.command === "prompt") this.reportPromptResponse(late, "late-response", this.responseDetails(value));
        else this.reportPromptResponse(late, "command-mismatch");
      } else if (value.command === "prompt" && this.traceUnmatchedPrompt) {
        this.traceUnmatchedPrompt = false;
        this.reportLifecycle({ method: "prompt", phase: "unmatched-response" });
      }
    }
    if (value.type === "response" && typeof value.id === "string") {
      const pending = this.pending.get(value.id);
      if (!pending) return;
      if (value.command !== pending.method) {
        if (pending.trace) this.reportPromptResponse(pending.trace, "command-mismatch");
        else this.reportLifecycle({ method: "unknown", phase: "command-mismatch" });
        this.fail(new Error(`Pi RPC response command mismatch for ${pending.method}.`));
        return;
      }
      this.pending.delete(value.id);
      this.clearTimer(pending.timer);
      if (pending.trace) this.reportPromptResponse(pending.trace, "ack", this.responseDetails(value));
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

  private responseDetails(value: PiRpcRecord): Pick<PiPromptLifecycleEvent, "disposition" | "errorKind"> {
    return value.success === true ? { disposition: readPiPromptDisposition(value) } : { errorKind: "rpc-rejected" };
  }

  private reportPromptResponse(trace: PiPromptRequestTrace, phase: PiPromptLifecycleEvent["phase"],
    details?: Pick<PiPromptLifecycleEvent, "disposition" | "errorKind">): void {
    this.reportLifecycle({ method: "prompt", phase, correlationId: trace.correlationId,
      elapsedMs: Math.round(performance.now() - trace.startedAt), ...details });
  }

  private processEnded(event: "exited" | "closed", code: unknown, signal: unknown): void {
    if (!this.reportedExit) {
      this.reportedExit = true;
      this.reportLifecycle({ method: "unknown", phase: "process-exit",
        exitCode: typeof code === "number" ? code : undefined,
        signal: typeof signal === "string" ? signal : undefined });
    }
    this.fail(new Error(`Pi RPC process ${event} (code=${String(code)}, signal=${String(signal)}).`));
  }

  private reportLifecycle(event: PiPromptLifecycleEvent): void {
    try { this.ports.onLifecycle?.(event); } catch { /* Diagnostics cannot affect RPC delivery. */ }
  }

  private fail(error: Error, notify = true, errorKind?: PiPromptLifecycleEvent["errorKind"]): void {
    if (this.failed) return;
    this.failed = error;
    if (errorKind) this.reportLifecycle({ method: "unknown", phase: "rpc-failure", errorKind });
    for (const pending of this.pending.values()) {
      this.clearTimer(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (notify) this.ports.onFailure(error);
  }
}
