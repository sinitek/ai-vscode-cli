import { randomUUID } from "crypto";
import { createLoopPlusScheduler } from "../loopPlusScheduler";
import { performance } from "perf_hooks";
import type { LoopSubtaskCleanupResult } from "../loopSubtaskExecutionRoot";
import { bindLoopSubtaskSession, resolveLoopSubtaskSession, withLoopSubtaskSession } from "../loopSubtaskSession";
import { LOOP_WAIT_WATCHDOG_INTERVAL_MS, waitForLoopInvocation } from "../loopWaitWatchdog";
import { describeLoopSubtaskError } from "../loopSubtaskFailure";
import { getErrorInfo } from "../promptRetry";
import type { ThinkingMode } from "../cli/types";
import { createPerformanceTrace } from "../performanceLog";
import { applyLoopModelRoutingToPrompt, applyLoopPromptThinkingToOriginProfile } from "../loopModelSwitch";
import { loopModelRoutingFromPromptInput } from "../continueModelChoice";
import { retryLoopSubtaskTabClose } from "./loopSubtaskTabs";
import type { ChatMessage } from "../webview/types";
import type { LoopTaskRole, TaskRunRecord, TaskRunStatus } from "../promptRunState";
import type { LoopTaskRecord, LoopTaskStoreReadOptions } from "../loopTaskStore";
import { hasRetiredDepartmentIdentity } from "../retiredDepartmentIdentity";
import { loopPlusMainFailure } from "../loopMainFailure";
import { hasRetiredLoopPlusIdentity, sameLoopPlusMainParent, withLoopPlusMainAdmission } from "./loopPlusMainAdmission";
import type { LoopSubtaskTabCloseOptions } from "../loopSubtaskLifecycle";
import type { LoopPlusFinalAssistantHandoff, LoopPlusInteractiveStartupStage, PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import { supportsLoopPlusCloneReview } from "../loopplusclonereview";
import { captureReviewOutputScope, type LoopPlusReviewScope } from "../loopPlusReviewScope";
import type { IssueReviewPermit, NativeReviewPermit, NativeReviewTarget } from "./loopPlusReviewPermit";
import { CloneReviewDiagnostics, loopPlusReviewTaskRef, type ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";
import { LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID } from "../loopPlusAcceptancePlan";
import { FirstLoopMainExecution } from "./promptRunHandoff";
import { resolveLoopMainRunRound } from "./loopSupplementAppend";
import type { ConfigLockResumeRequest } from "./loopGroupChatPanelCoordinator";
import { CodexUnexpectedTurnExitError } from "../interactive/codexRunner";
import { logError } from "../logger";
import { bindLoopPlusCloneReviewRuntime, type LoopPlusCloneReviewRuntimeInputs } from "./loopplusclonereviewintegration";
import {
  createLoopPlusOrchestrationHost,
  type LoopPlusAttemptHandle,
  type LoopPlusAttemptRequest,
  type LoopPlusAttemptResult,
  type LoopPlusMainHandle,
  type LoopPlusMainRequest,
  type LoopPlusOrchestrationDeps,
  type LoopPlusPromptTarget,
  type LoopPlusRunInput,
  type LoopPlusRunOptions,
  resolveLoopPlusEntry,
} from "./loopPlusOrchestration";
import {
  loopPlusResumeRefusal,
  mergeLoopPlusResumeContinueInstruction,
  resolveLoopPlusAttemptOutcome,
  resolveLoopPlusPromptRoleBinding,
  shouldBindLoopPlusResumeTarget,
  withLoopPlusExecutionRoot,
  type LoopPlusPromptRoleBinding,
} from "./promptRunRuntime";

export type LoopPlusInvocationBoundary = {
  messageIds: ReadonlySet<string>;
  runIds: ReadonlySet<string>;
  startedAt: number;
};

export type LoopPlusInvocationQuery = {
  taskId: string;
  round: number;
  role: LoopTaskRole;
  subtaskId?: string;
  displayPrompt: string;
  attemptId?: string;
};

export type LoopPlusAttemptExecutionLease = { release(): void };

export type LoopPlusRuntimeAdapterDeps = {
  cloneReview?: LoopPlusCloneReviewRuntimeInputs;
  prepareReviewPermit?: (task: LoopTaskRecord, target: NativeReviewTarget, scope: LoopPlusReviewScope) => IssueReviewPermit;
  observeNativeCloneReviewCompletion?: (request: LoopPlusAttemptRequest, run: TaskRunRecord) => void;
  revokeCloneReviewScope?: (taskId: string) => void;
  createPerformanceTrace?: typeof createPerformanceTrace;
  /**
   * 所有子任务角色的执行准入，主审不调用。必须响应 signal 取消等待。
   * 租约由适配器在执行和目录清理结束后释放；null 表示未获准并停止。
   * 即使取消后迟到返回租约，适配器也会释放，且不会启动执行。
   */
  acquireAttemptExecution?: (
    request: LoopPlusAttemptRequest,
    signal: AbortSignal,
  ) => Promise<LoopPlusAttemptExecutionLease | null>;
  maxConcurrency?: number;
  getActiveConfigIdForCli?: (cli: LoopPlusPromptTarget["cli"]) => string | null;
  loadedExtensionInstallPath?: LoopPlusOrchestrationDeps["loadedExtensionInstallPath"];
  decisionSubtaskMax?: LoopPlusOrchestrationDeps["decisionSubtaskMax"];
  delay?: LoopPlusOrchestrationDeps["delay"];
  now?: () => number;
  isInvocationActive?: (tabId: string) => boolean;
  getOpenTabCount?: () => number;
  hasActiveSubtasks?: (taskId: string) => boolean;
  hasActiveSubtask?: LoopPlusOrchestrationDeps["hasActiveSubtask"];
  hasRunningSubtaskTab?: LoopPlusOrchestrationDeps["hasRunningSubtaskTab"];
  deliverOrphanNotice?: LoopPlusOrchestrationDeps["deliverOrphanNotice"];
  readTask: (taskId: string, options?: LoopTaskStoreReadOptions) => LoopTaskRecord | null;
  /** Host-only authority check immediately before a user Loop+ root is created. */
  assertNewTaskModeAvailable: () => void;
  createTask: LoopPlusOrchestrationDeps["createTask"];
  updateTask: (taskId: string, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  commitOrdinaryRun?: LoopPlusOrchestrationDeps["commitOrdinaryRun"];
  readMainRecoveryTask?: LoopPlusOrchestrationDeps["readMainRecoveryTask"];
  durableWake?: LoopPlusOrchestrationDeps["durableWake"];
  canAutoResumeMain?: LoopPlusOrchestrationDeps["canAutoResumeMain"];
  commitConfigLockResume?: LoopPlusRuntimeAdapterDeps["updateTask"];
  appendHostMessage: LoopPlusOrchestrationDeps["appendMessage"];
  removeClarificationResponse?: LoopPlusOrchestrationDeps["removeClarificationResponse"];
  replaceDecisionReceipt?: LoopPlusOrchestrationDeps["replaceDecisionReceipt"];
  appendCompletionMessages?: LoopPlusOrchestrationDeps["appendCompletionMessages"];
  onMainActivityChange?: (taskId: string) => void;
  onTaskCompleted?: LoopPlusOrchestrationDeps["onTaskCompleted"];
  appendSubtaskChat?: LoopPlusOrchestrationDeps["appendSubtaskChat"];
  writeReviewReport?: LoopPlusOrchestrationDeps["writeReviewReport"];
  appendAcceptancePlanChat?: LoopPlusOrchestrationDeps["appendAcceptancePlanChat"];
  appendMainRetryChat?: LoopPlusOrchestrationDeps["appendMainRetryChat"];
  appendSupplementalRequirementToCommunication?: LoopPlusOrchestrationDeps["appendSupplementalRequirementToCommunication"];
  recordPause?: LoopPlusOrchestrationDeps["recordPause"];
  prepareCommunication?: LoopPlusOrchestrationDeps["prepareCommunication"];
  appendAttemptReport: (filePath: string, content: string) => void;
  log?: LoopPlusOrchestrationDeps["log"];
  logRecoveryDiagnostic?: LoopPlusOrchestrationDeps["logRecoveryDiagnostic"];
  revealClarification?: (taskId: string) => void;
  recordInteractionHistory?: LoopPlusOrchestrationDeps["recordInteractionHistory"];
  waitForClarification?: LoopPlusOrchestrationDeps["waitForClarification"];
  runPrompt: (input: PromptRunInput, options?: {
    targetTabId?: string | null;
    isAborted?: () => boolean;
    signal?: AbortSignal;
    onStarted?: () => void;
    firstMainExecution?: FirstLoopMainExecution;
  }) => Promise<void>;
  getMessages: (target: LoopPlusPromptTarget) => ChatMessage[];
  readRuns: () => TaskRunRecord[];
  /** 本次宿主终态的直接发布；共享历史可能被其它窗口覆盖，不能作为唯一实时事实源。 */
  subscribeRunCompletion?: (listener: (run: TaskRunRecord) => void) => () => void;
  resolveThinkingMode: (
    input: PromptRunInput,
    cli: PromptRunTarget["cli"],
    role: "main" | "subtask",
    model: string | undefined,
  ) => ThinkingMode | undefined;
  createExecutionRoot: (grokExecutionRootId?: string, useWorkspaceCwd?: boolean, grokExecutionCwd?: string) => {
    cwd?: string;
    workspaceCwd?: string;
    isolateProjectInstructions?: boolean;
    dispose: () => void | LoopSubtaskCleanupResult | Promise<void | LoopSubtaskCleanupResult>;
  } | null;
  findLegacyGrokExecutionCwd?: (sessionId: string) => Promise<string | null>;
  createSubtaskTarget: (cli: LoopPlusPromptTarget["cli"], options?: {
    sessionId?: string | null;
    loopTaskId?: string;
    loopSubtaskId?: string;
    reuseExistingTab?: boolean;
  }) => LoopPlusPromptTarget;
  onSubtaskPreparationFailed?: (tabId: string, status: "stopped" | "error") => void;
  closeSubtaskTab: (tabId: string) => Promise<void>;
  prepareSubtaskTabClose?: (tabId: string, options?: LoopSubtaskTabCloseOptions) => () => Promise<void>;
  closeSubtaskTabs?: LoopPlusOrchestrationDeps["closeSubtaskTabs"];
  cancelInvocation: (tabId: string) => void;
  resolveSessionId: (target: LoopPlusPromptTarget) => string | null;
  activeWorkspaceKey: () => string;
  isSubtaskConversation: (target: LoopPlusPromptTarget) => boolean;
  isTaskCompatible: (task: LoopTaskRecord, target: LoopPlusPromptTarget) => boolean;
  bindResumeTarget: (
    taskId: string,
    cli: LoopPlusPromptTarget["cli"],
    sessionId: string | null,
  ) => LoopTaskRecord | null;
  hiddenContinuePrompt: () => string;
  normalizeContinuePrompt: (prompt: string) => string | null;
  appendRefusal: (
    target: LoopPlusPromptTarget,
    kind: "nested" | "original-unavailable" | "incompatible" | "retired-task",
  ) => void;
};

export type LoopPlusRuntimeAdapter = {
  host: () => ReturnType<typeof createLoopPlusOrchestrationHost>;
  /** Includes main invocations, admission waits, attempts and their final cleanup. */
  waitForTaskIdle: (taskId: string) => Promise<void>;
  hasTaskExecution: (taskId: string) => boolean;
  observeTask?: (taskId: string) => { done: Promise<void> } | null;
  observeAttempt?: (taskId: string, subtaskId: string, attemptId: string) => { done: Promise<void> } | null;
  runEventDriven: (
    input: PromptRunInput,
    options: LoopPlusAdapterRunOptions,
    target: LoopPlusPromptTarget,
    onTaskOwnershipAcquired?: (taskId: string, target: LoopPlusPromptTarget) => void | Promise<void>,
  ) => Promise<boolean>;
  runMain: (request: LoopPlusMainRequest) => LoopPlusMainHandle;
  startAttempt: (request: LoopPlusAttemptRequest) => LoopPlusAttemptHandle;
  getLivePrompt: (taskId: string) => PromptRunInput | null;
};

type LoopPlusAdapterRunOptions = LoopPlusRunOptions & {
  targetTabId?: string | null;
  onResumeSupplementCommitted?: (done: Promise<void>) => void;
};

type AttemptExecution = {
  thrown: boolean;
  error: unknown;
  completedRun: TaskRunRecord | null;
  boundary: LoopPlusInvocationBoundary;
  promptInput: PromptRunInput;
  target: LoopPlusPromptTarget;
  finalHandoff: LoopPlusFinalAssistantHandoff | null;
  nativeFinalObserved: boolean;
  nativeSubtaskFinalObserved: boolean;
};

export function selectLoopPlusInvocationRun(
  runs: readonly TaskRunRecord[],
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
): TaskRunRecord | null {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (!isInvocationRun(run, boundary, query)) {
      continue;
    }
    return run;
  }
  return null;
}

export function selectLoopPlusInvocationAssistant(
  messages: readonly ChatMessage[],
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
): string | null {
  if (!hasUsableInvocationWindow(run)) {
    return null;
  }
  const duplicates = duplicatedMessageIds(messages);
  const userAnchor = findInvocationUserAnchor(messages, boundary, query, run, duplicates);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (userAnchor !== null && index <= userAnchor) {
      break;
    }
    const message = messages[index];
    if (!isInvocationAssistant(message, boundary, query, run, duplicates)) {
      continue;
    }
    if (message.kind === "thinking" || message.subagentId) {
      continue;
    }
    return message.content;
  }
  return null;
}

export function selectLoopPlusContinuationDetail(
  messages: readonly ChatMessage[],
  run: TaskRunRecord | null,
  query: Omit<LoopPlusInvocationQuery, "displayPrompt">,
): string | null {
  if (
    !run
    || run.status !== "end"
    || run.loopTaskId !== query.taskId
    || run.loopRound !== query.round
    || run.taskRole !== query.role
    || (query.attemptId !== undefined && run.loopAttemptId !== query.attemptId)
    || (query.role === "subtask" && run.loopSubtaskId !== query.subtaskId)
  ) {
    return null;
  }
  return selectLoopPlusInvocationAssistant(messages, {
    messageIds: new Set<string>(),
    runIds: new Set<string>(),
    startedAt: run.startedAt,
  }, {
    ...query,
    displayPrompt: run.prompt,
  }, run);
}

export function createLoopPlusRuntimeAdapter(deps: LoopPlusRuntimeAdapterDeps): LoopPlusRuntimeAdapter {
  const now = deps.now ?? (() => Date.now());
  const livePrompts = new Map<string, PromptRunInput>();
  const lifecycles = new Map<string, Promise<void>>();
  const executions = new Map<string, Set<Promise<unknown>>>();
  const attemptHandles = new Map<string, { subtaskId: string; handle: LoopPlusAttemptHandle; done: Promise<void> }>();
  const attemptTabs = new Map<string, { taskId: string; subtaskId: string; tabId: string; cleanupPending?: true }>();
  let hostInstance: ReturnType<typeof createLoopPlusOrchestrationHost> | null = null;

  function trackExecution(taskId: string, promise: Promise<unknown>): void {
    let pending = executions.get(taskId);
    if (!pending) { pending = new Set(); executions.set(taskId, pending); }
    pending.add(promise);
    const remove = () => { pending!.delete(promise); if (!pending!.size) executions.delete(taskId); };
    void promise.then(remove, remove);
  }

  async function waitForTaskIdle(taskId: string): Promise<void> {
    while (executions.get(taskId)?.size) await Promise.allSettled([...executions.get(taskId)!]);
  }

  function rememberLivePrompt(taskId: string, input: PromptRunInput): void {
    livePrompts.set(taskId, input);
  }

  function rememberRunInput(taskId: string, prompt: LoopPlusRunInput): void {
    rememberLivePrompt(taskId, {
      displayPrompt: prompt.displayPrompt,
      modelPrompt: prompt.modelPrompt ?? prompt.displayPrompt,
      contextTags: [],
      model: prompt.model,
      loopMainModel: prompt.loopMainModel,
      loopSubtaskModel: prompt.loopSubtaskModel,
      loopSubtaskCli: prompt.loopSubtaskCli,
      loopSubtaskConfigId: prompt.loopSubtaskConfigId,
      loopMainThinkingMode: prompt.loopMainThinkingMode,
      loopSubtaskThinkingMode: prompt.loopSubtaskThinkingMode,
      loopSubtaskFrontendCli: prompt.loopSubtaskFrontendCli,
      loopSubtaskFrontendConfigId: prompt.loopSubtaskFrontendConfigId,
      loopSubtaskFrontendModel: prompt.loopSubtaskFrontendModel,
      loopSubtaskFrontendThinkingMode: prompt.loopSubtaskFrontendThinkingMode,
      loopSubtaskFullstackCli: prompt.loopSubtaskFullstackCli,
      loopSubtaskFullstackConfigId: prompt.loopSubtaskFullstackConfigId,
      loopSubtaskFullstackModel: prompt.loopSubtaskFullstackModel,
      loopSubtaskFullstackThinkingMode: prompt.loopSubtaskFullstackThinkingMode,
      loopSubtaskMode: prompt.loopSubtaskMode,
      loopPlusReviewScope: prompt.loopPlusReviewScope,
    });
  }

  function releaseLivePromptIfCompleted(taskId: string | null): void {
    if (!taskId) {
      return;
    }
    const task = deps.readTask(taskId);
    if (task?.status === "completed") {
      livePrompts.delete(taskId);
      deps.revokeCloneReviewScope?.(taskId);
    }
  }

  function promptForRole(
    taskId: string,
    role: "main" | "subtask",
    displayPrompt: string,
    modelPrompt: string,
    cli: PromptRunTarget["cli"],
    executionRole?: "backend" | "frontend" | "general",
    execution?: { configId: string | null; model?: string; thinkingMode?: ThinkingMode },
    attemptId?: string,
    task = deps.readTask(taskId),
  ): PromptRunInput {
    const live = livePrompts.get(taskId) ?? null;
    const binding: LoopPlusPromptRoleBinding = resolveLoopPlusPromptRoleBinding({
      role,
      task,
      executionRole,
      live: task?.modelRouting ? applyLoopModelRoutingToPrompt(live ?? {}, task.modelRouting, task.originProfile) : live,
    });
    const promptInput: PromptRunInput = {
      displayPrompt,
      modelPrompt,
      contextTags: [],
      model: binding.model,
      loopMainModel: binding.loopMainModel,
      loopSubtaskModel: binding.loopSubtaskModel,
      ...(binding.loopSubtaskCli ? { loopSubtaskCli: binding.loopSubtaskCli } : {}),
      ...(binding.loopSubtaskConfigId ? { loopSubtaskConfigId: binding.loopSubtaskConfigId } : {}),
      ...(binding.loopSubtaskFrontendCli ? { loopSubtaskFrontendCli: binding.loopSubtaskFrontendCli } : {}),
      ...(binding.loopSubtaskFrontendConfigId ? { loopSubtaskFrontendConfigId: binding.loopSubtaskFrontendConfigId } : {}),
      ...(binding.loopSubtaskFrontendModel ? { loopSubtaskFrontendModel: binding.loopSubtaskFrontendModel } : {}),
      ...(binding.loopSubtaskFullstackCli ? { loopSubtaskFullstackCli: binding.loopSubtaskFullstackCli } : {}),
      ...(binding.loopSubtaskFullstackConfigId ? { loopSubtaskFullstackConfigId: binding.loopSubtaskFullstackConfigId } : {}),
      ...(binding.loopSubtaskFullstackModel ? { loopSubtaskFullstackModel: binding.loopSubtaskFullstackModel } : {}),
      loopMainThinkingMode: binding.loopMainThinkingMode,
      loopSubtaskThinkingMode: binding.loopSubtaskThinkingMode,
      loopSubtaskFrontendThinkingMode: binding.loopSubtaskFrontendThinkingMode,
      loopSubtaskFullstackThinkingMode: binding.loopSubtaskFullstackThinkingMode,
      taskRole: role,
      loopTaskId: taskId,
      // Share the run-slot contract with native supplement matching. In Loop+
      // neither an initial persisted 0 nor later display rounds identify a turn.
      loopRound: role === "main" && task ? resolveLoopMainRunRound(task) : 1,
      ...(attemptId !== undefined ? { loopAttemptId: attemptId } : {}),
      throwOnError: true,
    };
    promptInput.thinkingModeOverride = deps.resolveThinkingMode(
      promptInput,
      cli,
      role,
      role === "subtask"
        ? (executionRole === "general" ? binding.loopMainModel : binding.model)
        : binding.model,
    );
    if (role === "subtask" && execution && executionRole !== "general") {
      if (execution.model) {
        promptInput.model = execution.model;
        promptInput.loopSubtaskModel = execution.model;
      }
      if (execution.configId) {
        promptInput.loopSubtaskConfigId = execution.configId;
      }
      if (execution.thinkingMode) {
        promptInput.thinkingModeOverride = execution.thinkingMode;
      }
    } else if (role === "subtask" && execution?.thinkingMode && executionRole === "general") {
      promptInput.thinkingModeOverride = execution.thinkingMode;
    }
    return promptInput;
  }

  function captureBoundary(target: LoopPlusPromptTarget): LoopPlusInvocationBoundary {
    return {
      messageIds: new Set(deps.getMessages(target).map((message) => message.id)),
      runIds: new Set(deps.readRuns().map((run) => run.id)),
      startedAt: now(),
    };
  }

  function readInvocation(
    target: LoopPlusPromptTarget,
    boundary: LoopPlusInvocationBoundary,
    promptInput: PromptRunInput,
    role: "main" | "subtask",
    subtaskId?: string,
    completedRun?: TaskRunRecord | null,
    finalHandoff?: LoopPlusFinalAssistantHandoff | null,
    nativeFinalObserved = false,
  ): { run: TaskRunRecord | null; content: string | null } {
    const query: LoopPlusInvocationQuery = {
      taskId: promptInput.loopTaskId ?? "",
      round: promptInput.loopRound ?? 1,
      role,
      subtaskId,
      displayPrompt: promptInput.displayPrompt,
      attemptId: promptInput.loopAttemptId,
    };
    const run = completedRun ?? selectLoopPlusInvocationRun(deps.readRuns(), boundary, query);
    if (!run) {
      deps.log?.("loop-plus-invocation-diagnostic", {
        stage: "run", code: finalHandoff ? "terminal-produced-run-missing" : "unknown",
      });
      return { run: null, content: null };
    }
    const handoff = finalHandoff;
    const handoffContent = handoff && handoff.runId === run.id && handoff.sessionId === run.sessionId
      && handoff.taskId === query.taskId && handoff.round === query.round && handoff.role === "main"
      && query.role === "main" && handoff.attemptId === query.attemptId
      && handoff.content.trim().length > 0 ? handoff.content : null;
    const projectedContent = handoff || nativeFinalObserved ? null : selectLoopPlusInvocationAssistant(deps.getMessages(target), boundary, query, run);
    if (handoff && handoffContent === null) {
      deps.log?.("loop-plus-invocation-diagnostic", { stage: "handoff", code: "identity-rejected" });
    }
    if (handoffContent !== null) {
      deps.log?.("loop-plus-invocation-diagnostic", { stage: "projection", code: "authoritative-handoff-used" });
    } else if (run.status === "end" && projectedContent === null) {
      deps.log?.("loop-plus-invocation-diagnostic", { stage: "projection", code: "terminal-content-unknown" });
    }
    if (run.status !== "end") {
      deps.log?.("loop-plus-invocation-diagnostic", {
        stage: "run", code: run.status === "stopped" ? "cancelled" : "run-error-unknown",
      });
    }
    return { run, content: nativeFinalObserved ? handoffContent : handoff ? handoffContent : projectedContent };
  }

  async function runInvocation(
    promptInput: PromptRunInput,
    target: LoopPlusPromptTarget,
    role: "main" | "subtask",
    options: { isAborted: () => boolean; onStarted?: () => void; signal?: AbortSignal; lostInvocationSignal?: AbortSignal; firstMainExecution?: FirstLoopMainExecution;
      onObserve?: (read: () => ReturnType<typeof readInvocation>) => void },
    mainParent?: LoopTaskRecord,
  ): Promise<AttemptExecution> {
    const boundary = captureBoundary(target);
    const query: LoopPlusInvocationQuery = {
      taskId: promptInput.loopTaskId ?? "",
      round: promptInput.loopRound ?? 1,
      role,
      subtaskId: promptInput.loopSubtaskId,
      displayPrompt: promptInput.displayPrompt,
      attemptId: promptInput.loopAttemptId,
    };
    let completedRun: TaskRunRecord | null = null;
    let finalHandoff: LoopPlusFinalAssistantHandoff | null = null;
    let nativeFinalObserved = false;
    let nativeSubtaskFinalObserved = false;
    promptInput.loopPlusNativeFinalObserved = () => {
      if (!options.isAborted()) nativeFinalObserved = true;
    };
    if (role === "subtask") {
      promptInput.loopPlusNativeSubtaskFinalObserved = () => {
        if (!options.isAborted()) nativeSubtaskFinalObserved = true;
      };
    }
    if (role === "main" && promptInput.taskRole === "main" && promptInput.loopTaskId && !promptInput.loopAsk) {
      promptInput.loopPlusFinalAssistantHandoff = (value) => {
        if (options.isAborted() || value.taskId !== query.taskId || value.round !== query.round
          || value.role !== query.role || value.attemptId !== query.attemptId || !value.content.trim()) return;
        finalHandoff = value;
      };
    }
    const unsubscribe = deps.subscribeRunCompletion?.((run) => {
      if (isInvocationRun(run, boundary, { ...query, displayPrompt: promptInput.displayPrompt })) {
        completedRun = run;
      }
    });
    options.onObserve?.(() => readInvocation(target, boundary, promptInput, role, query.subtaskId, completedRun, finalHandoff, nativeFinalObserved));
    let removePreparationAbort: (() => void) | undefined;
    try {
      const task = mainParent ?? deps.readTask(promptInput.loopTaskId ?? "");
      if (options.firstMainExecution && (!task || hasRetiredDepartmentIdentity(task))) {
        throw new Error("原 Loop+ 执行归属已变化，任务未启动。");
      }
      if (options.firstMainExecution) {
        await waitForLoopInvocation(deps.runPrompt(promptInput, { ...options, targetTabId: target.tabId }), options.lostInvocationSignal);
      } else if (options.signal) {
        const signal = options.signal;
        signal.throwIfAborted();
        await waitForLoopInvocation(new Promise<void>((resolve, reject) => {
          const onAbort = (): void => { reject(signal.reason); };
          removePreparationAbort = () => signal.removeEventListener("abort", onAbort);
          signal.addEventListener("abort", onAbort, { once: true });
          // Preparation may outlive a closed tab. Its late return must still
          // observe isAborted before dispatching; an actual runner must settle.
          Promise.resolve().then(() => {
            signal.throwIfAborted();
            return deps.runPrompt(promptInput, {
              targetTabId: target.tabId,
              signal: options.signal,
              isAborted: options.isAborted,
              onStarted: () => {
                removePreparationAbort?.();
                options.onStarted?.();
              },
            });
          }).then(resolve, reject);
        }), options.lostInvocationSignal);
      } else {
        await waitForLoopInvocation(deps.runPrompt(promptInput, { ...options, targetTabId: target.tabId }), options.lostInvocationSignal);
      }
      return { thrown: false, error: null, completedRun, boundary, promptInput, target, finalHandoff, nativeFinalObserved, nativeSubtaskFinalObserved };
    } catch (error) {
      const errorCode = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "") : "";
      const diagnosticCode = options.isAborted() ? "cancelled"
        : error instanceof CodexUnexpectedTurnExitError ? "early-exit"
          : ["ECONNRESET", "EPIPE", "ETIMEDOUT"].includes(errorCode) ? "transport-interrupted" : "unknown";
      deps.log?.("loop-plus-invocation-diagnostic", {
        stage: "execution", code: diagnosticCode,
      });
      return { thrown: true, error, completedRun, boundary, promptInput, target, finalHandoff, nativeFinalObserved, nativeSubtaskFinalObserved };
    } finally {
      delete promptInput.loopPlusFinalAssistantHandoff;
      delete promptInput.loopPlusNativeFinalObserved;
      delete promptInput.loopPlusNativeSubtaskFinalObserved;
      removePreparationAbort?.();
      unsubscribe?.();
    }
  }

  function runMain(request: LoopPlusMainRequest): LoopPlusMainHandle {
    const trace = deps.createPerformanceTrace?.("loop_plus", request.target.cli, "main");
    const firstMainExecution = request.firstMainExecution;
    let aborted = false;
    let cancelled = false;
    const controller = new AbortController();
    let invocationStarted = false;
    let runnerActive = false;
    const lostInvocation = new AbortController();
    let interruptedNativeSessionId: string | undefined;
    let reviewPermit: NativeReviewPermit | undefined;
    if (firstMainExecution) firstMainExecution.claimed = true;
    const invocation = withLoopPlusMainAdmission(request.taskId, deps.readTask, controller.signal, async (task, admission) => {
      if ((!firstMainExecution && task.status !== "running") || task.workspaceKey !== deps.activeWorkspaceKey()
        || task.cli !== request.target.cli || !deps.isTaskCompatible(task, request.target)) {
        throw loopPlusMainFailure("LOOP_PLUS_PARENT_UNAVAILABLE");
      }
      const promptInput = promptForRole(
        request.taskId,
        "main",
        request.prompt,
        request.modelPrompt,
        request.target.cli,
        undefined, undefined, undefined, task,
      );
      if (!firstMainExecution) {
        promptInput.loopPlusMainAdmission = admission;
      }
      const observedMain = !firstMainExecution && promptInput.taskRole === "main" && !promptInput.loopSubtaskId
        && task?.schedulingMode === "event_driven"
        && request.target.cli === "codex";
      if (promptInput.taskRole === "main" && !promptInput.loopSubtaskId
        && task?.schedulingMode === "event_driven" && supportsLoopPlusCloneReview(request.target.cli)) {
        promptInput.loopPlusReviewBinding = true;
      }
      if (request.canSendAutoResumedMain && (!observedMain || !request.interruptedNativeSessionId)) return null;
      if (observedMain) {
        const canSend = request.canSendAutoResumedMain;
        const nativeSessionId = request.interruptedNativeSessionId;
        promptInput.loopPlusMainRuntime = {
          onUnexpectedExit: (threadId) => { if (!aborted) interruptedNativeSessionId = threadId; },
          recovery: canSend && nativeSessionId ? { target: { ...request.target }, nativeSessionId, canSend } : undefined,
        };
      }
      if (firstMainExecution?.prepareMain) {
        const prepare = firstMainExecution.prepareMain;
        firstMainExecution.prepareMain = async (task) => {
          const prepared = await prepare(task);
          return {
            ...prepared,
            afterSend: () => {
              promptInput.displayPrompt = prepared.displayPrompt;
              promptInput.modelPrompt = prepared.modelPrompt ?? prepared.displayPrompt;
              prepared.afterSend();
            },
          };
        };
      }
      const execution = await runInvocation(promptInput, request.target, "main", {
        isAborted: () => aborted || lostInvocation.signal.aborted,
        lostInvocationSignal: lostInvocation.signal,
        firstMainExecution,
        ...(firstMainExecution || request.canSendAutoResumedMain ? { signal: controller.signal } : {}),
        onStarted: () => {
          invocationStarted = true;
          runnerActive = true;
          deps.onMainActivityChange?.(request.taskId);
        },
      }, task);
      try {
        if (firstMainExecution && !firstMainExecution.admitted) {
          firstMainExecution.finishBeforeAdmission(aborted, execution.thrown ? execution.error : undefined);
          return null;
        }
        const invocation = readInvocation(request.target, execution.boundary, promptInput, "main", undefined, execution.completedRun, execution.finalHandoff, execution.nativeFinalObserved);
        cancelled = invocation.run?.status === "stopped";
        if (execution.thrown) {
          if (aborted || cancelled) {
            return null;
          }
          if (!(lostInvocation.signal.aborted && execution.error === lostInvocation.signal.reason
            && invocation.run?.status === "end" && invocation.content)) throw execution.error;
        }
        if (aborted || cancelled || interruptedNativeSessionId) return null;
        if (!invocation.run) throw loopPlusMainFailure(admission.hasOpened() || invocationStarted || execution.finalHandoff || execution.nativeFinalObserved
          ? "LOOP_PLUS_RUN_UNCONFIRMED" : "LOOP_PLUS_RUN_NOT_STARTED");
        if (invocation.run.status === "error") throw new Error(invocation.run.failureDetail || "本次主任务的 CLI 执行失败。");
        if (invocation.content === null) throw loopPlusMainFailure("LOOP_PLUS_FINAL_UNCONFIRMED");
        if (promptInput.loopPlusReviewBinding && deps.prepareReviewPermit && deps.cloneReview?.readEnabled() !== false) {
          const plan = task.loopPlusAcceptancePlan;
          const planId = plan?.id ?? LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID;
          const checks = plan?.checks ?? [];
          const original = livePrompts.get(task.id)?.loopPlusReviewScope;
          const scope = original?.planId === planId && original.checks.length === checks.length
            && original.checks.every((value, index) => checks[index] === value)
            ? original : captureReviewOutputScope(checks, planId);
          const diagnostics = new CloneReviewDiagnostics(deps.cloneReview?.diagnosticSink, task.id);
          const ref = loopPlusReviewTaskRef(invocation.run.id);
          const events = request.reviewPermitEventIds ?? [];
          let reason: NativeReviewPermit["reason"];
          let issue: IssueReviewPermit | undefined;
          const sessionId = invocation.run.sessionId;
          if (!execution.nativeFinalObserved) reason = "permit-native-final-missing";
          else if (execution.completedRun !== invocation.run) reason = "permit-native-run-missing";
          else if (!sessionId || request.target.sessionId && request.target.sessionId !== sessionId) reason = "permit-session-changed";
          else if (!scope) reason = "permit-plan-changed";
          else {
            try {
              issue = deps.prepareReviewPermit(task, { ...request.target, sessionId }, scope);
              reason = "deferred";
            } catch { reason = "permit-issue-failed"; }
          }
          if (!issue && reason !== "deferred") diagnostics.recordPermit(reason, ref, 0, events);
          reviewPermit = { ref, reason, issue };
        }
        if (controller.signal.aborted) return null;
        return invocation.content;
      } finally {
        runnerActive = false;
        if (invocationStarted && !firstMainExecution) {
          deps.onMainActivityChange?.(request.taskId);
        }
      }
    }).catch((error) => {
      if (aborted) return null;
      throw error;
    });
    const measuredInvocation = trace?.measure("main-turn", () => invocation,
      (result) => result === null ? (aborted || cancelled ? "stopped" : "failed") : "returned") ?? invocation;
    const promise = firstMainExecution ? measuredInvocation.catch(async (error) => {
      if (firstMainExecution.admitted) throw error;
      firstMainExecution.finishBeforeAdmission(aborted, error);
      return null;
    }).finally(async () => {
      if (invocationStarted) {
        try { deps.onMainActivityChange?.(request.taskId); } catch { /* Projection only. */ }
      }
    }) : measuredInvocation;
    trackExecution(request.taskId, promise);
    return {
      promise,
      getReviewPermit: () => reviewPermit,
      hasStarted: () => invocationStarted,
      reconcileInactiveRunner: () => {
        if (aborted || lostInvocation.signal.aborted || !runnerActive || (firstMainExecution && !firstMainExecution.admitted)) return;
        if (deps.isInvocationActive?.(request.target.tabId) === false) {
          lostInvocation.abort(new Error("五分钟巡检确认主任务 Tab 已结束，结束通知尚未送达。"));
        }
      },
      wasCancelled: () => aborted || cancelled,
      wasUnexpectedlyInterrupted: () => !aborted && interruptedNativeSessionId !== undefined,
      getInterruptedNativeSessionId: () => aborted ? undefined : interruptedNativeSessionId,
      abort: () => {
        if (aborted) {
          return;
        }
        aborted = true;
        controller.abort();
        if (runnerActive) {
          if (deps.isInvocationActive?.(request.target.tabId) === false) lostInvocation.abort();
          else deps.cancelInvocation(request.target.tabId);
        }
      },
    };
  }

  function startAttempt(request: LoopPlusAttemptRequest, confirmedParent?: LoopTaskRecord): LoopPlusAttemptHandle {
    const attemptKey = JSON.stringify([request.taskId, request.attemptId]);
    const existingHandle = attemptHandles.get(attemptKey);
    if (existingHandle) {
      if (existingHandle.subtaskId !== request.subtaskId) throw new Error("Attempt identity conflict");
      return existingHandle.handle;
    }
    const task = confirmedParent?.id === request.taskId ? confirmedParent : deps.readTask(request.taskId);
    const configId = request.execution?.configId ?? deps.getActiveConfigIdForCli?.(request.targetCli) ?? null;
    const ownContinuation = request.resumeAttempt
      ? resolveLoopSubtaskSession(task ?? { subTasks: [] }, { id: request.subtaskId }, request.targetCli, configId) : null;
    const continuation = ownContinuation && task?.subTasks.find(item => item.id === request.subtaskId)?.executionSession ? ownContinuation
      : resolveLoopSubtaskSession(task ?? { subTasks: [] }, { id: request.subtaskId, continueFromSubtaskId: request.continueFromSubtaskId }, request.targetCli, configId);
    const grokExecutionRootId = request.targetCli === "grok"
      ? continuation.sessionId ? continuation.grokExecutionRootId ?? randomUUID() : randomUUID()
      : undefined;
    let grokExecutionCwd = continuation.grokExecutionCwd;
    const trace = deps.createPerformanceTrace?.("loop_plus", request.targetCli, "subtask");
    const finishAttempt = trace?.start("attempt");
    const attemptStartedAt = performance.now();
    const startupStartedAt = now();
    const hostCpuAtStart = process.cpuUsage();
    let stage: LoopPlusInteractiveStartupStage | "admission" | "session-lock" | "prepare-prompt" | "prompt-dispatch" | "runner-dispatch" = "admission";
    let stageStartedAt = attemptStartedAt;
    function markStage(next: typeof stage): void {
      stage = next;
      stageStartedAt = performance.now();
    }
    let subtaskTarget = deps.acquireAttemptExecution || request.claimExecution ? null : createTarget();
    deps.log?.("loop-subtask-session-selection", { taskId: request.taskId, subtaskId: request.subtaskId, sourceSubtaskId: continuation.sourceSubtaskId, reused: Boolean(continuation.sessionId), reason: continuation.reason });
    let aborted = false;
    const controller = new AbortController();
    let invocationStarted = false;
    let invocationStartedAt: number | null = null;
    let interactivePreparationDeadline: number | undefined;
    let preparationExitStatus: "error" | "stopped" = "error";
    let closeTabAfterAbort = false;
    const lostInvocationAbort = new AbortController();
    let settled = false;
    let cleanupFailure: unknown;
    let finishStartup!: () => void;
    const startupFinished = new Promise<void>((resolve) => { finishStartup = resolve; });
    let receivedReply = false;
    function observeAssistantReply(text: string): void {
      if (receivedReply || aborted || settled || !text.trim()) return;
      receivedReply = true;
      finishStartup();
      try {
        deps.log?.("loop-plus-subtask-first-reply", {
          taskId: request.taskId, subtaskId: request.subtaskId, attemptId: request.attemptId, tabId: subtaskTarget?.tabId,
        });
      } catch {
        // Logging must not interrupt the CLI's assistant-output callback.
      }
    }
    let cleanupFailed = false;
    let resolveCleaned!: () => void;
    let rejectCleaned!: (error: unknown) => void;
    const cleaned = new Promise<void>((resolve, reject) => { resolveCleaned = resolve; rejectCleaned = reject; });
    // Observation is independent from the business outcome and may reject before a recovery subscriber exists.
    void cleaned.catch(() => undefined);
    function failCleanup(error: unknown): void { cleanupFailed = true; cleanupFailure = error; }
    let invocationOutcome: LoopPlusAttemptResult["outcome"] | undefined;
    let invocationFinished = false;
    let readInvocationEvidence: (() => ReturnType<typeof readInvocation>) | undefined;
    let tabClosePromise: Promise<void> | null = null;
    let preparedClose: (() => Promise<void>) | undefined;
    let preparedCompletedClose: (() => Promise<void>) | undefined;
    const closeTab = (reason: "completed" | "main-abort"): Promise<void> => {
      if (!subtaskTarget) {
        return Promise.resolve();
      }
      if (!tabClosePromise) {
        const closePromise = closeLoopPlusSubtaskTab(
          deps, request, subtaskTarget.tabId, reason,
          reason === "completed" ? preparedCompletedClose : preparedClose,
        );
        tabClosePromise = closePromise;
        attemptTabs.set(attemptKey, { taskId: request.taskId, subtaskId: request.subtaskId,
          tabId: subtaskTarget.tabId, cleanupPending: true });
        void closePromise.then(() => {
          if (attemptTabs.get(attemptKey)?.tabId === subtaskTarget?.tabId) attemptTabs.delete(attemptKey);
        }, () => {
          if (tabClosePromise === closePromise) tabClosePromise = null;
        });
      }
      return tabClosePromise;
    };
    const promise = (async (): Promise<LoopPlusAttemptResult> => {
      let lease: LoopPlusAttemptExecutionLease | null | undefined;
      let result: LoopPlusAttemptResult = { outcome: "stopped", detail: "stopped" };
      try {
        const admissionConfigured = Boolean(deps.acquireAttemptExecution);
        const acquire = () => admissionConfigured ? acquireExecution() : Promise.resolve(null);
        lease = trace && admissionConfigured
          ? await trace.measure("attempt-admission", acquire, (value) => value === null ? (aborted ? "stopped" : "denied") : "returned")
          : await acquire();
        if (!aborted && (!deps.acquireAttemptExecution || lease !== null)) {
          if (request.claimExecution && !await request.claimExecution(controller.signal)) {
            return { outcome: "stopped", detail: "启动预留待核对", reservationUnconfirmed: true };
          }
          if (controller.signal.aborted) return { outcome: "stopped", detail: "stopped" };
          subtaskTarget ??= createTarget();
          markStage("session-lock");
          const execute = () => withLoopSubtaskSession(request.targetCli, continuation.sessionId, runStartedAttempt, {
            taskId: request.taskId, subtaskId: request.subtaskId, sourceSubtaskId: continuation.sourceSubtaskId, signal: controller.signal,
          });
          result = trace
            ? await trace.measure("attempt-execution", execute, (value) => value.outcome)
            : await execute();
          if (result.outcome === "completed") {
            const expectedTabContext = { taskId: request.taskId, subtaskId: request.subtaskId,
              round: request.round, attemptId: request.attemptId };
            try { preparedClose = deps.prepareSubtaskTabClose?.(subtaskTarget.tabId); }
            catch (error) { preparedClose = async () => { throw error; }; }
            try {
              preparedCompletedClose = deps.prepareSubtaskTabClose?.(subtaskTarget.tabId, {
                completed: true,
                expected: expectedTabContext,
              });
            }
            catch (error) { preparedCompletedClose = async () => { throw error; }; }
          }
        }
      } catch (error) {
        result = aborted ? { outcome: "stopped", detail: "stopped" } : { outcome: "failed", detail: errorDetail(error) };
      } finally {
        const finishCleanup = trace?.start("attempt-cleanup");
        if (!invocationStarted && subtaskTarget) {
          deps.onSubtaskPreparationFailed?.(subtaskTarget.tabId, preparationExitStatus);
        }
        try {
          if (!cleanupFailed && closeTabAfterAbort) {
            await closeTab(closeTabAfterAbort ? "main-abort" : "completed");
          }
        } catch (error) { failCleanup(error); }
        if (cleanupFailed) {
          rejectCleaned(cleanupFailure);
        } else {
          try { lease?.release(); resolveCleaned(); }
          catch (error) {
            rejectCleaned(error);
            result = { outcome: "failed", detail: [result.detail, `执行准入租约释放失败：${errorDetail(error)}`].filter(Boolean).join("\n") };
          }

        }
        if (cleanupFailed) {
          let releaseDetail: string | undefined;
          try { lease?.release(); } catch (error) {
            observeLateFailure("loop-attempt-lease-release-failed", error);
            releaseDetail = `执行准入租约释放失败：${errorDetail(error)}`;
          }
          if (result.outcome === "failed" || releaseDetail !== undefined) {
            result = { outcome: "failed", detail: [result.detail, `执行清理未核验：${errorDetail(cleanupFailure)}`, releaseDetail]
              .filter(Boolean).join("\n") };
          }
        }
        settled = true;
        finishCleanup?.(cleanupFailed ? "failed" : "completed");
      }
      return result;
    })();
    void promise.then(finishStartup, finishStartup);
    void promise.then((value) => {
      if (invocationOutcome !== value.outcome) {
        deps.log?.("loop-plus-subtask-terminal", {
          taskId: request.taskId, subtaskId: request.subtaskId, attemptId: request.attemptId, round: request.round,
          tabId: subtaskTarget?.tabId, stage, outcome: value.outcome, aborted,
          reason: cleanupFailed ? "cleanup-failed" : value.reservationUnconfirmed ? "reservation-unconfirmed" : "no-invocation-result",
        });
      }
      finishAttempt?.(value.outcome);
    }, () => finishAttempt?.("threw"));
    const handle: LoopPlusAttemptHandle = {
      startupFinished,
      promise,
      isActive: () => {
        if (settled) return false;
        if (!invocationFinished && interactivePreparationDeadline !== undefined) return now() < interactivePreparationDeadline;
        if (!invocationStarted) return now() < startupStartedAt + LOOP_WAIT_WATCHDOG_INTERVAL_MS;
        if (invocationFinished || !subtaskTarget) return false;
        if (deps.isInvocationActive?.(subtaskTarget.tabId) !== false) return true;
        return invocationStartedAt === null || now() < invocationStartedAt + LOOP_WAIT_WATCHDOG_INTERVAL_MS;
      },
      readLostDiagnostics: () => {
        const time = performance.now();
        const cpu = process.cpuUsage(hostCpuAtStart);
        return {
          tabId: subtaskTarget?.tabId, stage, attemptElapsedMs: Math.round(time - attemptStartedAt),
          stageElapsedMs: Math.round(time - stageStartedAt),
          hostCpuMs: Math.round((cpu.user + cpu.system) / 1000),
        };
      },
      readLostOutcome: () => {
        const evidence = readInvocationEvidence?.();
        const resolved = resolveLoopPlusAttemptOutcome({
          terminationKnown: false,
          runStatus: evidence?.run?.status,
          hasFinalResponse: Boolean(evidence?.content?.trim()),
          finalResponse: evidence?.content ?? null,
          failureDetail: evidence?.run?.failureDetail,
        });
        if (resolved.outcome !== "unconfirmed") return { outcome: resolved.outcome, detail: resolved.detail };
        if (!invocationStarted && !invocationFinished && interactivePreparationDeadline !== undefined) {
          if (aborted && preparationExitStatus === "stopped") return { outcome: "stopped", detail: "stopped" };
          if (now() >= interactivePreparationDeadline) {
            return { outcome: "failed", detail: `子任务启动准备超时，阶段 ${stage} 已五分钟没有进展，执行者尚未登记。` };
          }
        }
        return undefined;
      },
      onCompleted: async () => {
        try { await closeTab("completed"); }
        catch { /* Ordinary transcript cleanup is best effort after the report. */ }
      },
      abort: (options) => {
        if (invocationStarted && !invocationFinished && subtaskTarget && deps.isInvocationActive?.(subtaskTarget.tabId) === false) {
          lostInvocationAbort.abort();
        }
        closeTabAfterAbort ||= options?.closeTab === true;
        if (aborted) {
          if (settled && closeTabAfterAbort) {
            void closeTab("main-abort").catch((error) => observeLateFailure("loop-attempt-late-tab-close-failed", error));
          }
          return;
        }
        if (invocationStarted && !invocationFinished) {
          try { persistSession(); } catch (error) { failCleanup(error); }
        }
        preparationExitStatus = options?.preparationFailed ? "error" : "stopped";
        aborted = true;
        controller.abort();
        finishStartup();
        if (invocationStarted && !invocationFinished && subtaskTarget) {
          deps.cancelInvocation(subtaskTarget.tabId);
        }

        if (settled && closeTabAfterAbort) {
          void closeTab("main-abort").catch((error) => observeLateFailure("loop-attempt-late-tab-close-failed", error));
        }
      },
    };
    attemptHandles.set(attemptKey, { subtaskId: request.subtaskId, handle, done: cleaned });
    trackExecution(request.taskId, promise);
    const removeHandle = () => {
      if (!cleanupFailed && attemptHandles.get(attemptKey)?.handle === handle) {
        attemptHandles.delete(attemptKey);
        const tab = attemptTabs.get(attemptKey);
        if (tab && tab.tabId === subtaskTarget?.tabId && !tab.cleanupPending) attemptTabs.delete(attemptKey);
      }
    };
    void promise.then(removeHandle, removeHandle);
    return handle;

    function createTarget(): LoopPlusPromptTarget {
      const siblingAttemptOwnsTab = [...attemptTabs.entries()].some(([key, attempt]) => key !== attemptKey
        && attempt.taskId === request.taskId && attempt.subtaskId === request.subtaskId);
      const target = deps.createSubtaskTarget(request.targetCli, {
        sessionId: continuation.sessionId,
        loopTaskId: request.taskId,
        loopSubtaskId: request.subtaskId,
        reuseExistingTab: Boolean(continuation.sessionId) && !siblingAttemptOwnsTab,
      });
      attemptTabs.set(attemptKey, { taskId: request.taskId, subtaskId: request.subtaskId, tabId: target.tabId });
      deps.log?.("loop-plus-subtask-tab-bound", {
        taskId: request.taskId, subtaskId: request.subtaskId, attemptId: request.attemptId,
        tabId: target.tabId, cli: request.targetCli, pid: process.pid, openTabCount: deps.getOpenTabCount?.(),
      });
      return target;
    }

    function observeLateFailure(kind: string, error: unknown): void {
      const detail = { taskId: request.taskId, attemptId: request.attemptId, error: errorDetail(error) };
      try {
        if (deps.log) {
          deps.log(kind, detail);
          return;
        }
      } catch (loggingError) {
        void logError("loop-attempt-admission-log-failed", {
          taskId: request.taskId,
          attemptId: request.attemptId,
          error: errorDetail(loggingError),
        }).catch(() => undefined);
        return;
      }
      void logError(kind, detail).catch(() => undefined);
    }

    function acquireExecution(): Promise<LoopPlusAttemptExecutionLease | null | undefined> {
      const acquisition = deps.acquireAttemptExecution ? deps.acquireAttemptExecution(request, controller.signal) : Promise.resolve(null);
      return new Promise((resolve, reject) => {
        const onAbort = (): void => { resolve(null); };
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) {
          onAbort();
        }
        void acquisition.then((lease) => {
          controller.signal.removeEventListener("abort", onAbort);
          if (controller.signal.aborted) {
            try {
              lease?.release();
            } catch (error) {
              observeLateFailure("loop-attempt-late-lease-release-failed", error);
            }
            resolve(null);
          } else {
            resolve(lease);
          }
        }, (error: unknown) => {
          controller.signal.removeEventListener("abort", onAbort);
          if (controller.signal.aborted) {
            observeLateFailure("loop-attempt-cancelled-admission-failed", error);
          }
          reject(error);
        });
      });
    }

    function persistSession(sessionId = subtaskTarget ? deps.resolveSessionId(subtaskTarget) : null): void {
      const latest = deps.readTask(request.taskId);
      if (!sessionId || !latest) {
        return;
      }
      if (task && !sameLoopPlusMainParent(task, latest)) return;
      if (latest.loopPlus && !createLoopPlusScheduler({ snapshot: latest.loopPlus }).snapshot().running
        .some(attempt => attempt.subtaskId === request.subtaskId && attempt.attemptId === request.attemptId)) return;
      const recorded = latest.subTasks.find((item) => item.id === request.subtaskId)?.executionSession;
      const recordedConfigId = recorded?.cli === request.targetCli && recorded.sessionId === sessionId ? recorded.configId : configId;
      const patch = { subTasks: bindLoopSubtaskSession(latest.subTasks, request.subtaskId, {
        cli: request.targetCli, sessionId, configId: recordedConfigId,
        ...(grokExecutionRootId ? { grokExecutionRootId } : {}),
        ...(grokExecutionCwd ? { grokExecutionCwd } : {}),
      }) };
      if (deps.commitOrdinaryRun) {
        const saved = deps.commitOrdinaryRun(latest, patch, latest.status === "running" || latest.status === "completed" ? undefined : latest.status);
        if (!saved) throw new Error("子任务会话绑定未能提交，保留原任务等待恢复。");
      } else deps.updateTask(latest.id, patch);
    }

    async function runStartedAttempt(): Promise<LoopPlusAttemptResult> {
      markStage("prepare-prompt");
      const target = subtaskTarget;
      if (aborted || !target) {
        return { outcome: "stopped", detail: "stopped" };
      }
      let grokResumeSessionId = continuation.sessionId;
      let grokRecoveredLegacySessionId: string | undefined;
      let grokLegacySessionFallbackFromSessionId: string | undefined;
      if (request.targetCli === "grok" && continuation.sessionId && !continuation.grokExecutionRootId && !grokExecutionCwd) {
        grokExecutionCwd = (await deps.findLegacyGrokExecutionCwd?.(continuation.sessionId)) ?? undefined;
        if (grokExecutionCwd) {
          grokRecoveredLegacySessionId = continuation.sessionId;
        } else {
          grokResumeSessionId = null;
          grokLegacySessionFallbackFromSessionId = continuation.sessionId;
          deps.log?.("loop-subtask-grok-legacy-session-unavailable", {
            taskId: request.taskId, subtaskId: request.subtaskId, sourceSubtaskId: continuation.sourceSubtaskId,
          });
        }
      }
      let executionFailure: unknown;
      const rootResult = await withLoopPlusExecutionRoot(
        () => {
          let root: ReturnType<LoopPlusRuntimeAdapterDeps["createExecutionRoot"]>;
          try { root = deps.createExecutionRoot(grokExecutionRootId, false, grokExecutionCwd); }
          catch (error) {
            if ((error as { cleanupResult?: LoopSubtaskCleanupResult })?.cleanupResult?.ok === false) failCleanup(error);
            throw error;
          }
          return {
            cwd: root?.cwd,
            workspaceCwd: root?.workspaceCwd,
            isolateProjectInstructions: root?.isolateProjectInstructions ?? Boolean(root),
            dispose: async () => {
              try {
                const disposed = await root?.dispose();
                if (disposed?.ok === false) throw new Error(disposed.reason);
                return disposed;
              } catch (error) { failCleanup(error); throw error; }
            },
          };
        },
        async (executionRoot): Promise<AttemptExecution> => {
          try {
            const resumedSessionId = request.targetCli === "grok" ? grokResumeSessionId : continuation.sessionId;
            const promptInput = promptForRole(
              request.taskId,
              "subtask",
              request.prompt,
              (resumedSessionId ? undefined : request.freshSessionModelPrompt) ?? request.modelPrompt,
              request.targetCli,
              request.execution?.role,
              request.execution,
              request.attemptId,
            );
            if (grokResumeSessionId) {
              promptInput.modelPrompt += "\n本次续接此前子任务会话。只完成本轮新指令并写入本轮沟通文件，不重复旧任务；执行目录以本轮宿主提供的 cwd 为准，不继续使用历史临时目录。";
            }
            if (configId) {
              promptInput.loopSubtaskConfigId = configId;
            }
            promptInput.loopRound = request.round;
            promptInput.loopSubtaskId = request.subtaskId;
            const root = executionRoot;
            promptInput.executionCwd = root?.cwd;
            if (request.writeFiles.length && root?.workspaceCwd && root.workspaceCwd !== root.cwd) {
              promptInput.modelPrompt += `\n本轮 writeFiles 的交付根目录是 ${JSON.stringify(root.workspaceCwd)}。请以该目录为基准创建、修改和验证声明的文件。CLI 的临时启动目录仅映射了启动时已有的条目。`;
            }
            promptInput.isolateProjectInstructions = root && "isolateProjectInstructions" in root
              ? root.isolateProjectInstructions
              : Boolean(root);
            if (grokExecutionRootId) {
              if (!root?.cwd) throw new Error("Grok 子任务缺少隔离执行目录。");
              promptInput.grokLoopExecutionRootId = grokExecutionRootId;
              promptInput.grokLoopExecutionCwd = grokExecutionCwd;
              promptInput.grokLoopResumeSessionId = grokResumeSessionId;
              if (grokRecoveredLegacySessionId) promptInput.grokLoopRecoveredLegacySessionId = grokRecoveredLegacySessionId;
              if (grokLegacySessionFallbackFromSessionId) {
                promptInput.grokLoopLegacySessionFallbackFromSessionId = grokLegacySessionFallbackFromSessionId;
                const compatibilityNotice = "【升级兼容】旧版 Grok CLI 会话仍保留，但未能安全找回原执行目录。本轮将使用新会话继续；请以本轮指令和工作区实际状态为准，不要假定已继承旧对话，若缺少必要上下文请先说明。\n\n";
                promptInput.displayPrompt = compatibilityNotice + promptInput.displayPrompt;
                promptInput.modelPrompt = compatibilityNotice + promptInput.modelPrompt;
              }
            }
            try {
              markStage("prompt-dispatch");
              promptInput.onLoopPlusInteractiveStage = (next) => {
                if (next === stage || aborted) return;
                markStage(next);
                interactivePreparationDeadline = next === "run-registered" ? undefined : now() + LOOP_WAIT_WATCHDOG_INTERVAL_MS;
              };
              promptInput.onLoopPlusAssistantReply = observeAssistantReply;
              const execution = await runInvocation(promptInput, target, "subtask", {
                isAborted: () => aborted,
                signal: controller.signal,
                lostInvocationSignal: lostInvocationAbort.signal,
                onObserve: (read) => { readInvocationEvidence = read; },
                onStarted: () => {
                  invocationStarted = true;
                  invocationStartedAt ??= now();
                  markStage("runner-dispatch");
                },
              });
              if (execution.thrown) executionFailure = execution.error;
              return execution;
            } finally {
              invocationFinished = true;
            }
          } catch (error) { executionFailure = error; throw error; }
        },
      ).catch((error: unknown) => ({ ok: false as const, error }));
      const rootCleanupError = "cleanupError" in rootResult ? rootResult.cleanupError : undefined;
      if (rootCleanupError !== undefined) {
        failCleanup(rootCleanupError);
        deps.log?.("loop-plus-execution-root-cleanup-failed", {
          taskId: request.taskId,
          subtaskId: request.subtaskId,
          attemptId: request.attemptId,
          error: errorDetail(rootCleanupError),
        });
      }
      if (!rootResult.ok) {
        return { outcome: "failed", detail: [...new Set([executionFailure, rootResult.error].filter((error) => error !== undefined)
          .map((error) => describeLoopSubtaskError(getErrorInfo(error))).filter(Boolean))].join("\n") };
      }
      const invocation = readInvocation(
        rootResult.value.target,
        rootResult.value.boundary,
        rootResult.value.promptInput,
        "subtask",
        request.subtaskId,
        rootResult.value.completedRun,
        rootResult.value.finalHandoff,
        rootResult.value.nativeFinalObserved,
      );
      if (invocation.content?.trim()) observeAssistantReply(invocation.content);
      if (!aborted) {
        persistSession();
      }
      const outcome = resolveAttemptOutcome({
        aborted,
        thrown: rootResult.value.thrown,
        run: invocation.run,
        hasFinalResponse: Boolean(invocation.content?.trim()),
      });
      invocationOutcome = outcome;
      deps.log?.("loop-plus-subtask-terminal", {
        taskId: request.taskId, subtaskId: request.subtaskId, attemptId: request.attemptId, round: request.round,
        tabId: rootResult.value.target.tabId, sessionId: invocation.run?.sessionId, runId: invocation.run?.id,
        runStatus: invocation.run?.status ?? "missing", hasFinalResponse: Boolean(invocation.content?.trim()),
        nativeFinal: rootResult.value.nativeSubtaskFinalObserved === true, thrown: rootResult.value.thrown, aborted, outcome,
      });
      if (outcome === "completed") {
        if (rootResult.value.nativeSubtaskFinalObserved && rootResult.value.completedRun
          && invocation.run === rootResult.value.completedRun) {
          deps.observeNativeCloneReviewCompletion?.(request, rootResult.value.completedRun);
        }
        return { outcome, detail: invocation.content };
      }
      if (outcome === "stopped") {
        return {
          outcome,
          detail: rootResult.value.thrown ? errorDetail(rootResult.value.error) : "stopped",
        };
      }
      return {
        outcome,
        detail: (!invocation.content?.trim() && invocation.run?.status === "end"
          ? "任务中断，等待主任务重新派发。"
          : undefined)
          ?? (rootResult.value.thrown ? describeLoopSubtaskError(getErrorInfo(rootResult.value.error)) : undefined)
          ?? invocation.run?.failureDetail
          ?? (invocation.run ? "CLI 调用失败，未捕获具体错误。" : "未找到本次 CLI 调用的终态。"),
      };
    }
  }

  function revealStandaloneGroupChat(taskId: string): void {
    const task = deps.readTask(taskId);
    if (task && !hasRetiredLoopPlusIdentity(task)) {
      deps.revealClarification?.(taskId);
    }
  }

  function readPersistedAttemptOutcome(task: LoopTaskRecord, subtaskId: string, attemptId: string) {
    const subtask = task.subTasks.find(item => item.id === subtaskId);
    const binding = subtask?.executionSession;
    const runs = deps.readRuns().filter(run => run.loopTaskId === task.id && run.taskRole === "subtask"
      && run.loopSubtaskId === subtaskId && run.loopAttemptId === attemptId && run.loopRound === 1
      && (!binding || run.cli === binding.cli && run.sessionId === binding.sessionId)
      && (subtask?.lastStartedAt === undefined || run.startedAt >= subtask.lastStartedAt));
    const latest = runs.reduce<TaskRunRecord | null>((found, run) => !found || run.startedAt > found.startedAt ? run : found, null);
    if (!latest || !hasUsableInvocationWindow(latest)
      || runs.some(run => run !== latest && run.startedAt === latest.startedAt && run.id !== latest.id)) return null;
    const content = latest.sessionId ? selectLoopPlusContinuationDetail(deps.getMessages({
      tabId: "", cli: latest.cli, sessionId: latest.sessionId, loopTaskId: task.id, loopSubtaskId: subtaskId,
    }), latest, { taskId: task.id, subtaskId, attemptId, role: "subtask", round: 1 }) : null;
    const outcome = resolveLoopPlusAttemptOutcome({ terminationKnown: false, runStatus: latest.status,
      hasFinalResponse: latest.loopPlusNativeFinal === true || Boolean(content?.trim()),
      finalResponse: content, failureDetail: latest.status === "error" ? latest.failureDetail : undefined });
    return outcome.outcome === "unconfirmed" ? null : { outcome: outcome.outcome, detail: outcome.detail };
  }

  function host(): ReturnType<typeof createLoopPlusOrchestrationHost> {
    if (!hostInstance) {
      hostInstance = createLoopPlusOrchestrationHost({
        cloneReview: deps.cloneReview && bindLoopPlusCloneReviewRuntime(deps.cloneReview),
        onParallelReviewActivityChange: deps.onMainActivityChange,
        onProgressChange: deps.onMainActivityChange,
        maxConcurrency: deps.maxConcurrency,
        loadedExtensionInstallPath: deps.loadedExtensionInstallPath,
        decisionSubtaskMax: deps.decisionSubtaskMax,
        delay: deps.delay,
        now,
        getOpenTabCount: deps.getOpenTabCount,
        hasActiveSubtasks: deps.hasActiveSubtasks,
        hasActiveSubtask: deps.hasActiveSubtask,
        hasRunningSubtaskTab: deps.hasRunningSubtaskTab,
        deliverOrphanNotice: deps.deliverOrphanNotice,
        readTask: deps.readTask,
        activeWorkspaceKey: deps.activeWorkspaceKey,
        readMainRecoveryTask: deps.readMainRecoveryTask,
        durableWake: deps.durableWake,
        canAutoResumeMain: deps.canAutoResumeMain,
        createTask: (input) => {
          deps.assertNewTaskModeAvailable();
          const task = deps.createTask(input);
          rememberRunInput(task.id, input.prompt);
          return deps.readTask(task.id) ?? task;
        },
        updateTask: (taskId, patch) => deps.updateTask(taskId, patch),
        commitOrdinaryRun: deps.commitOrdinaryRun,
        commitConfigLockResume: deps.commitConfigLockResume,
        appendMessage: deps.appendHostMessage,
        removeClarificationResponse: deps.removeClarificationResponse,
        replaceDecisionReceipt: deps.replaceDecisionReceipt,
        appendCompletionMessages: deps.appendCompletionMessages,
        onTaskCompleted: deps.onTaskCompleted,
        appendSubtaskChat: deps.appendSubtaskChat,
        writeReviewReport: deps.writeReviewReport,
        appendAcceptancePlanChat: deps.appendAcceptancePlanChat,
        appendMainRetryChat: deps.appendMainRetryChat,
        appendSupplementalRequirementToCommunication: deps.appendSupplementalRequirementToCommunication,
        recordPause: deps.recordPause,
        runMain,
        readPersistedAttemptOutcome,
        startAttempt,
        closeSubtaskTabs: deps.closeSubtaskTabs,
        prepareCommunication: deps.prepareCommunication,
        recordAttempt: (input) => {
          if (!input.communicationFile) {
            return;
          }
          deps.appendAttemptReport(input.communicationFile, [
            "",
            "## Attempt result",
            `- attempt: ${input.attemptId}`,
            `- outcome: ${input.outcome}`,
            input.detail ?? "",
            "",
          ].join("\n"));
        },
        log: deps.log,
        logRecoveryDiagnostic: deps.logRecoveryDiagnostic,
        revealClarification: revealStandaloneGroupChat,
        recordInteractionHistory: deps.recordInteractionHistory,
        waitForClarification: deps.waitForClarification,
      });
    }
    return hostInstance;
  }

  async function runEventDriven(
    input: PromptRunInput,
    options: LoopPlusAdapterRunOptions & { configLockRecovery?: ConfigLockResumeRequest } = {},
    target: LoopPlusPromptTarget,
    onTaskOwnershipAcquired?: (taskId: string, target: LoopPlusPromptTarget) => void | Promise<void>,
  ): Promise<boolean> {
    const resumeTaskId = typeof options.resumeTaskId === "string" && options.resumeTaskId.trim()
      ? options.resumeTaskId.trim()
      : null;
    const resumeRequested = options.resumeRequested === true;
    const preserveLoopOrigin = options.preserveLoopOrigin === true;
    let existing = resumeTaskId ? deps.readTask(resumeTaskId, { skipLegacyMigration: true }) : null;
    const recovery = options.configLockRecovery;
    if (hasRetiredDepartmentIdentity(existing)) {
      if (recovery) throw new Error(recovery.unavailableMessage);
      deps.appendRefusal(target, "retired-task");
      return true;
    }
    const originalConfigId = existing?.originProfile?.configId;
    if (existing && hasRetiredLoopPlusIdentity(existing)) {
      if (recovery) throw new Error(recovery.unavailableMessage);
      deps.appendRefusal(target, "original-unavailable");
      return true;
    }
    if (recovery && (!existing || !resumeRequested || !preserveLoopOrigin
      || existing.schedulingMode !== "event_driven" || target.cli !== "codex" || !originalConfigId
      || !recovery.isTargetCurrent())) {
      throw new Error(recovery.unavailableMessage);
    }
    if (resolveLoopPlusEntry(existing, options.schedulingMode) !== "event_driven") {
      return false;
    }
    if (deps.isSubtaskConversation(target)) {
      if (recovery) throw new Error(recovery.unavailableMessage);
      deps.appendRefusal(target, "nested");
      return true;
    }
    const targetSessionId = deps.resolveSessionId(target);
    if (existing && shouldBindLoopPlusResumeTarget({
      resumeRequested,
      preserveLoopOrigin,
      sameWorkspace: existing.workspaceKey === deps.activeWorkspaceKey(),
      runtimeTargetDiffers: existing.cli !== target.cli || existing.sessionId !== targetSessionId,
    })) {
      const taskId = existing.id;
      if (deps.durableWake && !deps.durableWake.acquire(taskId)) throw new Error("另一个扩展窗口正在调度此 Loop+ 主任务。");
      try { existing = deps.bindResumeTarget(taskId, target.cli, targetSessionId) ?? existing; }
      finally { if (!host().hasController(taskId)) deps.durableWake?.release(taskId); }
    }
    const refusal = loopPlusResumeRefusal({
      hasExistingTask: Boolean(existing),
      resumeRequested,
      preserveLoopOrigin,
      compatible: existing ? deps.isTaskCompatible(existing, target) : false,
    });
    if (refusal) {
      if (recovery) throw new Error(recovery.unavailableMessage);
      deps.appendRefusal(target, refusal);
      return true;
    }
    const firstMainExecution = recovery && originalConfigId
      ? new FirstLoopMainExecution(target, originalConfigId, recovery.isTargetCurrent, recovery.unavailableMessage, recovery.codexConfigEvidence)
      : undefined;
    let result: ReturnType<ReturnType<typeof host>["tryRun"]>;
    if (recovery && firstMainExecution) {
      const verify = (preparing?: FirstLoopMainExecution) => {
        const original = recovery.readTask();
        if (!original || hasRetiredDepartmentIdentity(original) || original.id !== resumeTaskId || original.workspaceKey !== deps.activeWorkspaceKey()
          || original.cli !== target.cli || !targetSessionId || original.sessionId !== targetSessionId
          || original.originProfile?.configId !== firstMainExecution.configId || !recovery.isTargetCurrent()
          || (executions.get(original.id)?.size ?? 0) > (preparing ? 1 : 0)
          || !host().canAdmitConfigLockResume(original, preparing)) throw new Error(recovery.unavailableMessage);
        return original;
      };
      existing = verify();
      firstMainExecution.readResumeTask = () => verify(firstMainExecution);
      firstMainExecution.resumeRequirements = (task) => continueRequirements(task, input);
    }
    if (existing && resumeRequested && !firstMainExecution) {
      rememberLivePrompt(existing.id, input);
    }
    result = host().tryRun({
      displayPrompt: input.displayPrompt,
      modelPrompt: input.modelPrompt,
      ...(input.loopPlusAcceptancePlan ? { loopPlusAcceptancePlan: input.loopPlusAcceptancePlan } : {}),
      model: input.model,
      loopMainModel: input.loopMainModel,
      loopSubtaskModel: input.loopSubtaskModel,
      loopSubtaskCli: input.loopSubtaskCli,
      loopSubtaskConfigId: input.loopSubtaskConfigId,
      loopMainThinkingMode: input.loopMainThinkingMode,
      loopSubtaskThinkingMode: input.loopSubtaskThinkingMode,
      loopSubtaskFrontendCli: input.loopSubtaskFrontendCli,
      loopSubtaskFrontendConfigId: input.loopSubtaskFrontendConfigId,
      loopSubtaskFrontendModel: input.loopSubtaskFrontendModel,
      loopSubtaskFrontendThinkingMode: input.loopSubtaskFrontendThinkingMode,
      loopSubtaskFullstackCli: input.loopSubtaskFullstackCli,
      loopSubtaskFullstackConfigId: input.loopSubtaskFullstackConfigId,
      loopSubtaskFullstackModel: input.loopSubtaskFullstackModel,
      loopSubtaskFullstackThinkingMode: input.loopSubtaskFullstackThinkingMode,
      loopSubtaskMode: input.loopSubtaskMode,
    }, target, {
      resumeTaskId,
      resumeCandidate: options.resumeCandidate,
      resumeRequested,
      resumeMetadata: task => {
        const supplementalRequirements = continueRequirements(task, input);
        const patch = supplementalRequirements ? { supplementalRequirements } : {};
        if (preserveLoopOrigin) return patch;
        const configId = deps.getActiveConfigIdForCli?.(target.cli);
        return {
          ...patch,
          modelRouting: loopModelRoutingFromPromptInput(input, { mainCli: target.cli }) ?? undefined,
          ...(configId ? { originProfile: applyLoopPromptThinkingToOriginProfile({ ...task.originProfile, configId }, input) } : {}),
        };
      },
      ...(typeof options.resumeUserMessage === "string" ? { resumeUserMessage: options.resumeUserMessage } : {}),
      wakeMainOnResume: options.wakeMainOnResume,
      preserveLoopOrigin,
      firstMainExecution,
      schedulingMode: options.schedulingMode,
      sessionId: targetSessionId,
      newTaskExecutionSnapshot: options.newTaskExecutionSnapshot,
    });
    if (options.onResumeSupplementCommitted && (!result.resumeSupplementCommitted || result.taskId !== resumeTaskId)) {
      throw new Error("leader-supplement-delivery-failed");
    }
    if (firstMainExecution) {
      if (!firstMainExecution.claimed) throw new Error(firstMainExecution.unavailableMessage);
      const admission = await firstMainExecution.admission;
      if (admission.kind !== "admitted") {
        await result.done;
        if (admission.kind === "refused") throw admission.error;
        return true;
      }
    }
    if (result.taskId) {
      rememberLivePrompt(result.taskId, input);
      onTaskOwnershipAcquired?.(result.taskId, target);
      revealStandaloneGroupChat(result.taskId);
    }
    if (result.handled) {
      const id = result.taskId;
      const lifecycle = result.done.then(async () => { if (id) await waitForTaskIdle(id); });
      if (id) lifecycles.set(id, lifecycle);
      const releaseObservation = () => {
        if (id && lifecycles.get(id) === lifecycle) lifecycles.delete(id);
      };
      void lifecycle.then(releaseObservation, releaseObservation);
      options.onResumeSupplementCommitted?.(lifecycle);
      if (await result.done === "ordinary-paused") return true;
      await lifecycle;
    }
    releaseLivePromptIfCompleted(result.taskId);
    return true;
  }

  function continueRequirements(task: LoopTaskRecord, input: PromptRunInput) {
    return mergeLoopPlusResumeContinueInstruction(
      task.supplementalRequirements,
      input.loopContinuePrompt ?? deps.normalizeContinuePrompt(input.displayPrompt || input.modelPrompt),
      deps.hiddenContinuePrompt(),
    );
  }

  return {
    host,
    observeTask: (taskId) => { const done = lifecycles.get(taskId); return done ? { done } : null; },
    observeAttempt: (taskId, subtaskId, attemptId) => {
      const item = attemptHandles.get(JSON.stringify([taskId, attemptId]));
      return item?.subtaskId === subtaskId ? { done: item.done } : null;
    },
    waitForTaskIdle,
    hasTaskExecution: (taskId) => Boolean(executions.get(taskId)?.size),
    runEventDriven,
    runMain,
    startAttempt,
    getLivePrompt: (taskId) => livePrompts.get(taskId) ?? null,
  };
}

async function closeLoopPlusSubtaskTab(
  deps: LoopPlusRuntimeAdapterDeps,
  request: Pick<LoopPlusAttemptRequest, "taskId" | "round" | "subtaskId" | "attemptId">,
  tabId: string,
  reason: "completed" | "main-abort",
  preparedClose?: () => Promise<void>,
): Promise<void> {
  const closeAttempt = await retryLoopSubtaskTabClose(
    () => preparedClose ? preparedClose() : deps.closeSubtaskTab(tabId),
    (error, attempt, retrying) => deps.log?.("loop-plus-subtask-tab-auto-close-error", {
      taskId: request.taskId,
      round: request.round,
      subtaskId: request.subtaskId,
      attemptId: request.attemptId,
      tabId,
      reason,
      closeAttempt: attempt,
      retrying,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  deps.log?.("loop-plus-subtask-tab-auto-closed", {
    taskId: request.taskId,
    round: request.round,
    subtaskId: request.subtaskId,
    attemptId: request.attemptId,
    tabId,
    reason,
    closeAttempt,
  });
}

function resolveAttemptOutcome(input: {
  aborted: boolean;
  thrown: boolean;
  run: TaskRunRecord | null;
  hasFinalResponse: boolean;
}): LoopPlusAttemptResult["outcome"] {
  if (!input.run) {
    return input.aborted ? "stopped" : "failed";
  }
  return resolveLoopPlusAttemptOutcome({
    aborted: input.aborted,
    thrown: input.thrown,
    runStatus: input.run.status,
    hasFinalResponse: input.hasFinalResponse,
  });
}

function hasUsableInvocationWindow(run: TaskRunRecord): boolean {
  return Number.isFinite(run.startedAt)
    && Number.isFinite(run.endedAt)
    && run.endedAt >= run.startedAt;
}

function isInvocationRun(
  run: TaskRunRecord,
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
): boolean {
  return hasUsableInvocationWindow(run)
    && !boundary.runIds.has(run.id)
    && run.startedAt >= boundary.startedAt
    && run.prompt === query.displayPrompt
    && run.loopTaskId === query.taskId
    && run.loopRound === query.round
    && run.taskRole === query.role
    && (query.attemptId === undefined || run.loopAttemptId === query.attemptId)
    && (query.role !== "subtask" || run.loopSubtaskId === query.subtaskId);
}

function invocationAssistantEarliestAt(boundary: LoopPlusInvocationBoundary, run: TaskRunRecord): number {
  return Math.max(boundary.startedAt, run.startedAt);
}

function isInvocationAssistant(
  message: ChatMessage,
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
  duplicates: ReadonlySet<string>,
): boolean {
  return message.role === "assistant"
    && !boundary.messageIds.has(message.id)
    && !duplicates.has(message.id)
    && typeof message.createdAt === "number"
    && Number.isFinite(message.createdAt)
    && message.createdAt >= invocationAssistantEarliestAt(boundary, run)
    && message.createdAt <= run.endedAt
    && message.taskRole === query.role
    && (query.attemptId === undefined || message.loopAttemptId === query.attemptId)
    && message.loopTaskId === query.taskId
    && message.loopRound === query.round
    && (query.role !== "subtask" || message.loopSubtaskId === query.subtaskId)
    && (query.role === "main" || Boolean(message.content.trim()));
}

function findInvocationUserAnchor(
  messages: readonly ChatMessage[],
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
  duplicates: ReadonlySet<string>,
): number | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isInvocationUserAnchor(message, boundary, query, run, duplicates)) {
      continue;
    }
    return index;
  }
  return null;
}

function isInvocationUserAnchor(
  message: ChatMessage,
  boundary: LoopPlusInvocationBoundary,
  query: LoopPlusInvocationQuery,
  run: TaskRunRecord,
  duplicates: ReadonlySet<string>,
): boolean {
  return message.role === "user"
    && !boundary.messageIds.has(message.id)
    && !duplicates.has(message.id)
    && typeof message.createdAt === "number"
    && Number.isFinite(message.createdAt)
    && message.createdAt >= boundary.startedAt
    && message.createdAt <= run.endedAt
    && message.content === query.displayPrompt
    && message.loopTaskId === query.taskId
    && message.taskRole === query.role
    && (query.attemptId === undefined || message.loopAttemptId === query.attemptId)
    && message.loopRound === query.round
    && (query.role !== "subtask" || message.loopSubtaskId === query.subtaskId);
}

function duplicatedMessageIds(messages: readonly ChatMessage[]): Set<string> {
  const counts = new Map<string, number>();
  const duplicates = new Set<string>();
  for (const message of messages) {
    const count = (counts.get(message.id) ?? 0) + 1;
    counts.set(message.id, count);
    if (count > 1) {
      duplicates.add(message.id);
    }
  }
  return duplicates;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
