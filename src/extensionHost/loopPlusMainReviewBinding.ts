import { supportsLoopPlusCloneReview } from "../loopplusclonereview";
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

export function readLoopPlusMainReviewIdentity(task: LoopTaskRecord, target: ReviewMainTarget, deps: MainReviewDependencies) {
  const { tabId, sessionId } = target;
  const route = task.modelRouting?.main;
  if (!tabId || !sessionId || task.workspaceKey !== deps.workspaceKey || task.sessionId !== sessionId
    || !supportsLoopPlusCloneReview(task.cli) || target.cli !== task.cli || (route?.cli && route.cli !== target.cli)
    || target.loopSubtaskId || (target.loopTaskId && target.loopTaskId !== task.id)) return undefined;
  const tab = deps.getTab(tabId);
  if (!tab || tab.cli !== target.cli || tab.sessionId !== sessionId) return undefined;
  const context = deps.tabContext(tab);
  if (context.taskRole !== "main" || context.loopTaskId !== task.id) return undefined;
  const selection = deps.selection(sessionId);
  if (!selection || (selection.configId ?? undefined) !== (route?.configId ?? task.originProfile?.configId ?? undefined)
    || selection.model !== route?.model) return undefined;
  const thread = deps.mappedThread(sessionId) ?? sessionId;
  return { sessionId, thread, model: selection.model };
}

export function readLoopPlusMainReviewBinding(task: LoopTaskRecord, target: ReviewMainTarget, deps: MainReviewDependencies): CodexReviewBinding | undefined {
  const identity = readLoopPlusMainReviewIdentity(task, target, deps);
  if (!identity || target.cli !== "codex") return undefined;
  const binding = deps.readBinding(identity.sessionId, identity.thread);
  return binding && binding.mainSessionId === identity.thread && binding.model === identity.model
    && (!task.originProfile?.mainThinkingMode || binding.thinking === task.originProfile.mainThinkingMode) ? binding : undefined;
}
