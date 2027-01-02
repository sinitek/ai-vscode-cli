import { supportsLoopPlusCloneReview, type CloneReviewBindingDiagnosticReason } from "../loopplusclonereview";
import type { LoopTaskRecord } from "../loopTaskStore";
import type { ConversationTabRecord } from "../sessionTabs";
import type { CodexRunSelection } from "../interactive/codexThreadSelection";
import type { CodexReviewBinding } from "./loopplusclonereviewcodextransport";

export type ReviewMainTarget = Pick<ConversationTabRecord, "cli" | "loopTaskId" | "loopSubtaskId"> & {
  tabId: string | null;
  sessionId?: string | null;
};

type MainReviewDependencies = {
  workspaceKey: string;
  getTab: (id: string) => ConversationTabRecord | null;
  tabContext: (tab: ConversationTabRecord) => { taskRole?: string | null; loopTaskId?: string | null };
  selection: (sessionId: string) => CodexRunSelection | null;
  mappedThread: (sessionId: string) => string | null | undefined;
  readBinding: (sessionId: string, threadId: string) => CodexReviewBinding | undefined;
};

/** Wait outside the main-tab queue so the compaction that owns it can finish. */
export async function waitForLoopPlusReviewCompaction(
  getFlight: () => { ready: Promise<boolean> } | undefined, signal: AbortSignal | undefined, timeoutMs: number,
) {
  if (signal?.aborted) return "compaction-cancelled";
  let flight = getFlight();
  if (!flight) return undefined;
  let cancel: () => void;
  let timer: ReturnType<typeof setTimeout>;
  const interrupted = new Promise<"compaction-cancelled" | "compaction-timeout">((resolve) => {
    cancel = () => resolve("compaction-cancelled");
    signal?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => resolve("compaction-timeout"), timeoutMs);
  });
  try {
    // A second compaction can join the same tab while the first is running. Both share one wait budget.
    while (flight) {
      const ready: Promise<boolean> = flight.ready;
      const result = await Promise.race([interrupted, ready]);
      if (result !== true) return result || "compaction-cancelled";
      flight = getFlight();
      if (flight?.ready === ready) break;
    }
    return signal?.aborted ? "compaction-cancelled" : "compaction-finished";
  } finally {
    clearTimeout(timer!);
    signal?.removeEventListener("abort", cancel!);
  }
}

type ReportBinding = (reason: CloneReviewBindingDiagnosticReason) => void;

function rejectBinding(report: ReportBinding | undefined, reason: CloneReviewBindingDiagnosticReason): undefined {
  report?.(reason);
  return undefined;
}

export function readLoopPlusMainReviewIdentity(task: LoopTaskRecord, target: ReviewMainTarget, deps: MainReviewDependencies,
  report?: ReportBinding, expectedThread?: string) {
  const { tabId, sessionId } = target;
  const route = task.modelRouting?.main;
  if (task.workspaceKey !== deps.workspaceKey) return rejectBinding(report, "permit-workspace-changed");
  if (!sessionId || task.sessionId !== sessionId) return rejectBinding(report, "permit-session-changed");
  if (!supportsLoopPlusCloneReview(task.cli) || !supportsLoopPlusCloneReview(target.cli)) {
    return rejectBinding(report, "unverified-cli");
  }
  if (target.cli !== task.cli || (route?.cli && route.cli !== target.cli)) {
    return rejectBinding(report, "route-changed");
  }
  const tab = tabId && deps.getTab(tabId);
  if (!tab || tab.id !== tabId || tab.cli !== target.cli || tab.loopSubtaskId || tab.loopReview || target.loopSubtaskId) {
    return rejectBinding(report, "permit-tab-changed");
  }
  if (tab.sessionId !== sessionId) return rejectBinding(report, "permit-session-changed");
  const context = deps.tabContext(tab);
  if (context.taskRole !== "main" || context.loopTaskId !== task.id || (target.loopTaskId && target.loopTaskId !== task.id)) {
    return rejectBinding(report, "permit-parent-changed");
  }
  const thread = deps.mappedThread(sessionId) ?? sessionId;
  if (expectedThread !== undefined && expectedThread !== thread) return rejectBinding(report, "thread-mismatch");
  const selection = deps.selection(sessionId);
  if (!selection) return rejectBinding(report, "runner-unavailable");
  if ((selection.configId ?? undefined) !== (route?.configId ?? task.originProfile?.configId ?? undefined)
    || selection.model !== (target.cli === "pi" ? route?.model ?? null : route?.model)) return rejectBinding(report, "route-changed");
  return { sessionId, thread, model: selection.model };
}

export function readLoopPlusMainReviewBinding(task: LoopTaskRecord, target: ReviewMainTarget, deps: MainReviewDependencies,
  report?: ReportBinding): CodexReviewBinding | undefined {
  const identity = readLoopPlusMainReviewIdentity(task, target, deps, report);
  if (!identity || target.cli !== "codex") return undefined;
  const binding = deps.readBinding(identity.sessionId, identity.thread);
  if (!binding) return rejectBinding(report, "binding-context-missing");
  if (binding.mainSessionId !== identity.thread) return rejectBinding(report, "thread-mismatch");
  if (binding.model !== identity.model || (task.originProfile?.mainThinkingMode && binding.thinking !== task.originProfile.mainThinkingMode)) {
    return rejectBinding(report, "route-changed");
  }
  return binding;
}
