import type { ChildProcess } from "child_process";
import type { Readable } from "stream";
import { realpath } from "node:fs/promises";
import { spawn } from "cross-spawn";
import {
  createCodexAppServerNdjsonReader,
  serializeCodexAppServerMessage,
  type CodexAppServerNdjsonReader,
} from "./codexAppServerNdjson";
import { killProcessTree, resolveSpawnCommand } from "./codexRunnerProcess";
import { createCliProcessPolicy } from "../cli/cliProcessPolicy";
import type { ZcodeDelegationLease, ZcodeDelegationTrustLaunch } from "../extensionHost/zcodeDelegationTrustLaunch";
import {
  assertAdvertisedZcodeThought,
  buildZcodeChildEnv,
  buildZcodeLaunchArgs,
  buildZcodeModelSelection,
  buildZcodeSessionModelSettings,
  buildZcodeRuntimePreferences,
  buildZcodeWorkspace,
  isZcodeSessionId,
  formatZcodeModelRef,
  parseZcodeModelRef,
  parseZcodeWireLine,
  readZcodeContextUsage,
  readZcodeRecord,
  readZcodeSessionEvent,
  readZcodeSessionId,
  readZcodeSettings,
  readZcodeSnapshot,
  readZcodeTextDelta,
  readZcodeTurnFailure,
  redactZcodeDiagnostic,
  selectZcodeAllowOption,
  ZCODE_APPROVAL_MODE,
  ZCODE_APP_SERVER_SUBCOMMAND,
  ZCODE_DEFAULT_COMMAND,
  ZCODE_DELIVERY_KIND,
  ZCODE_PLAN_MODE,
  ZCODE_SHUTDOWN_GRACE_MS,
  ZCODE_STDERR_REPORT_LIMIT,
  ZcodeProtocolError,
  type ZcodeContextUsage,
  type ZcodeModelRef,
  type ZcodeSessionEvent,
  type ZcodeSettingsView,
  type ZcodeWireMessage,
} from "./zcodeAppServerProtocol";
import { ZcodeToolTraceProjector } from "./zcodeTrace";
import { ZcodeReplayStream } from "./zcodeReplayStream";
import { createZcodeLoopPeerSessionOptions, hasZcodeDelegationToolPreview, hasZcodeLoopPeerToolPreview } from "./zcodeDelegationMcp";
import type { LoopPeerMcpLaunch } from "../loopPeerCommunication";
import { LOOP_PEER_MCP_NAME, LOOP_PEER_MCP_TOOL } from "../loopPeerCommunication";
import { appendLoopPeerCapabilityPrompt } from "../loopPromptBuilders";

const ZCODE_DELEGATION_RPC_TIMEOUT_MS = 8_000;

export type ZcodeChild = {
  stdin: { write: (chunk: string) => unknown; end: () => unknown } | null;
  stdout: Readable | null;
  stderr: Readable | null;
  pid?: number;
  killed?: boolean;
  exitCode: number | null;
  kill: (signal?: NodeJS.Signals) => boolean;
  once: (event: "exit" | "close" | "error", listener: (...args: unknown[]) => void) => unknown;
};

export type ZcodeSpawn = (
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio?: "pipe"; windowsHide?: boolean },
) => ZcodeChild;

export type ZcodeStreamHandlers = {
  onAssistantDelta?: (text: string) => void;
  onThinkingDelta?: (text: string) => void;
  onTrace?: (text: string, kind?: "tool-use" | "error" | "status", meta?: { toolCallId?: string }) => void;
  onEvent?: (event: ZcodeWireMessage) => void;
  onTokenUsageUpdate?: (usage: ZcodeContextUsage) => void;
  onActivity?: () => void;
  onTurnStarted?: () => void;
};

export type ZcodeRunnerOptions = {
  denyToolPermissions?: boolean;
  loopPeerMcp?: LoopPeerMcpLaunch;
  delegation?: ZcodeDelegationTrustLaunch;
  cwd: string;
  command?: string;
  agentArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  thinkingMode?: string | null;
  modeId?: string | null;
  localSessionId?: string | null;
  platform?: NodeJS.Platform;
  spawnImpl?: ZcodeSpawn;
  killTreeImpl?: (child: ZcodeChild, signal: NodeJS.Signals) => void;
};

export type ZcodeStartResult = {
  sessionId: string;
  resumed: boolean;
  settings: ZcodeSettingsView;
  usage: ZcodeContextUsage | null;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export class ZcodeInteractiveRunner {
  private child: ZcodeChild | null = null;
  private reader: CodexAppServerNdjsonReader | null = null;
  private delegationStarted = false;
  private delegationLease: ZcodeDelegationLease | null = null;
  private detachDelegationAbort?: () => void;
  private delegatedMcpStarted = 0;
  private delegatedMcpSession: string | null = null;
  private delegatedMcpUnexpected = false;
  private readonly pending = new Map<string, Pending>();
  private readonly traceProjector = new ZcodeToolTraceProjector();
  private nextId = 1;
  private sessionId: string | null = null;
  private initialized = false;
  private closed = false;
  private childExited = false;
  private childClosed = false;
  private disposePromise: Promise<void> | null = null;
  private failed: Error | null = null;
  private confirmedSettings: ZcodeSettingsView | null = null;
  private settings: ZcodeSettingsView = {
    model: null,
    modelOptions: [],
    thinking: null,
    thinkingOptions: [],
    thinkingEnabled: false,
    modeId: null,
  };
  private turnWait: {
    resolve: (text: string) => void;
    reject: (error: Error) => void;
    handlers: ZcodeStreamHandlers;
    replay: ZcodeReplayStream;
    text: string;
  } | null = null;
  private compactWait: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  private stderrText = "";
  private readLoop: Promise<void> | null = null;

  public constructor(private readonly options: ZcodeRunnerOptions) {
    void this.readLoop;
  }

  public isReusable(): boolean {
    return !this.options.delegation && Boolean(this.initialized && this.child && !this.closed && !this.failed && this.sessionId);
  }

  public getSessionId(): string | null {
    return this.sessionId;
  }

  public getSettings(): ZcodeSettingsView {
    return this.settings;
  }

  public getConfirmedSettings(): ZcodeSettingsView | null {
    return this.confirmedSettings;
  }

  public async refreshConfirmedSettings(): Promise<ZcodeSettingsView> {
    if (!this.sessionId) throw new ZcodeProtocolError("ZCode session is not started.", "session");
    const result = await this.request("session/read", { sessionId: this.sessionId });
    const snapshot = readZcodeSnapshot(result);
    if (readZcodeSessionId(snapshot) !== this.sessionId) {
      throw new ZcodeProtocolError("ZCode settings belong to a different session.", "session");
    }
    this.settings = this.confirmedSettings = readZcodeSettings(snapshot);
    return this.settings;
  }

  public async start(): Promise<ZcodeStartResult> {
    const delegation = this.options.delegation;
    if (!delegation) return this.startSession();
    if (this.delegationStarted || this.closed) throw this.delegationRefusal("Delegation launch already used.");
    this.delegationStarted = true;
    try {
      if (await realpath(this.options.cwd).catch(() => undefined) !== delegation.cwd || this.options.command !== delegation.command
        || this.options.model !== delegation.modelWire || this.options.thinkingMode !== delegation.thoughtLevel
        || this.options.modeId !== "guarded" || this.options.localSessionId || this.options.agentArgs?.length
        || delegation.signal.aborted) throw this.delegationRefusal("Invalid delegated launch binding.");
      if (this.closed) throw this.delegationRefusal("Delegation stopped before claiming launch.");
      this.delegationLease = delegation.claim();
      const onAbort = () => { void this.dispose().catch(() => undefined); };
      delegation.signal.addEventListener("abort", onAbort, { once: true });
      this.detachDelegationAbort = () => delegation.signal.removeEventListener("abort", onAbort);
      if (delegation.signal.aborted) onAbort();
      const launch = await this.delegationLease.ready;
      if (this.closed || delegation.signal.aborted) throw this.delegationRefusal("Delegation stopped before spawn.");
      return await this.startSession(launch);
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  private delegationRefusal(message: string): Error {
    return Object.assign(new ZcodeProtocolError(message, "delegation"), { code: "PERMISSION_UNAVAILABLE" });
  }

  public async verifyDelegationBeforeSend(): Promise<ZcodeSettingsView> {
    const { delegation } = this.options;
    if (!delegation || !this.delegationLease || !this.initialized || !this.sessionId || this.closed) {
      throw this.delegationRefusal("Delegated session is not ready.");
    }
    try {
      const sessionId = this.sessionId;
      const snapshot = readZcodeSnapshot(await this.request("session/read", { sessionId }));
      const session = readZcodeRecord(snapshot.session);
      const workspace = readZcodeRecord(session?.workspace);
      const projection = readZcodeRecord(snapshot.projection);
      const runtime = readZcodeRecord(snapshot.runtime);
      const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
      const settings = readZcodeSettings(snapshot);
      if (readZcodeSessionId(snapshot) !== sessionId || workspace?.workspacePath !== delegation.cwd
        || workspace.workspaceKey !== delegation.cwd || workspace.remoteSessionId !== undefined
        || session?.sessionKind !== "interactive" || session.parentSessionId !== undefined
        || session.status !== "idle" || !projection || projection.status !== "idle"
        // Protocol 1 may leave the empty projection's id at its initial sentinel.
        || (projection.sessionId !== sessionId && projection.sessionId !== "unknown")
        || projection.turnCount !== 0 || projection.currentTurnId !== undefined || !empty(projection.pendingPermissions)
        || !empty(projection.activeToolCalls) || !empty(projection.backgroundJobs)
        || !runtime || runtime.activeTurnId !== undefined || !empty(runtime.pendingRequestIds) || !empty(snapshot.messages)
        || settings.model !== delegation.model || settings.thinking !== delegation.thoughtLevel
        || settings.thinkingAdvertisement !== "ready" || !settings.thinkingOptions.includes(delegation.thoughtLevel)) {
        throw this.delegationRefusal("ZCode did not confirm the bound workspace, model and empty session.");
      }
      // session/read has no effective settings, provider or hook trust path.
      await this.delegationLease.verifyBeforeSend();
      if (this.delegatedMcpUnexpected) {
        throw this.delegationRefusal("ZCode reported an unexpected MCP source before preview.");
      }
      // The preview may start MCP. Keep it after the identity and current grant checks.
      const preview = await this.request("v4/conversation/contextComposition", { sessionId });
      if (!hasZcodeDelegationToolPreview(preview, sessionId, delegation.model)) {
        throw this.delegationRefusal("ZCode did not confirm the same session's controlled tool preview.");
      }
      const processes = await this.request("process/childProcesses", {});
      await this.delegationLease.verifyMcpProcess(processes);
      await this.delegationLease.verifyBeforeSend();
      if (this.closed || this.failed || delegation.signal.aborted) {
        throw this.delegationRefusal("Delegation ended during the grant check.");
      }
      if (this.delegatedMcpUnexpected || this.delegatedMcpStarted !== 1 || this.delegatedMcpSession !== sessionId) {
        throw this.delegationRefusal("ZCode MCP events did not match the controlled process and delegated session.");
      }
      return settings;
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  private async startSession(isolatedLaunch?: Awaited<ZcodeDelegationLease["ready"]>): Promise<ZcodeStartResult> {
    if (this.failed || this.closed) {
      throw this.failed ?? new ZcodeProtocolError("ZCode runner disposed.", "disposed");
    }
    if (this.sessionId && this.isReusable()) {
      return {
        sessionId: this.sessionId,
        resumed: true,
        settings: this.settings,
        usage: await this.readUsage(),
      };
    }
    if (this.child) {
      throw new ZcodeProtocolError("ZCode runner is already started.", "lifecycle");
    }
    const command = isolatedLaunch?.entrypoint ?? (this.options.command?.trim() || ZCODE_DEFAULT_COMMAND);
    const delegation = this.options.delegation;
    const cwd = delegation?.cwd ?? this.options.cwd;
    const args = delegation
      ? [ZCODE_APP_SERVER_SUBCOMMAND, "--stdio"] : buildZcodeLaunchArgs(this.options.agentArgs ?? []);
    const spawnImpl = this.options.spawnImpl ?? defaultSpawn;
    const platform = this.options.platform ?? process.platform;
    const spawnOptions = createCliProcessPolicy(platform).spawnOptions(command, {
      cwd,
      baseEnvironment: isolatedLaunch?.env ?? buildZcodeChildEnv(this.options.env ?? process.env),
      stdio: "pipe",
      processGroup: false,
    });
    const child = spawnImpl(command, args, {
      cwd, env: spawnOptions.env, stdio: "pipe", windowsHide: true,
    });
    this.child = child;
    child.once("error", (error) => {
      if (this.options.delegation && !child.pid) this.childExited = true;
      this.fail(error instanceof Error ? error : new Error(String(error)));
    });
    child.once("exit", (code) => {
      this.childExited = true;
      if (!this.closed) {
        this.fail(new ZcodeProtocolError(`ZCode exited (${String(code ?? "signal")}).`, "exit"));
      }
    });
    child.once("close", () => { this.childClosed = true; });
    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        this.stderrText = redactZcodeDiagnostic(`${this.stderrText}${chunk.toString()}`).slice(-ZCODE_STDERR_REPORT_LIMIT);
      });
    }
    if (!child.stdout) {
      throw new ZcodeProtocolError("ZCode stdout is unavailable.", "spawn");
    }
    this.reader = createCodexAppServerNdjsonReader(child.stdout);
    this.readLoop = this.consume(this.reader);
    const resumeId = isZcodeSessionId(this.options.localSessionId) ? this.options.localSessionId : null;
    const workspace = buildZcodeWorkspace(cwd);
    const model = this.options.model?.trim() ? parseZcodeModelRef(this.options.model.trim()) : null;
    const mode = delegation ? "guarded" : this.options.modeId === ZCODE_PLAN_MODE ? ZCODE_PLAN_MODE : ZCODE_APPROVAL_MODE;
    let resumed = false;
    let result: unknown;
    if (resumeId) {
      try {
        result = await this.request("session/resume", {
          sessionId: resumeId,
          workspace,
        });
        resumed = true;
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    } else {
      const loopPeerOptions = this.options.loopPeerMcp
        ? createZcodeLoopPeerSessionOptions(this.options.loopPeerMcp) : undefined;
      result = await this.request("session/create", {
        workspace,
        mode,
        persistence: "immediate",
        titleGenerationEnabled: false,
        ...buildZcodeSessionModelSettings(model, delegation?.thoughtLevel),
        ...isolatedLaunch?.sessionOptions,
        ...loopPeerOptions,
      });
    }
    const snapshot = readZcodeSnapshot(result);
    this.sessionId = readZcodeSessionId(snapshot);
    this.settings = this.confirmedSettings = readZcodeSettings(snapshot);
    const subscription = readZcodeRecord(await this.request("session/subscribe", {
      sessionId: this.sessionId,
      deliveryKind: ZCODE_DELIVERY_KIND,
      includeSnapshot: false,
    }));
    if (delegation && subscription?.sessionId !== this.sessionId) {
      throw this.delegationRefusal("ZCode subscription did not confirm the delegated session.");
    }
    if (!delegation && this.settings.modeId !== mode) {
      await this.request("session/setMode", { sessionId: this.sessionId, mode });
      this.settings = { ...this.settings, modeId: mode };
    }
    if (model && !delegation) {
      await this.applyModel(model);
    }
    if (this.options.loopPeerMcp) {
      if (!model) throw new ZcodeProtocolError("ZCode Loop peer session has no confirmed model.", "peer-not-ready");
      const preview = await this.request("v4/conversation/contextComposition", { sessionId: this.sessionId });
      if (!hasZcodeLoopPeerToolPreview(preview, this.sessionId, formatZcodeModelRef(model))
        || !this.options.loopPeerMcp.isDiscovered()) {
        throw new ZcodeProtocolError("ZCode did not confirm the Loop peer tool in this session.", "peer-not-ready");
      }
    }
    this.initialized = true;
    return {
      sessionId: this.sessionId,
      resumed,
      settings: this.settings,
      usage: readZcodeContextUsage(snapshot),
    };
  }

  public async prompt(content: string, handlers: ZcodeStreamHandlers = {}): Promise<{ text: string; usage: ZcodeContextUsage | null }> {
    if (this.options.delegation) {
      await this.dispose();
      throw this.delegationRefusal("Delegated send requires an enforceable native execution boundary.");
    }
    if (!this.sessionId) {
      throw new ZcodeProtocolError("ZCode session is not started.", "session");
    }
    if (this.turnWait || this.compactWait) {
      throw new ZcodeProtocolError("ZCode already has an active prompt.", "busy");
    }
    const promptContent = this.options.loopPeerMcp
      ? appendLoopPeerCapabilityPrompt(content, `mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`)
      : content;
    this.traceProjector.beginTurn();
    const replay = new ZcodeReplayStream((message) => handlers.onEvent?.(message));
    const turnCompleted = new Promise<string>((resolve, reject) => {
      this.turnWait = { resolve, reject, handlers, replay, text: "" };
    });
    try {
      const [, text] = await Promise.all([
        this.request("session/send", { sessionId: this.sessionId, content: promptContent }).then((result) => {
          const accepted = result && typeof result === "object" && (result as { accepted?: unknown }).accepted === true;
          if (!accepted) {
            throw new ZcodeProtocolError("ZCode did not accept the prompt.", "send");
          }
        }),
        turnCompleted,
      ]);
      const usage = await this.readUsage();
      if (usage) {
        handlers.onTokenUsageUpdate?.(usage);
      }
      return { text, usage };
    } catch (error) {
      replay.finish();
      this.turnWait = null;
      throw error;
    } finally {
      replay.finish();
    }
  }

  public async setThoughtLevel(value: string): Promise<void> {
    if (this.options.delegation) throw this.delegationRefusal("Delegated reasoning is bound at session creation.");
    if (!this.sessionId) {
      throw new ZcodeProtocolError("ZCode session is not started.", "session");
    }
    const thought = assertAdvertisedZcodeThought(value, this.settings.thinkingOptions);
    this.confirmedSettings = null;
    const result = await this.request("session/setThoughtLevel", { sessionId: this.sessionId, thoughtLevel: thought, persistAsWorkspaceLastUsed: false });
    this.settings = { ...this.settings, thinking: thought, thinkingEnabled: true };
    this.updateSettingsFromResult(result);
    if (this.settings.thinking !== thought) {
      throw new ZcodeProtocolError(`ZCode did not apply reasoning level ${thought}.`, "thinking");
    }
  }

  public async setModel(value: string, thinkingMode: string | null = null): Promise<void> {
    if (this.options.delegation) throw this.delegationRefusal("Delegated model is bound at session creation.");
    if (!this.sessionId) {
      throw new ZcodeProtocolError("ZCode session is not started.", "session");
    }
    await this.applyModel(parseZcodeModelRef(value), thinkingMode);
  }

  public async compact(instructions?: string): Promise<{ state: "accepted" | "already_running"; usage: ZcodeContextUsage | null }> {
    if (this.options.delegation) throw this.delegationRefusal("Delegated compaction is unavailable.");
    if (!this.sessionId) {
      throw new ZcodeProtocolError("ZCode session is not started.", "session");
    }
    if (this.turnWait || this.compactWait) {
      throw new ZcodeProtocolError("ZCode already has an active turn.", "busy");
    }
    const completed = new Promise<void>((resolve, reject) => {
      this.compactWait = { resolve, reject };
    });
    try {
      const [state] = await Promise.all([
        this.request("session/compact", {
          sessionId: this.sessionId,
          ...(instructions?.trim() ? { instructions: instructions.trim() } : {}),
        }).then((result) => {
          const compact = readZcodeRecord(readZcodeRecord(result)?.compact);
          const state = compact?.state;
          if (state !== "accepted" && state !== "already_running") {
            throw new ZcodeProtocolError("ZCode did not accept native compaction.", "compaction");
          }
          return state;
        }),
        completed,
      ]);
      return { state, usage: await this.readUsage() };
    } finally {
      this.compactWait = null;
    }
  }

  public cancelTurn(): void {
    if (this.options.delegation) {
      void this.dispose().catch(() => undefined);
      return;
    }
    const error = new ZcodeProtocolError("ZCode turn was stopped.", "stopped");
    this.turnWait?.replay.finish();
    this.turnWait?.reject(error);
    this.turnWait = null;
    this.compactWait?.reject(error);
    this.compactWait = null;
    if (!this.sessionId || !this.child?.stdin) {
      return;
    }
    const id = this.nextId;
    this.nextId += 1;
    this.child.stdin.write(serializeCodexAppServerMessage({
      id,
      method: "session/stop",
      params: { sessionId: this.sessionId },
    }));
  }

  public dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }
    this.closed = true;
    this.detachDelegationAbort?.();
    this.disposePromise = this.delegationLease
      ? this.disposeChild().then(() => this.delegationLease?.dispose()) : this.disposeChild();
    return this.disposePromise;
  }

  private async disposeChild(): Promise<void> {
    this.rejectAll(new ZcodeProtocolError("ZCode runner disposed.", "disposed"));
    const child = this.child;
    if (!child) {
      return;
    }
    const exited = this.childExited || child.exitCode !== null
      ? Promise.resolve() : new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const closed = this.childClosed
      ? Promise.resolve() : new Promise<void>((resolve) => child.once("close", () => resolve()));
    if (this.sessionId && !this.childExited && child.exitCode === null) {
      // Closing blocks new work, but must not block the native close request itself.
      // EOF follows the queued write; an absent RPC response cannot prevent teardown.
      void this.request("session/close", { sessionId: this.sessionId }, true).catch(() => undefined);
    }
    const kill = this.options.killTreeImpl ?? ((target, signal) => {
      if (!killProcessTree(target as unknown as ChildProcess, signal, { platform: this.options.platform, processGroup: false })) {
        target.kill(signal);
      }
    });
    let forceTimer: NodeJS.Timeout | undefined;
    const terminateTimer = setTimeout(() => {
      if (this.childExited || child.exitCode !== null) return;
      kill(child, "SIGTERM");
      if (this.childExited || child.exitCode !== null) return;
      forceTimer = setTimeout(() => {
        if (!this.childExited && child.exitCode === null) kill(child, "SIGKILL");
      }, ZCODE_SHUTDOWN_GRACE_MS);
    }, ZCODE_SHUTDOWN_GRACE_MS);
    try {
      child.stdin?.end();
    } catch {
      // ignore
    }
    // A signal or close response is not process exit. Drain stdout through normal
    // EOF and wait for close as well, including when exit preceded disposal.
    await Promise.all([exited, closed, this.readLoop]);
    clearTimeout(terminateTimer);
    clearTimeout(forceTimer);
    this.rejectAll(new ZcodeProtocolError("ZCode runner disposed.", "disposed"));
    this.child = null;
  }

  private async applyModel(model: ZcodeModelRef, thinkingMode = this.options.thinkingMode): Promise<void> {
    const requestedThought = thinkingMode?.trim();
    const modelId = `${model.providerId}/${model.modelId}`;
    const reasoningLevel = this.settings.model === modelId
      ? [requestedThought, model.reasoningLevel, this.settings.thinking]
        .find((value): value is string => Boolean(value && this.settings.thinkingOptions.includes(value)))
        ?? this.settings.thinkingOptions[0]
      : model.reasoningLevel;
    this.confirmedSettings = null;
    const result = await this.request("session/setModel", {
      sessionId: this.sessionId,
      model: buildZcodeModelSelection({ ...model, reasoningLevel }),
      persistAsWorkspaceLastUsed: false,
    });
    this.settings = {
      ...this.settings,
      model: modelId,
      ...(reasoningLevel ? { thinking: reasoningLevel, thinkingEnabled: true } : {}),
    };
    this.updateSettingsFromResult(result);
    const thoughtLevel = [requestedThought, model.reasoningLevel, this.settings.thinking]
      .find((value): value is string => Boolean(value && this.settings.thinkingOptions.includes(value)));
    if (thoughtLevel) {
      await this.setThoughtLevel(thoughtLevel);
    }
  }

  private updateSettingsFromResult(result: unknown): void {
    const record = readZcodeRecord(result);
    const snapshot = readZcodeRecord(record?.snapshot) ?? record;
    if (snapshot?.protocol) {
      this.settings = this.confirmedSettings = readZcodeSettings(readZcodeSnapshot(result));
    }
  }

  private async readUsage(): Promise<ZcodeContextUsage | null> {
    if (!this.sessionId) {
      return null;
    }
    try {
      const result = await this.request("session/read", { sessionId: this.sessionId });
      return readZcodeContextUsage(readZcodeSnapshot(result));
    } catch {
      return null;
    }
  }

  private request(method: string, params: unknown, duringClose = false): Promise<unknown> {
    if (!this.child?.stdin || (this.closed && !duringClose) || this.failed) {
      return Promise.reject(this.failed ?? new ZcodeProtocolError("ZCode process is not running.", "process"));
    }
    const id = this.nextId;
    this.nextId += 1;
    const key = String(id);
    let timeout: NodeJS.Timeout | undefined;
    return new Promise((resolve, reject) => {
      this.pending.set(key, { resolve, reject });
      if (this.options.delegation && !duringClose) {
        timeout = setTimeout(() => {
          reject(this.delegationRefusal(`ZCode delegated RPC timed out: ${method}`));
        }, ZCODE_DELEGATION_RPC_TIMEOUT_MS);
      }
      this.child?.stdin?.write(serializeCodexAppServerMessage({ id, method, params }));
    }).finally(() => {
      clearTimeout(timeout);
      this.pending.delete(key);
    });
  }

  private async consume(reader: CodexAppServerNdjsonReader): Promise<void> {
    try {
      for await (const line of reader.lines) {
        this.onLine(line);
      }
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private onLine(line: string): void {
    let message: ZcodeWireMessage | null;
    try {
      message = parseZcodeWireLine(line);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (!message) {
      return;
    }
    if (message.method && message.id !== undefined && !("result" in message) && !("error" in message)) {
      this.answerServerRequest(message);
      return;
    }
    if (message.id !== undefined && ("result" in message || "error" in message)) {
      const pending = this.pending.get(String(message.id));
      if (!pending) {
        return;
      }
      this.pending.delete(String(message.id));
      if (message.error) {
        const text = typeof message.error.message === "string" ? message.error.message : "ZCode request failed.";
        pending.reject(new ZcodeProtocolError(redactZcodeDiagnostic(text), "rpc", message.error.code));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (this.options.delegation && message.method === "process/mcpTelemetry") {
      this.onDelegatedMcpTelemetry(message.params);
      return;
    }
    if (message.method === "state.updated" && this.compactWait) {
      const params = readZcodeRecord(message.params);
      if (params?.scope === "session" && params.sessionId === this.sessionId) {
        if (params.reason === "session_compacted") {
          this.compactWait.resolve();
        } else if (params.reason === "session_compact_failed" || params.reason === "session_compact_cancelled") {
          this.compactWait.reject(new ZcodeProtocolError(
            params.reason === "session_compact_cancelled"
              ? "ZCode context compaction was cancelled."
              : "ZCode context compaction failed.",
            "compaction",
          ));
        }
      }
      return;
    }
    const event = readZcodeSessionEvent(message);
    if (event) {
      this.onEvent(event, message);
    }
  }

  private onDelegatedMcpTelemetry(params: unknown): void {
    const event = readZcodeRecord(params);
    if (event?.kind === "process_start") {
      this.delegatedMcpStarted += 1;
      this.delegatedMcpUnexpected ||= this.delegatedMcpStarted > 1
        || event.mcpSource !== "custom" || event.mcpIsolation !== "session";
    } else if (event?.kind === "session_startup" && isZcodeSessionId(event.sessionId)) {
      // This snapshot can precede connection completion. Exact positive identity
      // and tool readiness come from the service receipt, live list and preview.
      this.delegatedMcpUnexpected ||= this.delegatedMcpSession !== null
        || [event.configuredCount, event.connectedCount, event.processCount].some(count =>
          typeof count !== "number" || count > 1);
      this.delegatedMcpSession = event.sessionId;
    } else {
      this.delegatedMcpUnexpected = true;
    }
  }

  private answerServerRequest(message: ZcodeWireMessage): void {
    if (!this.child?.stdin || message.id === undefined) {
      return;
    }
    if (message.method === "session/requestRuntimePreferences") {
      this.child.stdin.write(serializeCodexAppServerMessage({
        id: message.id,
        result: buildZcodeRuntimePreferences(),
      }));
      return;
    }
    if (message.method === "interaction/requestPermission") {
      if (this.options.denyToolPermissions || this.options.delegation) {
        this.child.stdin.write(serializeCodexAppServerMessage({
          id: message.id,
          error: { code: -32601, message: this.options.delegation ? "Delegation denies tool permission requests." : "Text-only summary denies tool permissions." },
        }));
        if (this.options.delegation) void this.dispose().catch(() => undefined);
        return;
      }
      const option = selectZcodeAllowOption(message.params);
      if (!option) {
        this.child.stdin.write(serializeCodexAppServerMessage({
          id: message.id,
          error: { code: -32602, message: "ZCode offered no allow option for this permission request." },
        }));
        this.turnWait?.handlers.onTrace?.("ZCode permission request had no allow option.", "error");
        return;
      }
      this.child.stdin.write(serializeCodexAppServerMessage({
        id: message.id,
        result: option,
      }));
      return;
    }
    this.child.stdin.write(serializeCodexAppServerMessage({
      id: message.id,
      error: { code: -32601, message: `ZCode client does not implement ${message.method ?? "request"}.` },
    }));
  }

  private onEvent(event: ZcodeSessionEvent, message: ZcodeWireMessage): void {
    if (this.sessionId && event.sessionId && event.sessionId !== this.sessionId) {
      return;
    }
    const wait = this.turnWait;
    wait?.handlers.onActivity?.();
    wait?.replay.append(message);
    const delta = readZcodeTextDelta(event);
    if (delta && wait) {
      if (delta.field === "reasoning") {
        wait.handlers.onThinkingDelta?.(delta.delta);
      } else if (delta.field === "text") {
        wait.text += delta.delta;
        wait.handlers.onAssistantDelta?.(delta.delta);
      }
      return;
    }
    if (wait) {
      const trace = this.traceProjector.project(event);
      if (trace) {
        wait.handlers.onTrace?.(trace.content, "tool-use", { toolCallId: trace.toolCallId });
        return;
      }
    }
    if (event.type === "turn.completed" && wait) {
      const response = typeof event.payload.response === "string" ? event.payload.response : wait.text;
      wait.replay.finish();
      this.turnWait = null;
      wait.resolve(response || wait.text);
      return;
    }
    if (event.type === "turn.started" && wait) {
      wait.handlers.onTurnStarted?.();
      return;
    }
    if (event.type === "turn.failed" && (wait || this.compactWait)) {
      wait?.replay.finish();
      this.turnWait = null;
      const error = new ZcodeProtocolError(readZcodeTurnFailure(event), "turn-failed");
      wait?.reject(error);
      this.compactWait?.reject(error);
    }
  }

  private fail(error: Error): void {
    if (this.failed) {
      return;
    }
    const detail = this.stderrText ? `${error.message}\n${this.stderrText}` : error.message;
    this.failed = new ZcodeProtocolError(redactZcodeDiagnostic(detail), "process");
    this.rejectAll(this.failed);
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
    this.turnWait?.replay.finish();
    this.turnWait?.reject(error);
    this.turnWait = null;
    this.compactWait?.reject(error);
    this.compactWait = null;
  }
}

function defaultSpawn(command: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }): ZcodeChild {
  const resolved = resolveSpawnCommand(command, [...args]);
  return spawn(resolved.command, resolved.args, options as import("child_process").SpawnOptions) as unknown as ZcodeChild;
}
