import type { TaskRunStatus } from "./promptRunState";
import type { LoopRouteCapabilityHold, LoopSubtaskRecord, LoopTaskRecord } from "./loopTaskStore";
import { checkLoopRouteCapability } from "./loopRouteCapabilityGuard";
import type { LoopSubtaskConversationContext } from "./loopConversationPresentation";
import { loopSubtaskAutoCompactions } from "./loopSubtaskAutoCompact";
import { logError } from "./logger";
import type { LoopSubtaskFailure } from "./loopSubtaskFailure";

export type LoopSubtaskCompletionOptions = LoopSubtaskConversationContext & {
  runStatus: TaskRunStatus;
  assistantContent: string | null;
  failureDetail?: string;
  failure?: LoopSubtaskFailure;
  tabId: string | null;
};

export type LoopSubtaskReportResult = "committed" | "missing" | "skipped" | "unconfirmed";

export type LoopSubtaskTabCloseOptions = { completed?: boolean; expected?: LoopSubtaskConversationContext };

export type LoopSubtaskTabAutoClosedEvent = LoopSubtaskConversationContext & {
  tabId: string;
};

export type LoopSubtaskCompletionDeps = {
  markSubtaskRunFinished: (
    taskId: string,
    subtaskId: string,
    runStatus: TaskRunStatus,
    assistantContent: string | null,
    failureDetail?: string,
    attemptId?: string,
    failure?: LoopSubtaskFailure,
  ) => LoopSubtaskReportResult;
  closeSubtaskTab: (tabId: string) => Promise<void>;
  prepareSubtaskTabClose?: (tabId: string, options?: LoopSubtaskTabCloseOptions) => () => Promise<void>;
  logSubtaskTabAutoClosed: (event: LoopSubtaskTabAutoClosedEvent) => void;
};

export function findClassicHeldSubtaskRoute(subtasks: readonly LoopSubtaskRecord[]): LoopRouteCapabilityHold | undefined {
  return subtasks.find(item => item.routeCapabilityHold && item.status !== "completed" && item.status !== "skipped")
    ?.routeCapabilityHold;
}

export function getClassicRouteCapabilityHold(
  task: LoopTaskRecord,
  routeFingerprint: string | undefined,
  failureCode?: string,
): LoopRouteCapabilityHold | undefined {
  if (task.schedulingMode === "event_driven") return undefined;
  const activeHold = task.routeCapabilityHold ?? findClassicHeldSubtaskRoute(task.subTasks);
  if (!routeFingerprint) return activeHold;
  // Classic uses one subtask route for the batch. Its known failure code comes
  // from this parent's history, since a fresh dispatch has no error of its own.
  const candidate = task.routeCapabilityBlocks?.find(block => block.routeFingerprint === routeFingerprint);
  const decision = checkLoopRouteCapability(task.routeCapabilityBlocks, { code: failureCode ?? candidate?.code, routeFingerprint });
  if (decision.allowed) return activeHold?.routeFingerprint === routeFingerprint && (!failureCode || activeHold.code === failureCode)
    ? activeHold : undefined;
  const { code, sourceAttemptId } = decision;
  return { reason: "awaiting_route_change", code, routeFingerprint, sourceAttemptId };
}

/**
 * Starting a replacement main controller after recovery requires all active children to settle.
 * A live classic controller receives individual completions through its existing observer.
 */
export function shouldWakeLoopMainAfterSubtaskCompletion(
  task: Pick<LoopTaskRecord, "status" | "activeSubtaskIds" | "mainAiFailureCount" | "mainAiFailureLimitReached" | "routeCapabilityHold">,
): boolean {
  return task.status === "running" && !task.routeCapabilityHold
    && (task.activeSubtaskIds?.length ?? 0) === 0
    && task.mainAiFailureLimitReached !== true;
}

/** A committed report unblocks the session. Only a standalone tab close delays the caller. */
export async function completeReportedLoopSubtask(
  taskId: string, subtaskId: string, attemptId: string | undefined, closeCompletedTab: () => Promise<void>,
): Promise<void> {
  const flight = loopSubtaskAutoCompactions.notify(taskId, subtaskId, true, closeCompletedTab, attemptId);
  if (!flight) await closeCompletedTab();
}

/** Applies the shared terminal cleanup for automatic retries and manual resumes. */
export async function finalizeLoopSubtaskRun(
  options: LoopSubtaskCompletionOptions,
  deps: LoopSubtaskCompletionDeps,
): Promise<void> {
  const {
    taskId,
    round,
    subtaskId,
    attemptId,
    runStatus,
    assistantContent,
    tabId,
  } = options;
  let closeTab: (() => Promise<void>) | undefined;
  try {
    if (runStatus === "end" && tabId) {
      closeTab = deps.prepareSubtaskTabClose?.(tabId, { completed: true, expected: { taskId, round, subtaskId, attemptId } })
        ?? (() => deps.closeSubtaskTab(tabId));
    }
  } catch (error) {
    closeTab = async () => { throw error; };
  }
  const closeCompletedTab = async (): Promise<void> => {
    if (!tabId || !closeTab) return;
    try {
      await closeTab();
      deps.logSubtaskTabAutoClosed({ taskId, round, subtaskId, attemptId, tabId });
    } catch (error) {
      await logError("loop-subtask-tab-auto-close-error", { taskId, round, subtaskId, attemptId: attemptId ?? null, tabId,
        error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
    }
  };
  let reported = false;
  try {
    const report = deps.markSubtaskRunFinished(taskId, subtaskId, runStatus, assistantContent, options.failureDetail, attemptId, options.failure);
    reported = runStatus === "end" && report === "committed";
  } finally {
    if (!reported) loopSubtaskAutoCompactions.notify(taskId, subtaskId, false, undefined, attemptId);
  }

  if (reported) await completeReportedLoopSubtask(taskId, subtaskId, attemptId, closeCompletedTab);
}

export function shouldDelegateSubtaskContinuationToLoopPlus(
  task: { schedulingMode?: unknown } | null | undefined,
): boolean {
  return task?.schedulingMode === "event_driven";
}
