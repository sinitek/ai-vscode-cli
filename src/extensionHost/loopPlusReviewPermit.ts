import { isDeepStrictEqual } from "node:util";
import type { BindingReporter } from "../interactive/codexReviewBindingTrace";
import type { CloneReviewBindingDiagnosticReason, CloneReviewRoute } from "../loopplusclonereview";
import type { LoopPlusReviewScope } from "../loopPlusReviewScope";
import type { LoopTaskReadUnavailableReason, LoopTaskRecord, LoopTaskStoreReadOptions } from "../loopTaskStore";
import { sameLoopPlusMainParent } from "./loopPlusMainAdmission";
import type { CloneReviewOwner, LoopPlusPromptTarget } from "./loopPlusOrchestration";
import type { createLoopPlusReviewMaterials } from "./loopPlusReviewMaterials";
import type { ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";

type Admission = Readonly<{ owner: CloneReviewOwner; route: CloneReviewRoute; binding: object }>;
export type NativeReviewTarget = LoopPlusPromptTarget & { sessionId: string };
export type IssueReviewPermit = (signal: AbortSignal, report: BindingReporter, admission?: Admission) => Promise<ReviewDiagnosticReason>;
export type NativeReviewPermit = Readonly<{ ref: string; reason: ReviewDiagnosticReason | "deferred"; issue?: IssueReviewPermit }>;

export function reviewPermitReady(reason: ReviewDiagnosticReason): boolean {
  return reason === "permit-issued" || reason === "permit-current";
}

export function reviewTaskReadFailure(reason: LoopTaskReadUnavailableReason) {
  return reason === "unknown" ? "task-read-unavailable" : reason;
}

type PermitDependencies = {
  enabled: () => boolean;
  workspaceRoot: () => string | null | undefined;
  readTask: (id: string, options: LoopTaskStoreReadOptions) => LoopTaskRecord | null;
  resolveTarget: (task: LoopTaskRecord) => LoopPlusPromptTarget | null | undefined;
  thread: (target: NativeReviewTarget) => string;
  runner: (target: NativeReviewTarget) => object | null | undefined;
  currentRoute: (task: LoopTaskRecord, target: LoopPlusPromptTarget) => { route: CloneReviewRoute; binding: object } | undefined;
  refresh: (owner: CloneReviewOwner, report: BindingReporter, signal: AbortSignal) => Promise<object | undefined>;
  materials: Pick<ReturnType<typeof createLoopPlusReviewMaterials>, "issue" | "sameGrant">;
};

/** Created only from a confirmed native main turn. Admission may reuse its scope after independently refreshing the route. */
export function prepareLoopPlusReviewPermit(deps: PermitDependencies, original: LoopTaskRecord, target: NativeReviewTarget,
  scope: LoopPlusReviewScope): IssueReviewPermit {
  const root = deps.workspaceRoot();
  if (!root) return async () => "permit-workspace-changed";
  const thread = deps.thread(target);
  const runner = deps.runner(target);
  let originalRoute: CloneReviewRoute | undefined;
  const owner = { taskId: original.id, target };

  function boundTask(signal: AbortSignal, admission?: Admission): LoopTaskRecord | ReviewDiagnosticReason {
    if (signal.aborted) return "cancelled";
    if (!admission?.owner.reviewEnabledAtTrigger && !deps.enabled()) return "disabled";
    if (deps.workspaceRoot() !== root) return "permit-workspace-changed";
    let missing: ReviewDiagnosticReason = "task-read-unavailable";
    const task = deps.readTask(original.id, { waitForIdentityLock: true,
      onUnavailable: reason => { missing = reviewTaskReadFailure(reason); } });
    if (!task) return missing;
    if (!sameLoopPlusMainParent(original, task)) return "permit-parent-changed";
    if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) return "task-inactive";
    const current = deps.resolveTarget(task);
    if (!current || current.tabId !== target.tabId || current.cli !== target.cli || current.loopSubtaskId
      || current.loopTaskId && current.loopTaskId !== original.id) return "permit-tab-changed";
    if (current.sessionId !== target.sessionId || task.sessionId !== target.sessionId
      || deps.thread(target) !== thread) return "permit-session-changed";
    if (!runner || deps.runner(target) !== runner) return runner ? "runner-replaced" : "runner-unavailable";
    if (!isDeepStrictEqual(original.loopPlusAcceptancePlan, task.loopPlusAcceptancePlan)) return "permit-plan-changed";
    if (!isDeepStrictEqual(original.modelRouting?.main, task.modelRouting?.main)
      || original.originProfile?.configId !== task.originProfile?.configId
      || original.originProfile?.mainThinkingMode !== task.originProfile?.mainThinkingMode) return "route-changed";
    return task;
  }

  return async (signal, report, admission) => {
    const task = boundTask(signal, admission);
    if (typeof task === "string") return task;
    const current = deps.currentRoute(task, target);
    if (admission) {
      const actual = admission.owner;
      if (actual.taskId !== original.id || actual.target.cli !== target.cli || actual.target.tabId !== target.tabId
        || actual.target.sessionId !== target.sessionId || actual.target.loopSubtaskId) return "identity-mismatch";
      if (!current || current.binding !== admission.binding || !isDeepStrictEqual(current.route, admission.route)
        || originalRoute && !isDeepStrictEqual(originalRoute, admission.route)) return "route-changed";
      return deps.materials.issue(task, target.tabId, root, current.route, scope, signal);
    }
    originalRoute = current?.route;
    if (current && deps.materials.sameGrant(task, target.tabId, root, current.route, scope)) return "permit-current";
    let cause: CloneReviewBindingDiagnosticReason = "binding-refresh-failed";
    const binding = await deps.refresh(owner, (reason, timing, provider) => {
      report(reason, timing, provider);
      if (reason === "binding-refreshed" || reason === "compaction-finished") return;
      if (cause === "binding-refresh-failed" || reason !== "binding-refresh-failed" && reason !== "identity-changed") cause = reason;
    }, signal);
    if (signal.aborted) return "cancelled";
    if (!binding) return cause;
    const latest = boundTask(signal, admission);
    if (typeof latest === "string") return latest;
    const verified = deps.currentRoute(latest, target);
    if (!verified || verified.binding !== binding || originalRoute && !isDeepStrictEqual(originalRoute, verified.route)) return "route-changed";
    originalRoute = verified.route;
    return deps.materials.issue(latest, target.tabId, root, verified.route, scope, signal);
  };
}
