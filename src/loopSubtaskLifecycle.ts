import * as fs from "fs";
import type { TaskRunStatus } from "./promptRunState";
import type { LoopTaskRecord } from "./loopTaskStore";
import type { LoopSubtaskConversationContext } from "./loopConversationPresentation";
import { loopSubtaskAutoCompactions } from "./loopSubtaskAutoCompact";
import { logError } from "./logger";

export type LoopSubtaskCompletionOptions = LoopSubtaskConversationContext & {
  source?: LoopSubtaskReportIdentity["source"];
  expectedSubtaskUpdatedAt?: number;
  legacyContinuation?: LoopSubtaskReportIdentity["legacyContinuation"];
  runStatus: TaskRunStatus;
  assistantContent: string | null;
  failureDetail?: string;
  tabId: string | null;
};

export type LoopSubtaskReportResult = "committed" | "replayed" | "missing" | "skipped" | "replaced" | "unconfirmed";

export type LoopSubtaskReportIdentity = LoopSubtaskConversationContext & {
  source: "automatic" | "continuation" | "recovery" | "preflight";
  expectedSubtaskUpdatedAt?: number;
  legacyContinuation?: { tabId: string; runId: string };
};

export type LoopSubtaskTabCloseOptions = { completed?: boolean; expected?: LoopSubtaskConversationContext };

export type LoopSubtaskTabAutoClosedEvent = LoopSubtaskConversationContext & {
  tabId: string;
};

export function hasLoopSubtaskExecutionReport(content: string | null | undefined): boolean {
  if (typeof content !== "string") return false;
  const sectionHeader = /^## 执行报告[ \t]*$/mu.exec(content);
  if (!sectionHeader) return false;
  const sectionStart = sectionHeader.index + sectionHeader[0].length;
  const followingHeading = /^##[ \t]+/mu.exec(content.slice(sectionStart));
  const sectionEnd = followingHeading ? sectionStart + followingHeading.index : content.length;
  const section = content.slice(sectionStart, sectionEnd);
  return section.split(/\r?\n/u).some(line => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith("#") && !trimmed.startsWith("请在本节写清：");
  });
}

export function hasCurrentLoopSubtaskExecutionReport(filePath: string | undefined, startedAt: number | undefined): boolean {
  if (!filePath || !Number.isFinite(startedAt)) return false;
  try {
    const content = fs.readFileSync(filePath, "utf8");
    return hasLoopSubtaskExecutionReport(content) && fs.statSync(filePath).mtimeMs >= startedAt!;
  } catch {
    return false;
  }
}

export type LoopSubtaskCompletionDeps = {
  markSubtaskRunFinished: (
    taskId: string,
    subtaskId: string,
    runStatus: TaskRunStatus,
    assistantContent: string | null,
    failureDetail?: string,
    identity?: LoopSubtaskReportIdentity,
  ) => LoopSubtaskReportResult;
  closeSubtaskTab: (tabId: string) => Promise<void>;
  prepareSubtaskTabClose?: (tabId: string, options?: LoopSubtaskTabCloseOptions) => () => Promise<void>;
  isCompletionCurrent?: () => boolean;
  logSubtaskTabAutoClosed: (event: LoopSubtaskTabAutoClosedEvent) => void;
};

/**
 * Starting a replacement main controller after recovery requires all active children to settle.
 * A live classic controller receives individual completions through its existing observer.
 */
export function shouldWakeLoopMainAfterSubtaskCompletion(
  task: Pick<LoopTaskRecord, "status" | "activeSubtaskIds" | "mainAiFailureCount" | "mainAiFailureLimitReached">,
): boolean {
  return task.status === "running"
    && (task.activeSubtaskIds?.length ?? 0) === 0
    && task.mainAiFailureLimitReached !== true;
}

/**
 * Applies the shared terminal cleanup for automatic retries and manual resumes.
 */
export async function finalizeLoopSubtaskRun(
  options: LoopSubtaskCompletionOptions,
  deps: LoopSubtaskCompletionDeps,
): Promise<LoopSubtaskReportResult> {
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
      if (deps.isCompletionCurrent?.() === false) return;
      await closeTab();
      deps.logSubtaskTabAutoClosed({ taskId, round, subtaskId, attemptId, tabId });
    } catch (error) {
      await logError("loop-subtask-tab-auto-close-error", { taskId, round, subtaskId, attemptId: attemptId ?? null, tabId,
        error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
    }
  };
  let shouldCleanUp = false;
  let reportResult: LoopSubtaskReportResult = "unconfirmed";
  let cleanup: Promise<void> | undefined;
  let finishTabCleanup: () => void = () => undefined;
  const tabCleanup = options.source === "continuation" && closeTab
    ? new Promise<void>(resolve => { finishTabCleanup = resolve; })
    : undefined;
  try {
    const report = deps.markSubtaskRunFinished(taskId, subtaskId, runStatus, assistantContent, options.failureDetail, {
      taskId, round, subtaskId, attemptId, source: options.source ?? "automatic",
      ...(options.expectedSubtaskUpdatedAt !== undefined ? { expectedSubtaskUpdatedAt: options.expectedSubtaskUpdatedAt } : {}),
      ...(options.legacyContinuation ? { legacyContinuation: options.legacyContinuation } : {}),
    });
    reportResult = report;
    shouldCleanUp = runStatus === "end"
      && (report === "committed" || (report === "replayed" && options.source !== "continuation"));
    if (runStatus === "end" && report !== "committed" && report !== "replayed") {
      void logError("loop-subtask-completion-unconfirmed", {
        taskId,
        round,
        subtaskId,
        attemptId: attemptId ?? null,
        report,
      }).catch(() => undefined);
    }
  } finally {
    cleanup = loopSubtaskAutoCompactions.notify(taskId, subtaskId, shouldCleanUp,
      shouldCleanUp ? () => closeCompletedTab().finally(finishTabCleanup) : undefined, attemptId);
  }

  if (runStatus !== "end" || !tabId) {
    return reportResult;
  }

  if (shouldCleanUp) {
    if (!cleanup) await closeCompletedTab();
    else if (tabCleanup) await tabCleanup;
  }
  return reportResult;
}

export function shouldDelegateSubtaskContinuationToLoopPlus(
  task: { schedulingMode?: unknown } | null | undefined,
): boolean {
  return task?.schedulingMode === "event_driven";
}
