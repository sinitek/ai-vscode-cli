import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { dispatchAcpInbound } from "./acpInboundDispatcher";
import {
  AcpStdioTransport,
  type AcpStdioChild,
  type AcpStdioKillTree,
  type AcpStdioSpawn,
} from "./acpStdioTransport";
import { applyAcpConfigOption } from "./acpConfigApplication";
import { AcpTurnOutputState } from "./acpTurnOutputState";
import { buildDshLoopPeerMcpServer, confirmDshLoopPeerAvailability } from "./dshLoopPeer";
import type { LoopPeerMcpLaunch } from "../loopPeerCommunication";
import {
  buildDshDelegationMcpServer,
  buildDshDelegationProfilePatch,
} from "./dshDelegationFiles";
import {
  assertAdvertisedDshModel,
  assertAdvertisedDshReasoning,
  boundDshDiagnostic,
  buildDshChildEnv,
  buildDshInitializeParams,
  buildDshLaunchArgs,
  buildDshMethodNotFoundError,
  buildDshPermissionResult,
  buildDshSessionCancelParams,
  buildDshSessionCloseParams,
  buildDshSessionNewParams,
  buildDshSessionPromptParams,
  buildDshSessionResumeParams,
  buildDshSetConfigOptionParams,
  classifyDshSessionUpdate,
  DshCompactionUnsupportedError,
  DshProtocolError,
  DSH_ACP_PROTOCOL_VERSION,
  DSH_DEFAULT_COMMAND,
  DSH_MODEL_CONFIG_ID,
  DSH_REASONING_CONFIG_ID,
  DSH_SHUTDOWN_GRACE_MS,
  DSH_STDERR_REPORT_LIMIT,
  type DshTaskListItem,
  findDshForbiddenWire,
  formatDshRpcError,
  isDshResumableSessionId,
  parseDshJsonRpcLine,
  projectDshToolUpdate,
  readDshConfigOption,
  readDshConfigOptions,
  readDshPermissionOffer,
  readDshPromptStopReason,
  readDshSessionId,
  readDshSessionUpdateBody,
  readDshTokenUsageUpdate,
  readDshUpdateSessionId,
  redactDshDiagnostic,
  resolveDshPermissionDecision,
  type DshConfigOption,
  type DshJsonRpcMessage,
  type DshTokenUsageUpdate,
  type DshToolProjection,
} from "./dshAppServerProtocol";

export {
  DshCompactionUnsupportedError,
  DshProtocolError,
  type DshConfigOption,
  type DshTokenUsageUpdate,
};

export type DshChild = AcpStdioChild;
export type DshSpawn = AcpStdioSpawn<DshChild>;
export type DshKillTree = AcpStdioKillTree<DshChild>;

export type DshTraceKind = "thinking" | "normal" | "tool-use" | "error";

export type DshStreamHandlers = {
  onPromptSent?: () => void;
  onRequest?: (request: { method: string; params?: unknown }) =>
    | Promise<{ result?: unknown; error?: unknown } | null | undefined>
    | { result?: unknown; error?: unknown }
    | null
    | undefined;
  onAssistantDelta?: (text: string) => void;
  onTrace?: (content: string, kind?: DshTraceKind, meta?: { toolCallId?: string }) => void;
  onTaskListUpdate?: (items: DshTaskListItem[]) => void;
  onEvent?: (message: DshJsonRpcMessage) => void;
  onActivity?: () => void;
  onComplete?: (meta: { stopReason: string }) => void;
  onTokenUsageUpdate?: (update: DshTokenUsageUpdate) => void;
};

export type DshRunnerOptions = {
  cwd: string;
  command?: string;
  agentArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  thinkingMode?: string | null;
  localSessionId?: string | null;
  spawnImpl?: DshSpawn;
  killTreeImpl?: DshKillTree;
  platform?: NodeJS.Platform;
  shutdownGraceMs?: number;
  delegatedReadOnlyWorkspace?: string;
  loopPeerMcp?: LoopPeerMcpLaunch;
};

export type DshStartOptions = {
  requireResume?: boolean;
};

export type DshSessionInfo = {
  acpSessionId: string;
  resumed: boolean;
  retainedLocalSessionId: string | null;
};

export type DshPromptResult = {
  stopReason: string;
};

export type DshConfigSnapshot = {
  model: string | null;
  reasoningEffort: string | null;
  modelOptions: string[];
  reasoningOptions: string[];
};

export class DshInteractiveRunner {
  private readonly transport: AcpStdioTransport<DshChild>;
  private sessionId: string | null = null;
  private retainedLocalSessionId: string | null = null;
  private lastResumed = false;
  private closed = false;
  private failed: Error | null = null;
  private promptInFlight = false;
  private turnCancelled = false;
  private turnEpoch = 0;
  private activeTurnEpoch = 0;
  private activeHandlers: DshStreamHandlers | null = null;
  private turnOpen = false;
  private configOptions: DshConfigOption[] = [];
  private requestedThinkingMode: string | null = null;
  private readonly turnOutput = new AcpTurnOutputState<DshToolProjection>();
  private delegationPatchDirectory: string | null = null;
  private delegationPatchCleanup: Promise<void> | null = null;
  public constructor(private readonly options: DshRunnerOptions) {
    this.transport = new AcpStdioTransport({
      providerName: "DSH",
      command: options.command ?? DSH_DEFAULT_COMMAND,
      cwd: options.cwd,
      buildArgs: () => buildDshLaunchArgs([
        ...(options.agentArgs ?? []),
        ...(this.delegationPatchDirectory ? ["--patch", path.join(this.delegationPatchDirectory, "readonly.yml")] : []),
      ]),
      buildEnv: () => buildDshChildEnv(options.env, process.env),
      platform: options.platform,
      shutdownGraceMs: options.shutdownGraceMs,
      defaultShutdownGraceMs: DSH_SHUTDOWN_GRACE_MS,
      spawnImpl: options.spawnImpl,
      killTreeImpl: options.killTreeImpl,
      createError: (message, code) => new DshProtocolError(message, code),
      findForbiddenWire: findDshForbiddenWire,
      redactDiagnostic: redactDshDiagnostic,
      boundDiagnostic: boundDshDiagnostic,
      diagnosticLimit: DSH_STDERR_REPORT_LIMIT,
      onFailure: (error) => this.fail(error),
    });
  }

  private get requestBroker() {
    return this.transport.requestBroker;
  }

  public isReusable(): boolean {
    return !this.closed && !this.failed;
  }

  public getSessionInfo(): DshSessionInfo | null {
    if (!this.sessionId) {
      return null;
    }
    return {
      acpSessionId: this.sessionId,
      resumed: this.lastResumed,
      retainedLocalSessionId: this.retainedLocalSessionId,
    };
  }

  public getConfigSnapshot(): DshConfigSnapshot {
    const model = readDshConfigOption(this.configOptions, DSH_MODEL_CONFIG_ID);
    const reasoning = readDshConfigOption(this.configOptions, DSH_REASONING_CONFIG_ID);
    return {
      model: model?.currentValue ?? null,
      reasoningEffort: reasoning?.currentValue ?? null,
      modelOptions: model?.values ?? [],
      reasoningOptions: reasoning?.values ?? [],
    };
  }

  public async start(options: DshStartOptions = {}): Promise<DshSessionInfo> {
    if (this.sessionId && this.transport.hasChild && this.isReusable()) {
      return {
        acpSessionId: this.sessionId,
        resumed: true,
        retainedLocalSessionId: this.retainedLocalSessionId,
      };
    }
    if (this.closed || this.failed) {
      throw this.failed ?? new DshProtocolError("DSH runner is closed", "closed");
    }
    const requireResume = options.requireResume === true;
    const mappedSessionId = isDshResumableSessionId(this.options.localSessionId)
      ? String(this.options.localSessionId).trim()
      : null;
    if (this.options.delegatedReadOnlyWorkspace && mappedSessionId) {
      throw new DshProtocolError("DSH delegated read-only sessions must be fresh and cannot resume", "delegation-resume");
    }
    if (requireResume && !mappedSessionId) {
      throw new DshProtocolError(
        "DSH resume requires an existing ACP session id and will not create a new session",
        "resume-required",
      );
    }
    try {
      if (this.options.delegatedReadOnlyWorkspace) {
        await this.prepareDelegationProfilePatch();
      }
      this.launch();
      void this.transport.childClose
        .then(() => this.cleanupDelegationProfilePatch())
        .catch(() => undefined);
      const initialized = await this.request("initialize", buildDshInitializeParams());
      this.assertProtocolVersion(initialized);
      const created = await this.openSession(requireResume, mappedSessionId);
      const returnedSessionId = readDshSessionId(created);
      // session/resume on 0.2.1-rc.2 can succeed with configOptions and no
      // repeated sessionId. Keep the requested id. A different id still fails.
      const acpSessionId = returnedSessionId ?? (requireResume ? mappedSessionId : null);
      if (!acpSessionId || (requireResume && acpSessionId !== mappedSessionId)) {
        throw new DshProtocolError("DSH session id was not confirmed", "session-id");
      }
      this.sessionId = acpSessionId;
      this.retainedLocalSessionId = String(this.options.localSessionId ?? "").trim() || null;
      this.lastResumed = mappedSessionId !== null && acpSessionId === mappedSessionId;
      this.replaceConfigOptions(readDshConfigOptions(created));
      if (this.options.model) {
        await this.setModel(this.options.model);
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
      if (!this.transport.hasChild) {
        await this.cleanupDelegationProfilePatch();
      }
      throw error;
    }
  }

  public async prompt(text: string, handlers: DshStreamHandlers = {}): Promise<DshPromptResult> {
    if (typeof text !== "string" || text.trim() === "") {
      throw new DshProtocolError("DSH prompt text is empty", "empty-prompt");
    }
    if (!this.sessionId || this.closed || this.failed) {
      throw this.failed ?? new DshProtocolError("DSH session is not ready", "session-not-ready");
    }
    if (this.promptInFlight) {
      throw new DshProtocolError("a DSH prompt is already in flight", "concurrent-prompt");
    }
    this.promptInFlight = true;
    this.beginTurn(handlers);
    const epoch = this.turnEpoch;
    try {
      const params = buildDshSessionPromptParams(this.sessionId, text);
      const result = await this.requestBroker.request((id) => {
        this.write({ jsonrpc: "2.0", id, method: "session/prompt", params });
        handlers.onPromptSent?.();
      });
      const stopReason = readDshPromptStopReason(result);
      if (!stopReason) {
        throw new DshProtocolError("session/prompt completed without stopReason", "missing-stop-reason");
      }
      this.turnOpen = false;
      if (this.activeTurnEpoch === epoch) {
        handlers.onComplete?.({ stopReason });
      }
      return { stopReason };
    } finally {
      this.turnOpen = false;
      this.endTurn(epoch);
      this.promptInFlight = false;
    }
  }

  public cancelTurn(): void {
    this.turnCancelled = true;
    this.turnOpen = false;
    if (!this.sessionId || !this.canWrite()) {
      return;
    }
    this.write({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: buildDshSessionCancelParams(this.sessionId),
    });
  }

  public async compactSession(): Promise<never> {
    throw new DshCompactionUnsupportedError();
  }

  public async setModel(modelWireValue: string): Promise<DshConfigSnapshot> {
    this.assertReadyForConfig();
    const advertised = this.getConfigSnapshot().modelOptions;
    assertAdvertisedDshModel(modelWireValue, advertised);
    if (modelWireValue === this.getConfigSnapshot().model) {
      this.recheckRequestedThinking();
      return this.getConfigSnapshot();
    }
    const sessionId = this.sessionId;
    if (!sessionId) {
      throw new DshProtocolError("DSH session is not ready", "session-not-ready");
    }
    await applyAcpConfigOption({
      requestedValue: modelWireValue,
      request: () => this.request(
        "session/set_config_option",
        buildDshSetConfigOptionParams(sessionId, DSH_MODEL_CONFIG_ID, modelWireValue),
      ),
      applyResponse: (result) => this.replaceConfigOptions(readDshConfigOptions(result)),
      readConfirmedValue: () => this.getConfigSnapshot().model,
      formatRequestError: (error) => this.configApplyError(error, "model", modelWireValue, this.getConfigSnapshot().model),
      createUnconfirmedError: (confirmed) => new DshProtocolError(
        `model ${JSON.stringify(modelWireValue)} was not confirmed; server currentValue remains ${JSON.stringify(confirmed)}`,
        "model-not-confirmed",
      ),
    });
    await this.reapplyRequestedThinking();
    return this.getConfigSnapshot();
  }

  public async setThinkingMode(thinkingMode: string): Promise<DshConfigSnapshot> {
    this.assertReadyForConfig();
    const advertised = this.getConfigSnapshot().reasoningOptions;
    assertAdvertisedDshReasoning(thinkingMode, advertised);
    this.requestedThinkingMode = thinkingMode;
    if (thinkingMode === this.getConfigSnapshot().reasoningEffort) {
      return this.getConfigSnapshot();
    }
    const sessionId = this.sessionId;
    if (!sessionId) {
      throw new DshProtocolError("DSH session is not ready", "session-not-ready");
    }
    await applyAcpConfigOption({
      requestedValue: thinkingMode,
      request: () => this.request(
        "session/set_config_option",
        buildDshSetConfigOptionParams(sessionId, DSH_REASONING_CONFIG_ID, thinkingMode),
      ),
      applyResponse: (result) => this.replaceConfigOptions(readDshConfigOptions(result)),
      readConfirmedValue: () => this.getConfigSnapshot().reasoningEffort,
      formatRequestError: (error) => this.configApplyError(error, "reasoning effort", thinkingMode, this.getConfigSnapshot().reasoningEffort),
      createUnconfirmedError: (confirmed) => new DshProtocolError(
        `reasoning effort ${JSON.stringify(thinkingMode)} was not confirmed; server currentValue remains ${JSON.stringify(confirmed)}`,
        "reasoning-not-confirmed",
      ),
    });
    return this.getConfigSnapshot();
  }

  /** Observe native stdio closure after requesting the existing shutdown path. */
  public async disposeAndWait(): Promise<void> {
    if (!this.closed) this.dispose();
    await this.transport.childClose;
    await this.cleanupDelegationProfilePatch();
  }

  public dispose(): void {
    if (this.closed) return;
    this.writeShutdownAttempts();
    this.fail(new DshProtocolError("DSH runner disposed", "disposed"));
  }

  private launch(): void {
    this.transport.launch();
    void this.readLoop();
  }

  private async openSession(requireResume: boolean, mappedSessionId: string | null): Promise<unknown> {
    const mcpServers: Record<string, unknown>[] = [];
    if (this.options.delegatedReadOnlyWorkspace) {
      mcpServers.push(buildDshDelegationMcpServer(this.options.delegatedReadOnlyWorkspace));
    }
    const peerServer = this.options.loopPeerMcp
      ? buildDshLoopPeerMcpServer(this.options.loopPeerMcp)
      : null;
    if (peerServer) {
      mcpServers.push(peerServer);
    } else if (this.options.loopPeerMcp) {
      this.options.loopPeerMcp.setAvailable(false);
    }
    if (!mappedSessionId) {
      return this.request("session/new", buildDshSessionNewParams(this.options.cwd, mcpServers));
    }
    try {
      return await this.request(
        "session/resume",
        buildDshSessionResumeParams(mappedSessionId, this.options.cwd, mcpServers),
      );
    } catch (error) {
      if (requireResume || this.closed || this.failed) {
        throw error;
      }
      this.lastResumed = false;
      return this.request("session/new", buildDshSessionNewParams(this.options.cwd, mcpServers));
    }
  }

  public confirmLoopPeerAvailability(): boolean {
    return this.options.loopPeerMcp
      ? confirmDshLoopPeerAvailability(this.options.loopPeerMcp)
      : false;
  }

  private async prepareDelegationProfilePatch(): Promise<void> {
    if (this.delegationPatchDirectory) {
      return;
    }
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-dsh-vibe-readonly-"));
    this.delegationPatchDirectory = directory;
    try {
      await fs.writeFile(path.join(directory, "readonly.yml"), buildDshDelegationProfilePatch(), {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch (error) {
      await this.cleanupDelegationProfilePatch();
      throw error;
    }
  }

  private cleanupDelegationProfilePatch(): Promise<void> {
    if (this.delegationPatchCleanup) {
      return this.delegationPatchCleanup;
    }
    const directory = this.delegationPatchDirectory;
    if (!directory) {
      return Promise.resolve();
    }
    this.delegationPatchDirectory = null;
    this.delegationPatchCleanup = fs.rm(directory, { recursive: true, force: true }).finally(() => {
      this.delegationPatchCleanup = null;
    });
    return this.delegationPatchCleanup;
  }

  private assertProtocolVersion(initialized: unknown): void {
    const record = initialized && typeof initialized === "object"
      ? initialized as { protocolVersion?: unknown }
      : null;
    if (record?.protocolVersion !== DSH_ACP_PROTOCOL_VERSION) {
      throw new DshProtocolError("DSH ACP initialize did not confirm protocolVersion 1", "protocol-version");
    }
  }

  private assertReadyForConfig(): void {
    if (!this.sessionId || this.closed || this.failed) {
      throw this.failed ?? new DshProtocolError("DSH session is not ready", "session-not-ready");
    }
  }

  private recheckRequestedThinking(): void {
    if (this.requestedThinkingMode === null) {
      return;
    }
    assertAdvertisedDshReasoning(this.requestedThinkingMode, this.getConfigSnapshot().reasoningOptions);
  }

  private async reapplyRequestedThinking(): Promise<void> {
    if (this.requestedThinkingMode === null) {
      return;
    }
    const requested = this.requestedThinkingMode;
    assertAdvertisedDshReasoning(requested, this.getConfigSnapshot().reasoningOptions);
    if (requested === this.getConfigSnapshot().reasoningEffort) {
      return;
    }
    await this.setThinkingMode(requested);
  }

  private configApplyError(error: unknown, label: string, requested: string, confirmed: string | null): Error {
    if (error instanceof DshProtocolError && error.code !== "rpc-error" && error.code !== "turn-failed") {
      return error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    return new DshProtocolError(
      `${label} ${JSON.stringify(requested)} was not applied; confirmed value remains ${JSON.stringify(confirmed)}: ${reason}`,
      error instanceof DshProtocolError ? error.code : "rpc-error",
      error instanceof DshProtocolError ? error.rpcCode : undefined,
    );
  }

  private beginTurn(handlers: DshStreamHandlers): void {
    this.turnOutput.beginTurn();
    this.turnEpoch += 1;
    this.activeTurnEpoch = this.turnEpoch;
    this.turnCancelled = false;
    this.turnOpen = true;
    this.activeHandlers = handlers;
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
      parseLine: parseDshJsonRpcLine,
      requestBroker: this.requestBroker,
      formatRpcError: formatDshRpcError,
      isClosed: () => this.closed,
      onInvalidFrame: (error) => this.fail(new DshProtocolError(`DSH protocol frame invalid: ${error}`, "protocol")),
      onReadError: (error) => this.fail(error),
      onUnexpectedEof: () => this.fail(new DshProtocolError("DSH stdout ended", "exited")),
      onServerRequest: (message) => this.answerServerRequest(message),
      onSessionUpdate: (message) => this.handleSessionUpdate(message),
    });
  }

  private handleSessionUpdate(message: DshJsonRpcMessage): void {
    const sessionId = readDshUpdateSessionId(message);
    if (!sessionId || sessionId !== this.sessionId) {
      return;
    }
    const body = readDshSessionUpdateBody(message);
    if (!body) {
      return;
    }
    const update = classifyDshSessionUpdate(body);
    if (update.type === "config") {
      this.replaceConfigOptions(update.configOptions);
    }
    if (!this.turnOpen || this.turnCancelled || !this.activeHandlers) {
      return;
    }
    const handlers = this.activeHandlers;
    handlers.onEvent?.(message);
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
      const usage = readDshTokenUsageUpdate(update.used, update.size);
      if (usage) {
        handlers.onTokenUsageUpdate?.(usage);
      }
    }
  }

  private emitText(
    handlers: DshStreamHandlers,
    kind: "assistant" | "thinking",
    messageId: string,
    text: string,
  ): void {
    const delta = this.acceptTurnText(messageId || kind, text);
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
    handlers: DshStreamHandlers,
    update: { toolCallId: string; title?: string; status?: string; rawInput?: unknown; contentText: string },
  ): void {
    const trace = this.turnOutput.projectTool(update, projectDshToolUpdate);
    if (!trace) {
      return;
    }
    handlers.onTrace?.(this.redactTrace(trace), "tool-use", { toolCallId: update.toolCallId });
  }

  private async answerServerRequest(message: DshJsonRpcMessage): Promise<void> {
    const method = String(message.method ?? "");
    if (method !== "session/request_permission") {
      this.reply(message.id, undefined, buildDshMethodNotFoundError(method));
      return;
    }
    const offer = readDshPermissionOffer(message.params);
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
    const decision = resolveDshPermissionDecision(resolution, offer.optionIds);
    this.reply(message.id, buildDshPermissionResult(decision));
  }

  private reply(id: unknown, result?: unknown, error?: unknown): void {
    this.transport.reply(id, result, error, this.closed);
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.failed || this.closed) {
      return Promise.reject(this.failed ?? new DshProtocolError("DSH runner is closed", "closed"));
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
      buildCancelParams: buildDshSessionCancelParams,
      buildCloseParams: buildDshSessionCloseParams,
    });
  }

  private canWrite(): boolean {
    return this.transport.canWrite(this.closed);
  }

  private replaceConfigOptions(options: DshConfigOption[]): void {
    if (options.length === 0) {
      return;
    }
    this.configOptions = options;
  }

  private redactTrace(text: string): string {
    return this.transport.redactTrace(text);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.failed = this.failed ?? error;
    this.closed = true;
    this.turnCancelled = true;
    this.turnOpen = false;
    this.activeHandlers = null;
    this.promptInFlight = false;
    this.transport.shutdown(this.failed);
  }
}
