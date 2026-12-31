import { readPiDelegationEntrypoint } from "./piDelegationEntrypoint";
import { spawn } from "cross-spawn";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { performance } from "node:perf_hooks";
import type { Duplex } from "node:stream";
import type { LoopPeerPiLaunch } from "../loopPeerCommunication";
import { connectPiLoopPeerHost, PI_LOOP_PEER_FD } from "./piLoopPeerPipe";
import type { PiPromptLifecycleEvent, PiPromptRequestTrace, PiRpcRecord } from "./piRpcClient";
import { PiRpcClient, PiRpcTimeoutError, readPiPromptDisposition, type PiRpcChild } from "./piRpcClient";
import { PI_VIBE_READONLY_EVIDENCE_ENV, PI_VIBE_READONLY_TOOL_NAMES, PI_VIBE_READONLY_WORKSPACE_ENV,
  readPiVibeDelegationReadOnlyEvidence } from "./piVibeDelegationReadOnlyExtension";

const PI_STOP_TIMEOUT_MS = 10000;
const PI_FORCE_EXIT_TIMEOUT_MS = 1000;

export type PiSpawn = (command: string, args: readonly string[], options: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdio: "pipe" | ["pipe", "pipe", "pipe", "pipe"];
  windowsHide: boolean;
}) => PiRpcChild & { stdio?: ReadonlyArray<Duplex | NodeJS.ReadableStream | NodeJS.WritableStream | null> };

export type PiRunnerOptions = {
  command: string;
  args: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  sessionPath?: string | null;
  /** Enables the Vibe-only read/search tool boundary for a fresh child session. */
  vibeReadOnlyWorkspaceRoot?: string;
  loopPeerPi?: LoopPeerPiLaunch;
  spawnImpl?: PiSpawn;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Limit for prompt admission only; an accepted run has no execution timeout here. */
  promptTimeoutMs?: number;
  stopTimeoutMs?: number;
  compactionTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
};

const PI_VIBE_READONLY_ARGUMENTS_WITH_VALUES = new Set([
  "--extension", "-e", "--tools", "-t", "--exclude-tools", "-xt", "--skill", "--prompt-template", "--theme",
  "--system-prompt", "--append-system-prompt",
]);
const PI_VIBE_READONLY_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--no-tools", "-nt", "--no-builtin-tools", "-nbt", "--no-extensions", "-ne", "--no-skills", "-ns",
  "--no-prompt-templates", "-np", "--no-themes", "--no-context-files", "-nc", "--no-mcp",
]);

export function buildPiVibeDelegationReadOnlyArgs(args: readonly string[], extensionPath: string, supportsNoMcp = true): string[] {
  const retained: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? "";
    const equalsIndex = argument.indexOf("=");
    const option = equalsIndex >= 0 ? argument.slice(0, equalsIndex) : argument;
    if (PI_VIBE_READONLY_ARGUMENTS_WITH_VALUES.has(option)) {
      if (equalsIndex < 0) index += 1;
      continue;
    }
    if (PI_VIBE_READONLY_ARGUMENTS_WITHOUT_VALUES.has(argument)) continue;
    retained.push(argument);
  }
  return [
    ...retained,
    "--no-extensions", "--extension", extensionPath,
    "--no-tools", "--tools", PI_VIBE_READONLY_TOOL_NAMES.join(","),
    "--no-skills", "--no-prompt-templates", "--no-context-files",
    // Pi 0.73.1 predates built-in MCP and exits on the newer switch.
    ...(supportsNoMcp ? ["--no-mcp"] : []),
  ];
}

export type PiModel = {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
  [key: string]: unknown;
};

export type PiState = {
  model?: PiModel;
  thinkingLevel: string;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  sessionFile?: string;
  sessionId: string;
  autoCompactionEnabled: boolean;
  messageCount: number;
  pendingMessageCount: number;
  [key: string]: unknown;
};

export type PiContextUsage = { tokens: number | null; contextWindow: number; percent: number | null };
export type PiSessionStats = PiRpcRecord & { contextUsage?: PiContextUsage | null };
export type PiRunnerEvent = PiRpcRecord;
export type PiRunnerStatus = { kind: "new" | "starting" | "ready" | "failed" | "disposed"; error?: string };

export class PiCompactionTimeoutError extends Error {
  constructor() {
    super("Pi native compaction timed out.");
    this.name = "PiCompactionTimeoutError";
  }
}

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void };
type PromptDisposition = "started" | "handled";
type PiPromptLifecycleListener = (event: PiPromptLifecycleEvent) => void | Promise<void>;
type PromptTrace = PiPromptRequestTrace & { listener: PiPromptLifecycleListener };
type ActivePrompt = {
  completion: Deferred;
  admission: Promise<PromptDisposition>;
  lastAssistantStopReason?: string;
  lastStopElapsedMs?: number;
  error?: Error;
  trace?: PromptTrace;
  agentEndFallbackTimer?: ReturnType<typeof setTimeout>;
};
type ActiveCompaction = {
  started: Deferred;
  completion: Deferred;
  response: Promise<PiRpcRecord>;
  error?: Error;
};

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function dataOf(response: PiRpcRecord): PiRpcRecord {
  const data = response.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Pi RPC response omitted its data.");
  return data as PiRpcRecord;
}

function asState(value: PiRpcRecord): PiState {
  if (typeof value.sessionId !== "string" || typeof value.isStreaming !== "boolean"
    || typeof value.isCompacting !== "boolean" || typeof value.thinkingLevel !== "string") {
    throw new Error("Pi RPC returned an invalid session state.");
  }
  return value as PiState;
}

function safeStopReason(value: string | undefined): PiPromptLifecycleEvent["stopReason"] {
  if (value === undefined) return undefined;
  return value === "stop" || value === "aborted" || value === "error" || value === "length" || value === "toolUse" ? value : "unknown";
}

function safeCompactionReason(value: unknown): PiPromptLifecycleEvent["reason"] {
  return value === "manual" || value === "threshold" || value === "overflow" ? value : "unknown";
}

function reportLifecycle(trace: PromptTrace | undefined, event: PiPromptLifecycleEvent): void {
  try { void trace?.listener(event)?.catch(() => undefined); } catch { /* Diagnostics cannot affect Pi. */ }
}

function reportPromptEvent(trace: PromptTrace | undefined, event: PiPromptLifecycleEvent): void {
  if (!trace) return;
  reportLifecycle(trace, { ...event, correlationId: trace.correlationId,
    elapsedMs: event.elapsedMs ?? Math.round(performance.now() - trace.startedAt) });
}

function lastAssistantMessage(event: PiRpcRecord): PiRpcRecord | undefined {
  if (event.type === "message_end") {
    const message = event.message as PiRpcRecord | undefined;
    return message?.role === "assistant" ? message : undefined;
  }
  if (event.type === "agent_end" && Array.isArray(event.messages)) {
    for (let index = event.messages.length - 1; index >= 0; index--) {
      const message = event.messages[index] as PiRpcRecord | undefined;
      if (message?.role === "assistant") return message;
    }
  }
  return undefined;
}

function recordPromptOutcome(turn: ActivePrompt, event: PiRpcRecord): void {
  const message = lastAssistantMessage(event);
  if (message && typeof message.stopReason === "string") {
    // agent_end repeats the previous message on native Pi. Keep the first
    // observation of that stop when it was already seen in message_end.
    if (turn.trace && (event.type === "message_end" || message.stopReason !== turn.lastAssistantStopReason)) {
      turn.lastStopElapsedMs = Math.round(performance.now() - turn.trace.startedAt);
    }
    turn.lastAssistantStopReason = message.stopReason;
    if (message.stopReason === "error") {
      turn.error = new Error(typeof message.errorMessage === "string" ? message.errorMessage : "Pi provider request failed.");
    } else if (message.stopReason === "stop") {
      turn.error = undefined;
    }
  }
  if (event.type === "agent_end" && event.willRetry === true) {
    turn.error = undefined;
  }
  // Pi can compact before admitting a prompt or after a completed response.
  // Post-run overflow recovery matters when the current response still needs to continue.
  const stopReason = turn.lastAssistantStopReason;
  if (event.type === "compaction_end" && event.reason === "overflow"
    && event.aborted !== true && typeof event.errorMessage === "string"
    && stopReason !== undefined && stopReason !== "stop" && stopReason !== "aborted") {
    turn.error = new Error(event.errorMessage);
  }
}

export class PiInteractiveRunner {
  private child: PiRpcChild | null = null;
  private client: PiRpcClient | null = null;
  private statusValue: PiRunnerStatus = { kind: "new" };
  private startPromise: Promise<PiState> | null = null;
  private disposePromise: Promise<void> | null = null;
  private childStopPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private activeTurn: ActivePrompt | null = null;
  private activeCompaction: ActiveCompaction | null = null;
  private readonly listeners = new Set<(event: PiRunnerEvent) => void>();
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private retiringPromptTrace?: PromptTrace;
  private teardownStarted = false;
  private vibeReadOnlyEvidenceDirectory: string | undefined;
  private vibeReadOnlyEvidencePath: string | undefined;
  private loopPeerPipe?: ReturnType<typeof connectPiLoopPeerHost>;

  constructor(private readonly options: PiRunnerOptions) {
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
  }

  get status(): PiRunnerStatus { return this.statusValue; }

  onEvent(listener: (event: PiRunnerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private reportRpcLifecycle(event: PiPromptLifecycleEvent): void {
    const trace = this.activeTurn?.trace ?? this.retiringPromptTrace;
    if (event.phase === "unmatched-response") {
      // The frame may belong to a previous turn. Keep it unassociated.
      reportLifecycle(trace, event);
    } else if (event.phase === "process-exit" || event.phase === "process-error") {
      reportPromptEvent(trace, { ...event, teardownStarted: this.teardownStarted });
    } else {
      reportPromptEvent(trace, event);
    }
  }

  start(): Promise<PiState> {
    if (this.statusValue.kind === "failed" || this.statusValue.kind === "disposed") {
      return Promise.reject(new Error(`Pi runner cannot start from ${this.statusValue.kind}.`));
    }
    if (this.startPromise) return this.startPromise;
    this.statusValue = { kind: "starting" };
    this.startPromise = this.startChild();
    return this.startPromise;
  }

  private async startChild(): Promise<PiState> {
    try {
      let args = [...this.options.args];
      let env = this.options.env;
      const peer = this.options.vibeReadOnlyWorkspaceRoot ? undefined : this.options.loopPeerPi;
      if (this.options.vibeReadOnlyWorkspaceRoot) {
        if (this.options.sessionPath) throw new Error("Pi 委派只读会话必须使用独立的新原生会话。");
        this.vibeReadOnlyEvidenceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-pi-vibe-"));
        fs.chmodSync(this.vibeReadOnlyEvidenceDirectory, 0o700);
        this.vibeReadOnlyEvidencePath = path.join(this.vibeReadOnlyEvidenceDirectory, "boundary.json");
        const entry = readPiDelegationEntrypoint(this.options.command);
        args = buildPiVibeDelegationReadOnlyArgs(args, path.join(__dirname, "piVibeDelegationReadOnlyExtension.js"),
          entry?.supportsNoMcp);
        env = {
          ...env,
          [PI_VIBE_READONLY_WORKSPACE_ENV]: this.options.vibeReadOnlyWorkspaceRoot,
          [PI_VIBE_READONLY_EVIDENCE_ENV]: this.vibeReadOnlyEvidencePath,
        };
      }
      if (peer) args.push("--extension", path.join(__dirname, "piLoopPeerExtension.js"));
      args.push("--mode", "rpc");
      if (this.options.sessionPath) args.push("--session", this.options.sessionPath);
      const child = (this.options.spawnImpl ?? (spawn as unknown as PiSpawn))(
        this.options.command, args, {
          cwd: this.options.cwd, env, stdio: peer ? ["pipe", "pipe", "pipe", "pipe"] : "pipe", windowsHide: true,
        },
      );
      this.child = child;
      const peerPipe = child.stdio?.[PI_LOOP_PEER_FD] as Duplex | undefined;
      if (peer && peerPipe) this.loopPeerPipe = connectPiLoopPeerHost(peerPipe, peer);
      this.client = new PiRpcClient({
        child,
        requestTimeoutMs: this.options.requestTimeoutMs ?? this.options.startupTimeoutMs ?? 10000,
        setTimer: this.setTimer,
        clearTimer: this.clearTimer,
        onEvent: (event) => this.receiveEvent(event),
        onFailure: (error) => this.fail(error),
        onLifecycle: event => this.reportRpcLifecycle(event),
      });
      const response = await this.client.request("get_state");
      const state = asState(dataOf(response));
      if (this.statusValue.kind !== "starting") throw new Error(this.statusValue.error ?? "Pi process stopped during startup.");
      if (this.options.vibeReadOnlyWorkspaceRoot && !await this.readPiVibeDelegationReadOnlyEvidence(state)) {
        throw new Error("Pi 委派只读工具和新会话身份无法核验，已在发送正文前拒绝。");
      }
      this.statusValue = { kind: "ready" };
      return state;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.fail(failure);
      await this.stopChild().catch(() => undefined);
      throw failure;
    }
  }

  beginLoopPeerTurn(sessionId: string, isCurrent: () => boolean): boolean {
    return this.loopPeerPipe?.begin(sessionId, isCurrent) === true;
  }

  endLoopPeerTurn(): void {
    this.loopPeerPipe?.close();
    this.loopPeerPipe = undefined;
  }

  async getVibeDelegationReadOnlyBoundary(session: Pick<PiState, "sessionId" | "sessionFile">): Promise<{ kind: "read-only" } | undefined> {
    if (!this.options.vibeReadOnlyWorkspaceRoot || !await this.readPiVibeDelegationReadOnlyEvidence(session)) return undefined;
    return { kind: "read-only" };
  }

  private async readPiVibeDelegationReadOnlyEvidence(
    session: Pick<PiState, "sessionId" | "sessionFile">,
  ) {
    if (!this.vibeReadOnlyEvidencePath || !session.sessionFile) return undefined;
    return readPiVibeDelegationReadOnlyEvidence(this.vibeReadOnlyEvidencePath, {
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
      workspaceRoot: this.options.vibeReadOnlyWorkspaceRoot ?? "",
    });
  }

  async getState(): Promise<PiState> {
    return asState(dataOf(await this.request("get_state")));
  }

  async getMcpStatus(): Promise<{ available: boolean; invalidConfig: boolean; servers: { name: string; state: string }[] }> {
    const { commands } = dataOf(await this.request("get_commands"));
    const available = Array.isArray(commands) && commands.some((command) =>
      command?.name === "mcp" && command.source === "extension" && command.sourceInfo?.path === "builtin:mcp");
    if (!available) return { available: false, invalidConfig: false, servers: [] };

    const servers: { name: string; state: string }[] = [];
    let invalidConfig = false;
    let received = false;
    const unsubscribe = this.onEvent((event) => {
      if (event.type !== "extension_ui_request" || event.method !== "notify"
        || event.notifyType !== "info" || typeof event.message !== "string") return;
      for (const line of event.message.split("\n")) {
        if (line.startsWith("No MCP servers configured.")) received = true;
        if (line.startsWith("config error: ")) {
          received = true;
          invalidConfig = true;
        }
        const match = /^([a-zA-Z0-9_-]+): (needs sign-in|connecting|connected|disconnected|failed|closed|disabled|starting)(?=[ ,(]|$)/.exec(line);
        if (match) {
          received = true;
          servers.push({ name: match[1], state: match[2] });
        }
      }
    });
    try {
      // Pi's current RPC prompt acknowledgement intentionally has no data
      // payload. The notify event is the authoritative MCP status response.
      await this.request("prompt", { message: "/mcp" });
      if (!received) throw new Error("Pi did not return MCP status.");
      return { available, invalidConfig, servers };
    } finally {
      unsubscribe();
    }
  }

  async getAvailableModels(): Promise<PiModel[]> {
    const data = dataOf(await this.request("get_available_models"));
    return Array.isArray(data.models) ? data.models as PiModel[] : [];
  }

  async getAvailableThinkingLevels(): Promise<string[] | null> {
    const { levels } = dataOf(await this.request("get_available_thinking_levels"));
    return Array.isArray(levels) && levels.every((level) => typeof level === "string") ? levels : null;
  }

  async setModel(model: Pick<PiModel, "provider" | "id">): Promise<PiModel> {
    const data = dataOf(await this.request("set_model", { provider: model.provider, modelId: model.id }));
    return data as PiModel;
  }

  async setThinkingLevel(level: string): Promise<void> {
    await this.request("set_thinking_level", { level });
  }

  async prompt(message: string, listener?: PiPromptLifecycleListener): Promise<{ disposition: PromptDisposition }> {
    if (this.activeTurn) throw new Error("Pi already has an active prompt.");
    if (this.stopPromise) throw new Error("Pi is still stopping the previous operation.");
    if (this.activeCompaction) throw new Error("Pi is already compacting.");
    const completion = deferred();
    const trace = listener ? { correlationId: randomUUID(), startedAt: performance.now(), listener } : undefined;
    const admission = this.request("prompt", { message }, this.options.promptTimeoutMs ?? 120000, trace).then((value) => {
      const disposition = readPiPromptDisposition(value);
      if (disposition === "invalid") {
        const error = new Error("Pi prompt response omitted a valid disposition.");
        this.fail(error);
        throw error;
      }
      if (disposition === "handled") completion.resolve();
      return disposition;
    }, (error: Error) => {
      // No reply, or a busy reply with no local owner, means that the native writer
      // may still be running. Never send a second prompt to that process or replay this one.
      if (error instanceof PiRpcTimeoutError) {
        const failure = new Error(error.message);
        failure.name = "PiPromptAdmissionTimeoutError";
        this.fail(failure);
        throw failure;
      }
      if (error.message.startsWith("Agent is already processing.")) {
        reportPromptEvent(trace, { method: "prompt", phase: "rpc-failure", errorKind: "busy" });
        error.name = "PiRunnerBusyError";
        this.fail(error);
      }
      throw error;
    });
    const turn: ActivePrompt = { completion, admission, trace };
    this.activeTurn = turn;
    let succeeded = false;
    try {
      const [disposition] = await Promise.all([admission, completion.promise]);
      succeeded = true;
      return { disposition };
    } finally {
      // Do not let the host's invocation drain on agent_settled alone: abort may
      // still be in flight. The pause handoff separately confirms release failures.
      const stopPromise = this.stopPromise as Promise<void> | null;
      if (stopPromise) await stopPromise.catch(() => undefined);
      reportPromptEvent(trace, { method: "prompt", phase: "settled",
        result: succeeded ? "success" : "error", stopReason: safeStopReason(turn.lastAssistantStopReason),
        lastStopElapsedMs: turn.lastStopElapsedMs });
      if (this.activeTurn === turn) this.activeTurn = null;
    }
  }

  async steer(message: string): Promise<string> {
    return this.queueInput("steer", message);
  }

  async followUp(message: string): Promise<string> {
    return this.queueInput("follow_up", message);
  }

  private async queueInput(method: "steer" | "follow_up", message: string): Promise<string> {
    const response = await this.request(method, { message });
    // Native Pi acknowledges queue admission without reporting consumption.
    if (response.data === undefined) return "accepted";
    const data = dataOf(response);
    if (data.disposition !== "handled" && data.disposition !== "queued") throw new Error(`Pi ${method} returned an invalid disposition.`);
    return data.disposition;
  }

  abort(): Promise<void> {
    this.endLoopPeerTurn();
    if (this.stopPromise) return this.stopPromise;
    if (this.statusValue.kind === "failed" || this.statusValue.kind === "disposed") return this.stopChild();
    const stop = this.stopOperation(this.activeTurn, this.activeCompaction).finally(() => { this.stopPromise = null; });
    this.stopPromise = stop;
    return stop;
  }

  /** Used by the Tab handoff after the stopped invocation has drained. */
  async waitForStop(): Promise<void> {
    await this.stopPromise;
    if (this.childStopPromise) await this.childStopPromise;
    if (this.statusValue.kind === "failed" || this.statusValue.kind === "disposed") await this.stopChild();
  }

  private async stopOperation(turn: ActivePrompt | null, compaction: ActiveCompaction | null): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = this.setTimer(() => reject(new Error("Pi native stop timed out.")), this.options.stopTimeoutMs ?? PI_STOP_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.confirmNativeStop(turn, compaction), timeout]);
    } catch (cause) {
      this.fail(cause instanceof Error ? cause : new Error(String(cause)));
      // Resume via the native session file only after the old writer is gone.
      await this.stopChild();
    } finally {
      if (timer) this.clearTimer(timer);
    }
  }

  private async confirmNativeStop(turn: ActivePrompt | null, compaction: ActiveCompaction | null): Promise<void> {
    // An abort sent before prompt admission can return while input/auth hooks are
    // still preparing that prompt. Stop the accepted run, or retire on timeout.
    if (turn && await turn.admission.catch(() => null) !== "started") {
      if (this.statusValue.kind === "failed" || this.statusValue.kind === "disposed") await this.stopChild();
      return;
    }
    const compactResponse = compaction?.response.then(() => undefined, (error: unknown) => {
      if (error instanceof PiRpcTimeoutError) throw error;
    });
    if (compaction) {
      // Pi's compact command first awaits its own abort. An earlier external
      // abort could acknowledge idle before native compaction has started.
      await Promise.race([compaction.started.promise, compactResponse]);
    }
    await this.request("abort");
    await compactResponse;
    await turn?.completion.promise.catch(() => undefined);
    const state = await this.getState();
    if (state.isStreaming || state.isCompacting || state.pendingMessageCount > 0) {
      throw new Error("Pi remained busy after abort.");
    }
  }

  async getSessionStats(): Promise<PiSessionStats> {
    const data = dataOf(await this.request("get_session_stats"));
    const usage = data.contextUsage;
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) return { ...data, contextUsage: null };
    const { tokens, contextWindow, percent } = usage as PiRpcRecord;
    if (typeof contextWindow !== "number" || !Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
      return { ...data, contextUsage: null };
    }
    const validTokens = typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens > 0 ? tokens : null;
    return { ...data, contextUsage: {
      tokens: validTokens,
      contextWindow,
      percent: validTokens !== null && typeof percent === "number" && Number.isFinite(percent) && percent >= 0 ? percent : null,
    } };
  }

  async getContextUsage(): Promise<PiContextUsage | null> {
    return (await this.getSessionStats()).contextUsage ?? null;
  }

  async compact(customInstructions?: string): Promise<PiRpcRecord> {
    if (this.activeTurn || this.stopPromise) throw new Error("Pi has an active or stopping prompt.");
    if (this.activeCompaction) throw new Error("Pi is already compacting.");
    const timeoutMs = this.options.compactionTimeoutMs ?? 120000;
    const compaction: ActiveCompaction = {
      started: deferred(),
      completion: deferred(),
      response: this.request("compact", customInstructions ? { customInstructions } : {},
        timeoutMs + (this.options.stopTimeoutMs ?? PI_STOP_TIMEOUT_MS) + 1),
    };
    this.activeCompaction = compaction;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = this.setTimer(() => reject(new PiCompactionTimeoutError()), timeoutMs);
    });
    try {
      const [response] = await Promise.race([
        Promise.all([compaction.response, compaction.completion.promise]),
        timeout,
      ]);
      if (compaction.error) throw compaction.error;
      return dataOf(response);
    } catch (error) {
      if (error instanceof PiCompactionTimeoutError) {
        await this.abort().catch(() => undefined);
        throw error;
      }
      throw compaction.error ?? error;
    } finally {
      if (timer) this.clearTimer(timer);
      if (this.activeCompaction === compaction) this.activeCompaction = null;
    }
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    await this.request("set_auto_compaction", { enabled });
  }

  async setAutoRetry(enabled: boolean): Promise<void> {
    await this.request("set_auto_retry", { enabled });
  }

  async cloneSession(): Promise<void> {
    const result = dataOf(await this.request("clone"));
    if (result.cancelled !== false) throw new Error("Pi 未确认会话分支创建成功。");
  }

  async waitForIdle(timeoutMs = this.options.promptTimeoutMs ?? 120000): Promise<void> {
    const done = deferred();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = this.onEvent((event) => {
      if (event.type === "agent_settled" || event.type === "compaction_end") void this.getState().then((state) => {
        if (!state.isStreaming && !state.isCompacting) done.resolve();
      }).catch(done.reject);
    });
    const timed = new Promise<never>((_resolve, reject) => {
      timer = this.setTimer(() => reject(new Error("Timed out waiting for Pi to become idle.")), timeoutMs);
    });
    try {
      const current = await this.getState();
      if (!current.isStreaming && !current.isCompacting) return;
      await Promise.race([done.promise, timed]);
    }
    finally { unsubscribe(); if (timer) this.clearTimer(timer); }
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    if (this.statusValue.kind === "disposed") return Promise.resolve();
    this.statusValue = { kind: "disposed" };
    this.retiringPromptTrace ??= this.activeTurn?.trace;
    const failure = new Error("Pi runner disposed.");
    if (this.activeTurn) this.clearAgentEndFallback(this.activeTurn);
    this.client?.dispose(failure);
    this.activeTurn?.completion.reject(failure);
    this.activeTurn = null;
    this.activeCompaction?.completion.reject(failure);
    this.activeCompaction = null;
    this.disposePromise = this.stopChild();
    return this.disposePromise;
  }

  private request(method: string, params: PiRpcRecord = {}, timeoutMs?: number, trace?: PiPromptRequestTrace): Promise<PiRpcRecord> {
    if (this.statusValue.kind !== "ready" && !(this.statusValue.kind === "starting" && method === "get_state")) {
      return Promise.reject(new Error(`Pi runner is ${this.statusValue.kind}.`));
    }
    if (!this.client) return Promise.reject(new Error("Pi RPC is not connected."));
    return this.client.request(method, params, timeoutMs, trace);
  }

  private receiveEvent(event: PiRpcRecord): void {
    const turn = this.activeTurn;
    if (turn) recordPromptOutcome(turn, event);
    if (turn && event.type === "agent_start") this.clearAgentEndFallback(turn);
    if (turn && event.type === "compaction_start") this.clearAgentEndFallback(turn);
    if (turn?.trace && (event.type === "compaction_start" || event.type === "compaction_end")) {
      const result = event.type === "compaction_start" ? "started"
        : event.aborted === true ? "aborted"
        : typeof event.errorMessage === "string" ? "error"
        : event.result == null ? "missing-result" : "success";
      reportPromptEvent(turn.trace, { method: "compact", phase: "event",
        reason: safeCompactionReason(event.reason), result });
    }
    if (turn?.trace && event.type === "agent_settled") reportPromptEvent(turn.trace, {
      method: "prompt", phase: "agent-settled", stopReason: safeStopReason(turn.lastAssistantStopReason),
      lastStopElapsedMs: turn.lastStopElapsedMs,
      aborted: typeof event.aborted === "boolean" ? event.aborted : undefined,
    });
    for (const listener of [...this.listeners]) {
      try { listener(event); } catch { /* Consumer listeners cannot break protocol draining. */ }
    }
    const compaction = this.activeCompaction;
    if (event.reason === "manual" && compaction) {
      if (event.type === "compaction_start") compaction.started.resolve();
      if (event.type === "compaction_end") {
        if (event.aborted === true || typeof event.errorMessage === "string" || event.result == null) {
          compaction.error = new Error(typeof event.errorMessage === "string"
            ? event.errorMessage : "Pi native compaction did not complete.");
        }
        compaction.completion.resolve();
      }
    }
    if (event.type === "agent_settled" && this.activeTurn) {
      this.clearAgentEndFallback(this.activeTurn);
      if (this.activeTurn.error) this.activeTurn.completion.reject(this.activeTurn.error);
      else this.activeTurn.completion.resolve();
    } else if (event.type === "agent_end" && this.activeTurn && event.willRetry !== true) {
      // Pi 0.73.x ends a prompt with agent_end and does not emit the newer
      // agent_settled event. Give queued retry/compaction work a microtask turn
      // to announce itself, then confirm native idle state before settling.
      this.scheduleAgentEndFallback(this.activeTurn);
    }
  }

  private clearAgentEndFallback(turn: ActivePrompt): void {
    if (turn.agentEndFallbackTimer) {
      this.clearTimer(turn.agentEndFallbackTimer);
      turn.agentEndFallbackTimer = undefined;
    }
  }

  private scheduleAgentEndFallback(turn: ActivePrompt): void {
    this.clearAgentEndFallback(turn);
    turn.agentEndFallbackTimer = this.setTimer(() => {
      turn.agentEndFallbackTimer = undefined;
      if (this.activeTurn !== turn) return;
      void this.getState().then((state) => {
        if (this.activeTurn !== turn || state.isStreaming || state.isCompacting || state.pendingMessageCount > 0) return;
        if (turn.error) turn.completion.reject(turn.error);
        else turn.completion.resolve();
      }).catch(() => undefined);
    }, 0);
  }

  private fail(error: Error): void {
    if (this.statusValue.kind === "disposed" || this.statusValue.kind === "failed") return;
    this.statusValue = { kind: "failed", error: error.message };
    this.retiringPromptTrace = this.activeTurn?.trace;
    if (this.activeTurn) this.clearAgentEndFallback(this.activeTurn);
    this.client?.dispose(error);
    this.activeTurn?.completion.reject(error);
    this.activeTurn = null;
    this.activeCompaction?.completion.reject(error);
    this.activeCompaction = null;
    void this.stopChild().catch(() => undefined);
  }

  private stopChild(): Promise<void> {
    if (this.childStopPromise) return this.childStopPromise;
    this.childStopPromise = this.stopChildProcess();
    return this.childStopPromise;
  }

  private async stopChildProcess(): Promise<void> {
    this.endLoopPeerTurn();
    const child = this.child;
    if (!child) {
      this.removeVibeReadOnlyEvidenceDirectory();
      return;
    }
    const exited = () => child.exitCode !== null || child.signalCode != null;
    if (exited()) {
      this.child = null;
      this.removeVibeReadOnlyEvidenceDirectory();
      return;
    }
    const close = deferred();
    child.once("close", close.resolve);
    let term: ReturnType<typeof setTimeout> | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      this.teardownStarted = true;
      try { child.stdin?.end(); } catch { /* Process signals below still bound teardown. */ }
      const timeout = new Promise<void>((resolve, reject) => {
        term = this.setTimer(() => {
          if (exited()) { resolve(); return; }
          try { child.kill("SIGTERM"); } catch { /* Continue to the bounded force-kill step. */ }
          force = this.setTimer(() => {
            if (exited()) { resolve(); return; }
            try { child.kill("SIGKILL"); } catch { /* Do not treat a signal attempt as process exit. */ }
            deadline = this.setTimer(() => {
              if (exited()) resolve();
              else reject(new Error("无法确认旧 Pi 进程已退出，不能继续向该会话发送。"));
            }, PI_FORCE_EXIT_TIMEOUT_MS);
          }, 500);
        }, this.options.shutdownTimeoutMs ?? 1500);
      });
      await Promise.race([close.promise, timeout]);
      this.child = null;
    } finally {
      if (term) this.clearTimer(term);
      if (force) this.clearTimer(force);
      if (deadline) this.clearTimer(deadline);
      if (exited()) this.removeVibeReadOnlyEvidenceDirectory();
    }
  }

  private removeVibeReadOnlyEvidenceDirectory(): void {
    if (!this.vibeReadOnlyEvidenceDirectory) return;
    fs.rmSync(this.vibeReadOnlyEvidenceDirectory, { recursive: true, force: true });
    this.vibeReadOnlyEvidenceDirectory = undefined;
    this.vibeReadOnlyEvidencePath = undefined;
  }
}
