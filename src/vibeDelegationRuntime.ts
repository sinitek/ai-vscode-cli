import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { promptRuleTicket } from "./promptRuleIndex";
import { getWriteScopeConflict } from "./shared/writeScope";
import type { CliName, ThinkingMode } from "./cli/types";
import type {
  VibeDelegationTaskControlAction,
  VibeDelegationTaskControlRequest,
  VibeDelegationTaskControlResult,
} from "./vibeDelegationTypes";
import type { VibeGrant, VibeRunRequest, VibeToolCall } from "./vibeDelegationProtocol";

export type VibeFailure = { code: string; message: string; options?: unknown };
export type VibeResolvedRun = {
  workspaceKey: string;
  configId: string;
  profileRevision?: string | null;
  model: string | null;
  thinkingMode: ThinkingMode | null;
  requiresSessionVerification: boolean;
};
export type VibeValidation = { ok: true; value: VibeResolvedRun } | { ok: false; error: VibeFailure };
export type VibeTaskStatus = "queued" | "running" | "waiting_user" | "stopping" | "completed" | "failed" | "cancelled";
export type VibeFinal = {
  status: "end" | "error" | "stopped";
  sessionId: string | null;
  content?: string;
  parentWriteBoundary?: import("./extensionHost/vibeDelegationPermissions").VibeWriteBoundary;
};
export type VibeTaskState = {
  taskId: string;
  cli: CliName;
  prompt: string;
  status: VibeTaskStatus;
  childTabId?: string;
  sessionId?: string;
  effective?: { model?: string; thinkingMode?: ThinkingMode };
  startedAt?: number;
  finishedAt?: number;
  summary?: string;
  evidence?: string[];
  changes?: string[];
  unresolved?: string[];
  error?: VibeFailure;
  attempt?: number;
  tabClosed?: boolean;
};
type ProposedCall = VibeRunRequest & { callId: string };
type VibeProposal = { id: string; grant: VibeGrant; tasks: ProposedCall[] };

export type VibeTurn = {
  tabId: string;
  turnId: string;
  workspaceKey: string;
  parentCli: CliName;
  userMessageId?: string;
  originalPrompt: string;
  signal: AbortSignal;
};

export type VibeRejectedCall = {
  callId: string;
  cli: CliName;
  error: Pick<VibeFailure, "code" | "message">;
};

export type VibeAutomaticApproval =
  | { permission: "read" }
  | { permission: "write"; writeRoots?: readonly string[] };

export type VibeTurnState = {
  type: "vibeDelegationState";
  tabId: string;
  turnId: string;
  userMessageId?: string;
  grant?: VibeGrant;
  proposal?: VibeProposal;
  tasks: VibeTaskState[];
  rejectedCalls?: VibeRejectedCall[];
  revoked: boolean;
  sequence: number;
  error?: VibeFailure;
};

type ChildExecution = {
  tabId: string;
  run: (input: VibeChildRepromptInput & { onDiscardingTab?: () => void }) => Promise<VibeFinal | undefined>;
};

export type VibeChildRepromptInput = {
  signal: AbortSignal;
  run: VibeResolvedRun;
  request: VibeRunRequest;
  scope: VibeGrant;
  siblingWriteConflict?: boolean;
  recheckGrant: () => Promise<void>;
  verifyBeforeSend: () => Promise<void>;
  onWaitingUser: (question: string | undefined) => void;
  onStarted: () => void;
};

export type VibeRuntimeDeps = {
  listClis: () => Promise<unknown>;
  getOptions: (input: { cli: CliName; model?: string }) => Promise<unknown>;
  validate: (request: VibeRunRequest) => Promise<VibeValidation>;
  checkPermission: (cli: CliName, turn: VibeTurn, grant: VibeGrant, run: VibeResolvedRun) => VibeFailure | undefined;
  verifyPermission?: (cli: CliName, turn: VibeTurn, grant: VibeGrant, run: VibeResolvedRun) => Promise<VibeFailure | undefined>;
  isCurrent: (turn: VibeTurn) => boolean;
  prepareChild: (cli: CliName, turn: VibeTurn, taskId: string) => ChildExecution;
  // False confirms no prompt was sent. Failures and unknown outcomes must reject.
  tryAppendChild?: (turn: VibeTurn, taskId: string, tabId: string, input: VibeChildRepromptInput) => Promise<boolean>;
  repromptChild?: (turn: VibeTurn, taskId: string, tabId: string, input: VibeChildRepromptInput) => Promise<VibeFinal | undefined>;
  autoCloseCompleted?: boolean;
  closeChild?: (turn: VibeTurn, taskId: string, tabId: string) => void | Promise<void>;
  stopChild: (tabId: string) => void;
  publish: (state: VibeTurnState) => void;
};

type Child = {
  state: VibeTaskState;
  callId: string;
  authorizationKey: string;
  request: VibeRunRequest;
  grantScope: VibeGrant;
  abort: AbortController;
  settled: Promise<void>;
  finish: () => void;
  returned: boolean;
  discardingTab?: boolean;
  run?: VibeResolvedRun;
  attempt: number;
  repromptCheck?: { cancelled: boolean };
  pendingReprompt?: { prompt: string; run: VibeResolvedRun };
  pendingClose?: boolean;
  tabClosed?: boolean;
  controls: Map<string, Promise<VibeDelegationTaskControlResult>>;
};
type VibeToolResponse = { callId: string; tool: string; result?: unknown; error?: VibeFailure };
type CallReply = { input: string; response: Promise<VibeToolResponse | undefined>; rejection?: VibeRejectedCall };
type QueuedChild = {
  owner: RegisteredTurn;
  child: Child;
  run: VibeResolvedRun;
  grant: VibeGrant;
  request: VibeRunRequest;
  continuation: boolean;
};
type RegisteredTurn = {
  turn: VibeTurn;
  abort: AbortController;
  grant?: VibeGrant;
  inferredGrant?: VibeGrant;
  proposal?: VibeProposal;
  exact?: Map<string, VibeRunRequest>;
  children: Map<string, Child>;
  replies: Map<string, CallReply>;
  count: number;
  sequence: number;
  error?: VibeFailure;
};

const failure = (code: string, message: string): VibeFailure => ({ code, message });
const revokedError = () => failure("NOT_AUTHORIZED", "父轮次已停止、关闭或被新轮次替换。");
const terminal = (child: Child) => child.state.finishedAt !== undefined;
const ownsTarget = (grant: VibeGrant, cli: CliName) => grant.targets === "auto" || grant.targets.includes(cli);

function settlement() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function asStructuredResult(content: string | undefined): Pick<VibeTaskState, "summary" | "evidence" | "changes" | "unresolved"> {
  const cleaned = (content ?? "").replace(/^\s*\[final_answer\]\s*/, "").trim();
  const cappedStrings = (value: unknown) => Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").slice(0, 12).map(item => item.slice(0, 500))
    : [];
  try {
    const json = JSON.parse(cleaned);
    if (json && typeof json.summary === "string") return {
      summary: json.summary.slice(0, 4000), evidence: cappedStrings(json.evidence),
      changes: cappedStrings(json.changes), unresolved: cappedStrings(json.unresolved),
    };
  } catch {
    // CLI adapters can return plain final text.
  }
  return { summary: cleaned.slice(0, 4000) };
}

function authorizationKey(grant: VibeGrant, callId: string): string {
  return JSON.stringify({
    targets: grant.targets === "auto" ? "auto" : [...grant.targets].sort(),
    maxCalls: grant.maxCalls,
    permission: grant.permission,
    scope: grant.scope,
    model: grant.model,
    thinkingMode: grant.thinkingMode,
    revision: grant.revision,
    taskWriteRoots: grant.writeScopes?.[callId] ?? null,
  });
}

function runKey(request: VibeRunRequest) {
  return JSON.stringify([request.cli, request.revision, request.prompt, request.model, request.thinkingMode,
    request.writeFiles, request.conflictGroup]);
}

function callKey(call: VibeToolCall): string {
  const fields = Object.entries(call.input).filter(([, value]) => value !== undefined);
  fields.sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([call.tool, fields]);
}

export class VibeDelegationRuntime {
  private readonly turns = new Map<string, RegisteredTurn>();
  private readonly childrenByTab = new Map<string, { child: Child; owner: RegisteredTurn }>();
  private readonly active = new Map<Child, { permission: VibeGrant["permission"]; roots?: readonly string[] }>();
  private readonly queue: QueuedChild[] = [];

  constructor(private readonly deps: VibeRuntimeDeps) {}

  open(input: Omit<VibeTurn, "turnId" | "signal">, grant?: VibeGrant, inferredGrant?: VibeGrant): VibeTurn {
    this.revoke(input.tabId);
    const abort = new AbortController();
    const turn = { ...input, turnId: randomUUID(), signal: abort.signal };
    const owner: RegisteredTurn = { turn, abort, grant, inferredGrant, children: new Map(), replies: new Map(), count: 0, sequence: 0 };
    this.turns.set(turn.tabId, owner);
    if (grant) this.emit(owner);
    return turn;
  }

  state(tabId: string, turnId?: string): VibeTurnState | undefined {
    const owner = this.turns.get(tabId);
    if (!owner || (turnId && owner.turn.turnId !== turnId) || !this.deps.isCurrent(owner.turn)) return;
    return this.snapshot(owner);
  }

  grantFor(turn: VibeTurn): VibeGrant | undefined {
    const owner = this.get(turn);
    return owner?.grant ?? owner?.inferredGrant;
  }

  find(tabId: string, turnId: string): VibeTurn | undefined {
    const owner = this.turns.get(tabId);
    if (!owner || owner.turn.turnId !== turnId || !this.isUsable(owner)) return;
    return owner.turn;
  }

  childTabId(tabId: string, turnId: string, taskId: string): string | undefined {
    if (!this.state(tabId, turnId)) return;
    return this.turns.get(tabId)?.children.get(taskId)?.state.childTabId;
  }

  isChild(tabId: string): boolean {
    return this.childrenByTab.has(tabId);
  }

  isActiveChild(tabId: string): boolean {
    const entry = this.childrenByTab.get(tabId);
    return Boolean(entry && !terminal(entry.child));
  }

  revoke(tabId: string): void {
    const owner = this.turns.get(tabId);
    if (!owner || owner.abort.signal.aborted) return;
    owner.abort.abort();
    owner.proposal = undefined;
    for (const child of owner.children.values()) this.stop(owner, child);
    this.emit(owner);
  }

  close(tabId: string): void {
    this.revoke(tabId);
    // The executor closes unused preparation tabs before it returns the task outcome.
    if (!this.childrenByTab.get(tabId)?.child.discardingTab) this.cancelChildTab(tabId);
    this.turns.delete(tabId);
    this.childrenByTab.delete(tabId);
  }

  revokeAll(): void {
    for (const tabId of this.turns.keys()) this.revoke(tabId);
  }

  cancelChildTab(tabId: string): void {
    const binding = this.childrenByTab.get(tabId);
    if (binding) this.stop(binding.owner, binding.child);
  }

  cancel(tabId: string, turnId: string, taskId?: string): boolean {
    const turn = this.find(tabId, turnId);
    const owner = turn && this.get(turn);
    if (!owner) return false;
    if (!taskId) this.revoke(tabId);
    else {
      const child = owner.children.get(taskId);
      if (!child) return false;
      this.stop(owner, child);
    }
    return true;
  }

  availableControls(turn: VibeTurn, taskId: string): VibeDelegationTaskControlAction[] {
    const owner = this.get(turn);
    const child = owner?.children.get(taskId);
    if (!owner || !child || child.tabClosed) return [];
    const tabId = child.state.childTabId;
    if (tabId && !this.ownsChildTab(owner, child, tabId)) return [];
    const actions: VibeDelegationTaskControlAction[] = [];
    if (child.state.childTabId && this.deps.repromptChild && !child.pendingClose && !child.pendingReprompt
      && (terminal(child) || !child.abort.signal.aborted)) actions.push("reprompt");
    if (!terminal(child) && !child.pendingClose) actions.push("stop");
    if (this.deps.closeChild && (child.state.childTabId || !child.state.startedAt) && !child.pendingClose) actions.push("close");
    return actions;
  }

  async controlTask(turn: VibeTurn, request: VibeDelegationTaskControlRequest): Promise<VibeDelegationTaskControlResult> {
    const action = request.action;
    const owner = this.get(turn);
    const child = owner?.children.get(request.taskId);
    if (!owner || !child) return { ok: false, taskId: request.taskId, action, code: "TASK_NOT_FOUND" };
    if ((action !== "reprompt" && action !== "stop" && action !== "close")
      || (action !== "reprompt" && request.prompt !== undefined)) {
      return { ok: false, taskId: request.taskId, action, code: "INVALID_CONTROL" };
    }
    const key = JSON.stringify([action, request.action === "reprompt" ? request.prompt : null]);
    const previous = child.controls.get(key);
    if (previous) return previous;
    const pending = this.applyControl(owner, child, request);
    const result = action === "close" ? pending.finally(() => {
      if (!child.pendingClose) return;
      child.pendingClose = false;
      // Keep successful closes idempotent. A failure can be retried by a new request.
      if (!child.tabClosed) child.controls.delete(key);
      if (child.tabClosed || this.isUsable(owner)) this.emit(owner);
    }) : pending;
    child.controls.set(key, result);
    return result;
  }

  private async applyControl(
    owner: RegisteredTurn,
    child: Child,
    request: VibeDelegationTaskControlRequest,
  ): Promise<VibeDelegationTaskControlResult> {
    const rejected = (code: "CONTROL_UNAVAILABLE" | "INVALID_CONTROL") => ({
      ok: false as const, taskId: child.state.taskId, action: request.action, code,
    });
    const accepted = (status: "accepted" | "already_applied" = "accepted") => ({
      ok: true as const, taskId: child.state.taskId, action: request.action, status,
    });

    if (request.action === "stop") {
      const alreadyStopped = terminal(child) || child.abort.signal.aborted;
      this.stop(owner, child);
      return accepted(alreadyStopped ? "already_applied" : "accepted");
    }
    if (request.action === "close") {
      if (child.tabClosed) return accepted("already_applied");
      const tabId = child.state.childTabId;
      if (!this.deps.closeChild || (tabId && !this.ownsChildTab(owner, child, tabId))) return rejected("CONTROL_UNAVAILABLE");
      child.pendingReprompt = undefined;
      child.pendingClose = true;
      if (!tabId) {
        this.finish(owner, child, "cancelled");
        child.tabClosed = true;
        child.state.tabClosed = true;
        return accepted();
      }
      if (!terminal(child)) {
        this.requestStop(owner, child);
        await this.waitForStableSettlement(child);
      }
      return await this.closeTaskTab(owner, child) ? accepted() : rejected("CONTROL_UNAVAILABLE");
    }

    const prompt = request.prompt?.trim() ?? "";
    const tabId = child.state.childTabId;
    const { abort, attempt, grantScope, run } = child;
    const wasTerminal = terminal(child);
    if (!prompt || prompt.length > 16000 || !this.deps.repromptChild || !tabId || !run || child.tabClosed
      || child.pendingClose || child.pendingReprompt || child.repromptCheck || (!wasTerminal && abort.signal.aborted)) {
      return rejected("INVALID_CONTROL");
    }
    const check = { cancelled: false };
    child.repromptCheck = check;
    const nextRequest = { ...child.request, prompt };
    const assertAttemptCurrent = () => {
      if (check.cancelled || child.pendingClose || child.tabClosed || child.state.childTabId !== tabId
        || !this.ownsChildTab(owner, child, tabId) || child.attempt !== attempt || child.abort !== abort
        || wasTerminal !== terminal(child) || (!wasTerminal && abort.signal.aborted)) throw revokedError();
    };
    const { assertCurrent, recheckGrant } = this.createGrantRecheck(owner, child, run, grantScope, nextRequest, assertAttemptCurrent);
    try {
      await recheckGrant();
      assertCurrent();
      if (!wasTerminal && child.state.startedAt !== undefined && nextRequest.cli === "pi" && this.deps.tryAppendChild) {
        let verificationAttempted = false;
        let verified = false;
        const sent = await this.deps.tryAppendChild(owner.turn, child.state.taskId, tabId, {
          signal: abort.signal, run, request: nextRequest, scope: grantScope, recheckGrant,
          verifyBeforeSend: async () => {
            if (verificationAttempted) throw failure("DUPLICATE_CHILD_SEND", "补充提示词已请求发送检查。");
            verificationAttempted = true;
            await recheckGrant();
            assertCurrent();
            verified = true;
          },
          // The active executor continues to own status updates and settlement.
          onStarted: () => {},
          onWaitingUser: () => {},
        });
        if (sent === true && verified) return accepted();
        if (sent !== false) return rejected("CONTROL_UNAVAILABLE");
        await recheckGrant();
        assertCurrent();
      }

      if (wasTerminal) this.scheduleReprompt(owner, child, run, grantScope, nextRequest);
      else {
        child.pendingReprompt = { prompt, run };
        this.requestStop(owner, child);
      }
      return accepted();
    } catch {
      return rejected("CONTROL_UNAVAILABLE");
    } finally {
      child.repromptCheck = undefined;
    }
  }

  private requestStop(owner: RegisteredTurn, child: Child): void {
    if (terminal(child) || child.abort.signal.aborted) return;
    child.abort.abort();
    if (!child.state.childTabId) {
      if (!child.pendingReprompt) this.finish(owner, child, "cancelled");
      return;
    }
    child.state.status = "stopping";
    this.emit(owner);
    this.deps.stopChild(child.state.childTabId);
  }

  private scheduleReprompt(
    owner: RegisteredTurn,
    child: Child,
    run: VibeResolvedRun,
    grant: VibeGrant,
    request: VibeRunRequest,
  ): void {
    child.abort = new AbortController();
    const nextSettlement = settlement();
    child.settled = nextSettlement.promise;
    child.finish = nextSettlement.resolve;
    child.attempt += 1;
    child.returned = false;
    child.request = request;
    child.grantScope = grant;
    child.pendingReprompt = undefined;
    child.state = {
      taskId: child.state.taskId,
      cli: child.state.cli,
      prompt: request.prompt,
      status: "queued",
      childTabId: child.state.childTabId,
      attempt: child.attempt,
    };
    this.queue.push({ owner, child, run, grant, request, continuation: true });
    this.emit(owner);
    this.drain();
  }

  private ownsChildTab(owner: RegisteredTurn, child: Child, tabId: string): boolean {
    const binding = this.childrenByTab.get(tabId);
    return binding?.child === child && binding.owner === owner;
  }

  private async closeTaskTab(owner: RegisteredTurn, child: Child): Promise<boolean> {
    const tabId = child.state.childTabId;
    if (!tabId || !this.deps.closeChild || !this.isUsable(owner) || !this.ownsChildTab(owner, child, tabId)) return false;
    try {
      await this.deps.closeChild(owner.turn, child.state.taskId, tabId);
    } catch {
      return false;
    }
    child.tabClosed = true;
    child.state.tabClosed = true;
    return true;
  }

  async approve(
    turn: VibeTurn,
    proposalId: string,
    writeScopes?: Readonly<Record<string, readonly string[]>>,
  ): Promise<VibeToolResponse[] | undefined> {
    const owner = this.get(turn);
    if (!owner || !owner.proposal || owner.proposal.id !== proposalId || owner.grant) return;
    const proposal = owner.proposal;
    if (proposal.grant.permission === "write" && writeScopes) {
      const callIds = proposal.tasks.map(task => task.callId).sort();
      if (JSON.stringify(Object.keys(writeScopes).sort()) !== JSON.stringify(callIds)
        || Object.values(writeScopes).some(roots => !Array.isArray(roots) || roots.length === 0
          || roots.some(root => !isAbsolute(root)))) return;
    }
    owner.proposal = undefined;
    owner.grant = { ...proposal.grant, ...(writeScopes ? { writeScopes } : {}) };
    owner.exact = new Map(proposal.tasks.map(({ callId, ...request }) => [callId, request]));
    // Only the accepted proposal calls can transition from validation to execution.
    for (const { callId } of proposal.tasks) owner.replies.delete(callId);
    this.emit(owner);
    return this.process(turn, proposal.tasks.map(({ callId, ...input }) => ({ callId, tool: "vibe_run", input })));
  }

  async process(turn: VibeTurn, calls: VibeToolCall[], automaticApproval?: VibeAutomaticApproval): Promise<VibeToolResponse[]> {
    const owner = this.get(turn);
    if (!owner) return [];
    const replies: VibeToolResponse[] = [];
    const proposed: ProposedCall[] = [];
    for (const call of calls) {
      if (!this.isUsable(owner)) break;
      const known = owner.replies.get(call.callId);
      const input = callKey(call);
      if (known) {
        if (known.input !== input) {
          replies.push(this.error(call, failure("DUPLICATE_CALL", "调用编号已被不同参数使用。")));
          continue;
        }
        const response = await known.response;
        if (!this.isUsable(owner)) break;
        if (!response) continue;
        const child = call.tool === "vibe_wait" && owner.children.get(call.input.taskId);
        replies.push(child && !response.error ? { ...response, result: this.progress(child) } : response);
        continue;
      }
      // Reserve the ID before validation or any other asynchronous tool work starts.
      const candidate = call.tool === "vibe_run" && !owner.grant && owner.inferredGrant && !owner.proposal
        && proposed.length < owner.inferredGrant.maxCalls && this.withinGrant(owner.inferredGrant, call.input) ? call : undefined;
      const pending = Promise.resolve().then(async () => {
        if (!candidate) return this.invoke(owner, call);
        const validation = await this.deps.validate(candidate.input);
        return validation.ok ? undefined : this.error(candidate, validation.error);
      }).catch((error: unknown) => {
        const known = error as Partial<VibeFailure> | undefined;
        return this.error(call, failure(typeof known?.code === "string" ? known.code : "DELEGATION_FAILED",
          "宿主无法完成此次 Vibe 工具调用。"));
      });
      const entry: CallReply = { input, response: pending };
      owner.replies.set(call.callId, entry);
      const response = await pending;
      if (!this.isUsable(owner)) break;
      if (!response) {
        if (candidate) proposed.push({ callId: candidate.callId, ...candidate.input });
        continue;
      }
      if (call.tool === "vibe_run" && response.error && (owner.grant || owner.inferredGrant)) {
        const { code, message } = response.error;
        entry.rejection = { callId: call.callId, cli: call.input.cli, error: { code, message } };
        this.emit(owner);
      }
      replies.push(response);
    }
    if (proposed.length && this.isUsable(owner)) {
      const proposal = { id: randomUUID(), grant: { ...owner.inferredGrant!, maxCalls: proposed.length }, tasks: proposed };
      if (automaticApproval?.permission === "read" && proposal.grant.permission === "read") {
        // Reuse exact-call binding and the second validation without ever
        // publishing a transient approval button for an authorized request.
        owner.proposal = proposal;
        const accepted = await this.approve(turn, owner.proposal.id);
        if (accepted) replies.push(...accepted);
      } else if (automaticApproval?.permission === "write" && proposal.grant.permission === "write") {
        const writeRoots = automaticApproval.writeRoots;
        if (!writeRoots?.length || writeRoots.some(root => !isAbsolute(root))) {
          const error = failure("NOT_AUTHORIZED", "当前工作区或父轮次权限不允许自动执行写入子任务。");
          for (const task of proposal.tasks) {
            const call: VibeToolCall = { callId: task.callId, tool: "vibe_run", input: task };
            const response = this.error(call, error);
            const entry = owner.replies.get(task.callId);
            if (entry) {
              entry.response = Promise.resolve(response);
              entry.rejection = { callId: task.callId, cli: task.cli, error };
            }
            replies.push(response);
          }
          this.emit(owner);
        } else {
          owner.proposal = proposal;
          const writeScopes = Object.fromEntries(proposal.tasks.map(task => [task.callId, [...writeRoots]]));
          const accepted = await this.approve(turn, proposal.id, writeScopes);
          if (accepted) replies.push(...accepted);
        }
      } else {
        owner.proposal = proposal;
        this.emit(owner);
      }
    }
    return replies;
  }

  hasProposal(turn: VibeTurn): boolean {
    return Boolean(this.get(turn)?.proposal);
  }

  hasUnreturnedResults(turn: VibeTurn): boolean {
    const owner = this.get(turn);
    return Boolean(owner && [...owner.children.values()].some(child => !child.returned));
  }

  reportError(turn: VibeTurn, error: VibeFailure): void {
    const owner = this.get(turn);
    if (!owner) return;
    owner.error = error;
    this.emit(owner);
  }

  async remainingResults(turn: VibeTurn): Promise<VibeTaskState[]> {
    const owner = this.get(turn);
    if (!owner) return [];
    const pending = [...owner.children.values()].filter(child => !child.returned);
    await Promise.all(pending.map(child => this.waitForStableSettlement(child)));
    return this.get(turn) ? pending.filter(child => !child.returned).map(child => this.takeResult(child)) : [];
  }

  private async waitForStableSettlement(child: Child, timeoutMs = Number.POSITIVE_INFINITY): Promise<void> {
    const startedAt = Date.now();
    while (!terminal(child)) {
      const settled = child.settled;
      if (!Number.isFinite(timeoutMs)) {
        await settled;
        if (child.settled !== settled) continue;
        if (terminal(child)) return;
        continue;
      }
      const remaining = timeoutMs - (Date.now() - startedAt);
      if (remaining <= 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timedOut = await Promise.race([
          settled.then(() => false),
          new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), remaining); }),
        ]);
        if (timedOut) return;
      } finally {
        clearTimeout(timer);
      }
      if (child.settled !== settled) continue;
      if (terminal(child)) return;
    }
  }

  complete(turn: VibeTurn): void {
    if (this.get(turn)) this.revoke(turn.tabId);
  }

  private async invoke(owner: RegisteredTurn, call: VibeToolCall): Promise<VibeToolResponse> {
    const success = (result: unknown): VibeToolResponse => ({ callId: call.callId, tool: call.tool, result });
    switch (call.tool) {
      case "vibe_list_clis": return success(await this.deps.listClis());
      case "vibe_get_options": return success(await this.deps.getOptions(call.input));
      case "vibe_run": return this.enqueue(owner, call);
      case "vibe_control": return success(await this.controlTask(owner.turn, call.input));
      case "vibe_wait":
      case "vibe_cancel": {
        const child = owner.children.get(call.input.taskId);
        if (!child) return this.error(call, failure("TASK_NOT_FOUND", "本轮没有这个子任务。"));
        if (call.tool === "vibe_cancel") {
          this.stop(owner, child);
          return success(this.progress(child));
        }
        if (!terminal(child) && call.input.timeoutMs !== 0) {
          await this.waitForStableSettlement(child, call.input.timeoutMs ?? 30000);
        }
        return success(this.takeResult(child));
      }
    }
  }

  private withinGrant(grant: VibeGrant, request: VibeRunRequest): boolean {
    return ownsTarget(grant, request.cli)
      && (grant.model === undefined || grant.model === request.model)
      && (grant.thinkingMode === undefined || grant.thinkingMode === request.thinkingMode)
      && (grant.revision === undefined || grant.revision === request.revision);
  }

  private async enqueue(owner: RegisteredTurn, call: VibeToolCall & { tool: "vibe_run" }): Promise<VibeToolResponse> {
    const grant = owner.grant;
    const request = call.input;
    const exact = owner.exact ? owner.exact.get(call.callId) : request;
    if (!grant || !exact || runKey(exact) !== runKey(request) || !this.withinGrant(grant, request) || owner.count >= grant.maxCalls) {
      return this.error(call, failure("NOT_AUTHORIZED", "本轮授权未覆盖此次委派，或次数已用完。"));
    }
    const validation = await this.deps.validate(request);
    if (!this.isUsable(owner)) return this.error(call, revokedError());
    if (!validation.ok) return this.error(call, validation.error);
    const taskWriteRoots = grant.writeScopes?.[call.callId];
    if (grant.permission === "write" && (!taskWriteRoots?.length || taskWriteRoots.some(root => !isAbsolute(root)))) {
      return this.error(call, failure("NOT_AUTHORIZED", "写入任务没有绑定可核验的工作区目录范围。"));
    }
    const taskGrant = { ...grant, ...(taskWriteRoots ? { taskWriteRoots } : {}) };
    const permission = this.deps.checkPermission(request.cli, owner.turn, taskGrant, validation.value)
      ?? await this.deps.verifyPermission?.(request.cli, owner.turn, taskGrant, validation.value);
    if (!this.isUsable(owner)) return this.error(call, revokedError());
    if (permission) return this.error(call, permission);
    if (owner.count >= grant.maxCalls) return this.error(call, failure("NOT_AUTHORIZED", "本轮委派次数已用完。"));
    const taskId = randomUUID();
    let finish = () => {};
    const settled = new Promise<void>(resolve => { finish = resolve; });
    const child: Child = {
      state: { taskId, cli: request.cli, prompt: request.prompt, status: "queued" },
      callId: call.callId,
      authorizationKey: authorizationKey(grant, call.callId),
      request, grantScope: taskGrant, abort: new AbortController(), settled, finish,
      returned: false, attempt: 1, controls: new Map(),
    };
    owner.count++;
    owner.children.set(taskId, child);
    this.queue.push({ owner, child, run: validation.value, grant: taskGrant, request, continuation: false });
    this.emit(owner);
    this.drain();
    return { callId: call.callId, tool: call.tool, result: { taskId, status: "queued" } };
  }

  private drain(): void {
    while (this.queue.length) {
      const entry = this.queue[0];
      if (terminal(entry.child)) {
        this.queue.shift();
        continue;
      }
      if ([...this.active.values()].some(active => this.writeScopesConflict(active, entry.grant))) return;
      this.queue.shift();
      this.active.set(entry.child, { permission: entry.grant.permission, roots: entry.grant.taskWriteRoots });
      void this.execute(entry).finally(() => {
        this.active.delete(entry.child);
        this.drain();
      });
    }
  }

  private writeScopesConflict(
    active: { permission: VibeGrant["permission"]; roots?: readonly string[] },
    queued: VibeGrant,
  ): boolean {
    if (active.permission === "read" && queued.permission === "read") return false;
    if (active.permission === "read" || queued.permission === "read") return true;
    if (!active.roots?.length || !queued.taskWriteRoots?.length) return true;
    const contains = (root: string, candidate: string) => {
      const suffix = relative(root, candidate);
      return suffix === "" || (suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
    };
    return active.roots.some(left => queued.taskWriteRoots!.some(right => contains(left, right) || contains(right, left)));
  }

  private createGrantRecheck(
    owner: RegisteredTurn,
    child: Child,
    run: VibeResolvedRun,
    grant: VibeGrant,
    request: VibeRunRequest,
    assertAttemptCurrent: () => void,
  ) {
    const assertCurrent = () => {
      assertAttemptCurrent();
      const currentGrant = owner.grant;
      if (!this.isUsable(owner) || owner.children.get(child.state.taskId) !== child
        || !currentGrant || owner.count > currentGrant.maxCalls
        || authorizationKey(currentGrant, child.callId) !== child.authorizationKey) throw revokedError();
    };
    const recheckGrant = async () => {
      assertCurrent();
      const refreshed = await this.deps.validate(request);
      assertCurrent();
      if (!refreshed.ok) throw refreshed.error;
      if (refreshed.value.configId !== run.configId || refreshed.value.profileRevision !== run.profileRevision
        || refreshed.value.workspaceKey !== owner.turn.workspaceKey
        || refreshed.value.model !== run.model || refreshed.value.thinkingMode !== run.thinkingMode
        || refreshed.value.requiresSessionVerification !== run.requiresSessionVerification) {
        throw failure("STALE_OPTIONS", "目标激活配置或原生选项已变化，请重新查询。");
      }
      const denied = this.deps.checkPermission(request.cli, owner.turn, grant, refreshed.value)
        ?? await this.deps.verifyPermission?.(request.cli, owner.turn, grant, refreshed.value);
      assertCurrent();
      if (denied) throw denied;
    };
    return { assertCurrent, recheckGrant };
  }

  private hasSiblingWriteConflict(owner: RegisteredTurn, child: Child): boolean {
    const grant = child.grantScope;
    if (grant.permission !== "write") return false;
    // The first invocation can start before its siblings are enqueued. Use the
    // approved batch, not just the runners left after root-based serialization.
    return Object.entries(grant.writeScopes ?? {}).some(([callId, roots]) => {
      if (callId === child.callId || !roots.length) return false;
      const peer = [...owner.children.values()].find(other => other.callId === callId);
      if (child.attempt > 1 && (!peer || terminal(peer))) return false;
      const scope = peer?.request ?? owner.exact?.get(callId);
      if (scope && getWriteScopeConflict(child.request, scope)) return true;
      if (child.request.writeFiles?.length && scope?.writeFiles?.length) return false;
      return this.writeScopesConflict({ permission: "write", roots }, grant);
    });
  }

  private async execute({ owner, child, run, grant, request, continuation }: QueuedChild): Promise<void> {
    const attempt = child.attempt;
    const abort = child.abort;
    const isCurrentAttempt = () => child.attempt === attempt && child.abort === abort;
    child.run = run;
    const { assertCurrent, recheckGrant } = this.createGrantRecheck(owner, child, run, grant, request, () => {
      if (!isCurrentAttempt() || abort.signal.aborted) throw revokedError();
    });
    const verifyBeforeSend = recheckGrant;

    try {
      await recheckGrant();
      assertCurrent();
      const executor = continuation ? undefined : this.deps.prepareChild(request.cli, owner.turn, child.state.taskId);
      const tabId = continuation ? child.state.childTabId : executor?.tabId;
      if (!tabId) throw failure("CONTROL_UNAVAILABLE", "子会话标签已不可用，无法继续此任务。");
      if (executor) {
        child.state.childTabId = executor.tabId;
        this.childrenByTab.set(executor.tabId, { child, owner });
        this.emit(owner);
      }
      const input = {
        signal: abort.signal, run, request, scope: grant, recheckGrant, verifyBeforeSend,
        siblingWriteConflict: this.hasSiblingWriteConflict(owner, child),
        onDiscardingTab: () => { if (isCurrentAttempt()) child.discardingTab = true; },
        onStarted: () => {
          if (!isCurrentAttempt() || abort.signal.aborted) return;
          Object.assign(child.state, {
            status: "running", startedAt: Date.now(),
            effective: { model: run.model ?? undefined, thinkingMode: run.thinkingMode ?? undefined },
          });
          this.emit(owner);
        },
        onWaitingUser: (question: string | undefined) => {
          if (!isCurrentAttempt() || abort.signal.aborted || terminal(child)) return;
          child.state.status = question === undefined ? "running" : "waiting_user";
          child.state.unresolved = question === undefined ? undefined : [question.slice(0, 500)];
          this.emit(owner);
        },
      };
      const final = continuation
        ? await this.deps.repromptChild!(owner.turn, child.state.taskId, tabId, input)
        : await executor!.run(input);
      if (!isCurrentAttempt()) return;
      if (final?.sessionId) child.state.sessionId = final.sessionId;
      if (abort.signal.aborted || final?.status === "stopped") await this.finishInterruptedAttempt(owner, child);
      else if (final?.status === "end") {
        const result = asStructuredResult(final.content);
        if (promptRuleTicket(result.summary ?? "")) {
          this.finish(owner, child, "failed", failure("RULES_UNREADABLE", "子会话未能读取任务规则，未返回有效答复。"));
          return;
        }
        Object.assign(child.state, result);
        this.finish(owner, child, "completed");
        // The result has been published and the native attempt has drained.
        // Use the same ownership checks, retry and deduplication as manual close.
        if (this.deps.autoCloseCompleted && this.deps.closeChild && final.sessionId && !child.repromptCheck && !child.pendingReprompt
          && !child.pendingClose && isCurrentAttempt() && this.isUsable(owner)) {
          await this.controlTask(owner.turn, { action: "close", taskId: child.state.taskId });
        }
      } else this.finish(owner, child, "failed", failure("CHILD_RUN_FAILED", "目标 CLI 未返回成功终态。请查看子会话。"));
    } catch (error) {
      if (!isCurrentAttempt()) return;
      if (abort.signal.aborted && (child.pendingReprompt || child.pendingClose)) {
        await this.finishInterruptedAttempt(owner, child);
        return;
      }
      const known = error as Partial<VibeFailure> | undefined;
      this.finish(owner, child, abort.signal.aborted ? "cancelled" : "failed",
        typeof known?.code === "string" && typeof known.message === "string"
          ? failure(known.code, known.message)
          : failure("CHILD_RUN_FAILED", "目标 CLI 执行失败。请查看子会话。"));
    }
  }

  private async finishInterruptedAttempt(owner: RegisteredTurn, child: Child): Promise<void> {
    this.finish(owner, child, "cancelled");
    if (this.isUsable(owner) && child.pendingReprompt) {
      const request = { ...child.request, prompt: child.pendingReprompt.prompt };
      this.scheduleReprompt(owner, child, child.pendingReprompt.run, child.grantScope, request);
      return;
    }
  }

  private stop(owner: RegisteredTurn, child: Child): void {
    if (child.repromptCheck) child.repromptCheck.cancelled = true;
    child.pendingReprompt = undefined;
    if (terminal(child) || child.abort.signal.aborted) return;
    child.abort.abort();
    if (!child.state.childTabId) {
      this.finish(owner, child, "cancelled");
      this.drain();
      return;
    }
    child.state.status = "stopping";
    this.emit(owner);
    this.deps.stopChild(child.state.childTabId);
  }

  private finish(owner: RegisteredTurn, child: Child, status: VibeTaskStatus, error?: VibeFailure): void {
    if (terminal(child)) return;
    if (child.discardingTab && child.state.childTabId && !this.childrenByTab.has(child.state.childTabId)) {
      delete child.state.childTabId;
    }
    Object.assign(child.state, { status, finishedAt: Date.now(), error });
    child.finish();
    this.emit(owner);
  }

  private progress(child: Child): VibeTaskState {
    const { summary, evidence, changes, unresolved, ...state } = child.state;
    return state;
  }

  private takeResult(child: Child): VibeTaskState {
    if (!terminal(child) || child.returned) return this.progress(child);
    child.returned = true;
    return { ...child.state };
  }

  private error(call: VibeToolCall, error: VibeFailure): VibeToolResponse {
    return { callId: call.callId, tool: call.tool, error };
  }

  private get(turn: VibeTurn): RegisteredTurn | undefined {
    const owner = this.turns.get(turn.tabId);
    return owner?.turn === turn && this.isUsable(owner) ? owner : undefined;
  }

  private isUsable(owner: RegisteredTurn): boolean {
    return !owner.abort.signal.aborted && this.turns.get(owner.turn.tabId) === owner && this.deps.isCurrent(owner.turn);
  }

  private snapshot(owner: RegisteredTurn): VibeTurnState {
    const rejectedCalls = [...owner.replies.values()].flatMap(({ rejection }) => rejection ? [rejection] : []);
    return {
      type: "vibeDelegationState", tabId: owner.turn.tabId, turnId: owner.turn.turnId, userMessageId: owner.turn.userMessageId,
      grant: owner.grant, proposal: owner.proposal, tasks: [...owner.children.values()].map(child => ({ ...child.state })),
      ...(rejectedCalls.length ? { rejectedCalls } : {}),
      revoked: owner.abort.signal.aborted, sequence: owner.sequence, error: owner.error,
    };
  }

  private emit(owner: RegisteredTurn): void {
    if (this.turns.get(owner.turn.tabId) !== owner || !this.deps.isCurrent(owner.turn)) return;
    owner.sequence++;
    this.deps.publish(this.snapshot(owner));
  }
}
