import { CliName, InteractiveMode, ThinkingMode } from "../cli/types";
import { randomUUID } from "node:crypto";
import { resolveCodexReviewProvider } from "./codexReviewProvider";
import { CodexReviewBindingTrace } from "./codexReviewBindingTrace";
import { waitForLoopInvocation } from "../loopWaitWatchdog";
import { isAbsolute } from "node:path";
import { realpath } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { t } from "../i18n";
import { freezeCodexRuntimePorts, type CodexRuntimePorts } from "./codexRuntimePorts";
import {
  extractCodexRawResponseToolCall,
  extractCodexSubagentLifecycleUpdates,
  extractCodexWaitTimeoutPayload,
  extractCodexEventTurnId,
  isCodexFinalAnswerPhase,
  isCodexFinalAnswerAgentMessage,
  normalizeCodexExecItemType,
  isCodexContextCompactionCompletedNotification,
  isCodexSubagentThreadEvent,
  shouldSettleObservedCodexPrimaryTurn,
  type CodexSubagentUpdate,
} from "./codexAppServerEvents";
import {
  buildAppServerRequestResolution,
  buildForwardedRawEvent,
  codexAssistantItemIdentity,
  extractCodexAgentMessageText,
  buildTurnFailureMessage,
  type JsonRpcResolution,
} from "./codexAppServerProtocol";
import {
  extractCodexThreadTokenUsage,
  type CodexTokenUsageUpdate,
} from "./codexTokenUsage";
import { detectCodexRateLimitErrorMessage } from "./codexErrorClassifier";
import {
  buildCodexChildEnv,
  buildCodexWorkspaceTrustConfigOverride,
  ensureCodexProjectTrusted,
  resolveCodexModelProvider,
  resolveCodexConfigPath,
  resolveCodexProjectPath,
} from "./codexRuntimeConfig";
import { assertCodexRuntimeConfigEvidence, type CodexRuntimeConfigEvidence } from "../config/codexRuntimeConfigIdentity";
import { codexReviewNativeEffort, readCodexReviewExecutableIdentity, type CodexReviewBinding } from "../extensionHost/loopplusclonereviewcodextransport";
import { isRetryableCloneReviewProbe, type CloneReviewBindingDiagnosticReason } from "../loopplusclonereview";
import {
  buildCodexAppServerArgs,
  buildCodexAppServerConfig,
  buildCodexAppServerInitializeParams,
  buildCodexThreadOptions,
  buildCodexThreadParams,
  buildCodexTurnStartParams,
  buildCodexTurnInput,
  collectArgValues,
  createCodexTurnAssistantObserver,
  createCodexAbortError,
  createCodexRunnerDisposedError,
  emitCodexVisibleErrorTrace,
  emitCodexTodoListUpdate,
  handleCodexItemEvent,
  handleCodexReasoningNotification,
  isCodexPrimaryToolItemType,
  type CodexAssistantDeltaMeta as CodexRuntimeAssistantDeltaMeta,
  type CodexReasoningBufferState,
  type CodexRuntimeTraceKind,
  type CodexRuntimeTraceMeta,
} from "./codexRunnerRuntime";
import { resolveSpawnCommand } from "./codexRunnerProcessCore";
import { canShareCodexAppServer, resolveCodexThreadUnloadCapability } from "./codexAppServerCapabilitiesCore";
import {
  acquireCodexAppServer,
  buildCodexAppServerConnectionKey,
  type CodexAppServerCloseInfo,
  type CodexAppServerConnection,
  type CodexAppServerListener,
  type CodexAppServerNotificationSource,
} from "./codexAppServerPoolCore";
import { containsFinalAnswerTextMarker, FINAL_ANSWER_TEXT_MARKER } from "../finalAnswerProtocol";
import type { CleanupResult } from "../cli/executionCleanup";
import { LOOP_PEER_MCP_NAME, LOOP_PEER_MCP_TOOL, type LoopPeerMcpLaunch } from "../loopPeerCommunication";
import { appendLoopPeerCapabilityPrompt } from "../loopPromptBuilders";

const CODEX_FINAL_MESSAGE_COMPLETION_GRACE_MS = 1_000;

export type CodexTraceKind = CodexRuntimeTraceKind;

export type CodexTraceMeta = CodexRuntimeTraceMeta;

export type CodexAssistantDeltaMeta = CodexRuntimeAssistantDeltaMeta;

export type CodexAppServerRequest = {
  method: string;
  params?: unknown;
};

export type CodexPrimaryTurnCompleted = {
  threadId: string;
  turnId: string;
  status: "completed";
};

export type CodexExecutionCleanupResult = {
  business: CleanupResult;
  turnTerminal: CleanupResult;
  executionDrain: CleanupResult;
  runner: CleanupResult;
  streams: CleanupResult;
};

export type CodexExecutionObservationHandle = {
  readonly token: Readonly<{
    runnerId: string;
    generation: number;
    abortGeneration: number;
    disposeGeneration: number;
  }>;
  readonly turnTerminal: Promise<CleanupResult>;
  cleanup(): Promise<CodexExecutionCleanupResult>;
};

const CODEX_EXECUTION_OBSERVATION_LIMIT = 16;

type CodexExecutionObservation = {
  token: CodexExecutionObservationHandle["token"];
  started: boolean;
  requestSent?: boolean;
  operation?: CodexRunnerOperation;
  connection?: CodexAppServerConnection;
  threadId?: string;
  turnId?: string;
  requestSequence?: number;
  startResponseReceived?: boolean;
  startedTurnIds: Set<string>;
  pendingTerminals: Map<string, string>;
  terminal: CleanupResult | null;
  business: CleanupResult | null;
  businessPromise: Promise<CleanupResult>;
  resolveBusiness: (result: CleanupResult) => void;
  cleanupPromise?: Promise<CodexExecutionCleanupResult>;
  resolveTerminal: (result: CleanupResult) => void;
  terminalPromise: Promise<CleanupResult>;
};

export type CodexStreamHandlers = {
  loopPlusMain?: {
    recovery?: { threadId: string; canSend: () => boolean; afterSend: () => void };
  };
  loopPlusReviewBinding?: true;
  onAssistantDelta: (chunk: string, meta?: CodexAssistantDeltaMeta) => void;
  onSubagentUpdate?: (update: CodexSubagentUpdate) => void;
  onTrace: (content: string, kind?: CodexTraceKind, meta?: CodexTraceMeta) => void;
  onTaskListUpdate: (items: { text: string; done: boolean }[]) => void;
  onThreadId: (threadId: string) => void;
  onTurnStarted?: (turnId: string) => void;
  onTurnCompleted?: (completion: CodexPrimaryTurnCompleted) => void;
  onTokenUsageUpdate?: (update: CodexTokenUsageUpdate) => void;
  onEvent?: (event: unknown) => void;
  onRequest?: (request: CodexAppServerRequest) => Promise<JsonRpcResolution | null | undefined> | JsonRpcResolution | null | undefined;
  requestUserInputEnabled?: boolean;
};

export type OriginalCodexThreadTurn = {
  threadId: string;
  codexConfigEvidence: CodexRuntimeConfigEvidence;
  signal?: AbortSignal;
  preparePrompt: () => { prompt: string; commit: () => void; afterSend: () => void }
    | Promise<{ prompt: string; commit: () => void; afterSend: () => void }>;
  onStartRejected?: () => void;
};

export class CodexUnexpectedTurnExitError extends Error {
  constructor(message: string, readonly threadId: string) {
    super(message);
  }
}

const ORIGINAL_THREAD_PREPARATION_TIMEOUT_MS = 75_000;
type CloneReviewRefreshGuard = Readonly<{
  current: () => boolean; expectedProvider?: CodexReviewBinding; signal?: AbortSignal; trace?: CodexReviewBindingTrace;
}>;

type CodexCompactionResult = {
  compacted: boolean;
  threadId: string;
};

const createAbortError = createCodexAbortError;
const createRunnerDisposedError = (): Error => createCodexRunnerDisposedError(t("run.disposedExternally"));
let nextRunnerListenerId = 1;
let nextExecutionObservationId = 1;

function normalizeCodexSpawnError(error: Error, command: string): Error {
  const errnoError = error as NodeJS.ErrnoException;
  if (errnoError.code !== "EAGAIN") {
    return error;
  }
  const wrapped = new Error(t("codex.appServerSpawnResourceUnavailable", {
    command,
    error: error.message,
  })) as NodeJS.ErrnoException;
  wrapped.code = errnoError.code;
  wrapped.errno = errnoError.errno;
  wrapped.path = errnoError.path;
  wrapped.syscall = errnoError.syscall;
  return wrapped;
}

function emitPrimaryTokenUsageUpdate(
  params: Record<string, unknown>,
  handlers: CodexStreamHandlers,
  primaryThreadId?: string | null,
): void {
  const eventThreadId = String(params.threadId || params.thread_id || "").trim();
  if (isCodexSubagentThreadEvent(eventThreadId, primaryThreadId)) {
    return;
  }
  const usage = extractCodexThreadTokenUsage(params);
  if (!usage) {
    return;
  }
  handlers.onTokenUsageUpdate?.({
    tokensInContextWindow: usage.tokensInContextWindow,
    modelContextWindow: usage.modelContextWindow,
    threadId: usage.threadId || eventThreadId,
  });
}


export type CodexRunnerOptions = {
  env?: NodeJS.ProcessEnv;
  loopPeerMcp?: LoopPeerMcpLaunch;
  readOnly?: boolean;
  vibeChild?: {
    beforeSend(effective: { model: string; thinkingMode: string }): Promise<void>;
    onSent(): void;
  };
  configFingerprint?: string;
  command: string;
  args: string[];
  cwd?: string;
  thinkingMode: ThinkingMode;
  interactiveMode: InteractiveMode;
  model?: string | null;
  threadId: string | null;
};

function vibeCodexPermissionError(): Error {
  return Object.assign(new Error("Codex app-server 的 read-only 沙箱仍允许工作区外读取，无法强制本次委派的读取边界。"), { code: "PERMISSION_UNAVAILABLE" });
}

type CodexRunnerOperation = {
  kind: "turn" | "compact";
  handlers: CodexStreamHandlers;
  abortGeneration: number;
  disposeGeneration: number;
  assistantBuffers: Map<string, string>;
  completedAssistantItems: Set<string>;
  reasoningBuffers: Map<string, CodexReasoningBufferState>;
  emittedTraceContents: Map<string, string>;
  rawResponseToolNames: Map<string, string>;
  observer: ReturnType<typeof createCodexTurnAssistantObserver> | null;
  activeTurnId: string;
  observedPrimaryTurnIds: Set<string>;
  sawPrimaryAssistantOutput: boolean;
  settled: boolean;
  loopPlusSentTurn?: {
    connectionId: number;
    threadId: string;
    requestSequence: number;
    turnId?: string;
    completedFinalAnswerTurnId?: string;
  };
  threadCompacted: boolean;
  finalAnswerItemId?: string;
  finalAnswerCompletionTimer?: ReturnType<typeof setTimeout>;
  resolve: () => void;
  reject: (error: Error) => void;
  done: Promise<void>;
  executionObservation?: CodexExecutionObservation;
};

type CodexNotificationHandler = (
  operation: CodexRunnerOperation,
  params: Record<string, unknown>,
  method: string,
  source: CodexAppServerNotificationSource,
) => void;

/** Trusted internal mode used by the single-use owned facade, never the EH default. */
export type CodexOwnedRunnerMode = Readonly<{
  requestUserInputEnabled: boolean;
  onNotification: (message: Record<string, unknown>, source: CodexAppServerNotificationSource) => void;
}>;

export class CodexInteractiveRunner {
  public readonly cli: CliName = "codex";
  private readonly listenerId = `codex-runner-${nextRunnerListenerId++}`;
  private readonly listener: CodexAppServerListener;
  private options: CodexRunnerOptions;
  private connection: CodexAppServerConnection | null = null;
  private connectionRequestUserInputEnabled = false;
  private activeConnectionId: number | null = null;
  private operationTail: Promise<unknown> = Promise.resolve();
  private pendingInterrupt: Promise<unknown> = Promise.resolve();
  private activeOperation: CodexRunnerOperation | null = null;
  private steerInFlight = false;
  private appendObservation?: { operation: CodexRunnerOperation; sessionId: string; turnId: string; acceptedAt: number;
    lastEventAt: number; lastMethod: string; eventCount: number; timer: ReturnType<typeof setTimeout> };
  private abortGeneration = 0;
  private disposeGeneration = 0;
  private disposed = false;
  private executionCleanupSealed = false;
  private executionObservationBlocked = false;
  private operationCancellation = new AbortController();
  private readonly supersededTurnIds = new Set<string>();
  private cloneReviewContext?: Readonly<{
    connection: CodexAppServerConnection; cwd: string; configFile: string; env: NodeJS.ProcessEnv;
    command: string; executable: string; usesShell: boolean; connectionProvider: string; threadId: string; model: string; thinking: ThinkingMode;
    nativeEffort: string; accountRevision: number;
  }>;
  private cloneReviewProbe?: AbortController;
  private cloneReviewBinding?: CodexReviewBinding;
  // Comparison only. A failed probe must never leave a readable binding.
  private lastProbeBinding?: CodexReviewBinding;
  private cloneReviewRefreshPromise?: Promise<boolean>;
  private readonly executionObservations = new Map<number, CodexExecutionObservation>();
  private readonly observationWaiters = new Set<() => void>();
  private readonly notificationHandlers: ReadonlyMap<string, CodexNotificationHandler>;

  // Notification routing/cache entries are not native preparation credentials.
  private readonly ownedInitialThreadId: string | null;
  private ownedThreadCredential?: Readonly<{
    connection: CodexAppServerConnection; threadId: string; abortGeneration: number; disposeGeneration: number;
  }>;
  private ownedPreparePromise?: Promise<Readonly<{ threadId: string; connectionId: number }>>;
  private ownedPrepared?: Awaited<ReturnType<CodexInteractiveRunner["openConnection"]>>;
  private ownedConnection: CodexAppServerConnection | null = null;
  private ownedRunStarted = false;
  private readonly runtime: CodexRuntimePorts;

  public constructor(options: CodexRunnerOptions, runtime: CodexRuntimePorts, private readonly ownedMode?: CodexOwnedRunnerMode) {
    this.ownedInitialThreadId = ownedMode ? String(options.threadId || "").trim() || null : null;
    this.runtime = freezeCodexRuntimePorts(runtime);
    this.options = { ...options, args: [...options.args], ...(ownedMode ? { env: { ...(options.env ?? process.env) } } : {}) };
    this.notificationHandlers = new Map<string, CodexNotificationHandler>([
      ["turn/started", this.handleTurnStarted.bind(this)],
      ["thread/started", this.handleThreadStarted.bind(this)],
      ["item/reasoning/summaryTextDelta", this.handleReasoningNotification.bind(this)],
      ["item/reasoning/textDelta", this.handleReasoningNotification.bind(this)],
      ["item/reasoning/summaryPartAdded", this.handleReasoningNotification.bind(this)],
      ["item/agentMessage/delta", this.handleAgentMessageDelta.bind(this)],
      ["thread/tokenUsage/updated", this.handleTokenUsageUpdate.bind(this)],
      ["turn/plan/updated", this.handlePlanUpdated.bind(this)],
      ["rawResponseItem/completed", this.handleRawResponseItemCompleted.bind(this)],
      ["turn/completed", this.handleTurnCompleted.bind(this)],
      ["error", this.handleErrorNotification.bind(this)],
      ["account/rateLimits/updated", this.ignoreNotification.bind(this)],
      ["account/updated", this.ignoreNotification.bind(this)],
      ["item/started", this.handleItemEvent.bind(this)],
      ["item/completed", this.handleItemEvent.bind(this)],
    ]);
    this.listener = {
      id: this.listenerId,
      isActive: () => this.activeOperation !== null && !this.activeOperation.settled,
      getOperationToken: () => this.activeOperation,
      handleNotification: (message, source) => this.handleNotification(message, source),
      handleServerRequest: (method, params) => this.handleServerRequest(method, params),
      onClosed: (info) => this.handleConnectionClosed(info),
    };
  }

  private logPromptAppendDiagnostic(stage: string, data: Record<string, unknown>): void {
    try {
      void Promise.resolve(this.runtime.logPromptAppendDiagnostic?.(stage, data)).catch(() => undefined);
    } catch {
      // Diagnostics must never change the native append result.
    }
  }

  public getThreadId(): string | null {
    return this.options.threadId ?? null;
  }

  public createExecutionObservation(): CodexExecutionObservationHandle {
    if (this.disposed || this.executionCleanupSealed) throw new Error("Codex runner is sealed for execution cleanup");
    if (this.executionObservations.size >= CODEX_EXECUTION_OBSERVATION_LIMIT) {
      throw new Error("Codex execution observation capacity exceeded");
    }
    let resolveTerminal!: (result: CleanupResult) => void;
    let resolveBusiness!: (result: CleanupResult) => void;
    const terminalPromise = new Promise<CleanupResult>((resolve) => { resolveTerminal = resolve; });
    const businessPromise = new Promise<CleanupResult>((resolve) => { resolveBusiness = resolve; });
    const generation = nextExecutionObservationId++;
    const token = Object.freeze({ runnerId: this.listenerId, generation,
      abortGeneration: this.abortGeneration, disposeGeneration: this.disposeGeneration });
    const observation: CodexExecutionObservation = {
      token, started: false, terminal: null, business: null,
      resolveTerminal, resolveBusiness, terminalPromise, businessPromise,
      startedTurnIds: new Set(), pendingTerminals: new Map(),
    };
    this.executionObservations.set(generation, observation);
    const handle: CodexExecutionObservationHandle = {
      token,
      turnTerminal: terminalPromise,
      cleanup: () => {
        if (observation.cleanupPromise) return observation.cleanupPromise;
        this.executionCleanupSealed = true;
        for (const wake of this.observationWaiters) wake();
        observation.cleanupPromise = (async () => {
          if (!observation.started) {
            this.finishObservation(observation,
              { status: "unobservable", reason: "execution-was-not-started" },
              { status: "unobservable", reason: "execution-was-not-started" });
          }
          const [business, turnTerminal] = await Promise.all([observation.businessPromise, observation.terminalPromise]);
          let runner: CleanupResult = { status: "unobservable", reason: "native-thread-not-bound" };
          let streams: CleanupResult = { status: "unobservable", reason: "execution-scoped-stream-drain-unavailable" };
          if (observation.connection && observation.threadId) {
            const released = await observation.connection.releaseOwnedThreadWithEvidence(
              this.listenerId, observation.threadId,
            );
            runner = released.runner;
            streams = released.streams;
          }
          this.executionObservations.delete(observation.token.generation);
          return {
            business,
            turnTerminal,
            executionDrain: { status: "unobservable", reason: "protocol-does-not-prove-future-execution-scoped-message-quiescence" },
            runner,
            streams,
          };
        })();
        return observation.cleanupPromise;
      },
    };
    return Object.freeze(handle);
  }

  private finishObservation(
    observation: CodexExecutionObservation,
    business?: CleanupResult,
    terminal?: CleanupResult,
  ): void {
    if (business && !observation.business) {
      observation.business = business;
      observation.resolveBusiness(business);
    }
    if (terminal && !observation.terminal) {
      if (observation.requestSent && terminal.status !== "confirmed") this.executionObservationBlocked = true;
      observation.terminal = terminal;
      observation.pendingTerminals.clear();
      observation.startedTurnIds.clear();
      observation.resolveTerminal(terminal);
      for (const wake of this.observationWaiters) wake();
    }
  }

  /** Native session preparation only: initialize and thread/start or resume, no turn. */
  public prepareOwnedExecution(): Promise<Readonly<{ threadId: string; connectionId: number }>> {
    if (!this.ownedMode) throw new Error("Owned execution mode required");
    if (this.ownedPreparePromise) return this.ownedPreparePromise;
    this.ownedPreparePromise = this.enqueue(async () => {
      const operation = this.beginOperation("compact", {
        onAssistantDelta: () => {}, onTrace: () => {}, onTaskListUpdate: () => {}, onThreadId: () => {},
      }, this.abortGeneration, this.disposeGeneration);
      try {
        const opened = await Promise.race([
          this.openConnection(undefined, this.ownedMode!.requestUserInputEnabled, false, operation),
          operation.done.then(() => { throw createAbortError(); }),
        ]);
        await opened.connection.withThread(this.listenerId, this.ownedInitialThreadId, async () => {
          await this.ensureThreadLoaded(opened.connection, opened.threadOptions);
          this.throwIfSuperseded(operation.abortGeneration, operation.disposeGeneration);
        }, { checkActive: () => this.throwIfSuperseded(operation.abortGeneration, operation.disposeGeneration) });
        this.ownedPrepared = opened;
        return Object.freeze({ threadId: this.options.threadId!, connectionId: opened.connection.id });
      } finally {
        if (this.activeOperation === operation) this.activeOperation = null;
      }
    });
    return this.ownedPreparePromise;
  }

  /** Single-use wrapper calls after business settlement (or cancellation). Terminal
   * is independently reconciled through read-loop completion, never invented here. */
  public async drainOwnedExecution(handle: CodexExecutionObservationHandle): Promise<CodexExecutionCleanupResult & {
    processTerminal: CleanupResult;
  }> {
    if (!this.ownedMode) throw new Error("Owned execution mode required");
    const observation = this.executionObservations.get(handle.token.generation);
    if (!observation || observation.token !== handle.token) throw new Error("Invalid owned execution handle");
    this.executionCleanupSealed = true;
    await this.operationTail;
    const unknown: CleanupResult = { status: "unobservable", reason: "owned-process-not-created" };
    const transport = this.ownedConnection ? await this.ownedConnection.drainOwnedExecution(this.listenerId)
      : { runner: unknown, streams: unknown, processTerminal: unknown, executionDrain: unknown };
    if (!observation.started) this.finishObservation(observation,
      { status: "not-applicable", reason: "owned-task-not-sent" },
      { status: "not-applicable", reason: "owned-task-not-sent" });
    // A source which cannot complete its reader is not a native terminal proof.
    if (!observation.terminal) this.finishObservation(observation, undefined,
      { status: "unobservable", reason: "owned-source-ended-without-native-turn-terminal" });
    return { ...transport, business: await observation.businessPromise, turnTerminal: await observation.terminalPromise };
  }

  public updateOptions(options: CodexRunnerOptions): void {
    if (this.ownedMode) throw new Error("Owned execution options are fixed");
    this.options = {
      ...this.options,
      ...options,
      args: [...options.args],
      threadId: options.threadId || this.options.threadId,
      configFingerprint: options.configFingerprint ?? this.options.configFingerprint,
    };
  }

  public async ensureReady(): Promise<void> {
    if (this.disposed) {
      throw createRunnerDisposedError();
    }
  }

  public readCloneReviewBinding(expectedThreadId: string): CodexReviewBinding | undefined {
    const context = this.cloneReviewContext;
    return context && this.isCloneReviewContextCurrent(context, expectedThreadId) ? this.cloneReviewBinding : undefined;
  }

  public cloneReviewContextFailure(thread: string): "binding-context-missing" | "thread-mismatch" | "identity-changed" | undefined {
    const context = this.cloneReviewContext;
    if (this.options.threadId !== thread || (context && context.threadId !== thread)) return "thread-mismatch";
    if (!context) return "binding-context-missing";
    if (!this.isCloneReviewContextLive(context, thread)) return "identity-changed";
    return undefined;
  }

  public readCloneReviewTurnSelection(thread: string) {
    const context = this.cloneReviewContext;
    return context && this.isCloneReviewContextLive(context, thread) ? { model: context.model, thinkingMode: context.thinking } : undefined;
  }

  public refreshCloneReviewBindingForReview(
    expectedThreadId: string,
    reportDiagnostic?: (reason: CloneReviewBindingDiagnosticReason) => void,
    guard?: CloneReviewRefreshGuard,
  ): Promise<boolean> {
    const context = this.cloneReviewContext;
    const failure = guard && !guard.current() ? "identity-changed" : this.cloneReviewContextFailure(expectedThreadId);
    if (failure || !context) {
      reportDiagnostic?.(failure ?? "identity-changed");
      return Promise.resolve(false);
    }
    if (!guard && this.isCloneReviewContextCurrent(context, expectedThreadId)) return Promise.resolve(true);
    return this.refreshCloneReviewBinding(context, guard, reportDiagnostic).then((refreshed) => {
      if (!this.isCloneReviewContextLive(context, expectedThreadId) || (guard && !guard.current())) {
        reportDiagnostic?.("identity-changed");
        return false;
      }
      if (!refreshed) reportDiagnostic?.("binding-refresh-failed");
      return refreshed && this.isCloneReviewContextCurrent(context, expectedThreadId);
    });
  }

  private isCloneReviewContextCurrent(context: NonNullable<CodexInteractiveRunner["cloneReviewContext"]>, expectedThreadId: string): boolean {
    return !!this.cloneReviewBinding && this.isCloneReviewContextLive(context, expectedThreadId);
  }

  private isCloneReviewContextLive(context: NonNullable<CodexInteractiveRunner["cloneReviewContext"]>, expectedThreadId: string): boolean {
    // The host checks the preference when selecting each review batch.
    return this.cloneReviewContext === context && !this.disposed && this.connection === context.connection
      && context.connection.isAlive() && context.threadId === expectedThreadId
      && this.options.threadId === expectedThreadId && this.options.command === context.command
      && this.options.model === context.model && this.options.thinkingMode === context.thinking
      && context.connection.ownsLoadedThread(this.listenerId, expectedThreadId)
      && context.connection.getReviewAccountRevision() === context.accountRevision;
  }

  private revokeCloneReviewBinding(): void {
    this.cloneReviewProbe?.abort();
    this.cloneReviewProbe = undefined;
    this.lastProbeBinding = undefined;
    this.cloneReviewContext = undefined;
    this.cloneReviewBinding = undefined;
    this.cloneReviewRefreshPromise = undefined;
  }

  private async refreshCloneReviewBinding(context: NonNullable<CodexInteractiveRunner["cloneReviewContext"]>, guard?: CloneReviewRefreshGuard,
    reportDiagnostic?: (reason: CloneReviewBindingDiagnosticReason) => void): Promise<boolean> {
    if (!guard && this.isCloneReviewContextCurrent(context, context.threadId)) return true;
    // A guarded caller needs its own current evidence, even if the preceding refresh succeeded.
    if (this.cloneReviewRefreshPromise) {
      if (!guard) return this.cloneReviewRefreshPromise;
      const end = guard.trace?.start("queue");
      try {
        while (this.cloneReviewRefreshPromise) await waitForLoopInvocation(this.cloneReviewRefreshPromise, guard.signal);
      } catch (error) {
        if (!guard.signal?.aborted) throw error;
        reportDiagnostic?.("binding-refresh-cancelled");
        return false;
      } finally { end?.(); }
    }
    if (!this.isCloneReviewContextLive(context, context.threadId) || guard?.signal?.aborted || (guard && !guard.current())) {
      reportDiagnostic?.("identity-changed");
      return false;
    }
    let failure: CloneReviewBindingDiagnosticReason | undefined;
    const refresh = this.performCloneReviewBindingRefresh(context, guard, reason => {
      failure = reason;
      reportDiagnostic?.(reason);
    }).then(refreshed => {
      if (!refreshed && this.cloneReviewContext === context) {
        this.lastProbeBinding = isRetryableCloneReviewProbe(failure) ? this.cloneReviewBinding ?? this.lastProbeBinding : undefined;
        this.cloneReviewBinding = undefined;
      }
      return refreshed;
    }).finally(() => {
      if (this.cloneReviewRefreshPromise === refresh) this.cloneReviewRefreshPromise = undefined;
    });
    this.cloneReviewRefreshPromise = refresh;
    return refresh;
  }

  private async performCloneReviewBindingRefresh(context: NonNullable<CodexInteractiveRunner["cloneReviewContext"]>, guard?: CloneReviewRefreshGuard,
    reportDiagnostic?: (reason: CloneReviewBindingDiagnosticReason) => void): Promise<boolean> {
    if (!this.isCloneReviewContextLive(context, context.threadId) || process.platform !== "darwin" || context.usesShell
      || !isAbsolute(context.executable) || !context.model || context.nativeEffort !== codexReviewNativeEffort(context.thinking)) {
      reportDiagnostic?.("launch-unverified");
      return false;
    }
    const probe = new AbortController();
    this.cloneReviewProbe = probe;
    const signal = guard?.signal ? AbortSignal.any([probe.signal, guard.signal]) : probe.signal;
    // An explicit review verifies the provider, account and executable in sequence.
    // Keep a shorter budget for the speculative probe started by an ordinary main turn.
    const trace = guard?.trace ?? new CodexReviewBindingTrace(guard ? undefined : 30_000);
    const endProbe = trace.start("probe");
    const interrupted = () => trace.interrupted();
    signal.addEventListener("abort", interrupted, { once: true });
    const deadline = performance.now() + trace.probeBudgetMs;
    const timeout = () => probe.abort("binding-refresh-timeout");
    const timer = setTimeout(timeout, trace.probeBudgetMs);
    const current = () => {
      const live = !signal.aborted && this.isCloneReviewContextLive(context, context.threadId) && (!guard || guard.current());
      // Synchronous task-store reads can occupy the host past the timer's due time.
      if (performance.now() >= deadline) timeout();
      return live && !signal.aborted;
    };
    let failure: CloneReviewBindingDiagnosticReason = "provider-unavailable";
    try {
      const provider = await waitForLoopInvocation(resolveCodexReviewProvider({ providerId: context.connectionProvider, configFile: context.configFile,
        cwd: context.cwd, env: context.env, mayFill: !!guard, expectedProvider: guard?.expectedProvider, signal, trace, current,
        rpc: (method, params) => context.connection.requestReviewEvidence(this.listenerId, method, params, signal) }), signal);
      signal.throwIfAborted();
      if (!provider) {
        // A completed read that fails provider/account validation is a refusal.
        // A temporarily unreadable provider reaches the exception path instead.
        reportDiagnostic?.(current() ? "unverified-route" : "identity-changed");
        return false;
      }
      failure = "launch-unverified";
      const executableIdentity = await waitForLoopInvocation(readCodexReviewExecutableIdentity(context.executable), signal);
      if (!executableIdentity || !current()) return false;
      const nextBinding = { provider: "openai-api-key" as const, ...provider, executable: context.executable,
        executableIdentity, model: context.model, thinking: context.thinking, mainSessionId: context.threadId };
      const previous = this.cloneReviewBinding ?? this.lastProbeBinding;
      this.lastProbeBinding = undefined;
      // Concurrent permits and forks hold this binding while verifying the same main route.
      this.cloneReviewBinding = previous && isDeepStrictEqual(previous, { ...nextBinding, configurationId: previous.configurationId })
        ? previous : Object.freeze({ ...nextBinding, configurationId: randomUUID() });
      return true;
    } catch {
      if (trace.snapshot().failureStep === "config/value/write") failure = "unverified-route";
      if (!signal.aborted) reportDiagnostic?.(current() ? failure : "identity-changed");
      return false;
    } finally {
      if (signal.aborted) reportDiagnostic?.(signal.reason === "binding-refresh-timeout" ? "binding-refresh-timeout" : "binding-refresh-cancelled");
      signal.removeEventListener("abort", interrupted);
      endProbe();
      clearTimeout(timer);
      probe.abort();
      if (this.cloneReviewProbe === probe) this.cloneReviewProbe = undefined;
    }
  }

  public rebuild(): void {
  }

  public stopAndRebuild(): void {
    this.revokeCloneReviewBinding();
    this.captureSupersededTurns();
    this.abortGeneration += 1;
    this.operationCancellation.abort();
    this.operationCancellation = new AbortController();
    if (this.options.vibeChild) {
      this.settleActive(createAbortError());
      this.connection?.shutdown("terminate");
      return;
    }
    const threadId = String(this.options.threadId || "").trim();
    const hot = Boolean(
      threadId
      && this.connection?.isAlive()
      && this.connection.hasLoadedThread(threadId),
    );
    if (this.ownedMode) {
      if (hot && this.connection && this.ownedRunStarted) this.pendingInterrupt = this.connection.request(this.listenerId, "turn/interrupt", {
        threadId, turnId: this.activeOperation?.activeTurnId || "",
      }).catch(() => undefined);
      this.settleActive(createAbortError());
      if (!this.ownedRunStarted) this.connection?.rejectOwner(this.listenerId, createAbortError());
      return;
    }
    if (hot && this.connection) {
      this.pendingInterrupt = this.connection.request(this.listenerId, "turn/interrupt", {
        threadId,
        turnId: this.activeOperation?.activeTurnId || "",
      }).catch(() => undefined);
      this.settleActive(createAbortError());
      return;
    }
    this.settleActive(createAbortError());
    this.connection?.rejectOwner(this.listenerId, createAbortError());
    if (this.connection && this.connection.retainerCount() <= 1) {
      const connection = this.connection;
      this.connection = null;
      this.activeConnectionId = null;
      connection.shutdown("terminate");
    }
  }

  public dispose(): void {
    this.revokeCloneReviewBinding();
    this.disposed = true;
    this.disposeGeneration += 1;
    this.operationCancellation.abort();
    for (const observation of this.executionObservations.values()) {
      if (observation.requestSent && !observation.terminal) {
        this.finishObservation(observation, undefined,
          { status: "unobservable", reason: "runner-disposed-before-native-turn-terminal" });
      }
    }
    this.settleActive(createRunnerDisposedError());
    const connection = this.connection;
    this.connection = null;
    this.activeConnectionId = null;
    connection?.release(this.listenerId);
  }

  public async disposeVibeChild(): Promise<void> {
    const connection = this.connection;
    this.dispose();
    if (!connection) return;
    const { processTerminal } = await connection.observeProcessTermination();
    if (processTerminal.status !== "confirmed") {
      throw Object.assign(new Error("无法确认 Codex 子会话进程已退出。"), { code: "CHILD_RELEASE_FAILED" });
    }
  }

  public async waitForStopped(isCurrent: () => boolean): Promise<void> {
    if (!isCurrent()) throw createAbortError();
    await this.operationTail;
    await this.pendingInterrupt;
    if (!isCurrent()) throw createAbortError();
    const connection = this.connection;
    const threadId = this.options.threadId;
    if (connection && threadId) {
      await connection.releaseStoppedThread(this.listenerId, threadId, {
        checkActive: () => {
          if (!isCurrent()) throw createAbortError();
        },
      });
    }
    if (!isCurrent()) throw createAbortError();
  }

  public async runForText(prompt: string): Promise<{ threadId: string | null; text: string }> {
    const chunks: string[] = [];
    const assistantItemIndexes = new Map<string, number>();
    const handlers: CodexStreamHandlers = {
      onAssistantDelta: (chunk, meta) => {
        const itemIdentity = String(meta?.assistantItemIdentity || "").trim();
        if (!itemIdentity) {
          if (chunk) chunks.push(chunk);
          return;
        }
        const existingIndex = assistantItemIndexes.get(itemIdentity);
        if (meta?.assistantItemSnapshot === true) {
          if (existingIndex === undefined) {
            assistantItemIndexes.set(itemIdentity, chunks.length);
            chunks.push(chunk);
          } else {
            chunks[existingIndex] = chunk;
          }
          return;
        }
        if (!chunk) return;
        if (existingIndex === undefined) {
          assistantItemIndexes.set(itemIdentity, chunks.length);
          chunks.push(chunk);
        } else {
          chunks[existingIndex] += chunk;
        }
      },
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onThreadId: () => {},
    };
    await this.runStreamed(prompt, handlers);
    return { threadId: this.getThreadId(), text: chunks.join("") };
  }

  /** Steer the current native turn directly; the operation queue waits for its end. */
  public async steer(
    prompt: string, imagePaths: string[] = [], onAccepted?: () => void, verifyBeforeSend?: () => void,
  ): Promise<void> {
    const operation = this.activeOperation;
    const connection = this.connection;
    const threadId = this.options.threadId;
    const turnId = operation?.activeTurnId;
    const checkActive = (): void => {
      if (!prompt.trim() || this.ownedMode || this.disposed || this.executionCleanupSealed
        || !operation || operation.kind !== "turn" || operation.settled || this.activeOperation !== operation
        || !connection || this.connection !== connection || !threadId || !turnId
        || this.options.threadId !== threadId || operation.activeTurnId !== turnId) {
        throw new Error("当前没有可追加的 Codex 回合，请等待任务启动或重新发送。");
      }
      if (operation.finalAnswerItemId || operation.finalAnswerCompletionTimer) {
        throw new Error("当前 Codex 正在结束回合，补充指令未发送，请在结束后继续发送。");
      }
      this.throwIfSuperseded(operation.abortGeneration, operation.disposeGeneration);
      verifyBeforeSend?.();
    };
    checkActive();
    if (this.steerInFlight) throw new Error("上一条追加指令仍在发送，请稍后重试。");
    this.steerInFlight = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("追加结果未确认，请核对当前会话后再决定是否重试。")), 15_000);
    const startedAt = Date.now();
    let nativeAccepted = false;
    this.logPromptAppendDiagnostic("native-sending", { sessionId: threadId, turnId });
    try {
      const response = await connection!.steerTurn(this.listenerId, {
        threadId, expectedTurnId: turnId, input: buildCodexTurnInput(prompt, imagePaths),
      }, checkActive, controller.signal);
      if (response?.turnId !== turnId) throw new Error("Codex 追加回执与当前回合不一致，请核对会话后重试。");
      nativeAccepted = true;
      this.logPromptAppendDiagnostic("native-accepted", { sessionId: threadId, turnId, elapsedMs: Date.now() - startedAt });
      // A receipt may outlive stop/dispose or the native operation. Never reset
      // an old observer or commit its input into a replacement attempt.
      try { checkActive(); } catch {
        throw new Error("Codex 已接收追加，但原回合已结束或归属已变化；请核对原会话，勿重复追加。");
      }
      if (operation!.finalAnswerCompletionTimer) clearTimeout(operation!.finalAnswerCompletionTimer);
      operation!.finalAnswerCompletionTimer = undefined;
      operation!.finalAnswerItemId = undefined;
      operation!.observer = createCodexTurnAssistantObserver(operation!.handlers.onAssistantDelta);
      onAccepted?.();
      if (this.appendObservation) clearTimeout(this.appendObservation.timer);
      const acceptedAt = Date.now();
      const observation = { operation: operation!, sessionId: threadId!, turnId: turnId!, acceptedAt,
        lastEventAt: acceptedAt, lastMethod: "none", eventCount: 0, timer: undefined as unknown as ReturnType<typeof setTimeout> };
      observation.timer = setTimeout(() => {
        if (this.appendObservation !== observation || operation!.settled) return;
        this.logPromptAppendDiagnostic("waiting", { sessionId: threadId, turnId, elapsedMs: Date.now() - acceptedAt,
          idleMs: Date.now() - observation.lastEventAt, lastMethod: observation.lastMethod, eventCount: observation.eventCount });
      }, 30_000);
      this.appendObservation = observation;
    } catch (error) {
      this.logPromptAppendDiagnostic("native-failed", { sessionId: threadId, turnId, elapsedMs: Date.now() - startedAt,
        outcome: nativeAccepted ? "post-accept-error" : controller.signal.aborted ? "unconfirmed" : "failed" });
      if ((error as { code?: unknown })?.code === -32601) {
        throw new Error("当前 Codex 版本不支持不中断追加，请升级 Codex 或选择加入队列。");
      }
      throw error;
    } finally {
      clearTimeout(timer);
      this.steerInFlight = false;
    }
  }

  public async compactThread(options?: Pick<CodexStreamHandlers, "loopPlusReviewBinding">): Promise<CodexCompactionResult> {
    if (this.ownedMode) throw new Error("Owned execution cannot compact");
    const abortGeneration = this.abortGeneration;
    const disposeGeneration = this.disposeGeneration;
    return this.enqueue(async () => {
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      return this.compactThreadOnce(abortGeneration, disposeGeneration, options);
    });
  }

  public async runStreamed(
    prompt: string,
    handlers: CodexStreamHandlers,
    executionObservation?: CodexExecutionObservationHandle,
    originalThreadTurn?: OriginalCodexThreadTurn,
  ): Promise<void> {
    const abortGeneration = this.abortGeneration;
    const disposeGeneration = this.disposeGeneration;
    const observation = executionObservation
      ? this.executionObservations.get(executionObservation.token.generation)
      : undefined;
    if (executionObservation && (!observation || observation.token !== executionObservation.token
      || executionObservation.token.runnerId !== this.listenerId || observation.started
      || executionObservation.token.abortGeneration !== abortGeneration
      || executionObservation.token.disposeGeneration !== disposeGeneration)) {
      throw new Error("Invalid or already-used Codex execution observation handle");
    }
    if (this.ownedMode) {
      if (!this.ownedPrepared || this.ownedRunStarted || !observation) throw new Error("Owned execution must be prepared and may run once");
      this.ownedRunStarted = true;
    }
    if (observation) observation.started = true;
    try {
      await this.ensureReady();
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      await this.enqueue(async () => {
        this.throwIfSuperseded(abortGeneration, disposeGeneration);
        await this.runStreamedOnce(prompt, handlers, abortGeneration, disposeGeneration, observation, originalThreadTurn);
      });
    } catch (error) {
      if (observation && !observation.business) {
        this.finishObservation(observation, { status: "confirmed", evidence: "runStreamed-operation-settled" },
          observation.requestSent ? undefined : { status: "not-applicable", reason: "turn-start-request-not-sent" });
      }
      throw error;
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    if (this.executionCleanupSealed) {
      return Promise.reject(new Error("Codex runner is sealed for execution cleanup"));
    }
    const signal = this.operationCancellation.signal;
    const abortGeneration = this.abortGeneration;
    const disposeGeneration = this.disposeGeneration;
    const run = (async () => {
      await this.waitForOperationBoundary(this.operationTail, signal, abortGeneration, disposeGeneration);
      if (this.executionCleanupSealed) throw new Error("Codex runner is sealed for execution cleanup");
      if (this.executionObservationBlocked) throw new Error("Codex execution observation is unobservable; runner reuse blocked");
      await this.waitForObservedTerminals(signal, abortGeneration, disposeGeneration);
      if (this.executionCleanupSealed) throw new Error("Codex runner is sealed for execution cleanup");
      if (this.executionObservationBlocked) throw new Error("Codex execution observation is unobservable; runner reuse blocked");
      return operation();
    })();
    this.operationTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private waitForObservedTerminals(signal: AbortSignal, abortGeneration: number, disposeGeneration: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const wake = (): void => {
        try {
          this.throwIfSuperseded(abortGeneration, disposeGeneration);
          if (this.executionCleanupSealed) throw new Error("Codex runner is sealed for execution cleanup");
          if (this.executionObservationBlocked) throw new Error("Codex execution observation is unobservable; runner reuse blocked");
          if ([...this.executionObservations.values()].some((item) => item.requestSent && !item.terminal)) return;
        } catch (error) { finish(error); return; }
        finish();
      };
      const finish = (error?: unknown): void => {
        this.observationWaiters.delete(wake);
        signal.removeEventListener("abort", wake);
        if (error) reject(error); else resolve();
      };
      this.observationWaiters.add(wake);
      signal.addEventListener("abort", wake, { once: true });
      wake();
    });
  }

  private waitForOperationBoundary(
    boundary: Promise<unknown>, signal: AbortSignal, abortGeneration: number, disposeGeneration: number,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown): void => {
        signal.removeEventListener("abort", abort);
        if (error) reject(error); else resolve();
      };
      const abort = (): void => {
        try { this.throwIfSuperseded(abortGeneration, disposeGeneration); }
        catch (error) { finish(error); return; }
        finish(createAbortError());
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      void boundary.then(() => finish(), (error) => finish(error));
    });
  }

  private async compactThreadOnce(
    abortGeneration: number,
    disposeGeneration: number,
    options?: Pick<CodexStreamHandlers, "loopPlusReviewBinding">,
  ): Promise<CodexCompactionResult> {
    const existingThreadId = String(this.options.threadId || "").trim();
    if (!existingThreadId) {
      throw new Error("Codex thread not established");
    }
    const handlers: CodexStreamHandlers = {
      loopPlusReviewBinding: options?.loopPlusReviewBinding,
      onAssistantDelta: () => {},
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onThreadId: () => {},
    };
    const operation = this.beginOperation("compact", handlers, abortGeneration, disposeGeneration);
    try {
      const opened = await this.openConnection(handlers, false, true, operation);
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      return await opened.connection.withThread(this.listenerId, existingThreadId, async () => {
        await this.ensureThreadLoaded(opened.connection, opened.threadOptions);
        this.throwIfSuperseded(abortGeneration, disposeGeneration);
        await opened.connection.request(this.listenerId, "thread/compact/start", {
          threadId: this.options.threadId,
        });
        await operation.done;
        this.throwIfSuperseded(abortGeneration, disposeGeneration);
        return {
          compacted: operation.threadCompacted,
          threadId: String(this.options.threadId || existingThreadId),
        };
      }, { checkActive: () => this.throwIfSuperseded(abortGeneration, disposeGeneration) });
    } catch (error) {
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      throw error;
    } finally {
      if (this.activeOperation === operation) {
        this.connection?.cancelServerRequests(this.listenerId);
        this.activeOperation = null;
      }
    }
  }

  private async runStreamedOnce(
    prompt: string,
    handlers: CodexStreamHandlers,
    abortGeneration: number,
    disposeGeneration: number,
    executionObservation?: CodexExecutionObservation,
    originalThreadTurn?: OriginalCodexThreadTurn,
  ): Promise<void> {
    if (!handlers.loopPlusMain && !handlers.loopPlusReviewBinding) this.revokeCloneReviewBinding();
    if (originalThreadTurn && (this.ownedMode || !originalThreadTurn.threadId || this.options.threadId !== originalThreadTurn.threadId)) {
      throw new Error("Codex 原线程身份不一致，任务未启动。");
    }
    const codexConfigEvidence = originalThreadTurn?.codexConfigEvidence;
    if (originalThreadTurn && !codexConfigEvidence) {
      throw new Error("无法确认 Codex 原档案的运行配置，任务未启动。");
    }
    const operation = this.beginOperation("turn", handlers, abortGeneration, disposeGeneration, executionObservation);
    let preparationFailure: Error | undefined;
    const declinePreparation = (error: Error): void => {
      if (this.activeOperation !== operation || operation.settled) return;
      preparationFailure = error;
      this.settleActive(error);
      this.connection?.rejectOwner(this.listenerId, error);
    };
    const peerMcp = this.options.vibeChild ? undefined : this.options.loopPeerMcp;
    const cancelPreparation = () => declinePreparation(createAbortError());
    const preparationTimeout = originalThreadTurn ? setTimeout(() => {
      declinePreparation(new Error("等待 Codex 原线程恢复超时，任务未启动。"));
    }, ORIGINAL_THREAD_PREPARATION_TIMEOUT_MS) : undefined;
    const stopPreparing = (): void => {
      if (preparationTimeout) clearTimeout(preparationTimeout);
      originalThreadTurn?.signal?.removeEventListener("abort", cancelPreparation);
    };
    const checkActive = (): void => {
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      if (preparationFailure) throw preparationFailure;
    };
    try {
      originalThreadTurn?.signal?.addEventListener("abort", cancelPreparation, { once: true });
      if (originalThreadTurn?.signal?.aborted) cancelPreparation();
      checkActive();
      const opening = this.ownedPrepared ?? this.openConnection(handlers, handlers.requestUserInputEnabled === true, false, operation, codexConfigEvidence);
      const opened = originalThreadTurn ? await Promise.race([opening, operation.done.then(() => { throw createAbortError(); })]) : await opening;
      if (executionObservation) executionObservation.connection = opened.connection;
      checkActive();
      const expectedThreadId = originalThreadTurn?.threadId ?? handlers.loopPlusMain?.recovery?.threadId;
      await opened.connection.withThread(this.listenerId, expectedThreadId ?? this.options.threadId, async () => {
        const loading = this.ensureThreadLoaded(opened.connection, opened.threadOptions, expectedThreadId);
        const threadResult = originalThreadTurn ? await Promise.race([loading, operation.done]) : await loading;
        if (executionObservation) executionObservation.threadId = String(this.options.threadId || "").trim() || undefined;
        checkActive();
        let turnPrompt = prompt;
        if (peerMcp && this.options.threadId && !originalThreadTurn) {
          const available = await this.checkLoopPeerTool(opened.connection, this.options.threadId, peerMcp);
          checkActive();
          if (operation.settled) throw createAbortError();
          peerMcp.setAvailable(available);
          turnPrompt = available ? appendLoopPeerCapabilityPrompt(prompt, `mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`)
            : `${prompt}\n\n当前回合无法使用成员通信和静默业务进度。`;
        }
        const rememberCloneReviewContext = (threadId: string) => {
          if ((!handlers.loopPlusMain && !handlers.loopPlusReviewBinding) || this.ownedMode || !threadId) return;
          const context = Object.freeze({ connection: opened.connection, cwd: opened.threadOptions.workingDirectory ?? "",
            configFile: resolveCodexConfigPath(opened.codexHomeDir), env: opened.env, command: this.options.command,
            executable: opened.spawnCommand.command, usesShell: opened.spawnCommand.usesShell,
            connectionProvider: opened.threadOptions.modelProvider ?? "", threadId,
            model: opened.threadOptions.model ?? "", thinking: this.options.thinkingMode,
            nativeEffort: opened.threadOptions.modelReasoningEffort ?? "",
            accountRevision: opened.connection.getReviewAccountRevision() });
          // A new main turn on the same native route can overlap an existing review, including its binding probe.
          const previous = this.cloneReviewContext;
          if (previous?.connection === context.connection && isDeepStrictEqual(previous, context)) {
            void this.refreshCloneReviewBinding(previous).catch(() => undefined);
            return;
          }
          this.revokeCloneReviewBinding();
          this.cloneReviewContext = context;
          this.runtime.logInfo("codex-clone-review-binding-context", {
            reason: "recorded", usesShell: context.usesShell, executableAbsolute: isAbsolute(context.executable),
          });
          void this.refreshCloneReviewBinding(context).catch(() => undefined);
        };
        if (executionObservation) {
          executionObservation.requestSequence = opened.connection.getNotificationSequence();
          executionObservation.requestSent = true;
        }
        let turnStartPromise: Promise<Record<string, unknown>>;
        if (this.options.vibeChild) {
          const child = this.options.vibeChild;
          const thread = threadResult?.thread as Record<string, unknown> | undefined;
          const sandbox = threadResult?.sandbox as Record<string, unknown> | undefined;
          const approvalPolicy = typeof threadResult?.approvalPolicy === "string" ? threadResult.approvalPolicy : undefined;
          const sandboxType = typeof sandbox?.type === "string" ? sandbox.type : undefined;
          const networkAccess = typeof sandbox?.networkAccess === "boolean" ? sandbox.networkAccess : undefined;
          const startedThreadId = typeof thread?.id === "string" ? thread.id.trim() : "";
          if (!startedThreadId || thread?.id !== startedThreadId) {
            throw vibeCodexPermissionError();
          }
          if (this.options.threadId !== startedThreadId) {
            this.updateThreadId(startedThreadId, true);
          }
          const threadId = this.options.threadId;
          if (threadId !== startedThreadId || !Array.isArray(thread.turns) || thread.turns.length !== 0
            || thread.cwd !== opened.threadOptions.workingDirectory || approvalPolicy !== "never"
            || sandboxType !== "readOnly" || networkAccess !== false) {
            throw vibeCodexPermissionError();
          }
          const model = threadResult?.model;
          const effort = threadResult?.reasoningEffort;
          if (typeof model !== "string" || typeof effort !== "string") {
            throw Object.assign(new Error("无法确认 Codex 子会话的模型与思考力度。"), { code: "INVALID_OPTION" });
          }
          // Codex 0.178.0 reports the requested read-only policy, but its native
          // shell still reads arbitrary paths and follows links outside cwd.
          // Vibe requires a forced read scope, so stop before beforeSend and turn/start.
          throw vibeCodexPermissionError();
        } else if (originalThreadTurn) {
          await Promise.race([
            assertCodexRuntimeConfigEvidence(originalThreadTurn.codexConfigEvidence, opened.threadOptions.workingDirectory, opened.codexHomeDir),
            operation.done,
          ]);
          checkActive();
          if (this.options.threadId !== originalThreadTurn.threadId || !opened.connection.hasLoadedThread(originalThreadTurn.threadId)) {
            throw new Error("Codex 原线程身份不一致，任务未启动。");
          }
          const prepared = await originalThreadTurn.preparePrompt();
          const params = buildCodexTurnStartParams(originalThreadTurn.threadId, prepared.prompt, opened.imagePaths, opened.threadOptions);
          turnStartPromise = opened.connection.startPreparedTurn<Record<string, unknown>>(this.listenerId, params, () => {
            checkActive();
            prepared.commit();
            stopPreparing();
          }).catch((error: unknown) => {
            originalThreadTurn.onStartRejected?.();
            throw error;
          });
          prepared.afterSend();
          rememberCloneReviewContext(originalThreadTurn.threadId);
        } else if (handlers.loopPlusMain && !this.ownedMode && this.options.threadId) {
          const threadId = this.options.threadId;
          const recovery = handlers.loopPlusMain.recovery;
          turnStartPromise = opened.connection.startPreparedTurn<Record<string, unknown>>(
            this.listenerId, buildCodexTurnStartParams(threadId, prompt, opened.imagePaths, opened.threadOptions),
            () => {
              checkActive();
              if (operation.settled || (recovery && (threadId !== recovery.threadId || !recovery.canSend()))) {
                throw createAbortError();
              }
            },
            () => {
              operation.loopPlusSentTurn = {
                connectionId: opened.connection.id,
                threadId,
                requestSequence: opened.connection.getNotificationSequence(),
              };
            },
          );
          if (operation.loopPlusSentTurn) recovery?.afterSend();
          if (operation.loopPlusSentTurn) rememberCloneReviewContext(threadId);
        } else {
          if (handlers.loopPlusMain?.recovery) throw createAbortError();
          turnStartPromise = opened.connection.request<Record<string, unknown>>(
            this.listenerId,
            "turn/start",
            buildCodexTurnStartParams(this.options.threadId, turnPrompt, opened.imagePaths, opened.threadOptions),
          );
          if (handlers.loopPlusReviewBinding) {
            const threadId = this.options.threadId;
            if (threadId) rememberCloneReviewContext(threadId);
          }
        }
        // This handler survives business settlement and belongs to the actual
        // request/operation closure, never to whichever operation is active later.
        if (executionObservation) {
          void turnStartPromise.then((result) => this.reconcileExecutionStart(executionObservation, result), () => {
            this.finishObservation(executionObservation, undefined,
              { status: "unobservable", reason: "turn-start-response-rejected" });
          });
        }
        const turnStartResult = await Promise.race([
          turnStartPromise.then((result) => {
            const turnId = String((result?.turn as { id?: unknown } | undefined)?.id || "").trim();
            if (operation.loopPlusSentTurn && turnId && !this.isSupersededTurn(turnId)) {
              operation.loopPlusSentTurn.turnId ??= turnId;
            }
            return { settledBeforeStart: false, result };
          }, (error: unknown) => {
            if (operation.settled) return operation.done.then(() => ({ settledBeforeStart: true, result: null }));
            throw error;
          }),
          operation.done.then(() => ({ settledBeforeStart: true, result: null })),
        ]);
        if (turnStartResult.settledBeforeStart) {
          void turnStartPromise.then(() => undefined, () => undefined);
        } else {
          const startedTurn = turnStartResult.result?.turn && typeof turnStartResult.result.turn === "object"
            ? turnStartResult.result.turn as Record<string, unknown>
            : {};
          this.adoptStartedTurnId(operation, String(startedTurn.id || "").trim());
          if (operation.activeTurnId && this.activeOperation === operation && !operation.settled) {
            handlers.onTurnStarted?.(operation.activeTurnId);
          }
          handlers.onEvent?.({ type: "turn.started" });
          await operation.done;
        }
        this.throwIfSuperseded(abortGeneration, disposeGeneration);
      }, { checkActive });
    } catch (error) {
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      throw error;
    } finally {
      stopPreparing();
      peerMcp?.setAvailable(false);
      if (this.activeOperation === operation) {
        this.connection?.cancelServerRequests(this.listenerId);
        this.activeOperation = null;
      }
      if (executionObservation) {
        this.finishObservation(executionObservation,
          { status: "confirmed", evidence: "runStreamed-operation-settled" },
          executionObservation.requestSent ? undefined : { status: "not-applicable", reason: "turn-start-request-not-sent" });
      }
    }
  }

  private async openConnection(
    handlers: CodexStreamHandlers | undefined,
    requestUserInputEnabled: boolean,
    reuseLoadedThread: boolean,
    operation: CodexRunnerOperation,
    codexConfigEvidence?: CodexRuntimeConfigEvidence,
  ): Promise<{
    connection: CodexAppServerConnection;
    threadOptions: ReturnType<typeof buildCodexThreadOptions>;
    imagePaths: string[];
    codexHomeDir: string;
    env: NodeJS.ProcessEnv;
    spawnCommand: ReturnType<typeof resolveSpawnCommand>;
  }> {
    const threadOptions = buildCodexThreadOptions(
      this.options.args,
      this.options.cwd,
      this.options.thinkingMode,
      this.options.interactiveMode,
      this.options.model,
    );
    if (this.options.readOnly || this.options.vibeChild) {
      threadOptions.approvalPolicy = "never";
      threadOptions.sandboxMode = "read-only";
      threadOptions.additionalDirectories = [];
      threadOptions.webSearchEnabled = false;
      threadOptions.webSearchMode = "disabled";
      threadOptions.networkAccessEnabled = false;
    }
    if (this.options.vibeChild && this.options.thinkingMode === "off") threadOptions.modelReasoningEffort = "none";
    const imagePaths = collectArgValues(this.options.args, ["--image", "-i"])
      .map((item) => item.trim())
      .filter(Boolean);
    let resolvedWorkspaceDir = threadOptions.workingDirectory;
    const configOverrides: string[] = [];
    const vibeFeatures = ["apps", "plugins", "hooks", "multi_agent", "memories"];
    if (this.options.vibeChild) configOverrides.push("mcp_servers={}", ...vibeFeatures.map(feature => `features.${feature}=false`));
    const childEnvResult = buildCodexChildEnv(this.options.env ?? process.env);
    const peerMcp = this.options.vibeChild ? undefined : this.options.loopPeerMcp;
    threadOptions.modelProvider = (codexConfigEvidence
      ? codexConfigEvidence.provider
      : await resolveCodexModelProvider(childEnvResult.codexHomeDir)) ?? undefined;
    if (reuseLoadedThread && this.connection?.isAlive()) {
      requestUserInputEnabled = this.connectionRequestUserInputEnabled;
    }
    if (resolvedWorkspaceDir) {
      resolvedWorkspaceDir = await resolveCodexProjectPath(resolvedWorkspaceDir);
      threadOptions.workingDirectory = resolvedWorkspaceDir;
      configOverrides.push(buildCodexWorkspaceTrustConfigOverride(resolvedWorkspaceDir));
      if (!this.options.vibeChild) try {
        const trustResult = await ensureCodexProjectTrusted({
          projectRoot: resolvedWorkspaceDir,
          codexHomeDir: childEnvResult.codexHomeDir,
        });
        handlers?.onEvent?.({
          type: "codex.lifecycle",
          event: "project_trust_ready",
          status: trustResult.status,
          projectRoot: trustResult.projectRoot,
          configPath: trustResult.configPath,
        });
      } catch (error) {
        handlers?.onEvent?.({
          type: "codex.lifecycle",
          event: "project_trust_failed",
          projectRoot: resolvedWorkspaceDir,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const checkActive = (): void => {
      this.throwIfSuperseded(operation.abortGeneration, operation.disposeGeneration);
      if (this.activeOperation !== operation || operation.settled) { throw createAbortError(); }
    };
    checkActive();
    const cwd = resolvedWorkspaceDir ?? this.options.cwd;
    const spawnCommand = resolveSpawnCommand(
      this.options.command,
      buildCodexAppServerArgs(configOverrides, {
        requestUserInputEnabled,
      }),
      this.runtime,
    );
    // This runner only acquires plugin-owned app-servers. Probe the resolved target,
    // not a bare command that could resolve differently in the child's environment.
    // A login shell's eventual executable identity is unknown: keep compatible args.
    let shareConnection = false;
    if (!spawnCommand.usesShell && !this.options.vibeChild && !peerMcp) {
      const reviewBoundThread = handlers?.loopPlusMain || handlers?.loopPlusReviewBinding || (reuseLoadedThread && this.cloneReviewContext);
      if (process.platform === "darwin" && reviewBoundThread && isAbsolute(spawnCommand.command)) {
        // A main turn and its compaction must key the connection on the same executable.
        // Resolve again so retargeting a launcher invalidates the previous binding.
        spawnCommand.command = await realpath(spawnCommand.command);
        checkActive();
      }
      const capability = await resolveCodexThreadUnloadCapability({
        command: spawnCommand.command, cwd, env: childEnvResult.env,
      }, this.runtime);
      // stop/dispose may settle the operation while the bounded probe is in flight.
      checkActive();
      if (canShareCodexAppServer(capability)) {
        shareConnection = true;
        spawnCommand.args = buildCodexAppServerArgs(configOverrides, {
          requestUserInputEnabled, immediateThreadUnload: true,
        });
      }
    }
    if (codexConfigEvidence) {
      await assertCodexRuntimeConfigEvidence(codexConfigEvidence, cwd, childEnvResult.codexHomeDir);
      checkActive();
    }
    const exclusiveOwnerId = shareConnection && !this.ownedMode ? undefined : this.listenerId;
    const key = buildCodexAppServerConnectionKey({
      exclusiveOwnerId,
      command: spawnCommand.command,
      args: spawnCommand.args,
      cwd,
      codexHomeDir: childEnvResult.codexHomeDir,
      modelProvider: threadOptions.modelProvider ?? null,
      configFingerprint: this.options.configFingerprint,
    });
    if (this.connection && (!this.connection.isAlive() || this.connection.key !== key)) {
      const previous = this.connection;
      const before = JSON.parse(previous.key) as Record<string, unknown>;
      const after = JSON.parse(key) as Record<string, unknown>;
      void this.runtime.logInfo("codex-app-server-connection-switch", {
        connectionId: previous.id,
        threadId: this.options.threadId,
        listeners: previous.retainerCount(),
        changedFields: Object.keys(after).filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field])),
      });
      this.connection = null;
      this.activeConnectionId = null;
      previous.release(this.listenerId);
    }
    if (!this.connection) {
      this.connection = acquireCodexAppServer({
        key,
        exclusiveOwnerId,
        ownedExecution: !!this.ownedMode,
        command: spawnCommand.command,
        args: spawnCommand.args,
        cwd,
        env: childEnvResult.env,
        codexHomeDir: childEnvResult.codexHomeDir,
        initializeParams: buildCodexAppServerInitializeParams(spawnCommand.command, {
          requestUserInputEnabled,
        }),
      }, this.listener, this.runtime);
      if (this.ownedMode) this.ownedConnection = this.connection;
      this.activeConnectionId = this.connection.id;
      this.connectionRequestUserInputEnabled = requestUserInputEnabled;
    }
    const connection = this.connection;
    if (connection.takeFresh()) {
      void this.runtime.logInfo("codex-app-server-spawn-runner", {
        command: spawnCommand.command,
        args: spawnCommand.args,
        cwd: cwd ?? null,
        usesShell: spawnCommand.usesShell,
        resolvedFrom: spawnCommand.resolvedFrom,
        codexHomeDir: childEnvResult.codexHomeDir,
        removedEnvKeys: childEnvResult.removedEnvKeys,
        threadId: this.options.threadId,
      });
      handlers?.onEvent?.({
        type: "codex.lifecycle",
        event: "spawn_prepare",
        command: spawnCommand.command,
        args: spawnCommand.args,
        cwd: cwd ?? null,
        usesShell: spawnCommand.usesShell,
        resolvedFrom: spawnCommand.resolvedFrom,
        codexHomeDir: childEnvResult.codexHomeDir,
        removedEnvKeys: childEnvResult.removedEnvKeys,
      });
    }
    try {
      await connection.whenReady();
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      const normalized = normalizeCodexSpawnError(cause, spawnCommand.command);
      void this.runtime.logError("codex-app-server-ready-error", {
        command: spawnCommand.command,
        code: (cause as NodeJS.ErrnoException).code ?? null,
        error: normalized.message,
      });
      handlers?.onEvent?.({
        type: "codex.lifecycle",
        event: "spawn_error",
        command: spawnCommand.command,
        code: (cause as NodeJS.ErrnoException).code ?? null,
        error: normalized.message,
      });
      throw normalized;
    }
    if (this.options.vibeChild) {
      const effective = await connection.request<{ config?: {
        features?: Record<string, unknown>; mcp_servers?: Record<string, unknown>;
      } }>(this.listenerId, "config/read", { cwd, includeLayers: false });
      const features = effective.config?.features;
      const servers = effective.config?.mcp_servers;
      if (!cwd || !features || !vibeFeatures.every(feature => features[feature] === false)
        || !servers || Object.keys(servers).length) throw vibeCodexPermissionError();
    }
    return { connection, threadOptions, imagePaths, codexHomeDir: childEnvResult.codexHomeDir,
      env: childEnvResult.env, spawnCommand };
  }

  private async checkLoopPeerTool(
    connection: CodexAppServerConnection, threadId: string, peer: LoopPeerMcpLaunch,
  ): Promise<boolean> {
    const controller = new AbortController();
    const operationSignal = this.operationCancellation.signal;
    const cancel = () => controller.abort();
    operationSignal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, 5000);
    try {
      const result = await connection.listMcpTools(this.listenerId, threadId, LOOP_PEER_MCP_NAME, controller.signal);
      return peer.isDiscovered() && Array.isArray(result.data) && result.data.some(
        server => server.name === LOOP_PEER_MCP_NAME && server.tools
          && Object.prototype.hasOwnProperty.call(server.tools, LOOP_PEER_MCP_TOOL),
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
      operationSignal.removeEventListener("abort", cancel);
    }
  }

  private async ensureThreadLoaded(
    connection: CodexAppServerConnection,
    threadOptions: ReturnType<typeof buildCodexThreadOptions>,
    expectedThreadId?: string,
  ): Promise<Record<string, unknown> | undefined> {
    if (this.ownedMode && this.ownedThreadCredential) {
      const credential = this.ownedThreadCredential;
      this.throwIfSuperseded(credential.abortGeneration, credential.disposeGeneration);
      if (credential.connection !== connection || credential.threadId !== this.options.threadId) {
        throw new Error("Owned native thread preparation credential mismatch");
      }
      return;
    }
    const operation = this.activeOperation;
    const threadId = this.ownedMode ? this.ownedInitialThreadId ?? "" : String(this.options.threadId || "").trim();
    if (expectedThreadId && threadId !== expectedThreadId) throw new Error("Codex 原线程身份不一致，任务未启动。");
    if (!this.ownedMode && threadId && connection.hasLoadedThread(threadId)) {
      connection.claimThread(threadId, this.listenerId);
      void this.runtime.logInfo("codex-app-server-thread-reused", { connectionId: connection.id, threadId });
      return;
    }
    const threadParams = buildCodexThreadParams(threadOptions);
    if (this.options.vibeChild) Object.assign(threadParams, {
      config: { ...buildCodexAppServerConfig(threadOptions), model_reasoning_effort: threadOptions.modelReasoningEffort } });
    if (!this.options.vibeChild && this.options.loopPeerMcp) {
      threadParams.config = { ...buildCodexAppServerConfig(threadOptions), ...this.options.loopPeerMcp.configure() };
    }
    const threadResult = threadId
      ? await connection.request<Record<string, unknown>>(this.listenerId, "thread/resume", {
        threadId,
        ...threadParams,
      }, expectedThreadId)
      : await connection.request<Record<string, unknown>>(this.listenerId, "thread/start", threadParams);
    if (expectedThreadId) return;
    const thread = threadResult?.thread && typeof threadResult.thread === "object"
      ? threadResult.thread as Record<string, unknown>
      : null;
    if (this.ownedMode) {
      if (typeof thread?.id !== "string" || !thread.id.trim()
        || (threadId && thread.id.trim() !== threadId)) throw new Error("Owned native thread response identity mismatch");
      if (!operation || this.activeOperation !== operation || operation.settled) throw createAbortError();
      this.throwIfSuperseded(operation.abortGeneration, operation.disposeGeneration);
      this.ownedThreadCredential = Object.freeze({ connection, threadId: thread.id.trim(),
        abortGeneration: operation.abortGeneration, disposeGeneration: operation.disposeGeneration });
    }
    this.updateThreadId(thread?.id, true);
    const loadedThreadId = String(this.options.threadId || threadId).trim();
    if (loadedThreadId) {
      connection.claimThread(loadedThreadId, this.listenerId);
    }
    return threadResult;
  }

  private beginOperation(
    kind: CodexRunnerOperation["kind"],
    handlers: CodexStreamHandlers,
    abortGeneration: number,
    disposeGeneration: number,
    executionObservation?: CodexExecutionObservation,
  ): CodexRunnerOperation {
    let resolve: () => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const done = new Promise<void>((resolveDone, rejectDone) => {
      resolve = resolveDone;
      reject = rejectDone;
    });
    void done.catch(() => undefined);
    const operation: CodexRunnerOperation = {
      kind,
      handlers,
      abortGeneration,
      disposeGeneration,
      assistantBuffers: new Map<string, string>(),
      completedAssistantItems: new Set<string>(),
      reasoningBuffers: new Map<string, CodexReasoningBufferState>(),
      emittedTraceContents: new Map<string, string>(),
      rawResponseToolNames: new Map<string, string>(),
      observer: kind === "turn" ? createCodexTurnAssistantObserver(handlers.onAssistantDelta) : null,
      activeTurnId: "",
      observedPrimaryTurnIds: new Set<string>(),
      sawPrimaryAssistantOutput: false,
      settled: false,
      threadCompacted: false,
      resolve,
      reject,
      done,
      executionObservation,
    };
    if (executionObservation) executionObservation.operation = operation;
    this.connection?.cancelServerRequests(this.listenerId);
    this.activeOperation = operation;
    return operation;
  }

  private captureSupersededTurns(): void {
    const operation = this.activeOperation;
    if (!operation || operation.kind !== "turn") {
      return;
    }
    this.rememberSupersededTurn(operation.activeTurnId);
    for (const turnId of operation.observedPrimaryTurnIds) {
      this.rememberSupersededTurn(turnId);
    }
  }

  private rememberSupersededTurn(turnId: unknown): void {
    const normalized = String(turnId || "").trim();
    if (normalized) {
      this.supersededTurnIds.add(normalized);
    }
  }

  private isSupersededTurn(turnId: unknown): boolean {
    const normalized = String(turnId || "").trim();
    return Boolean(normalized) && this.supersededTurnIds.has(normalized);
  }

  private notePrimaryTurnId(params: Record<string, unknown>): void {
    const operation = this.activeOperation;
    if (!operation || operation.kind !== "turn") {
      return;
    }
    const eventThreadId = String(params.threadId || params.thread_id || "").trim();
    if (isCodexSubagentThreadEvent(eventThreadId, this.options.threadId)) {
      return;
    }
    const turnId = extractCodexEventTurnId(params);
    if (!turnId || this.isSupersededTurn(turnId)) {
      return;
    }
    operation.observedPrimaryTurnIds.add(turnId);
  }

  private adoptStartedTurnId(operation: CodexRunnerOperation, turnId: string): void {
    if (!turnId) {
      return;
    }
    if (!operation.activeTurnId || !operation.observedPrimaryTurnIds.has(operation.activeTurnId)) {
      if (
        operation.observedPrimaryTurnIds.size === 0
        || operation.observedPrimaryTurnIds.has(turnId)
      ) {
        operation.activeTurnId = turnId;
      }
    }
  }

  private settleActive(error?: Error): void {
    const operation = this.activeOperation;
    if (!operation || operation.settled) {
      return;
    }
    this.connection?.cancelServerRequests(this.listenerId);
    operation.settled = true;
    const observation = this.appendObservation;
    if (observation?.operation === operation) {
      clearTimeout(observation.timer);
      this.appendObservation = undefined;
      this.logPromptAppendDiagnostic("settled", { sessionId: observation.sessionId, turnId: observation.turnId,
        elapsedMs: Date.now() - observation.acceptedAt, idleMs: Date.now() - observation.lastEventAt,
        lastMethod: observation.lastMethod, eventCount: observation.eventCount, outcome: error ? "error" : "completed" });
    }
    if (operation.finalAnswerCompletionTimer) {
      clearTimeout(operation.finalAnswerCompletionTimer);
      operation.finalAnswerCompletionTimer = undefined;
    }
    if (error) {
      operation.reject(error);
      return;
    }
    operation.resolve();
  }

  private scheduleFinalAnswerCompletion(
    operation: CodexRunnerOperation,
    threadId: string,
    turnId: string,
    completionSource = "item/completed",
  ): void {
    if (!threadId || !turnId || operation.settled) {
      return;
    }
    if (operation.finalAnswerCompletionTimer) {
      clearTimeout(operation.finalAnswerCompletionTimer);
    }
    operation.finalAnswerCompletionTimer = setTimeout(() => {
      if (this.activeOperation !== operation || operation.settled) {
        return;
      }
      if (this.steerInFlight) {
        this.scheduleFinalAnswerCompletion(operation, threadId, turnId, completionSource);
        return;
      }
      this.runtime.logInfo("codex-final-answer-completion-fallback", { threadId, turnId, completionSource });
      this.captureSupersededTurns();
      this.settleActive();
      if (this.connection) {
        void this.connection.request(this.listenerId, "turn/interrupt", { threadId, turnId })
          .catch(() => undefined);
      }
    }, CODEX_FINAL_MESSAGE_COMPLETION_GRACE_MS);
  }

  private isLiveLoopPlusTurnNotification(
    sent: NonNullable<CodexRunnerOperation["loopPlusSentTurn"]>,
    threadId: string,
    source: CodexAppServerNotificationSource,
  ): boolean {
    return threadId === sent.threadId && threadId === this.options.threadId
      && sent.connectionId === this.activeConnectionId && source.connectionId === sent.connectionId
      && source.listener === this.listener && source.ownedThread && !source.buffered
      && source.sequence > sent.requestSequence;
  }

  private canUseFinalAnswerEvent(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
    source: CodexAppServerNotificationSource,
  ): boolean {
    if (!operation.handlers.loopPlusMain || this.ownedMode) return true;
    const sent = operation.loopPlusSentTurn;
    const threadId = String(params.threadId || params.thread_id || "").trim();
    return !!sent?.turnId && extractCodexEventTurnId(params) === sent.turnId
      && this.isLiveLoopPlusTurnNotification(sent, threadId, source);
  }

  private observeFinalAnswerBoundary(
    operation: CodexRunnerOperation,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (operation.handlers.loopPlusMain && !this.ownedMode) return;
    if (operation.kind !== "turn" || operation.finalAnswerCompletionTimer || !operation.finalAnswerItemId) {
      return;
    }
    const threadId = String(params.threadId || params.thread_id || this.options.threadId || "").trim();
    if (isCodexSubagentThreadEvent(threadId, this.options.threadId)) {
      return;
    }
    const turnId = extractCodexEventTurnId(params) || operation.activeTurnId;
    if (this.isSupersededTurn(turnId)) {
      return;
    }
    const text = operation.assistantBuffers.get(operation.finalAnswerItemId) || "";
    if (!text.replace(FINAL_ANSWER_TEXT_MARKER, "").trim()) {
      return;
    }
    const item = params.item && typeof params.item === "object"
      ? params.item as Record<string, unknown>
      : {};
    const itemType = normalizeCodexExecItemType(item.type);
    const itemId = String(params.itemId || item.id || "").trim();
    const nextAgentMessage = (
      (method === "item/agentMessage/delta" && Boolean(params.delta))
      || (method === "item/started" && itemType === "agent_message")
      || (method === "item/completed" && itemType === "agent_message"
        && Boolean(extractCodexAgentMessageText(item).trim()))
    ) && Boolean(itemId) && itemId !== operation.finalAnswerItemId;
    const nextActivity = method.startsWith("item/reasoning/")
      || method.endsWith("/requestApproval")
      || method === "item/tool/call"
      || ((method === "item/started" || method === "item/completed")
        && (itemType === "reasoning" || isCodexPrimaryToolItemType(itemType)));
    const error = params.error && typeof params.error === "object"
      ? params.error as Record<string, unknown>
      : {};
    const retryMessage = String(params.message || error.message || error.additionalDetails || "").trim();
    const reconnectAfterAnswer = method === "error"
      && /^(?:reconnecting|retrying)\b/i.test(retryMessage);
    if (nextAgentMessage || nextActivity || reconnectAfterAnswer) {
      this.scheduleFinalAnswerCompletion(operation, threadId, turnId, method);
    }
  }

  private throwIfSuperseded(abortGeneration: number, disposeGeneration: number): void {
    if (this.disposeGeneration !== disposeGeneration || this.disposed) {
      throw createRunnerDisposedError();
    }
    if (this.abortGeneration !== abortGeneration) {
      throw createAbortError();
    }
  }

  private updateThreadId(threadId: unknown, allowReplace = false): void {
    // Still consume/forward notifications, but only the raw preparation response
    // may establish the owned primary identity. Shared notification behavior stays.
    if (this.ownedMode && !allowReplace) return;
    const normalized = String(threadId || "").trim();
    if (!normalized || this.options.threadId === normalized) {
      return;
    }
    if (this.options.threadId && !allowReplace) {
      return;
    }
    this.options.threadId = normalized;
    this.activeOperation?.handlers.onThreadId(normalized);
  }

  private handleConnectionClosed(info: CodexAppServerCloseInfo): void {
    for (const observation of this.executionObservations.values()) {
      if (observation.connection?.id === info.connectionId && observation.requestSent && !observation.terminal) {
        this.finishObservation(observation, undefined,
          { status: "unobservable", reason: "connection-closed-without-native-turn-terminal" });
      }
    }
    if (info.connectionId !== this.activeConnectionId) {
      return;
    }
    this.connection = null;
    this.activeConnectionId = null;
    const operation = this.activeOperation;
    if (!operation || operation.settled) {
      return;
    }
    if (this.disposeGeneration !== operation.disposeGeneration || this.disposed) {
      this.settleActive(createRunnerDisposedError());
      return;
    }
    if (this.abortGeneration !== operation.abortGeneration) {
      this.settleActive(createAbortError());
      return;
    }
    const spawnError = info.spawnError ? normalizeCodexSpawnError(info.spawnError, this.options.command) : null;
    const sent = operation.loopPlusSentTurn;
    if (info.naturalExit && !spawnError && sent?.connectionId === info.connectionId
      && sent.threadId === this.options.threadId && sent.completedFinalAnswerTurnId
      && sent.completedFinalAnswerTurnId === sent.turnId) {
      this.captureSupersededTurns();
      this.settleActive();
      return;
    }
    const message = t("codex.appServerExited", {
      detail: info.signal ? `signal ${info.signal}` : `code ${info.code ?? 1}`,
      stderr: info.stderr || "-",
    });
    this.settleActive(info.naturalExit && !spawnError && sent?.connectionId === info.connectionId
      ? new CodexUnexpectedTurnExitError(message, sent.threadId)
      : spawnError ?? new Error(message));
  }

  private handleServerRequest(
    method: string,
    params: unknown,
  ): Promise<JsonRpcResolution | null | undefined> | JsonRpcResolution | null | undefined {
    const operation = this.activeOperation;
    const requestParams = params && typeof params === "object" ? params as Record<string, unknown> : {};
    const eventThreadId = String(requestParams.threadId || requestParams.thread_id || requestParams.conversationId || "").trim();
    if (!isCodexSubagentThreadEvent(eventThreadId, this.options.threadId)
      && this.isSupersededTurn(extractCodexEventTurnId(requestParams))) {
      return buildAppServerRequestResolution(method, "该 Codex 请求所属操作已停止。");
    }
    if (operation && !operation.settled) {
      this.observeFinalAnswerBoundary(operation, method, params && typeof params === "object"
        ? params as Record<string, unknown>
        : {});
    }
    if (!operation || operation.settled || operation.finalAnswerCompletionTimer || operation.kind !== "turn") {
      return buildAppServerRequestResolution(
        method,
        t("codex.appServerUnsupportedRequest", { method: method || "unknown" }),
      );
    }
    this.forwardEvent({ method, params });
    return operation.handlers.onRequest?.({ method, params })
      ?? buildAppServerRequestResolution(
        method,
        t("codex.appServerUnsupportedRequest", { method: method || "unknown" }),
      );
  }

  private forwardEvent(message: Record<string, unknown>): void {
    const operation = this.activeOperation;
    if (!operation) {
      return;
    }
    const forwarded = buildForwardedRawEvent(message);
    if (forwarded) {
      operation.handlers.onEvent?.(forwarded);
    }
  }

  private failVisible(message: string): void {
    const normalized = message.trim();
    if (!normalized) {
      return;
    }
    const operation = this.activeOperation;
    if (operation) {
      emitCodexVisibleErrorTrace(operation.handlers.onTrace, normalized);
    }
    this.settleActive(new Error(normalized));
  }

  private claimItemThreads(rawItem: unknown): void {
    if (!this.connection) {
      return;
    }
    for (const update of extractCodexSubagentLifecycleUpdates(rawItem)) {
      if (update.threadId) {
        this.connection.claimThread(update.threadId, this.listenerId);
      }
    }
    const item = rawItem && typeof rawItem === "object" ? rawItem as Record<string, unknown> : null;
    const receivers = item?.receiverThreadIds ?? item?.receiver_thread_ids;
    if (!Array.isArray(receivers)) {
      return;
    }
    for (const value of receivers) {
      const threadId = String(value || "").trim();
      if (threadId) {
        this.connection.claimThread(threadId, this.listenerId);
      }
    }
  }

  private handleNotification(message: Record<string, unknown>, source: CodexAppServerNotificationSource): void {
    this.captureExecutionTerminal(message, source);
    this.ownedMode?.onNotification(message, source);
    const operation = this.activeOperation;
    if (!operation || operation.settled) {
      return;
    }
    const method = String(message.method || "").trim();
    const params = message.params && typeof message.params === "object"
      ? message.params as Record<string, unknown>
      : {};
    const eventThreadId = String(params.threadId || params.thread_id || "").trim();
    const observation = this.appendObservation;
    if (observation?.operation === operation && (!eventThreadId || eventThreadId === observation.sessionId)
      && (!extractCodexEventTurnId(params) || extractCodexEventTurnId(params) === observation.turnId)) {
      observation.lastEventAt = Date.now();
      observation.lastMethod = method;
      observation.eventCount++;
    }
    if (
      !isCodexSubagentThreadEvent(eventThreadId, this.options.threadId)
      && this.isSupersededTurn(extractCodexEventTurnId(params))
    ) {
      return;
    }
    const sent = operation.loopPlusSentTurn;
    const eventTurnId = extractCodexEventTurnId(params);
    if (sent && method === "turn/started" && eventTurnId && this.isLiveLoopPlusTurnNotification(sent, eventThreadId, source)) {
      sent.turnId ??= eventTurnId;
    }
    this.observeFinalAnswerBoundary(operation, method, params);
    if (
      operation.finalAnswerCompletionTimer
      && method !== "turn/completed"
      && method !== "thread/tokenUsage/updated"
    ) {
      if (method === "error" && (!eventThreadId || eventThreadId === this.options.threadId)
        && (!sent || !eventTurnId || eventTurnId === sent.turnId)) {
        const rateLimitMessage = detectCodexRateLimitErrorMessage(params);
        if (rateLimitMessage) this.failVisible(rateLimitMessage);
      }
      return;
    }
    this.forwardEvent(message);
    if (operation.kind === "compact" && isCodexContextCompactionCompletedNotification(message, this.options.threadId ?? undefined)) {
      operation.threadCompacted = true;
      this.settleActive();
      return;
    }
    if (!method) {
      return;
    }
    if (method !== "turn/completed" && message.params && typeof message.params === "object") {
      this.notePrimaryTurnId(message.params as Record<string, unknown>);
    }
    this.notificationHandlers.get(method)?.(operation, params, method, source);
  }

  private captureExecutionTerminal(message: Record<string, unknown>, source: CodexAppServerNotificationSource): void {
    const method = String(message.method || "").trim();
    if (method !== "turn/completed" && method !== "turn/started") return;
    const params = message.params && typeof message.params === "object"
      ? message.params as Record<string, unknown>
      : {};
    const threadId = String(params.threadId || params.thread_id || "").trim();
    const turn = params.turn && typeof params.turn === "object" ? params.turn as Record<string, unknown> : {};
    const turnId = String(turn.id || params.turnId || params.turn_id || "").trim();
    const status = String(turn.status || "").trim();
    if (!threadId || !turnId || (method === "turn/completed"
      && !["completed", "failed", "interrupted", "declined"].includes(status))) return;
    for (const observation of this.executionObservations.values()) {
      if (observation.terminal || !observation.requestSent || source.buffered || !source.ownedThread
        || source.listener !== this.listener || source.connectionId !== observation.connection?.id
        || source.sequence <= (observation.requestSequence ?? Infinity)
        || observation.threadId !== threadId || !observation.operation) continue;
      // A retained prior execution owns this native identity. Its late started
      // or terminal notification must not even veto the newer observation.
      if (this.hasOtherExecutionTurnIdentity(observation, turnId)) continue;
      if (method === "turn/started") {
        if (observation.startResponseReceived && observation.turnId !== turnId) {
          this.finishObservation(observation, undefined, { status: "unobservable", reason: "native-turn-identity-conflict" });
        } else {
          observation.startedTurnIds.add(turnId);
        }
      } else if (observation.startResponseReceived) {
        if (observation.turnId === turnId) this.finishObservation(observation, undefined,
          { status: "confirmed", evidence: `native-turn-completed:${status}` });
      } else {
        const previous = observation.pendingTerminals.get(turnId);
        if ((previous && previous !== status) || observation.pendingTerminals.size >= 8) {
          this.finishObservation(observation, undefined,
            { status: "unobservable", reason: "native-turn-reconciliation-capacity-or-conflict" });
        } else observation.pendingTerminals.set(turnId, status);
      }
      if (observation.startedTurnIds.size > 8) this.finishObservation(observation, undefined,
        { status: "unobservable", reason: "native-turn-reconciliation-capacity-or-conflict" });
    }
  }

  private hasOtherExecutionTurnIdentity(observation: CodexExecutionObservation, turnId: string): boolean {
    return [...this.executionObservations.values()].some((previous) => previous !== observation
      && previous.connection === observation.connection && previous.threadId === observation.threadId
      && previous.turnId === turnId);
  }

  private reconcileExecutionStart(observation: CodexExecutionObservation, result: Record<string, unknown>): void {
    if (observation.terminal || observation.startResponseReceived) return;
    const turn = result?.turn && typeof result.turn === "object" ? result.turn as Record<string, unknown> : {};
    const turnId = String(turn.id || "").trim();
    const operation = observation.operation;
    const streamedConflict = operation?.activeTurnId && operation.observedPrimaryTurnIds.has(operation.activeTurnId)
      && operation.activeTurnId !== turnId && !this.hasOtherExecutionTurnIdentity(observation, operation.activeTurnId);
    const reusedTurn = this.hasOtherExecutionTurnIdentity(observation, turnId);
    if (!turnId || streamedConflict || reusedTurn || [...observation.startedTurnIds].some((id) => id !== turnId)) {
      this.finishObservation(observation, undefined, { status: "unobservable", reason: "native-turn-identity-conflict" });
      return;
    }
    observation.startResponseReceived = true;
    observation.turnId = turnId;
    const status = observation.pendingTerminals.get(turnId);
    observation.pendingTerminals.clear();
    if (status) this.finishObservation(observation, undefined,
      { status: "confirmed", evidence: `native-turn-completed:${status}` });
  }

  private handleTurnStarted(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const eventThreadId = String(params.threadId || params.thread_id || "").trim();
    const startedTurnId = extractCodexEventTurnId(params);
    if (
      startedTurnId
      && !this.isSupersededTurn(startedTurnId)
      && !isCodexSubagentThreadEvent(eventThreadId, this.options.threadId)
    ) {
      this.adoptStartedTurnId(operation, startedTurnId);
      if (!operation.settled && operation.activeTurnId === startedTurnId) {
        operation.handlers.onTurnStarted?.(startedTurnId);
      }
    }
  }

  private handleThreadStarted(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const thread = params.thread;
    const startedThreadId = thread && typeof thread === "object"
      ? (thread as Record<string, unknown>).id
      : undefined;
    const normalizedStartedThreadId = String(startedThreadId || "").trim();
    if (
      normalizedStartedThreadId
      && this.options.threadId
      && normalizedStartedThreadId !== this.options.threadId
    ) {
      operation.handlers.onSubagentUpdate?.({
        threadId: normalizedStartedThreadId,
        status: "running",
      });
    } else {
      this.updateThreadId(normalizedStartedThreadId);
    }
  }

  private handleReasoningNotification(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
    method: string,
  ): void {
    if (!operation.observer) {
      return;
    }
    handleCodexReasoningNotification({
      method,
      params,
      primaryThreadId: this.options.threadId ?? undefined,
      reasoningBuffers: operation.reasoningBuffers,
      handlers: {
        onAssistantDelta: operation.observer.emit,
        onSubagentUpdate: operation.handlers.onSubagentUpdate,
        onTrace: operation.handlers.onTrace,
        onTaskListUpdate: operation.handlers.onTaskListUpdate,
      },
    });
  }

  private handleAgentMessageDelta(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const eventThreadId = String(params.threadId || "").trim();
    const eventTurnId = extractCodexEventTurnId(params);
    if (!isCodexSubagentThreadEvent(eventThreadId, this.options.threadId) && this.isSupersededTurn(eventTurnId)) {
      return;
    }
    const itemId = String(params.itemId || "").trim();
    const delta = String(params.delta || "");
    const isSubagentDelta = isCodexSubagentThreadEvent(eventThreadId, this.options.threadId);
    const itemIdentity = codexAssistantItemIdentity(
      eventThreadId || this.options.threadId,
      eventTurnId || operation.activeTurnId,
      itemId,
    );
    if (itemIdentity && operation.completedAssistantItems.has(itemIdentity)) {
      return;
    }
    if (!isSubagentDelta && delta.trim()) {
      operation.sawPrimaryAssistantOutput = true;
    }
    const bufferKey = isSubagentDelta && itemId ? `${eventThreadId}:${itemId}` : itemId;
    if (bufferKey) {
      const text = `${operation.assistantBuffers.get(bufferKey) ?? ""}${delta}`;
      operation.assistantBuffers.set(bufferKey, text);
      if (!isSubagentDelta && itemIdentity) {
        operation.assistantBuffers.set(itemIdentity, text);
      }
      if (!isSubagentDelta && (!operation.handlers.loopPlusMain || this.ownedMode)) {
        if (isCodexFinalAnswerPhase(params.phase) || containsFinalAnswerTextMarker(text)) {
          operation.finalAnswerItemId = itemId;
        }
      }
    }
    if (delta && operation.observer) {
      if (isSubagentDelta) {
        operation.handlers.onSubagentUpdate?.({
          threadId: eventThreadId,
          status: "running",
          delta,
        });
      } else {
        operation.observer.emit(
          delta,
          {
            ...(itemId ? { assistantItemId: itemId } : {}),
            ...(itemIdentity ? { assistantItemIdentity: itemIdentity } : {}),
            ...(isCodexFinalAnswerPhase(params.phase) ? { codexFinalAnswer: true } : {}),
          },
        );
        if (Object.prototype.hasOwnProperty.call(params, "phase")) {
          operation.observer.observeAgentMessagePhase(params.phase);
        }
      }
    }
  }

  private handleTokenUsageUpdate(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    emitPrimaryTokenUsageUpdate(params, operation.handlers, this.options.threadId);
  }

  private handlePlanUpdated(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const eventThreadId = String(params.threadId || "").trim();
    if (!eventThreadId || !this.options.threadId || eventThreadId === this.options.threadId) {
      emitCodexTodoListUpdate(Array.isArray(params.plan) ? params.plan : [], operation.handlers.onTaskListUpdate);
    } else {
      operation.handlers.onSubagentUpdate?.({ threadId: eventThreadId, status: "running" });
    }
  }

  private handleRawResponseItemCompleted(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const eventThreadId = String(params.threadId || "").trim();
    if (isCodexSubagentThreadEvent(eventThreadId, this.options.threadId)) {
      operation.handlers.onSubagentUpdate?.({ threadId: eventThreadId, status: "running" });
      return;
    }
    const rawItem = params.item;
    const toolCall = extractCodexRawResponseToolCall(rawItem);
    if (toolCall) {
      operation.rawResponseToolNames.set(toolCall.callId, toolCall.toolName);
      return;
    }
    const outputRecord = rawItem && typeof rawItem === "object"
      ? rawItem as Record<string, unknown>
      : {};
    const callId = String(outputRecord.call_id || "").trim();
    const toolName = callId ? (operation.rawResponseToolNames.get(callId) ?? "") : "";
    const waitTimeout = extractCodexWaitTimeoutPayload(rawItem, toolName);
    if (waitTimeout) {
      if (callId) {
        operation.rawResponseToolNames.delete(callId);
      }
      this.failVisible(t("codex.collabWaitTimedOut", { detail: waitTimeout.detail }));
      return;
    }
    if (callId) {
      operation.rawResponseToolNames.delete(callId);
    }
  }

  private handleTurnCompleted(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const eventThreadId = String(params.threadId || "").trim();
    const turn = params.turn && typeof params.turn === "object"
      ? params.turn as Record<string, unknown>
      : {};
    const completedTurnId = extractCodexEventTurnId(params);
    const turnStatus = String(turn.status || "").trim();
    const isSubagentTurn = isCodexSubagentThreadEvent(eventThreadId, this.options.threadId);
    if (!isSubagentTurn && this.isSupersededTurn(completedTurnId)) {
      return;
    }
    if (!isSubagentTurn) {
      emitPrimaryTokenUsageUpdate(params, operation.handlers, this.options.threadId);
    }
    if (isSubagentTurn) {
      const error = turnStatus === "failed"
        ? buildTurnFailureMessage(params, t("codex.appServerTaskFailed"))
        : "";
      operation.handlers.onSubagentUpdate?.({
        threadId: eventThreadId,
        status: turnStatus === "failed"
          ? "failed"
          : turnStatus === "interrupted"
            ? "interrupted"
            : "completed",
        ...(error ? { error } : {}),
      });
      return;
    }
    const activeTurnWasStreamed = Boolean(
      operation.activeTurnId
      && operation.observedPrimaryTurnIds.has(operation.activeTurnId),
    );
    const settleUnlabeledPrimaryCompletion = Boolean(
      completedTurnId
      && operation.sawPrimaryAssistantOutput
      && operation.observedPrimaryTurnIds.size === 0
      && operation.activeTurnId
      && operation.activeTurnId !== completedTurnId
      && !activeTurnWasStreamed
    );
    if (!settleUnlabeledPrimaryCompletion && !shouldSettleObservedCodexPrimaryTurn({
      eventThreadId,
      eventTurnId: completedTurnId,
      primaryThreadId: this.options.threadId,
      activeTurnId: operation.activeTurnId,
      observedPrimaryTurnIds: operation.observedPrimaryTurnIds,
    })) {
      return;
    }
    if (completedTurnId) {
      operation.observedPrimaryTurnIds.add(completedTurnId);
    }
    if (turnStatus === "failed") {
      this.settleActive(new Error(buildTurnFailureMessage(params, t("codex.appServerTaskFailed"))));
      return;
    }
    if (turnStatus === "completed") {
      operation.observer?.promoteUnspecifiedFinalOnCompletedTurn();
      operation.handlers.onTurnCompleted?.({
        threadId: eventThreadId || this.options.threadId || "",
        turnId: completedTurnId,
        status: "completed",
      });
    }
    this.settleActive();
  }

  private handleErrorNotification(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
  ): void {
    const eventThreadId = String(params.threadId || "").trim();
    const structuredError = params.error && typeof params.error === "object"
      ? params.error as Record<string, unknown>
      : {};
    const warning = String(
      params.message
      || structuredError.message
      || structuredError.additionalDetails
      || "",
    ).trim();
    if (isCodexSubagentThreadEvent(eventThreadId, this.options.threadId)) {
      operation.handlers.onSubagentUpdate?.({
        threadId: eventThreadId,
        status: params.willRetry === true ? "running" : "failed",
        ...(warning ? { error: warning } : {}),
      });
      return;
    }
    if (operation.kind === "compact") {
      const rateLimitMessage = detectCodexRateLimitErrorMessage(params);
      if (rateLimitMessage) {
        this.settleActive(new Error(rateLimitMessage));
        return;
      }
      if (warning) {
        this.settleActive(new Error(warning));
      }
      return;
    }
    const rateLimitMessage = detectCodexRateLimitErrorMessage(params);
    if (rateLimitMessage) {
      this.failVisible(rateLimitMessage);
      return;
    }
    if (warning) {
      const lower = warning.toLowerCase();
      if (lower.startsWith("reconnecting") || lower.startsWith("retrying")) {
        operation.handlers.onTrace(`warning ${warning}`);
      } else {
        emitCodexVisibleErrorTrace(operation.handlers.onTrace, warning);
      }
    }
  }

  private ignoreNotification(): void {}

  private handleItemEvent(
    operation: CodexRunnerOperation,
    params: Record<string, unknown>,
    method: string,
    source: CodexAppServerNotificationSource,
  ): void {
    this.claimItemThreads(params.item);
    if (this.isSupersededTurn(extractCodexEventTurnId(params))) {
      return;
    }
    if (!operation.observer && operation.kind === "turn") {
      return;
    }
    handleCodexItemEvent({
      eventType: method === "item/started" ? "item.started" : "item.completed",
      rawItem: params.item,
      threadId: String(params.threadId || params.thread_id || "").trim(),
      primaryThreadId: this.options.threadId ?? undefined,
      turnId: extractCodexEventTurnId(params) || operation.activeTurnId,
      assistantBuffers: operation.assistantBuffers,
      completedAssistantItems: operation.completedAssistantItems,
      reasoningBuffers: operation.reasoningBuffers,
      emittedTraceContents: operation.emittedTraceContents,
      handlers: {
        onAssistantDelta: operation.observer
          ? operation.observer.emit
          : () => undefined,
        onSubagentUpdate: operation.handlers.onSubagentUpdate,
        onTrace: operation.handlers.onTrace,
        onTaskListUpdate: operation.handlers.onTaskListUpdate,
        onPrimaryAgentMessageCompleted: operation.observer
          ? operation.observer.observeAgentMessagePhase
          : undefined,
        onPrimaryToolActivity: operation.observer
          ? operation.observer.observeToolActivity
          : undefined,
      },
      onVisibleError: (messageText) => this.failVisible(messageText),
      formatCollabToolFailure: (failure) => t("codex.collabToolFailed", {
        tool: failure.tool,
        detail: failure.detail,
      }),
    });
    const item = params.item && typeof params.item === "object"
      ? params.item as Record<string, unknown>
      : null;
    const finalText = extractCodexAgentMessageText(item);
    if (
      operation.kind === "turn"
      && !operation.settled
      && method === "item/completed"
      && !isCodexSubagentThreadEvent(String(params.threadId || params.thread_id || ""), this.options.threadId)
      && this.canUseFinalAnswerEvent(operation, params, source)
      && item
      && normalizeCodexExecItemType(item.type) === "agent_message"
      && finalText.replace(FINAL_ANSWER_TEXT_MARKER, "").trim()
      && (isCodexFinalAnswerAgentMessage(item) || containsFinalAnswerTextMarker(finalText))
    ) {
      const turnId = extractCodexEventTurnId(params) || operation.activeTurnId;
      if (operation.loopPlusSentTurn) operation.loopPlusSentTurn.completedFinalAnswerTurnId = turnId;
      this.scheduleFinalAnswerCompletion(
        operation,
        String(params.threadId || params.thread_id || this.options.threadId || "").trim(),
        turnId,
      );
    }
  }
}
