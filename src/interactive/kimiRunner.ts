import { dispatchAcpInbound } from "./acpInboundDispatcher";
import {
  AcpStdioTransport,
  type AcpStdioChild,
  type AcpStdioKillTree,
  type AcpStdioSpawn,
} from "./acpStdioTransport";
import { applyAcpConfigOption } from "./acpConfigApplication";
import { AcpTurnOutputState } from "./acpTurnOutputState";
import { type LoopPeerMcpLaunch } from "../loopPeerCommunication";
import { KimiReplayStream } from "./kimiReplayStream";
import { getKimiCodeConfigRevision } from "../config/kimiCodeConfig";
import {
  assertAdvertisedKimiModel,
  assertAdvertisedKimiThinking,
  boundKimiDiagnostic,
  buildKimiChildEnv,
  buildKimiInitializeParams,
  buildKimiLaunchArgs,
  buildKimiMethodNotFoundError,
  buildKimiPermissionResult,
  buildKimiSessionCancelParams,
  buildKimiSessionCloseParams,
  buildKimiSessionNewParams,
  buildKimiSessionPromptParams,
  buildKimiSessionResumeParams,
  buildKimiSessionSteeringParams,
  buildKimiSetConfigOptionParams,
  classifyKimiSessionUpdate,
  KimiCompactionUnsupportedError,
  KimiProtocolError,
  KIMI_ACP_PROTOCOL_VERSION,
  KIMI_DEFAULT_COMMAND,
  KIMI_MODE_CONFIG_ID,
  KIMI_MODEL_CONFIG_ID,
  KIMI_SHUTDOWN_GRACE_MS,
  KIMI_STDERR_REPORT_LIMIT,
  KIMI_THINKING_CONFIG_ID,
  findKimiForbiddenWire,
  formatKimiRpcError,
  isKimiCompletedStopReason,
  isKimiResumableSessionId,
  hasKimiConfigOptions,
  parseKimiJsonRpcLine,
  projectKimiToolUpdate,
  readKimiConfigOption,
  readKimiConfigOptions,
  readKimiCompactionUpdate,
  readKimiModeState,
  readKimiPermissionOffer,
  readKimiPromptError,
  readKimiPromptStopReason,
  readKimiSessionId,
  readKimiSessionUpdateBody,
  readKimiTokenUsageUpdate,
  readKimiUpdateSessionId,
  redactKimiDiagnostic,
  resolveKimiPermissionDecision,
  type KimiConfigOption,
  type KimiCompactionUpdate,
  type KimiJsonRpcMessage,
  type KimiTaskListItem,
  type KimiTokenUsageUpdate,
  type KimiToolProjection,
} from "./kimiAppServerProtocol";
import { buildKimiLoopPeerMcpServers, KIMI_LOOP_PEER_STEERING_METHOD, readKimiSessionSteeringAccepted } from "./kimiLoopPeer";

export {
  KimiCompactionUnsupportedError,
  KimiProtocolError,
  type KimiConfigOption,
  type KimiTokenUsageUpdate,
};

export type KimiChild = AcpStdioChild;
export type KimiSpawn = AcpStdioSpawn<KimiChild>;
export type KimiKillTree = AcpStdioKillTree<KimiChild>;

export type KimiTraceKind = "thinking" | "normal" | "tool-use" | "error";

export type KimiStreamHandlers = {
  onRequest?: (request: { method: string; params?: unknown }) =>
    | Promise<{ result?: unknown; error?: unknown } | null | undefined>
    | { result?: unknown; error?: unknown }
    | null
    | undefined;
  onAssistantDelta?: (text: string) => void;
  onTrace?: (content: string, kind?: KimiTraceKind, meta?: { toolCallId?: string }) => void;
  onTaskListUpdate?: (items: KimiTaskListItem[]) => void;
  onEvent?: (message: KimiJsonRpcMessage) => void;
  onActivity?: () => void;
  onComplete?: (meta: { stopReason: string }) => void;
  onTokenUsageUpdate?: (update: KimiTokenUsageUpdate) => void;
  onCompactionUpdate?: (update: KimiCompactionUpdate) => void;
  onModeUpdate?: (modeId: string) => void;
};

export type KimiRunnerOptions = {
  denyToolPermissions?: boolean;
  cwd: string;
  command?: string;
  agentArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  thinkingMode?: string | null;
  modeId?: string | null;
  localSessionId?: string | null;
  spawnImpl?: KimiSpawn;
  killTreeImpl?: KimiKillTree;
  platform?: NodeJS.Platform;
  shutdownGraceMs?: number;
};

export type KimiStartOptions = {
  requireResume?: boolean;
  loopPeerMcp?: LoopPeerMcpLaunch;
};

export type KimiSessionInfo = {
  acpSessionId: string;
  resumed: boolean;
  retainedLocalSessionId: string | null;
};

export type KimiPromptResult = {
  stopReason: string;
};

export type KimiCompactionResult = {
  compacted: true;
  sessionId: string;
};

type KimiCompactionOperation = {
  sent: boolean;
  started: boolean;
  completed: boolean;
  promptCompleted: boolean;
  handlers: KimiStreamHandlers;
  resolve: (result: KimiCompactionResult) => void;
  reject: (error: Error) => void;
  advertisementReady?: (supported: boolean) => void;
};

export type KimiConfigSnapshot = {
  model: string | null;
  thinking: string | null;
  modeId: string | null;
  modelOptions: string[];
  thinkingOptions: string[];
  modeOptions: string[];
};

export class KimiInteractiveRunner {
  private readonly transport: AcpStdioTransport<KimiChild>;
  private sessionId: string | null = null;
  private retainedLocalSessionId: string | null = null;
  private lastResumed = false;
  private closed = false;
  private failed: Error | null = null;
  private promptInFlight = false;
  private compaction: KimiCompactionOperation | null = null;
  private readonly compactAdvertisements = new Map<string, boolean>();
  private backgroundCompaction = false;
  private turnCancelled = false;
  private turnEpoch = 0;
  private activeTurnEpoch = 0;
  private activeHandlers: KimiStreamHandlers | null = null;
  private replayStream: KimiReplayStream | null = null;
  private settledHandlers: KimiStreamHandlers | null = null;
  private settledReplayStream: KimiReplayStream | null = null;
  private turnOpen = false;
  private configOptions: KimiConfigOption[] = [];
  private configOptionsAdvertised = false;
  private modeOptions: string[] = [];
  private currentModeId: string | null = null;
  private requestedThinkingMode: string | null = null;
  private loopPeerMcp: LoopPeerMcpLaunch | undefined;
  private sessionPeerToolsConfigured = false;
  private readonly turnOutput = new AcpTurnOutputState<KimiToolProjection>();
  private readonly configRevision: number;

  public constructor(private readonly options: KimiRunnerOptions) {
    this.configRevision = getKimiCodeConfigRevision(options.env);
    this.transport = new AcpStdioTransport({
      providerName: "Kimi Code",
      command: options.command ?? KIMI_DEFAULT_COMMAND,
      cwd: options.cwd,
      buildArgs: () => buildKimiLaunchArgs(options.agentArgs ?? []),
      buildEnv: () => buildKimiChildEnv(options.env, process.env),
      platform: options.platform,
      shutdownGraceMs: options.shutdownGraceMs,
      defaultShutdownGraceMs: KIMI_SHUTDOWN_GRACE_MS,
      spawnImpl: options.spawnImpl,
      killTreeImpl: options.killTreeImpl,
      createError: (message, code) => new KimiProtocolError(message, code),
      findForbiddenWire: findKimiForbiddenWire,
      redactDiagnostic: redactKimiDiagnostic,
      boundDiagnostic: boundKimiDiagnostic,
      diagnosticLimit: KIMI_STDERR_REPORT_LIMIT,
      onFailure: (error) => this.fail(error),
    });
  }

  private get requestBroker() {
    return this.transport.requestBroker;
  }

  public isReusable(): boolean {
    return !this.closed && !this.failed && !this.hasConfigRevisionChanged();
  }

  public getSessionInfo(): KimiSessionInfo | null {
    if (!this.sessionId) {
      return null;
    }
    return {
      acpSessionId: this.sessionId,
      resumed: this.lastResumed,
      retainedLocalSessionId: this.retainedLocalSessionId,
    };
  }

  public getConfigSnapshot(): KimiConfigSnapshot {
    const model = readKimiConfigOption(this.configOptions, KIMI_MODEL_CONFIG_ID);
    const thinking = readKimiConfigOption(this.configOptions, KIMI_THINKING_CONFIG_ID);
    const mode = readKimiConfigOption(this.configOptions, KIMI_MODE_CONFIG_ID);
    return {
      model: model?.currentValue ?? null,
      thinking: thinking?.currentValue ?? null,
      modeId: mode?.currentValue ?? this.currentModeId,
      modelOptions: model?.values ?? [],
      thinkingOptions: thinking?.values ?? [],
      modeOptions: this.modeOptions.length > 0 ? [...this.modeOptions] : mode?.values ?? [],
    };
  }

  public getThinkingAdvertisement(): "unknown" | "ready" | "unsupported" {
    const option = readKimiConfigOption(this.configOptions, KIMI_THINKING_CONFIG_ID);
    if (option) return Array.isArray(option.raw.options) ? "ready" : "unknown";
    return this.configOptionsAdvertised ? "unsupported" : "unknown";
  }

  public async start(options: KimiStartOptions = {}): Promise<KimiSessionInfo> {
    if (this.hasConfigRevisionChanged()) {
      throw new KimiProtocolError(
        "Kimi Code configuration changed; rebuild the runner and resume the ACP session",
        "config-reload-required",
      );
    }
    const currentProcessSessionId = this.sessionId && this.transport.hasChild && this.isReusable()
      ? this.sessionId : null;
    const refreshPeerTools = options.loopPeerMcp !== undefined || this.sessionPeerToolsConfigured;
    if (currentProcessSessionId && !refreshPeerTools) {
      return {
        acpSessionId: currentProcessSessionId,
        resumed: true,
        retainedLocalSessionId: this.retainedLocalSessionId,
      };
    }
    if (this.closed || this.failed) {
      throw this.failed ?? new KimiProtocolError("Kimi Code runner is closed", "closed");
    }
    const requireResume = options.requireResume === true;
    const sessionIdToResume = currentProcessSessionId ?? this.options.localSessionId;
    const mappedSessionId = isKimiResumableSessionId(sessionIdToResume)
      ? String(sessionIdToResume).trim()
      : null;
    if (requireResume && !mappedSessionId) {
      throw new KimiProtocolError(
        "Kimi Code resume requires an existing ACP session id and will not create a new session",
        "resume-required",
      );
    }
    this.loopPeerMcp = options.loopPeerMcp;
    const peerServers = buildKimiLoopPeerMcpServers(this.loopPeerMcp);
    this.sessionPeerToolsConfigured = peerServers.length > 0;
    try {
      if (!currentProcessSessionId) {
        this.launch();
        const initialized = await this.request("initialize", buildKimiInitializeParams());
        this.assertProtocolVersion(initialized);
      }
      const opened = await this.openSession(requireResume, mappedSessionId);
      const returnedSessionId = readKimiSessionId(opened);
      const acpSessionId = returnedSessionId ?? (requireResume ? mappedSessionId : null);
      if (!acpSessionId || (requireResume && returnedSessionId !== null && returnedSessionId !== mappedSessionId)) {
        throw new KimiProtocolError("Kimi Code session id was not confirmed", "session-id");
      }
      this.sessionId = acpSessionId;
      this.retainedLocalSessionId = String(this.options.localSessionId ?? "").trim() || null;
      this.lastResumed = mappedSessionId !== null && acpSessionId === mappedSessionId;
      this.applyConfigOptions(opened, true);
      this.applyModeState(opened);
      if (this.options.model) {
        await this.setModel(this.options.model);
      }
      if (this.options.modeId) {
        await this.setMode(this.options.modeId);
      }
      if (this.options.thinkingMode) {
        await this.setThinkingMode(this.options.thinkingMode);
      }
      return {
        acpSessionId,
        resumed: this.lastResumed,
        retainedLocalSessionId: this.retainedLocalSessionId,
      };
    } catch (error) {
      if (!this.closed) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
      throw error;
    }
  }

  public async prompt(text: string, handlers: KimiStreamHandlers = {}): Promise<KimiPromptResult> {
    if (typeof text !== "string" || text.trim() === "") {
      throw new KimiProtocolError("Kimi Code prompt text is empty", "empty-prompt");
    }
    if (!this.sessionId || this.closed || this.failed) {
      throw this.failed ?? new KimiProtocolError("Kimi Code session is not ready", "session-not-ready");
    }
    if (this.compaction) {
      throw new KimiProtocolError("Kimi Code 正在压缩上下文，请稍后重试", "concurrent-prompt");
    }
    if (this.promptInFlight) {
      throw new KimiProtocolError("a Kimi Code prompt is already in flight", "concurrent-prompt");
    }
    this.settledHandlers = null;
    this.settledReplayStream?.finish();
    this.settledReplayStream = null;
    this.promptInFlight = true;
    this.beginTurn(handlers);
    const epoch = this.turnEpoch;
    try {
      const result = await this.request(
        "session/prompt",
        buildKimiSessionPromptParams(this.sessionId, text),
      );
      const promptError = readKimiPromptError(result);
      if (promptError) {
        throw promptError;
      }
      const stopReason = readKimiPromptStopReason(result);
      if (!stopReason) {
        throw new KimiProtocolError("session/prompt completed without stopReason", "missing-stop-reason");
      }
      this.replayStream?.finish();
      this.turnOpen = false;
      if (handlers.onTokenUsageUpdate || handlers.onCompactionUpdate || handlers.onEvent) {
        this.settledHandlers = handlers;
        if (handlers.onEvent) {
          this.settledReplayStream = new KimiReplayStream((message) => handlers.onEvent?.(message));
        }
      }
      if (this.activeTurnEpoch === epoch) {
        handlers.onComplete?.({ stopReason });
      }
      return { stopReason };
    } finally {
      this.replayStream?.finish();
      this.replayStream = null;
      this.turnOpen = false;
      this.endTurn(epoch);
      this.promptInFlight = false;
    }
  }

  /** Injects a reminder only into the currently running ACP turn. */
  public async steer(text: string): Promise<boolean> {
    if (typeof text !== "string" || text.trim() === "") {
      throw new KimiProtocolError("Kimi Code steering text is empty", "empty-steering");
    }
    if (!this.sessionId || this.closed || this.failed || !this.promptInFlight || !this.turnOpen || this.turnCancelled) {
      return false;
    }
    const sessionId = this.sessionId;
    const result = await this.request(
      KIMI_LOOP_PEER_STEERING_METHOD,
      buildKimiSessionSteeringParams(sessionId, text),
    );
    return this.sessionId === sessionId
      && !this.closed
      && !this.turnCancelled
      && readKimiSessionSteeringAccepted(result);
  }

  public cancelTurn(): void {
    if (this.compaction) {
      this.fail(new KimiProtocolError("Kimi Code 上下文压缩已取消", "compaction-cancelled"));
      return;
    }
    this.turnCancelled = true;
    this.turnOpen = false;
    this.replayStream?.finish();
    this.replayStream = null;
    this.settledHandlers = null;
    this.settledReplayStream?.finish();
    this.settledReplayStream = null;
    if (!this.sessionId || !this.canWrite()) {
      return;
    }
    this.write({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: buildKimiSessionCancelParams(this.sessionId),
    });
  }

  public async compactSession(
    handlers: KimiStreamHandlers = {},
    options: { timeoutMs?: number; model?: string | null; thinkingValue?: string | null; modeId?: string | null } = {},
  ): Promise<KimiCompactionResult> {
    if (this.closed || this.failed) {
      throw this.failed ?? new KimiProtocolError("Kimi Code 运行器已关闭", "closed");
    }
    if (this.promptInFlight || this.compaction || this.backgroundCompaction) {
      throw new KimiProtocolError("Kimi Code 正在执行对话或上下文压缩，请稍后重试", "concurrent-prompt");
    }
    let operation!: KimiCompactionOperation;
    const outcome = new Promise<KimiCompactionResult>((resolve, reject) => {
      operation = { sent: false, started: false, completed: false, promptCompleted: false, handlers, resolve, reject };
    });
    this.compaction = operation;
    const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs : 180_000;
    const timer = setTimeout(() => {
      if (this.compaction === operation) {
        this.fail(new KimiProtocolError("Kimi Code 上下文压缩超时", "compaction-timeout"));
      }
    }, timeoutMs);
    void (async () => {
      const session = await this.start({ requireResume: true });
      if (this.compaction !== operation || this.closed) return;
      const advertised = this.compactAdvertisements.get(session.acpSessionId);
      const supported = advertised ?? await new Promise<boolean>((resolve) => {
        operation.advertisementReady = resolve;
      });
      if (this.compaction !== operation || this.closed) return;
      if (!supported) throw new KimiCompactionUnsupportedError();
      if (options.model) await this.setModel(options.model);
      if (this.compaction !== operation || this.closed) return;
      if (options.modeId) await this.setMode(options.modeId);
      if (this.compaction !== operation || this.closed) return;
      if (options.thinkingValue) await this.setThinkingMode(options.thinkingValue);
      if (this.compaction !== operation || this.closed) return;
      this.settledReplayStream?.finish();
      this.settledReplayStream = null;
      this.settledHandlers = null;
      this.turnCancelled = false;
      operation.sent = true;
      const result = await this.request("session/prompt", buildKimiSessionPromptParams(session.acpSessionId, "/compact"));
      if (this.compaction !== operation || this.closed) return;
      const promptError = readKimiPromptError(result);
      if (promptError) throw promptError;
      if (!isKimiCompletedStopReason(readKimiPromptStopReason(result))) {
        throw new KimiProtocolError("Kimi Code 上下文压缩命令未正常结束", "compaction-stop-reason");
      }
      operation.promptCompleted = true;
      this.finishCompactionIfReady(operation);
    })().catch((error: unknown) => {
      if (this.compaction === operation) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    try {
      return await outcome;
    } finally {
      clearTimeout(timer);
      if (this.compaction === operation) {
        this.compaction = null;
      }
      operation.advertisementReady?.(false);
      operation.advertisementReady = undefined;
    }
  }

  private finishCompactionIfReady(operation: KimiCompactionOperation): void {
    if (this.compaction !== operation || this.closed || !operation.started || !operation.completed || !operation.promptCompleted) {
      return;
    }
    this.settledHandlers = { onTokenUsageUpdate: operation.handlers.onTokenUsageUpdate };
    operation.resolve({ compacted: true, sessionId: this.requireSessionId() });
  }

  public async setModel(modelValue: string): Promise<KimiConfigSnapshot> {
    this.assertReadyForConfig();
    const option = readKimiConfigOption(this.configOptions, KIMI_MODEL_CONFIG_ID);
    const advertised = assertAdvertisedKimiModel(modelValue, option);
    if (advertised === this.getConfigSnapshot().model) {
      this.recheckRequestedThinking();
      return this.getConfigSnapshot();
    }
    const sessionId = this.requireSessionId();
    await applyAcpConfigOption({
      requestedValue: advertised,
      request: () => this.request(
        "session/set_config_option",
        buildKimiSetConfigOptionParams(sessionId, KIMI_MODEL_CONFIG_ID, advertised),
      ),
      applyResponse: (result) => this.applyConfigOptions(result),
      readConfirmedValue: () => this.getConfigSnapshot().model,
      formatRequestError: (error) => this.configApplyError(error, "model", advertised, this.getConfigSnapshot().model),
      createUnconfirmedError: (confirmed) => new KimiProtocolError(
        `model ${JSON.stringify(advertised)} was not confirmed; server currentValue remains ${JSON.stringify(confirmed)}`,
        "model-not-confirmed",
      ),
    });
    await this.reapplyRequestedThinking();
    return this.getConfigSnapshot();
  }

  public async setThinkingMode(thinkingMode: string): Promise<KimiConfigSnapshot> {
    this.assertReadyForConfig();
    const option = readKimiConfigOption(this.configOptions, KIMI_THINKING_CONFIG_ID);
    const advertised = assertAdvertisedKimiThinking(thinkingMode, option);
    this.requestedThinkingMode = advertised;
    if (advertised === this.getConfigSnapshot().thinking) {
      return this.getConfigSnapshot();
    }
    const sessionId = this.requireSessionId();
    await applyAcpConfigOption({
      requestedValue: advertised,
      request: () => this.request(
        "session/set_config_option",
        buildKimiSetConfigOptionParams(sessionId, KIMI_THINKING_CONFIG_ID, advertised),
      ),
      applyResponse: (result) => this.applyConfigOptions(result),
      readConfirmedValue: () => this.getConfigSnapshot().thinking,
      formatRequestError: (error) => this.configApplyError(error, "thinking", advertised, this.getConfigSnapshot().thinking),
      createUnconfirmedError: (confirmed) => new KimiProtocolError(
        `thinking ${JSON.stringify(advertised)} was not confirmed; server currentValue remains ${JSON.stringify(confirmed)}`,
        "thinking-not-confirmed",
      ),
    });
    return this.getConfigSnapshot();
  }

  public async setMode(modeId: string): Promise<KimiConfigSnapshot> {
    this.assertReadyForConfig();
    const available = this.getConfigSnapshot().modeOptions;
    const requested = String(modeId ?? "").trim();
    if (available.length > 0 && !available.includes(requested)) {
      throw new KimiProtocolError(
        `mode ${JSON.stringify(requested)} is not advertised; available: ${available.join(", ")}`,
        "mode-not-advertised",
      );
    }
    if (requested === this.getConfigSnapshot().modeId) {
      return this.getConfigSnapshot();
    }
    const sessionId = this.requireSessionId();
    let result: unknown;
    try {
      result = await this.request(
        "session/set_config_option",
        buildKimiSetConfigOptionParams(sessionId, KIMI_MODE_CONFIG_ID, requested),
      );
    } catch (error) {
      throw this.configApplyError(error, "mode", requested, this.getConfigSnapshot().modeId);
    }
    this.applyConfigOptions(result);
    this.applyModeState(result);
    const confirmed = this.getConfigSnapshot().modeId;
    if (confirmed !== null && confirmed !== requested) {
      throw new KimiProtocolError(
        `mode ${JSON.stringify(requested)} was not confirmed; server currentValue remains ${JSON.stringify(confirmed)}`,
        "mode-not-confirmed",
      );
    }
    if (confirmed === null) {
      this.currentModeId = requested;
    }
    return this.getConfigSnapshot();
  }

  /** Observe native stdio closure after requesting the existing shutdown path. */
  public async disposeAndWait(): Promise<void> {
    if (!this.closed) this.dispose();
    await this.transport.childClose;
  }

  public dispose(): void {
    if (this.closed) return;
    this.writeShutdownAttempts();
    this.fail(new KimiProtocolError("Kimi Code runner disposed", "disposed"));
  }

  private hasConfigRevisionChanged(): boolean {
    return this.configRevision !== getKimiCodeConfigRevision(this.options.env);
  }

  private launch(): void {
    this.transport.launch();
    void this.readLoop();
  }

  private async openSession(requireResume: boolean, mappedSessionId: string | null): Promise<unknown> {
    const mcpServers = buildKimiLoopPeerMcpServers(this.loopPeerMcp);
    if (!mappedSessionId) {
      return this.request("session/new", buildKimiSessionNewParams(this.options.cwd, mcpServers));
    }
    try {
      return await this.request(
        "session/resume",
        buildKimiSessionResumeParams(mappedSessionId, this.options.cwd, mcpServers),
      );
    } catch (error) {
      if (requireResume || this.closed || this.failed) {
        throw error;
      }
      this.lastResumed = false;
      return this.request("session/new", buildKimiSessionNewParams(this.options.cwd, mcpServers));
    }
  }

  private assertProtocolVersion(initialized: unknown): void {
    const record = initialized && typeof initialized === "object"
      ? initialized as { protocolVersion?: unknown }
      : null;
    if (record?.protocolVersion !== KIMI_ACP_PROTOCOL_VERSION) {
      throw new KimiProtocolError(
        "Kimi Code ACP initialize did not confirm protocolVersion 1",
        "protocol-version",
      );
    }
  }

  private assertReadyForConfig(): void {
    if (!this.sessionId || this.closed || this.failed) {
      throw this.failed ?? new KimiProtocolError("Kimi Code session is not ready", "session-not-ready");
    }
  }

  private requireSessionId(): string {
    const sessionId = this.sessionId;
    if (!sessionId) {
      throw new KimiProtocolError("Kimi Code session is not ready", "session-not-ready");
    }
    return sessionId;
  }

  private recheckRequestedThinking(): void {
    if (this.requestedThinkingMode === null) {
      return;
    }
    assertAdvertisedKimiThinking(
      this.requestedThinkingMode,
      readKimiConfigOption(this.configOptions, KIMI_THINKING_CONFIG_ID),
    );
  }

  private async reapplyRequestedThinking(): Promise<void> {
    if (this.requestedThinkingMode === null) {
      return;
    }
    const requested = this.requestedThinkingMode;
    assertAdvertisedKimiThinking(
      requested,
      readKimiConfigOption(this.configOptions, KIMI_THINKING_CONFIG_ID),
    );
    if (requested === this.getConfigSnapshot().thinking) {
      return;
    }
    await this.setThinkingMode(requested);
  }

  private configApplyError(error: unknown, label: string, requested: string, confirmed: string | null): Error {
    if (error instanceof KimiProtocolError && error.code !== "rpc-error" && error.code !== "turn-failed") {
      return error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    return new KimiProtocolError(
      `${label} ${JSON.stringify(requested)} was not applied; confirmed value remains ${JSON.stringify(confirmed)}: ${reason}`,
      error instanceof KimiProtocolError ? error.code : "rpc-error",
      error instanceof KimiProtocolError ? error.rpcCode : undefined,
    );
  }

  private beginTurn(handlers: KimiStreamHandlers): void {
    this.settledHandlers = null;
    this.settledReplayStream?.finish();
    this.settledReplayStream = null;
    this.turnOutput.beginTurn();
    this.turnEpoch += 1;
    this.activeTurnEpoch = this.turnEpoch;
    this.turnCancelled = false;
    this.turnOpen = true;
    this.activeHandlers = handlers;
    this.replayStream = new KimiReplayStream((message) => handlers.onEvent?.(message));
  }

  private endTurn(epoch: number): void {
    if (this.activeTurnEpoch !== epoch) {
      return;
    }
    this.activeHandlers = null;
    this.turnOpen = false;
  }

  private async readLoop(): Promise<void> {
    const lines = this.transport.lines;
    if (!lines) {
      return;
    }
    await dispatchAcpInbound({
      lines,
      parseLine: parseKimiJsonRpcLine,
      requestBroker: this.requestBroker,
      formatRpcError: formatKimiRpcError,
      isClosed: () => this.closed,
      onInvalidFrame: (error) => this.fail(new KimiProtocolError(`Kimi Code protocol frame invalid: ${error}`, "protocol")),
      onReadError: (error) => this.fail(error),
      onUnexpectedEof: () => this.fail(new KimiProtocolError("Kimi Code stdout ended", "exited")),
      onServerRequest: (message) => this.answerServerRequest(message),
      onSessionUpdate: (message) => this.handleSessionUpdate(message),
    });
  }

  private handleSessionUpdate(message: KimiJsonRpcMessage): void {
    if (this.closed) return;
    const sessionId = readKimiUpdateSessionId(message);
    const body = readKimiSessionUpdateBody(message);
    if (sessionId && body?.sessionUpdate === "available_commands_update" && (!this.sessionId || sessionId === this.sessionId)) {
      const supported = Array.isArray(body.availableCommands) && body.availableCommands.some((command: unknown) =>
        command !== null && typeof command === "object" && (command as { name?: unknown }).name === "compact");
      this.compactAdvertisements.set(sessionId, supported);
      if (sessionId === this.sessionId) this.compaction?.advertisementReady?.(supported);
      return;
    }
    if (!sessionId || sessionId !== this.sessionId) {
      return;
    }
    if (!body) {
      return;
    }
    const update = classifyKimiSessionUpdate(body);
    if (this.closed || this.turnCancelled) return;
    if (this.compaction) {
      const operation = this.compaction;
      if (!operation.sent) return;
      if (update.type === "usage") {
        const usage = readKimiTokenUsageUpdate(update.used, update.size);
        if (usage) operation.handlers.onTokenUsageUpdate?.(usage);
      } else if (update.type === "assistant_text") {
        const compaction = readKimiCompactionUpdate(update.text);
        if (compaction?.status === "started") operation.started = true;
        if (compaction?.status === "completed" && operation.started) operation.completed = true;
        if (compaction && ["cancelled", "blocked", "failed"].includes(compaction.status)) {
          this.fail(new KimiProtocolError(compaction.text, `compaction-${compaction.status}`));
          return;
        }
        this.finishCompactionIfReady(operation);
      }
      return;
    }
    if (update.type === "assistant_text") {
      const compaction = readKimiCompactionUpdate(update.text);
      if (compaction) {
        this.backgroundCompaction = compaction.status === "started";
        (this.activeHandlers ?? this.settledHandlers)?.onCompactionUpdate?.(compaction);
        return;
      }
    }
    if (this.settledHandlers && !this.turnOpen && !this.turnCancelled) {
      if (update.type === "usage") {
        const usage = readKimiTokenUsageUpdate(update.used, update.size);
        if (usage) {
          this.settledHandlers.onTokenUsageUpdate?.(usage);
        }
        return;
      }
      if (update.type === "assistant_text") {
        const compaction = readKimiCompactionUpdate(update.text);
        if (compaction) {
          this.settledHandlers.onCompactionUpdate?.(compaction);
        }
      }
      this.settledReplayStream?.append(message);
      return;
    }
    if (update.type === "config") {
      this.replaceConfigOptions(update.configOptions, true);
    }
    if (update.type === "mode") {
      this.currentModeId = update.modeId || this.currentModeId;
      this.activeHandlers?.onModeUpdate?.(update.modeId);
    }
    if (!this.turnOpen || this.turnCancelled || !this.activeHandlers) {
      return;
    }
    const handlers = this.activeHandlers;
    this.replayStream?.append(message);
    handlers.onActivity?.();
    if (update.type === "assistant_text") {
      this.emitText(handlers, "assistant", update.messageId, update.text);
      return;
    }
    if (update.type === "thinking") {
      const delta = this.acceptTurnText(update.messageId || "thinking", update.text);
      if (delta) {
        handlers.onTrace?.(delta, "thinking");
      }
      return;
    }
    if (update.type === "plan") {
      if (this.turnOutput.shouldEmitTaskList(update.items)) {
        handlers.onTaskListUpdate?.(update.items);
      }
      return;
    }
    if (update.type === "tool") {
      this.emitTool(handlers, update);
      return;
    }
    if (update.type === "usage") {
      const usage = readKimiTokenUsageUpdate(update.used, update.size);
      if (usage) {
        handlers.onTokenUsageUpdate?.(usage);
      }
    }
  }

  private emitText(
    handlers: KimiStreamHandlers,
    kind: "assistant" | "thinking",
    messageId: string,
    text: string,
  ): void {
    const delta = this.acceptTurnText(messageId || `turn:${this.activeTurnEpoch}:${kind}`, text);
    if (!delta) {
      return;
    }
    if (kind === "assistant") {
      handlers.onAssistantDelta?.(delta);
    }
  }

  private acceptTurnText(messageId: string, text: string): string | null {
    const key = messageId || `turn:${this.activeTurnEpoch}`;
    return this.turnOutput.acceptText(key, text);
  }

  private emitTool(
    handlers: KimiStreamHandlers,
    update: {
      toolCallId: string;
      title?: string;
      kind?: string;
      status?: string;
      rawInput?: unknown;
      contentText: string;
    },
  ): void {
    const trace = this.turnOutput.projectTool(update, projectKimiToolUpdate);
    if (!trace) {
      return;
    }
    handlers.onTrace?.(this.redactTrace(trace), "tool-use", { toolCallId: update.toolCallId });
  }

  private async answerServerRequest(message: KimiJsonRpcMessage): Promise<void> {
    const method = String(message.method ?? "");
    if (method !== "session/request_permission") {
      this.reply(message.id, undefined, buildKimiMethodNotFoundError(method));
      return;
    }
    const offer = readKimiPermissionOffer(message.params);
    const epoch = this.activeTurnEpoch;
    const handlers = this.activeHandlers;
    let resolution: { result?: unknown; error?: unknown } | null | undefined;
    if (
      !handlers
      || !this.turnOpen
      || this.turnCancelled
      || this.closed
      || offer.sessionId !== this.sessionId
    ) {
      resolution = null;
    } else {
      try {
        resolution = await handlers.onRequest?.({ method, params: message.params });
      } catch (error) {
        resolution = { error: { message: error instanceof Error ? error.message : String(error) } };
      }
    }
    if (
      this.closed
      || this.turnCancelled
      || this.activeTurnEpoch !== epoch
      || this.activeHandlers !== handlers
      || offer.sessionId !== this.sessionId
    ) {
      resolution = null;
    }
    // Plan mode must never be bypassed: only non-plan turns may auto-approve.
    const decision = resolveKimiPermissionDecision(this.options.denyToolPermissions ? null : resolution, offer, {
      allowTools: !this.options.denyToolPermissions && this.currentModeId !== "plan",
    });
    this.reply(message.id, buildKimiPermissionResult(decision));
  }

  private reply(id: unknown, result?: unknown, error?: unknown): void {
    this.transport.reply(id, result, error, this.closed);
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.failed || this.closed) {
      return Promise.reject(this.failed ?? new KimiProtocolError("Kimi Code runner is closed", "closed"));
    }
    return this.transport.request(method, params, this.closed);
  }

  private write(message: Record<string, unknown>): void {
    this.transport.write(message, this.closed);
  }

  private writeShutdownAttempts(): void {
    this.transport.writeShutdownAttempts({
      sessionId: this.sessionId,
      runnerClosed: this.closed,
      buildCancelParams: buildKimiSessionCancelParams,
      buildCloseParams: buildKimiSessionCloseParams,
    });
  }

  private canWrite(): boolean {
    return this.transport.canWrite(this.closed);
  }

  private applyConfigOptions(source: unknown, replaceEmpty = false): void {
    const options = readKimiConfigOptions(source);
    if (hasKimiConfigOptions(source) && (replaceEmpty || options.length > 0)) {
      this.replaceConfigOptions(options, replaceEmpty);
    }
  }

  private replaceConfigOptions(options: KimiConfigOption[], replaceEmpty = false): void {
    if (options.length === 0 && !replaceEmpty) return;
    this.configOptionsAdvertised = true;
    this.configOptions = options;
    const mode = readKimiConfigOption(options, KIMI_MODE_CONFIG_ID);
    if (mode?.currentValue) {
      this.currentModeId = mode.currentValue;
    }
  }

  private applyModeState(source: unknown): void {
    const state = readKimiModeState(source);
    if (state.available.length > 0) {
      this.modeOptions = state.available;
    }
    if (state.currentModeId) {
      this.currentModeId = state.currentModeId;
    }
  }

  private redactTrace(text: string): string {
    return this.transport.redactTrace(text);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.failed = this.failed ?? error;
    this.compaction?.reject(this.failed);
    this.closed = true;
    this.turnCancelled = true;
    this.turnOpen = false;
    this.activeHandlers = null;
    this.settledHandlers = null;
    this.settledReplayStream?.finish();
    this.settledReplayStream = null;
    this.promptInFlight = false;
    this.transport.shutdown(this.failed);
  }
}
