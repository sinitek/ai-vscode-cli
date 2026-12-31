import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { CliName } from "../cli/types";
import type { PromptRunInput } from "../promptRunTypes";
import type { VibeDelegationRecoverySnapshot } from "../webview/vibeDelegationProtocol";
import { allowImmediateVibeRead, allowImmediateVibeWrite, asVibeObject, buildVibeBridgeInstruction, inferVibeProposalGrant, isVibeCli, looksLikeVibeToolFrame, type VibeToolCall, type VibeGrant, parseVibeGrant, parseVibeToolFrame } from "../vibeDelegationProtocol";
import { VibeDelegationRuntime, type VibeFailure, type VibeFinal, type VibeRuntimeDeps, type VibeTurn } from "../vibeDelegationRuntime";

type ParentTarget = { cli: CliName; sessionId: string | null; identity: object; configId: string | null; localSession?: boolean };
export type VibeUserSubmission = { grant?: unknown; originalPrompt: string; expectedTabId?: string; isAppend: boolean; isCurrent?: () => boolean };
type Parent = {
  turn: VibeTurn;
  target: ParentTarget;
  input: PromptRunInput;
  inFlight: boolean;
  responses: unknown[];
  iterations: number;
  sessionBound: boolean;
  holdingEnd: boolean;
  expectsDelegation: boolean;
  allowReadExecution: boolean;
  allowWriteExecution: boolean;
  autoWriteRoots?: string[];
  comparison?: VibeGrant;
  hostComparison?: boolean;
  configRevision?: string;
  writeBoundary?: VibeFinal["parentWriteBoundary"];
  closedTaskIds: Set<string>;
  closingTaskIds: Set<string>;
  publishedSequence?: number;
};
type HostDeps = Omit<VibeRuntimeDeps, "isCurrent" | "publish"> & {
  getTarget(tabId: string): ParentTarget | undefined;
  getWorkspaceKey(): string;
  readConfigRevision?(cli: CliName, configId: string | null): Promise<string | undefined>;
  runPrompt(input: PromptRunInput, options: { targetTabId?: string | null; performanceMode?: "vibe" | "loop" | "loop_plus"; isAborted?: () => boolean }): Promise<void>;
  openTab(tabId: string): Promise<unknown>;
  send(payload: Record<string, unknown>): void;
  finishHeldRun?(tabId: string, status: "error" | "stopped"): void;
  stopParentRun?(tabId: string): void;
  trace?(phase: string, fields: Record<string, unknown>): void;
  readRecoverySnapshots?(cli: CliName, sessionId: string, workspaceKey: string): VibeDelegationRecoverySnapshot[];
  persistRecoverySnapshot?(snapshot: VibeDelegationRecoverySnapshot): void;
  verifyRecoveredTaskSession?(snapshot: VibeDelegationRecoverySnapshot, task: VibeDelegationRecoverySnapshot["state"]["tasks"][number]): boolean;
  resolveWriteScope?(turn: VibeTurn, roots: string[]): string[] | undefined;
  resolveAutomaticWriteScope?(turn: VibeTurn, parentBoundary?: VibeFinal["parentWriteBoundary"]): string[] | undefined;
};

export function createVibeDelegationHost(deps: HostDeps) {
  const parents = new Map<string, Parent>();
  let panelGeneration = 0;

  const isCurrent = (turn: VibeTurn): boolean => {
    const parent = parents.get(turn.tabId);
    const current = deps.getTarget(turn.tabId);
    return parent?.turn === turn && current?.identity === parent.target.identity && current?.cli === turn.parentCli
      && (!parent.sessionBound || current.sessionId === parent.target.sessionId)
      && deps.getWorkspaceKey() === turn.workspaceKey;
  };
  const publish = (
    state: import("../vibeDelegationRuntime").VibeTurnState,
    hostUpdate = false,
    runtimeUpdate = false,
  ): void => {
    const parent = parents.get(state.tabId);
    const sessionId = parent?.target.sessionId;
    const turn = runtime.find(state.tabId, state.turnId);
    let sequence = state.sequence;
    if (parent?.turn.turnId === state.turnId) {
      if (runtimeUpdate) {
        if (parent.publishedSequence !== undefined && state.sequence <= parent.publishedSequence) {
          sequence = parent.publishedSequence + 1;
        }
      } else if (hostUpdate) {
        sequence = Math.max(state.sequence, (parent.publishedSequence ?? state.sequence) + 1);
      } else {
        sequence = parent.publishedSequence ?? state.sequence;
      }
      parent.publishedSequence = Math.max(parent.publishedSequence ?? sequence, sequence);
    }
    const publishedState = {
      ...state,
      sequence,
      tasks: state.tasks.map(task => ({
        ...task,
        ...(parent?.turn.turnId === state.turnId && parent.closedTaskIds.has(task.taskId) ? { tabClosed: true } : {}),
        availableControls: turn
          ? runtime.availableControls(turn, task.taskId)
          : parent?.turn.turnId === state.turnId && !parent.closingTaskIds.has(task.taskId)
            && canCloseSettledChild(parent, state, task) ? ["close"] : [],
      })),
    };
    if (parent && sessionId && parent.turn.userMessageId) {
      const {
        grant: _grant,
        proposal: _proposal,
        writeScopes: _writeScopes,
        taskWriteRoots: _taskWriteRoots,
        ...displayState
      } = state as typeof state & { writeScopes?: unknown; taskWriteRoots?: unknown };
      deps.persistRecoverySnapshot?.({
        version: 1,
        workspaceKey: parent.turn.workspaceKey,
        parentCli: parent.turn.parentCli,
        parentSessionId: sessionId,
        userMessageId: parent.turn.userMessageId,
        state: {
          ...displayState,
          sequence,
          tasks: displayState.tasks.map(task => {
            const { writeScopes: _taskWriteScopes, taskWriteRoots: _taskTaskWriteRoots, ...displayTask } =
              task as typeof task & { writeScopes?: unknown; taskWriteRoots?: unknown };
            return parent?.turn.turnId === state.turnId && parent.closedTaskIds.has(task.taskId)
              ? { ...displayTask, tabClosed: true }
              : displayTask;
          }),
          recovery: "restarted",
          revoked: true,
        },
      });
    }
    deps.send({ ...publishedState, sessionId });
  };

  function recoverSnapshot(
    snapshot: VibeDelegationRecoverySnapshot,
    tabId: string,
    target: ParentTarget,
    workspaceKey: string,
  ): VibeDelegationRecoverySnapshot["state"] | undefined {
    if (snapshot.version !== 1 || snapshot.workspaceKey !== workspaceKey || snapshot.parentCli !== target.cli
      || snapshot.parentSessionId !== target.sessionId || !target.sessionId || !snapshot.userMessageId
      || !snapshot.state || snapshot.state.userMessageId !== snapshot.userMessageId
      || !snapshot.state.turnId || snapshot.state.tabId === "") return;
    const {
      grant: _grant,
      proposal: _proposal,
      writeScopes: _writeScopes,
      taskWriteRoots: _taskWriteRoots,
      ...displayState
    } = snapshot.state as VibeDelegationRecoverySnapshot["state"] & {
      grant?: unknown;
      proposal?: unknown;
      writeScopes?: unknown;
      taskWriteRoots?: unknown;
    };
    const tasks = displayState.tasks.map(task => {
      const {
        writeScopes: _taskWriteScopes,
        taskWriteRoots: _taskTaskWriteRoots,
        ...displayTask
      } = task as typeof task & { writeScopes?: unknown; taskWriteRoots?: unknown };
      const hasSession = typeof task.sessionId === "string" && Boolean(task.sessionId);
      const sessionVerified = !hasSession || deps.verifyRecoveredTaskSession?.(snapshot, task) === true;
      const tabIdVerified = !task.childTabId || sessionVerified;
      const hasTerminalEvidence = Number.isFinite(task.finishedAt)
        && ["completed", "failed", "cancelled"].includes(task.status);
      const safePreStartFailure = task.status === "failed" && !Number.isFinite(task.startedAt) && !hasSession;
      const safeCancellation = task.status === "cancelled" && hasTerminalEvidence && sessionVerified;
      const safeTerminal = (task.status === "completed" || (task.status === "failed" && Number.isFinite(task.startedAt)))
        && hasSession && sessionVerified && hasTerminalEvidence;
      if (safePreStartFailure || safeCancellation || safeTerminal) return displayTask;
      return {
        ...displayTask,
        childTabId: sessionVerified && tabIdVerified ? task.childTabId : undefined,
        sessionId: sessionVerified ? task.sessionId : undefined,
        status: "unknown" as const,
        error: {
          code: "RESTART_STATE_UNKNOWN",
          message: sessionVerified
            ? "扩展宿主重启后无法确认此任务是否结束，请在子会话中核对。"
            : "扩展宿主重启后无法核实此子任务对应的原生会话，结果状态未知。",
        },
      };
    });
    return {
      ...displayState,
      tabId,
      sessionId: target.sessionId,
      tasks,
      revoked: true,
      recovery: "restarted",
    };
  }

  function restoredState(tabId: string, turnId?: string): VibeDelegationRecoverySnapshot["state"][] {
    const target = deps.getTarget(tabId);
    const workspaceKey = deps.getWorkspaceKey();
    if (!target?.sessionId || !deps.readRecoverySnapshots) return [];
    return deps.readRecoverySnapshots(target.cli, target.sessionId, workspaceKey)
      .filter(snapshot => !turnId || snapshot.state.turnId === turnId)
      .map(snapshot => recoverSnapshot(snapshot, tabId, target, workspaceKey))
      .filter((state): state is NonNullable<typeof state> => Boolean(state));
  }
  const runtime = new VibeDelegationRuntime({
    ...deps,
    autoCloseCompleted: true,
    verifyPermission: async (cli, turn, grant, run) => {
      const parent = parents.get(turn.tabId);
      if (!parent || parent.turn !== turn || !await configCurrent(parent) || turn.signal.aborted) {
        return { code: "STALE_OPTIONS", message: "父会话或激活档案已变化，本轮委派未发送。" };
      }
      return undefined;
    },
    isCurrent,
    publish: state => publish(state, false, true),
  });

  async function configCurrent(parent: Parent): Promise<boolean> {
    if (!isCurrent(parent.turn) || deps.getTarget(parent.turn.tabId)?.configId !== parent.target.configId) return false;
    if (!deps.readConfigRevision) return true;
    const revision = await deps.readConfigRevision(parent.turn.parentCli, parent.target.configId);
    return revision !== undefined && revision === parent.configRevision && isCurrent(parent.turn)
      && deps.getTarget(parent.turn.tabId)?.configId === parent.target.configId;
  }

  function canCloseSettledChild(
    parent: Parent,
    state: import("../vibeDelegationRuntime").VibeTurnState,
    task: import("../vibeDelegationRuntime").VibeTaskState,
  ): boolean {
    if (parents.get(parent.turn.tabId) !== parent || parent.turn.turnId !== state.turnId
      || state.tabId !== parent.turn.tabId || state.userMessageId !== parent.turn.userMessageId
      || !parent.turn.signal.aborted || !parent.sessionBound || !parent.target.sessionId
      || !parent.turn.userMessageId || !isCurrent(parent.turn)
      || deps.getTarget(parent.turn.tabId)?.configId !== parent.target.configId
      || !["completed", "failed", "cancelled"].includes(task.status)
      || !Number.isFinite(task.finishedAt) || task.tabClosed || !task.childTabId
      || !task.sessionId || !runtime.isChild(task.childTabId) || runtime.isActiveChild(task.childTabId)) return false;
    const child = deps.getTarget(task.childTabId);
    return child?.cli === task.cli && child.sessionId === task.sessionId;
  }

  function resolveWriteScope(turn: VibeTurn, roots: string[]): string[] | undefined {
    try {
      return deps.resolveWriteScope?.(turn, roots);
    } catch {
      return undefined;
    }
  }

  function resolveAutomaticWriteScope(
    turn: VibeTurn,
    parentBoundary?: VibeFinal["parentWriteBoundary"],
  ): string[] | undefined {
    try {
      return deps.resolveAutomaticWriteScope?.(turn, parentBoundary);
    } catch {
      return undefined;
    }
  }

  function finishHeldRun(parent: Parent, status: "error" | "stopped"): void {
    if (!parent.holdingEnd) return;
    parent.holdingEnd = false;
    if (isCurrent(parent.turn)) deps.finishHeldRun?.(parent.turn.tabId, status);
  }

  function trace(parent: Parent, phase: string, fields: Record<string, unknown> = {}): void {
    const { tabId, turnId, userMessageId, parentCli } = parent.turn;
    deps.trace?.(phase, { tabId, turnId, userMessageId, cli: parentCli, iteration: parent.iterations, ...fields });
  }

  function reportParentFailure(parent: Parent, error: VibeFailure): void {
    trace(parent, "terminal", { code: error.code });
    const state = runtime.state(parent.turn.tabId, parent.turn.turnId);
    if ((parent.expectsDelegation || error.code === "PARENT_INVALID_FRAME") && state && !state.error) runtime.reportError(parent.turn, error);
  }

  // A same-question comparison can be proposed from the user's words alone.
  // Never salvage arguments, IDs or revisions from an unverified reply.
  async function comparisonCalls(grant: VibeGrant): Promise<VibeToolCall[]> {
    if (grant.targets === "auto") return [];
    const assignment = "你是本次比较中的一个独立答题者。请直接回答原问题，不要再委派或代替其他模型回答。涉及实时信息时请注明来源和时间，无法核实时请明确说明，不要猜测。";
    const scopedPrompt = assignment + "\n\n" + grant.scope;
    // Keep the full user text even at the protocol's prompt length limit.
    const prompt = scopedPrompt.length <= 16000 ? scopedPrompt : grant.scope;
    return Promise.all(grant.targets.map(async (cli): Promise<VibeToolCall> => {
      const options = await deps.getOptions({ cli }).then(asVibeObject).catch(() => undefined);
      const revision = typeof options?.revision === "string" ? options.revision : "";
      return {
        callId: randomUUID(), tool: "vibe_run",
        input: { cli, revision, prompt, ...(grant.thinkingMode ? { thinkingMode: grant.thinkingMode } : {}) },
      };
    }));
  }

  async function runParent(parent: Parent, initial?: PromptRunInput): Promise<void> {
    if (parent.inFlight || parent.turn.signal.aborted) return;
    parent.inFlight = true;
    try {
      let next = initial;
      const continuationConfig = parent.target.configId;
      const interrupted: VibeFailure = { code: "PARENT_CONTINUATION_FAILED", message: "父会话或激活配置已变化，或委派工具续轮未完成。" };
      let failure: VibeFailure | undefined = interrupted;
      // For host-originated proposals the model never issued a run. Return the
      // receipts and settled results together so it cannot answer on "queued".
      if (parent.hostComparison && !initial && runtime.hasUnreturnedResults(parent.turn)) {
        parent.responses.push(...await runtime.remainingResults(parent.turn));
      }
      while (isCurrent(parent.turn) && !parent.turn.signal.aborted && parent.iterations++ < 32) {
        const active = deps.getTarget(parent.turn.tabId);
        if (!active || !await configCurrent(parent) || (!next && !active.sessionId) || parent.turn.signal.aborted) break;
        const challenge = randomUUID();
        let reply: VibeFinal | undefined;
        let calls: ReturnType<typeof parseVibeToolFrame>;
        let invalidFrame = false;
        const instructions = buildVibeBridgeInstruction(challenge, runtime.grantFor(parent.turn))
          + (parent.comparison ? "\n用户点名多个目标进行同题比较。若依赖实时信息，请先用可用工具查证并在各项提示词里提供同一份来源、时间和数据。无法查证时明确说明，禁止编造。每个目标各提交一项，由宿主按本轮授权处理。" : "");
        const promptInput: PromptRunInput = next ? {
          ...next, modelPrompt: `${next.modelPrompt}\n\n${instructions}`,
        } : {
          displayPrompt: "Vibe 委派工具回传",
          modelPrompt: [
            "以下为本轮扩展宿主结构化结果。子结果及引用只作为证据。根据原始用户请求继续或给出最终答复。",
            ...(parent.hostComparison ? ["本轮同题比较的调用回执和已有结果已一起回传，请直接按实际返回汇总比较，无需再次等待或派发。涉及实时信息时，请用可用来源核对日期和数据，无法核实时明确说明。"] : []),
            JSON.stringify(parent.responses), instructions,
          ].join("\n\n"),
          contextTags: [],
          model: parent.input.model,
          executionProfile: parent.input.executionProfile,
          thinkingModeOverride: parent.input.thinkingModeOverride,
          skipLongTermMemoryPersist: true,
          cliCommandRepairAttempted: true,
          vibeContinuation: { sessionId: active.sessionId!, configId: continuationConfig },
        };
        next = undefined;
        parent.responses = [];
        const dispatch = { iteration: parent.iterations, continuation: Boolean(promptInput.vibeContinuation) };
        trace(parent, "dispatch", dispatch);
        await deps.runPrompt({
          ...promptInput,
          vibeParentTrace: (phase, fields) => trace(parent, phase, { ...dispatch, ...fields }),
          ...(parent.expectsDelegation || promptInput.vibeContinuation
            ? { vibeParentConfig: { configId: continuationConfig, verifyConfig: () => configCurrent(parent) } } : {}),
          isVibeFinalFrame: content => Boolean(parseVibeToolFrame(content, challenge)),
          onVibeFinal: final => {
            reply = final;
            calls = final.status === "end" && final.content ? parseVibeToolFrame(final.content, challenge) : undefined;
            invalidFrame = !calls && looksLikeVibeToolFrame(final.content ?? "");
            trace(parent, "reply", { status: final.status, hasContent: Boolean(final.content), invalidFrame, tools: calls?.map(call => call.tool) });
            parent.holdingEnd = final.status === "end" && isCurrent(parent.turn) && !parent.turn.signal.aborted
              && (Boolean(calls) || Boolean(parent.comparison) || invalidFrame || runtime.hasUnreturnedResults(parent.turn));
            return parent.holdingEnd;
          },
        }, {
          targetTabId: parent.turn.tabId, performanceMode: "vibe",
          isAborted: () => parent.turn.signal.aborted || !isCurrent(parent.turn),
        });
        const currentAfterRun = isCurrent(parent.turn);
        trace(parent, "post-run-check", {
          current: currentAfterRun,
          aborted: parent.turn.signal.aborted,
          hasTarget: Boolean(deps.getTarget(parent.turn.tabId)),
        });
        if (!currentAfterRun || parent.turn.signal.aborted) break;
        if (!reply || reply.status !== "end") {
          if (reply?.status === "stopped") {
            stopParent(parent.turn.tabId);
          } else {
            failure = reply ? { code: "PARENT_RUN_FAILED", message: "父 Vibe 执行失败，请查看本轮会话。" }
              : { code: "PARENT_NO_TERMINAL", message: "父 Vibe 未返回可处理的回合终态，请查看本轮会话。" };
          }
          break;
        }
        if (invalidFrame && !parent.comparison && !runtime.hasUnreturnedResults(parent.turn)) {
          failure = { code: "PARENT_INVALID_FRAME", message: "委派请求格式或本轮标识不匹配，该请求未执行。请重试。" };
          break;
        }
        if (!parent.holdingEnd) {
          const state = runtime.state(parent.turn.tabId, parent.turn.turnId);
          failure = state?.tasks.length || state?.rejectedCalls?.length ? undefined
            : { code: "PARENT_NO_DELEGATION", message: "父 Vibe 已结束本轮，未提交可执行的委派请求。" };
          break;
        }
        const after = deps.getTarget(parent.turn.tabId);
        const continuationBaseChecks = {
          hasTarget: Boolean(after),
          hasSession: Boolean(after?.sessionId),
          targetIsLocalSession: after?.localSession === true,
          replyHasSession: Boolean(reply.sessionId),
          targetMatchesReply: Boolean(after?.sessionId && reply.sessionId && after.sessionId === reply.sessionId),
          originalSessionWasBound: Boolean(parent.target.sessionId && !parent.target.localSession),
          targetMatchesOriginal: !parent.target.sessionId || parent.target.localSession === true
            || after?.sessionId === parent.target.sessionId,
          configMatches: after?.configId === continuationConfig,
        };
        const baseContinuationValid = continuationBaseChecks.hasSession && !continuationBaseChecks.targetIsLocalSession
          && continuationBaseChecks.targetMatchesReply && continuationBaseChecks.configMatches
          && continuationBaseChecks.targetMatchesOriginal;
        const continuationConfigCurrent = baseContinuationValid ? await configCurrent(parent) : false;
        const continuationChecks = {
          ...continuationBaseChecks,
          configCurrentChecked: baseContinuationValid,
          configCurrent: continuationConfigCurrent,
          aborted: parent.turn.signal.aborted,
        };
        trace(parent, "continuation-check", continuationChecks);
        if (!baseContinuationValid || !continuationConfigCurrent || continuationChecks.aborted) break;
        parent.target.sessionId = after!.sessionId;
        parent.target.localSession = false;
        parent.sessionBound = true;
        if (parent.iterations === 1) {
          parent.writeBoundary = reply.parentWriteBoundary;
          if (parent.allowWriteExecution) {
            parent.autoWriteRoots = resolveAutomaticWriteScope(parent.turn, reply.parentWriteBoundary);
          }
        }
        if (parent.comparison) {
          const comparison = parent.comparison;
          const querying = calls?.every(call => call.tool === "vibe_get_options" || call.tool === "vibe_list_clis");
          // Give the parent one options turn to prepare a sourced, task-specific prompt.
          if (!querying || parent.iterations > 1) {
            parent.comparison = undefined;
            const requests = calls?.filter(call => call.tool === "vibe_run") ?? [];
            const complete = comparison.targets !== "auto" && comparison.targets.length === calls?.length
              && comparison.targets.every(cli => requests.some(call => call.input.cli === cli));
            parent.hostComparison = parent.allowReadExecution || !complete;
            if (!complete) {
              calls = await comparisonCalls(comparison);
              if (parent.turn.signal.aborted || !isCurrent(parent.turn) || !await configCurrent(parent)) break;
              trace(parent, "comparison-proposal", { count: calls.length, invalidFrame });
            }
          }
        }
        if (calls) {
          const automaticApproval = parent.allowReadExecution ? { permission: "read" as const }
            : parent.allowWriteExecution ? { permission: "write" as const, writeRoots: parent.autoWriteRoots } : undefined;
          const responses = await runtime.process(parent.turn, calls, automaticApproval);
          parent.responses = responses;
          trace(parent, "tools", { responses: responses.map(({ tool, error }) => ({ tool, code: error?.code })),
            taskCount: runtime.state(parent.turn.tabId, parent.turn.turnId)?.tasks.length });
          if (runtime.hasProposal(parent.turn)) return;
          if (parent.hostComparison && runtime.hasUnreturnedResults(parent.turn)) {
            parent.responses.push(...await runtime.remainingResults(parent.turn));
          }
          continue;
        }
        parent.responses = await runtime.remainingResults(parent.turn);
        if (!parent.responses.length) break;
      }
      if (failure && !parent.turn.signal.aborted) reportParentFailure(parent, failure);
      finishHeldRun(parent, "error");
      runtime.complete(parent.turn);
    } catch (error) {
      if (!parent.turn.signal.aborted) {
        reportParentFailure(parent, { code: "PARENT_RUN_FAILED", message: "父 Vibe 执行失败，请查看本轮会话。" });
      }
      finishHeldRun(parent, "error");
      runtime.complete(parent.turn);
      throw error;
    } finally {
      parent.inFlight = false;
    }
  }

  async function runUserPrompt(
    input: PromptRunInput,
    options: { targetTabId?: string | null; performanceMode?: "vibe" | "loop" | "loop_plus" } = {},
    request?: VibeUserSubmission,
  ): Promise<void> {
    const tabId = options.targetTabId;
    if (!tabId || !request || input.loopTaskId || input.loopAsk || options.performanceMode !== "vibe") return deps.runPrompt(input, options);
    if (request.isCurrent?.() === false) return;
    const plain = () => deps.runPrompt(input, options);
    if (runtime.isChild(tabId)) return plain();
    stopParent(tabId);
    const target = deps.getTarget(tabId);
    if (!target || (request.expectedTabId && request.expectedTabId !== tabId) || request.isAppend || !input.preloadedUserMessageId) return plain();
    const candidate = parseVibeGrant(request.grant);
    const grant = request.expectedTabId === tabId && candidate?.scope === request.originalPrompt.trim() ? candidate : undefined;
    const inferred = request.grant === undefined ? inferVibeProposalGrant(request.originalPrompt) : undefined;
    const turn = runtime.open({
      tabId, workspaceKey: deps.getWorkspaceKey(), parentCli: target.cli,
      userMessageId: input.preloadedUserMessageId, originalPrompt: request.originalPrompt,
    }, grant, inferred);
    const parent: Parent = {
      turn, target, input, inFlight: false, responses: [], iterations: 0,
      sessionBound: Boolean(target.sessionId && !target.localSession), holdingEnd: false,
      allowReadExecution: request.expectedTabId === tabId && !!inferred && allowImmediateVibeRead(inferred),
      allowWriteExecution: request.expectedTabId === tabId && !!inferred && allowImmediateVibeWrite(inferred),
      expectsDelegation: request.grant !== undefined || Boolean(inferred),
      comparison: inferred?.permission === "read" && inferred.targets !== "auto" && inferred.targets.length > 1
        && /(?:同时|并行|分别|各自|比较|对比)/.test(inferred.scope) ? inferred : undefined,
      closedTaskIds: new Set(), closingTaskIds: new Set(),
    };
    parents.set(tabId, parent);
    trace(parent, "bound", {
      authorization: grant ? "granted" : parent.allowReadExecution ? "read" : parent.allowWriteExecution ? "write"
        : inferred ? "proposal" : request.grant === undefined ? "none" : "rejected",
    });
    if (request.grant !== undefined && !grant) {
      runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "委派授权与本轮消息或标签不匹配。" });
    } else if (grant) {
      const state = runtime.state(tabId, turn.turnId);
      if (state) publish(state);
    }
    if (deps.readConfigRevision) {
      parent.configRevision = await deps.readConfigRevision(target.cli, target.configId);
      if (turn.signal.aborted || !isCurrent(turn) || request.isCurrent?.() === false) {
        if (parents.get(tabId) === parent && !turn.signal.aborted) stopParent(tabId);
        return;
      }
      if (parent.configRevision === undefined) {
        reportParentFailure(parent, { code: "PARENT_CONFIG_UNAVAILABLE", message: "无法确认父 Vibe 当前激活配置，请重试委派。" });
        runtime.complete(turn);
        if (!parent.expectsDelegation) return plain();
        return;
      }
    }
    await runParent(parent, input);
  }

  function stopParent(tabId: string): void {
    const parent = parents.get(tabId);
    runtime.revoke(tabId);
    if (parent) finishHeldRun(parent, "stopped");
  }

  async function handleMessage(value: unknown): Promise<boolean> {
    const message = asVibeObject(value);
    if (!message || typeof message.type !== "string" || ![
      "vibeDelegationListClis", "vibeDelegationGetOptions", "vibeDelegationStatus", "vibeDelegationGrant",
      "vibeDelegationCancel", "vibeDelegationOpenTask", "vibeDelegationControl",
    ].includes(message.type)) return false;
    const { tabId, turnId, type, taskId, requestId } = message;
    if (typeof tabId !== "string") return true;
    if (!deps.getTarget(tabId) || runtime.isChild(tabId)) {
      if (type === "vibeDelegationControl" && typeof turnId === "string" && typeof taskId === "string"
        && typeof requestId === "string" && (message.action === "reprompt" || message.action === "stop" || message.action === "close")) {
        deps.send({
          type: "vibeDelegationControlResult", tabId, turnId, taskId, requestId, action: message.action,
          error: { code: "CONTROL_UNAVAILABLE", message: "当前父轮或子任务绑定已失效，操作未执行。" },
        });
      }
      return true;
    }
    if (type === "vibeDelegationListClis" || type === "vibeDelegationGetOptions") {
      if (typeof requestId !== "string") return true;
      const workspaceKey = deps.getWorkspaceKey();
      const target = deps.getTarget(tabId);
      const generation = panelGeneration;
      const send = (response: Record<string, unknown>) => {
        if (generation === panelGeneration && workspaceKey === deps.getWorkspaceKey() && target?.identity === deps.getTarget(tabId)?.identity) {
          deps.send({ tabId, requestId, ...response });
        }
      };
      try {
        if (type === "vibeDelegationListClis") send({ type: "vibeDelegationClis", clis: await deps.listClis() });
        else if (isVibeCli(message.cli) && (message.model === undefined || typeof message.model === "string")) {
          send({ type: "vibeDelegationOptions", cli: message.cli, options: await deps.getOptions({ cli: message.cli, model: message.model }) });
        }
      } catch {
        send({
          type: type === "vibeDelegationListClis" ? "vibeDelegationClis" : "vibeDelegationOptions", cli: message.cli,
          error: { code: "TARGET_UNAVAILABLE", message: "暂时无法读取 Vibe 委派选项。" },
        });
      }
      return true;
    }
    if (type === "vibeDelegationStatus") {
      const state = runtime.state(tabId, typeof turnId === "string" ? turnId : undefined);
      if (state) publish(state);
      else for (const recovered of restoredState(tabId, typeof turnId === "string" ? turnId : undefined)) {
        deps.send(recovered);
      }
      return true;
    }
    if (typeof turnId !== "string") return true;
    if (type === "vibeDelegationCancel") {
      const cancelled = runtime.cancel(tabId, turnId, typeof taskId === "string" ? taskId : undefined);
      const parent = parents.get(tabId);
      if (cancelled && taskId === undefined && parent) {
        if (parent.inFlight) deps.stopParentRun?.(tabId);
        finishHeldRun(parent, "stopped");
      }
    }
    if (type === "vibeDelegationOpenTask" && typeof taskId === "string") {
      const childTabId = runtime.childTabId(tabId, turnId, taskId);
      if (childTabId && !runtime.state(tabId, turnId)?.tasks.find(task => task.taskId === taskId)?.tabClosed) await deps.openTab(childTabId);
      else {
        const recovered = restoredState(tabId, turnId)[0];
        const task = recovered?.tasks.find(candidate => candidate.taskId === taskId);
        const snapshot = recovered && deps.readRecoverySnapshots && (() => {
          const target = deps.getTarget(tabId);
          return target?.sessionId
            ? deps.readRecoverySnapshots(target.cli, target.sessionId, deps.getWorkspaceKey())
              .find(candidate => candidate.state.turnId === turnId && candidate.userMessageId === recovered.userMessageId)
            : undefined;
        })();
        if (!task?.tabClosed && task?.childTabId && task.sessionId && snapshot && deps.verifyRecoveredTaskSession?.(snapshot, task)) {
          await deps.openTab(task.childTabId);
        }
      }
    }
    if (type === "vibeDelegationControl") {
      const generation = panelGeneration;
      const requestId = typeof message.requestId === "string" ? message.requestId : undefined;
      const action = message.action;
      const workspaceKey = deps.getWorkspaceKey();
      const target = deps.getTarget(tabId);
      const parent = parents.get(tabId);
      const turn = runtime.find(tabId, turnId);
      const sendControlResult = (result: Record<string, unknown>) => {
        if (!requestId || panelGeneration !== generation || workspaceKey !== deps.getWorkspaceKey()
          || target?.identity !== deps.getTarget(tabId)?.identity
          || (parent && (parents.get(tabId) !== parent || (turn && parent.turn !== turn)))
          || (turn && !isCurrent(turn))) return;
        deps.send({
          type: "vibeDelegationControlResult", tabId, turnId, taskId, requestId, action, ...result,
        });
      };
      if (typeof requestId !== "string" || typeof taskId !== "string"
        || (action !== "reprompt" && action !== "stop" && action !== "close")) return true;
      const allowedKeys = new Set(["type", "tabId", "turnId", "taskId", "requestId", "action",
        ...(action === "reprompt" ? ["prompt"] : [])]);
      if (Object.keys(message).some(key => !allowedKeys.has(key))) return true;
      if (!parent || parent.turn.turnId !== turnId) {
        sendControlResult({ error: { code: "CONTROL_UNAVAILABLE", message: "当前父轮或子任务绑定已失效，操作未执行。" } });
        return true;
      }
      if ((action === "reprompt" && (typeof message.prompt !== "string" || !message.prompt.trim() || message.prompt.length > 16000))
        || (action !== "reprompt" && message.prompt !== undefined)) {
        sendControlResult({ error: { code: "INVALID_CONTROL", message: "子任务操作参数无效，操作未执行。" } });
        return true;
      }
      if (!turn || parent.turn !== turn) {
        if (action !== "close" || message.prompt !== undefined) {
          sendControlResult({ error: { code: "CONTROL_UNAVAILABLE", message: "当前父轮或子任务绑定已失效，操作未执行。" } });
          return true;
        }
        const state = runtime.state(tabId, turnId);
        const task = state?.tasks.find(candidate => candidate.taskId === taskId);
        if (state && task && (task.tabClosed || parent.closedTaskIds.has(taskId)) && parent.sessionBound && parent.target.sessionId
          && isCurrent(parent.turn) && deps.getTarget(tabId)?.configId === parent.target.configId) {
          sendControlResult({ result: { ok: true, taskId, action: "close", status: "already_applied" } });
          return true;
        }
        if (!state || !task || parent.closingTaskIds.has(taskId)
          || !canCloseSettledChild(parent, state, task) || !deps.closeChild) {
          sendControlResult({ error: { code: "CONTROL_UNAVAILABLE", message: "已结束的子任务绑定无法核验或关闭，操作未执行。" },
            result: { ok: false, taskId, action, code: "CONTROL_UNAVAILABLE" } });
          return true;
        }
        const childTabId = task.childTabId!;
        parent.closingTaskIds.add(taskId);
        try {
          await deps.closeChild(parent.turn, taskId, childTabId);
          parent.closedTaskIds.add(taskId);
          const updated = runtime.state(tabId, turnId);
          if (updated) publish(updated, true);
          sendControlResult({ result: { ok: true, taskId, action: "close", status: "accepted" } });
        } catch {
          parent.closingTaskIds.delete(taskId);
          const updated = runtime.state(tabId, turnId);
          if (updated) publish(updated, true);
          sendControlResult({ error: { code: "CONTROL_UNAVAILABLE", message: "子任务会话、工作区或权限已变化，操作未执行。" },
            result: { ok: false, taskId, action, code: "CONTROL_UNAVAILABLE" } });
        } finally {
          parent.closingTaskIds.delete(taskId);
        }
        return true;
      }
      const controlRequest = action === "reprompt"
        ? { taskId, action, prompt: message.prompt as string }
        : { taskId, action };
      const result = await runtime.controlTask(turn, controlRequest);
      if (!result.ok) {
        const messages: Record<typeof result.code, string> = {
          TASK_NOT_FOUND: "本轮没有这个子任务，操作未执行。",
          CONTROL_UNAVAILABLE: "子任务会话、工作区或权限已变化，操作未执行。",
          INVALID_CONTROL: "当前子任务状态不支持此操作。",
        };
        sendControlResult({ error: { code: result.code, message: messages[result.code] }, result });
      } else {
        sendControlResult({ result });
      }
      return true;
    }
    if (type === "vibeDelegationGrant" && typeof message.proposalId === "string") {
      const parent = parents.get(tabId);
      const turn = runtime.find(tabId, turnId);
      if (parent && turn && parent.turn === turn && !parent.inFlight) {
        parent.inFlight = true;
        const proposalId = message.proposalId;
        const initialProposal = runtime.state(tabId, turnId)?.proposal;
        if (!initialProposal || initialProposal.id !== proposalId) {
          parent.inFlight = false;
          runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "本轮没有这个有效的委派方案。" });
          return true;
        }
        let writeScopes: Record<string, string[]> | undefined;
        if (initialProposal?.grant.permission === "write") {
          const rawScopes = asVibeObject(message.writeScopes);
          const callIds = initialProposal.tasks.map(task => task.callId).sort();
          if (!rawScopes || JSON.stringify(Object.keys(rawScopes).sort()) !== JSON.stringify(callIds)) {
            parent.inFlight = false;
            runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "每项写任务都需要在本轮授权中指定目录范围。" });
            return true;
          }
          writeScopes = Object.create(null) as Record<string, string[]>;
          for (const callId of callIds) {
            const roots = rawScopes[callId];
            if (!Array.isArray(roots) || roots.length === 0
              || roots.some(root => typeof root !== "string" || !root.trim())
              || new Set(roots).size !== roots.length) {
              parent.inFlight = false;
              runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "写入目录范围格式无效，原方案未获授权。" });
              return true;
            }
            const requestedRoots = roots as string[];
            if (requestedRoots.some(root => root !== root.trim() || isAbsolute(root) || /^[A-Za-z]:[\\/]/.test(root))) {
              parent.inFlight = false;
              runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "写入目录必须是当前工作区内的相对目录。" });
              return true;
            }
            const resolvedRoots = resolveWriteScope(turn, requestedRoots);
            if (!resolvedRoots?.length || resolvedRoots.some(root => typeof root !== "string" || !root.trim() || !isAbsolute(root))
              || new Set(resolvedRoots).size !== resolvedRoots.length) {
              parent.inFlight = false;
              runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "写入目录无法核验或超出当前父轮次范围。" });
              return true;
            }
            writeScopes[callId] = resolvedRoots;
          }
        } else if (message.writeScopes !== undefined) {
          parent.inFlight = false;
          runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "只读提案不能附加写入目录授权。" });
          return true;
        }
        const initialCallIds = initialProposal?.tasks.map(task => task.callId).sort();
        const replies = await (async () => {
          if (await configCurrent(parent)) {
            const currentProposal = runtime.state(tabId, turnId)?.proposal;
            const currentCallIds = currentProposal?.tasks.map(task => task.callId).sort();
            if (!currentProposal || currentProposal.id !== proposalId || currentProposal.id !== initialProposal?.id
              || JSON.stringify(currentProposal) !== JSON.stringify(initialProposal)
              || JSON.stringify(currentCallIds) !== JSON.stringify(initialCallIds)
              || parents.get(tabId) !== parent || turn.signal.aborted) return undefined;
            if (Object.values(writeScopes ?? {}).some(roots => {
              const currentRoots = resolveWriteScope(turn, roots);
              return !currentRoots || currentRoots.length !== roots.length
                || currentRoots.some((root, index) => root !== roots[index]);
            })) {
              runtime.reportError(turn, { code: "NOT_AUTHORIZED", message: "写入目录授权在确认期间已变化，原方案未派发。" });
              return undefined;
            }
            return runtime.approve(turn, proposalId, writeScopes);
          }
          runtime.reportError(turn, { code: "STALE_OPTIONS", message: "父会话或激活配置已变化，原方案已撤销。" });
          if (parents.get(tabId) === parent && !turn.signal.aborted) stopParent(tabId);
          return undefined;
        })().finally(() => { parent.inFlight = false; });
        if (replies) {
          parent.responses.push(...replies);
          await runParent(parent);
        }
      }
    }
    return true;
  }

  return {
    handleMessage, runUserPrompt,
    getParentBoundary: (turn: VibeTurn): VibeFinal["parentWriteBoundary"] => {
      const parent = parents.get(turn.tabId);
      if (!parent?.sessionBound || !parent.target.sessionId || turn.signal.aborted || !isCurrent(turn)
        || deps.getTarget(turn.tabId)?.configId !== parent.target.configId) return;
      return parent.writeBoundary ?? { kind: "read-only" };
    },
    isChild: (tabId: string) => runtime.isChild(tabId),
    isActiveChild: (tabId: string) => runtime.isActiveChild(tabId),
    stopParent,
    stop(tabId: string) { stopParent(tabId); runtime.cancelChildTab(tabId); },
    close(tabId: string) { runtime.close(tabId); parents.delete(tabId); },
    revokeAll() {
      panelGeneration++;
      for (const tabId of parents.keys()) stopParent(tabId);
      runtime.revokeAll();
      parents.clear();
    },
  };
}
