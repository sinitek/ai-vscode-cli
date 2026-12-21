import type { ChildProcess } from "child_process";
import type { Readable } from "stream";
import { spawn } from "cross-spawn";
import { createCliProcessPolicy } from "../cli/cliProcessPolicy";
import { createProcessTerminationController } from "../cli/processTermination";
import { createAcpRunnerLifecycle } from "./acpRunnerLifecycle";
import { AcpRequestBroker } from "./acpRequestBroker";
import {
  createCodexAppServerNdjsonReader,
  serializeCodexAppServerMessage,
  type CodexAppServerNdjsonReader,
} from "./codexAppServerNdjson";
import { killProcessTree, resolveSpawnCommand } from "./codexRunnerProcess";

export type AcpStdioChild = {
  stdin: {
    write: (chunk: string) => unknown;
    end: () => unknown;
    destroyed?: boolean;
    writableEnded?: boolean;
  } | null;
  stdout: Readable | null;
  stderr: Readable | null;
  pid?: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: (signal?: NodeJS.Signals) => boolean;
  once(event: "error" | "close" | "exit" | "spawn", listener: (...args: unknown[]) => void): unknown;
  on?: (event: "error" | "close", listener: (...args: unknown[]) => void) => unknown;
};

export type AcpStdioSpawnOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  detached?: boolean;
  windowsHide?: boolean;
};

export type AcpStdioSpawn<TChild extends AcpStdioChild> = (
  command: string,
  args: readonly string[],
  options: AcpStdioSpawnOptions,
) => TChild;

export type AcpStdioKillTree<TChild extends AcpStdioChild> = (
  child: TChild,
  signal: NodeJS.Signals | number,
) => boolean;

export type AcpStdioTransportOptions<TChild extends AcpStdioChild> = {
  providerName: string;
  command: string;
  cwd: string;
  buildArgs: () => readonly string[];
  buildEnv: () => NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  shutdownGraceMs?: number;
  defaultShutdownGraceMs: number;
  spawnImpl?: AcpStdioSpawn<TChild>;
  killTreeImpl?: AcpStdioKillTree<TChild>;
  createError: (message: string, code: string) => Error;
  findForbiddenWire: (message: Record<string, unknown>) => string | null;
  redactDiagnostic: (text: string, env?: NodeJS.ProcessEnv) => string;
  boundDiagnostic: (text: string, limit?: number) => string;
  diagnosticLimit: number;
  onFailure: (error: Error) => void;
};

export class AcpStdioTransport<TChild extends AcpStdioChild> {
  public readonly requestBroker = new AcpRequestBroker();
  private child: TChild | null = null;
  private reader: CodexAppServerNdjsonReader | null = null;
  private closePromise: Promise<void> = Promise.resolve();
  private termination: ReturnType<typeof createProcessTerminationController> | null = null;
  private childEnv: NodeJS.ProcessEnv = {};
  private stderrTextBuffer = "";
  private closed = false;

  public constructor(private readonly options: AcpStdioTransportOptions<TChild>) {}

  public get hasChild(): boolean {
    return this.child !== null;
  }

  public get lines(): AsyncIterable<string> | null {
    return this.reader?.lines ?? null;
  }

  public get childClose(): Promise<void> {
    return this.closePromise;
  }

  public launch(): void {
    const command = this.options.command.trim();
    if (!command) {
      throw this.options.createError(`${this.options.providerName} command is empty`, "empty-command");
    }
    const launchArgs = this.options.buildArgs();
    const platform = this.options.platform ?? process.platform;
    const resolved = resolveSpawnCommand(command, [...launchArgs], platform);
    this.childEnv = this.options.buildEnv();
    const spawnImpl = this.options.spawnImpl ?? defaultAcpSpawn;
    let child: TChild;
    try {
      const spawnOptions = createCliProcessPolicy(platform).spawnOptions(resolved.command, {
        cwd: this.options.cwd,
        baseEnvironment: this.childEnv,
      });
      child = spawnImpl(resolved.command, resolved.args, {
        cwd: this.options.cwd,
        env: spawnOptions.env,
        detached: spawnOptions.detached,
        windowsHide: true,
      });
    } catch (error) {
      const spawnError = error instanceof Error ? error : new Error(String(error));
      this.options.onFailure(spawnError);
      throw spawnError;
    }
    const killTree = this.options.killTreeImpl ?? ((target, signal) =>
      killProcessTree(target as unknown as ChildProcess, signal, { platform }));
    this.child = child;
    const lifecycle = createAcpRunnerLifecycle({
      child,
      stdout: child.stdout,
      createTermination: (target) => createProcessTerminationController(target, {
        platform,
        graceMs: this.options.shutdownGraceMs ?? this.options.defaultShutdownGraceMs,
        requestStop: (signal) => killTree(target, signal),
      }),
      createReader: createCodexAppServerNdjsonReader,
      onChildError: (error) => this.options.onFailure(error),
      onChildClose: () => {
        if (!this.closed) {
          const detail = String(child.exitCode ?? child.signalCode ?? "closed");
          const stderr = this.stderrText();
          this.options.onFailure(this.options.createError(
            stderr
              ? `${this.options.providerName} process exited (${detail}): ${stderr}`
              : `${this.options.providerName} process exited (${detail})`,
            "exited",
          ));
        }
      },
    });
    this.termination = lifecycle.termination;
    this.closePromise = lifecycle.childClose;
    child.stderr?.on("data", (chunk: Buffer | string) => {
      this.appendStderr(chunk);
    });
    if (!lifecycle.reader) {
      const error = this.options.createError(`${this.options.providerName} stdout is unavailable`, "stdio");
      this.options.onFailure(error);
      throw error;
    }
    this.reader = lifecycle.reader;
  }

  public request(method: string, params: Record<string, unknown>, runnerClosed = false): Promise<unknown> {
    return this.requestBroker.request((id) => {
      this.write({ jsonrpc: "2.0", id, method, params }, runnerClosed);
    });
  }

  public reply(id: unknown, result: unknown, error: unknown, runnerClosed = false): void {
    if (!this.canWrite(runnerClosed)) {
      return;
    }
    if (error !== undefined) {
      this.write({ jsonrpc: "2.0", id, error }, runnerClosed);
      return;
    }
    this.write({ jsonrpc: "2.0", id, result }, runnerClosed);
  }

  public write(message: Record<string, unknown>, runnerClosed = false): void {
    const forbidden = this.options.findForbiddenWire(message);
    if (forbidden) {
      throw this.options.createError(`refusing forbidden ACP wire ${forbidden}`, "forbidden-method");
    }
    if (!this.canWrite(runnerClosed) || !this.child?.stdin) {
      throw this.options.createError(`${this.options.providerName} stdin is unavailable`, "stdin");
    }
    this.child.stdin.write(serializeCodexAppServerMessage(message));
  }

  public writeShutdownAttempts(options: {
    sessionId: string | null;
    runnerClosed: boolean;
    buildCancelParams: (sessionId: string) => Record<string, unknown>;
    buildCloseParams: (sessionId: string) => Record<string, unknown>;
  }): void {
    const { sessionId } = options;
    if (!sessionId || !this.canWrite(options.runnerClosed)) {
      return;
    }
    try {
      this.write({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: options.buildCancelParams(sessionId),
      }, options.runnerClosed);
    } catch {
      return;
    }
    try {
      this.write({
        jsonrpc: "2.0",
        id: this.requestBroker.allocateId(),
        method: "session/close",
        params: options.buildCloseParams(sessionId),
      }, options.runnerClosed);
    } catch {
      // Closing stdin still proceeds after a failed close write.
    }
  }

  public canWrite(runnerClosed = false): boolean {
    const stdin = this.child?.stdin;
    return Boolean(stdin && !stdin.destroyed && !stdin.writableEnded && !runnerClosed && !this.closed);
  }

  public redactTrace(text: string): string {
    return this.options.boundDiagnostic(
      this.options.redactDiagnostic(text, this.childEnv),
      this.options.diagnosticLimit,
    );
  }

  public shutdown(error: Error): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.reader?.close();
    this.requestBroker.rejectAll(error);
    this.termination?.shutdown();
  }

  private appendStderr(chunk: Buffer | string): void {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    this.stderrTextBuffer = this.options.boundDiagnostic(
      this.options.redactDiagnostic(this.stderrTextBuffer + text, this.childEnv),
      this.options.diagnosticLimit,
    );
  }

  private stderrText(): string {
    return this.stderrTextBuffer.trim();
  }
}

function defaultAcpSpawn<TChild extends AcpStdioChild>(
  command: string,
  args: readonly string[],
  options: AcpStdioSpawnOptions,
): TChild {
  return spawn(command, [...args], createCliProcessPolicy(options.detached === false ? "win32" : undefined).spawnOptions(command, {
    cwd: options.cwd,
    baseEnvironment: options.env,
    processGroup: options.detached,
    stdio: ["pipe", "pipe", "pipe"],
  })) as unknown as TChild;
}
