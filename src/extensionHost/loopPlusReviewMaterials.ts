import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, resolve, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_DEFINITIONS,
  getLoopPlusDefaultAcceptanceCheckNames,
  resolveLoopPlusAcceptanceCheckLabel,
  LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID,
} from "../loopPlusAcceptancePlan";
import { isLoopPlusReviewText, type LoopPlusReviewScope } from "../loopPlusReviewScope";
import type { LoopTaskRecord } from "../loopTaskStore";
import { collectLoopPlusReviewHistory } from "../loopPlusRepairAnalysis";
import { buildLoopPlusFinishEventId, previewCloneReviewItems, selectParallelReviewItems, type LoopPlusSchedulerSnapshot } from "../loopPlusScheduler";
import { CLONE_REVIEW_EVENT_MAX, type CloneReviewMaterial, type CloneReviewMaterialVersion, type CloneReviewRoute, type FrozenCloneReviewRequest } from "../loopplusclonereview";
import type { TaskRunRecord } from "../promptRunState";
import { getLoopCommunicationPaths } from "../loopTaskStore";
import { readWorkspaceEvidence, reviewRelativePath, type EvidenceLocation } from "./loopPlusReviewEvidence";
import type { ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";
import type { CloneReviewOwner, LoopPlusAttemptRequest } from "./loopPlusOrchestration";
import type { LoopPlusEffectiveCloneReview } from "./loopplusclonereviewintegration";

const PERMIT_MAX_AGE_MS = 10 * 60_000;
const MAX_PERMITS = 32;
type Owner = Readonly<{ taskId: string; workspace: string; tab: string; session: string; root: string; route: CloneReviewRoute }>;
type Permit = Readonly<{ owner: Owner; grant: LoopPlusReviewScope; plan: LoopTaskRecord["loopPlusAcceptancePlan"]; expiresAt: number;
  completed: Map<string, string> }>;
type Approval = ReturnType<NonNullable<LoopPlusEffectiveCloneReview["readApprovedMaterial"]>>;
type Request = Omit<FrozenCloneReviewRequest, "snapshot">;
type ReportDiagnostic = (reason: ReviewDiagnosticReason) => void;
function reviewText(text: string, maxBytes: number): string {
  if (!isLoopPlusReviewText(text)) return "该项文本不可提供，请记录证据缺口。";
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes ? text : bytes.subarray(0, maxBytes).toString("utf8") + "（内容已截取）";
}

function communicationReference(root: string, reportPath: string, citation: string) {
  const path = citation.replace(/\\/gu, "/");
  if (isAbsolute(path)) return path;
  const fromRoot = /^(?:subtasks\/|reviews\/|main-task\.md$)/u.test(path);
  return resolve(root, fromRoot ? "." : dirname(reportPath), path);
}

type RecoveryHistory = {
  readRuns: () => readonly TaskRunRecord[];
  readMessages: (cli: TaskRunRecord["cli"], sessionId: string) => readonly import("../webview/types").ChatMessage[];
};

export function createLoopPlusReviewMaterials(history?: RecoveryHistory, communicationRoot = (id: string) => getLoopCommunicationPaths(id).dir) {
  const permits = new Map<string, Permit>();
  const frozen = new WeakMap<AbortSignal, { request: Request; permit: Permit; approval: NonNullable<Approval> }>();
  const activeBatches = new WeakMap<Permit, AbortSignal>();
  const retained = new Map<string, Set<Permit>>();
  const granted = (permit: Permit) => permits.get(permit.owner.taskId) === permit || retained.get(permit.owner.taskId)?.has(permit) === true;

  function sameGrant(task: LoopTaskRecord, tab: string, root: string, route: CloneReviewRoute, grant: LoopPlusReviewScope) {
    const permit = permits.get(task.id);
    return !!permit && isDeepStrictEqual(permit.plan, task.loopPlusAcceptancePlan) && isDeepStrictEqual(grant, permit.grant)
      && isDeepStrictEqual(permit.owner, { taskId: task.id, workspace: task.workspaceKey, tab, session: task.sessionId, root, route });
  }

  function issue(task: LoopTaskRecord, tab: string, root: string, route: CloneReviewRoute, grant: LoopPlusReviewScope, signal?: AbortSignal) {
    if (signal?.aborted) return "cancelled";
    if (!task.id || win32.basename(task.id) !== task.id || /[. ]$|[:\u0000-\u001f]/u.test(task.id)) return "permit-invalid-task";
    if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) return "task-inactive";
    if (!task.sessionId) return "permit-session-changed";
    if (task.cli !== route.cli) return "route-changed";
    if (grant.output !== "acceptance-check-results" || grant.planId !== (task.loopPlusAcceptancePlan?.id ?? LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID)
      || !isDeepStrictEqual(grant.checks, task.loopPlusAcceptancePlan?.checks ?? [])) return "permit-plan-changed";
    if (sameGrant(task, tab, root, route, grant)) return "permit-current";
    const previous = permits.get(task.id);
    if (previous && activeBatches.get(previous)?.aborted === false) {
      const active = retained.get(task.id) ?? new Set<Permit>();
      for (const item of active) if (activeBatches.get(item)?.aborted !== false) active.delete(item);
      active.add(previous);
      retained.set(task.id, active);
    }
    permits.delete(task.id);
    for (const [id, permit] of permits) {
      if (permit.expiresAt <= Date.now() && activeBatches.get(permit)?.aborted !== false) permits.delete(id);
    }
    if (permits.size >= MAX_PERMITS) return "permit-capacity";
    const owner = { taskId: task.id, workspace: task.workspaceKey, tab, session: task.sessionId, root, route };
    permits.set(task.id, { owner, grant, plan: structuredClone(task.loopPlusAcceptancePlan), expiresAt: Date.now() + PERMIT_MAX_AGE_MS, completed: new Map() });
    return "permit-issued";
  }

  function observeCompletion(request: LoopPlusAttemptRequest, run: TaskRunRecord, task: LoopTaskRecord) {
    const permit = permits.get(request.taskId);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    const active = snapshot?.running.find(item => item.subtaskId === request.subtaskId && item.attemptId === request.attemptId);
    if (!permit || permit.owner.workspace !== task.workspaceKey || permit.owner.session !== task.sessionId
      || task.status !== "running" || task.runtimeInterrupted || task.userStopSource || task.id !== request.taskId
      || run.status !== "end" || !run.sessionId || run.taskRole !== "subtask" || run.loopTaskId !== task.id
      || run.loopSubtaskId !== request.subtaskId || run.loopAttemptId !== request.attemptId || run.loopRound !== request.round
      || run.cli !== request.targetCli || !isDeepStrictEqual(permit.plan, task.loopPlusAcceptancePlan)
      || !active) return;
    // Track native completion metadata only while the delivery is outstanding. No file is read here.
    const outstanding = new Set([snapshot!.currentReview?.attemptId, ...snapshot!.reviewQueue.map(item => item.attemptId),
      ...snapshot!.running.map(item => item.attemptId)]);
    for (const [id, completion] of permit.completed) if (!outstanding.has(completion)) permit.completed.delete(id);
    permit.completed.set(request.subtaskId, request.attemptId);
  }

  function restoreCompletion(permit: Permit, task: LoopTaskRecord, event: Request["events"][number],
    detail: string | null, runs: readonly TaskRunRecord[]) {
    const subtask = task.subTasks?.find(item => item.id === event.subtaskId);
    const session = subtask?.executionSession;
    if (!history || !session || subtask.status !== "completed") return;
    const matching = runs.filter(run => run.taskRole === "subtask" && run.loopTaskId === task.id
      && run.loopSubtaskId === event.subtaskId && run.loopAttemptId === event.attemptId);
    if (matching.length !== 1) return;
    const [run] = matching;
    if (run.status !== "end" || run.cli !== session.cli || run.sessionId !== session.sessionId
      || !run.loopRound || run.endedAt < run.startedAt) return;
    // Older Codex records retain the native final marker on the assistant message.
    if (!run.loopPlusNativeFinal && !(run.cli === "codex" && detail?.trim()
      && history.readMessages(run.cli, session.sessionId).some(message =>
        message.role === "assistant" && message.codexFinalAnswer === true && message.taskRole === "subtask"
        && message.loopTaskId === task.id && message.loopSubtaskId === event.subtaskId && message.loopAttemptId === event.attemptId
        && message.loopRound === run.loopRound && message.createdAt !== undefined && message.createdAt >= run.startedAt
        && message.createdAt <= run.endedAt && message.content.trim() === detail.trim()))) return;
    permit.completed.set(event.subtaskId, event.attemptId);
  }

  function boundPermit(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string,
    reportDiagnostic?: (reason: ReviewDiagnosticReason) => void, renewForNewBatch = false) {
    const reject = (reason: ReviewDiagnosticReason) => { reportDiagnostic?.(reason); return undefined; };
    const permit = frozen.get(request.signal)?.permit ?? permits.get(task.id);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    if (!permit || !granted(permit)) return reject("permit-missing");
    if (permit.expiresAt <= Date.now() && !renewForNewBatch && activeBatches.get(permit) !== request.signal) return reject("permit-expired");
    if (request.signal.aborted) return reject("cancelled");
    if ((request.expiresAt ?? Infinity) <= Date.now()) return reject("timeout");
    if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) return reject("task-inactive");
    if (!snapshot) return reject("missing-snapshot");
    if (!isDeepStrictEqual(permit.plan, task.loopPlusAcceptancePlan)) return reject("material-conflict");
    const signed = permit.owner;
    if (request.parentTaskId !== owner.taskId || owner.taskId !== task.id || signed.taskId !== task.id) return reject("permit-parent-changed");
    if (signed.workspace !== task.workspaceKey || signed.root !== root) return reject("permit-workspace-changed");
    if (signed.tab !== owner.target.tabId) return reject("permit-tab-changed");
    if (signed.session !== owner.target.sessionId || signed.session !== task.sessionId) return reject("permit-session-changed");
    const route = request.route;
    if (signed.route.mainSessionId !== route.mainSessionId) return reject("thread-mismatch");
    if (owner.target.cli !== route.cli || task.cli !== route.cli || signed.route.cli !== route.cli
      || signed.route.model !== route.model || signed.route.thinking !== route.thinking) return reject("route-changed");
    // Codex/Pi can reconnect the same native session under a new opaque binding.
    // Only a new batch can ask its own native main turn to issue a fresh permit.
    if (signed.route.configId !== route.configId) {
      const canReissue = renewForNewBatch && (route.cli === "codex" || route.cli === "pi");
      return reject(canReissue ? "permit-binding-changed" : "route-changed");
    }
    const queued = snapshot.queuedCloneReviewEventIds;
    const next = queued && request.events.length > 0 && request.events.every(event => queued.includes(event.eventId));
    const items = next
      ? [snapshot.currentReview, ...snapshot.reviewQueue].filter((item): item is NonNullable<typeof item> => !!item)
        .slice(snapshot.frozenCloneReviewEventIds?.length ?? 0, (snapshot.frozenCloneReviewEventIds?.length ?? 0) + queued.length)
      : previewCloneReviewItems(snapshot);
    const pending = selectParallelReviewItems(items, snapshot.seenAttempts);
    let runs: readonly TaskRunRecord[] | undefined;
    for (const [index, event] of request.events.entries()) {
      const live = pending[index];
      if (live?.eventId !== event.eventId || live.subtaskId !== event.subtaskId || live.attemptId !== event.attemptId) return reject("batch-changed");
      const finished = snapshot.seenAttempts.find(attempt => attempt.subtaskId === event.subtaskId && attempt.attemptId === event.attemptId);
      if (!finished || finished.disposition !== "finished" || finished.outcome !== live.outcome
        || buildLoopPlusFinishEventId(finished.subtaskId, finished.attemptId) !== event.eventId) return reject("completion-unobserved");
      const material = frozen.get(request.signal)?.approval.snapshot.materials[index];
      if (material && material.reportPolicyVersion !== (live.acceptancePolicyVersion ?? 1)) return reject("material-drift");
      if (live.outcome === "completed" && renewForNewBatch && history && permit.completed.get(event.subtaskId) !== event.attemptId) {
        restoreCompletion(permit, task, event, live.detail, runs ??= history.readRuns());
      }
      const completion = permit.completed.get(event.subtaskId);
      if (live.outcome === "completed" && completion !== event.attemptId) return reject("completion-unobserved");
    }
    // Admission has freshly verified this route. Renew only the existing authority for a new batch.
    if (renewForNewBatch) {
      const active = retained.get(task.id) ?? new Set<Permit>();
      for (const item of active) if (activeBatches.get(item)?.aborted !== false) active.delete(item);
      if (activeBatches.get(permit)?.aborted === false) active.add(permit);
      retained.set(task.id, active);
      const renewed = { ...permit, expiresAt: Math.max(permit.expiresAt, Date.now() + PERMIT_MAX_AGE_MS) };
      activeBatches.set(renewed, request.signal);
      permits.set(task.id, renewed);
      return renewed;
    }
    return permit;
  }

  function reviewDeliveries(request: Request, task: LoopTaskRecord, permit: Permit) {
    const scheduler = task.loopPlus as LoopPlusSchedulerSnapshot;
    const pending = new Map([scheduler.currentReview, ...scheduler.reviewQueue].flatMap(item => item ? [[item.eventId, item] as const] : []));
    const requested = request.events.flatMap(({ eventId }) => {
      const item = pending.get(eventId);
      return item ? [item] : [];
    });
    const historyByEvent = new Map(collectLoopPlusReviewHistory(requested, scheduler.seenAttempts, Infinity)
      .map(row => [row.eventId, row]));
    return request.events.map((event) => {
      const item = pending.get(event.eventId);
      const completion = permit.completed.get(event.subtaskId);
      const finished = scheduler.seenAttempts.find(attempt => attempt.subtaskId === event.subtaskId && attempt.attemptId === event.attemptId);
      if (item?.attemptId !== event.attemptId || !finished || finished.disposition !== "finished"
        || finished.outcome !== item.outcome || buildLoopPlusFinishEventId(finished.subtaskId, finished.attemptId) !== event.eventId
        || item.outcome === "completed" && completion !== event.attemptId) return undefined;
      const detail = item.detail?.trim() || undefined;

      const subtask = task.subTasks?.find(row => row.id === event.subtaskId);
      const history = historyByEvent.get(event.eventId);
      const dispatch = subtask?.prompt || subtask?.title;
      const supplement = task.supplementalRequirements?.join("\n");
      const brief = [
        task.rootPrompt && `父任务目标：${reviewText(task.rootPrompt, 4096)}`,
        dispatch && `本项派发：${reviewText(dispatch, 8192)}`,
        supplement && `补充要求：${reviewText(supplement, 2048)}`,
      ].filter(Boolean).join("\n");
      const previous = history?.recentFailures?.map(failure =>
        [failure.attemptId, failure.reason, failure.guidance].filter(Boolean).join("\n")).join("\n\n");
      return { detail, brief, previous, outcome: item.outcome, policyVersion: item.acceptancePolicyVersion ?? 1 as const,
        priorFailures: history?.priorAcceptanceFailures };
    });
  }

  function readApprovedMaterial(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string, report?: ReportDiagnostic): Approval {
    const permit = boundPermit(request, owner, task, root, report);
    if (!permit) return;
    const cached = frozen.get(request.signal);
    if (!cached) { report?.("material-missing"); return; }
    if (cached.permit !== permit || !isDeepStrictEqual(cached.request, request)) { report?.("material-conflict"); return; }
    return cached.approval;
  }

  async function observeVersion(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string,
    report?: ReportDiagnostic, eventIds: readonly string[] = request.events.map(event => event.eventId)): Promise<CloneReviewMaterialVersion> {
    if (!request.events.length || request.events.length > CLONE_REVIEW_EVENT_MAX) return false;
    const cached = frozen.get(request.signal);
    const permit = boundPermit(request, owner, task, root, report, !cached);
    if (!permit) return false;
    if (cached) {
      if (!readApprovedMaterial(request, owner, task, root, report)) return false;
      // Revalidate the event and route. File contents are read live on demand.
      return true;
    }
    const rows = reviewDeliveries(request, task, permit);
    const checks = task.loopPlusAcceptancePlan?.checks ?? [];
    const criteria = getLoopPlusDefaultAcceptanceCheckNames(rows[0]?.policyVersion ?? 1).map(name => ({
      id: name.replace(/ /gu, "-"),
      text: resolveLoopPlusAcceptanceCheckLabel(name) ?? name,
    }));
    for (const item of LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_DEFINITIONS.filter(def => checks.includes(def.key))) {
      criteria.push({ id: item.key, text: item.key === "other" ? reviewText(task.loopPlusAcceptancePlan!.otherText, 8192) : item.promptRule ?? item.label });
    }
    const materials: CloneReviewMaterial[] = [];
    const communicationDir = communicationRoot(task.id);
    for (const [i, row] of rows.entries()) {
      if (!row || request.signal.aborted || !granted(permit)) return false;
      const event = request.events[i];
      const subtask = task.subTasks?.find(subtask => subtask.id === event.subtaskId);
      const recorded = subtask?.communicationFile;
      const reportPath = recorded && (reviewRelativePath(communicationDir, recorded) ?? recorded);
      const evidence: CloneReviewMaterial["evidence"][number][] = [
        { id: "dispatch", kind: "delivery", text: row.brief || event.subtaskId },
        { id: "workspace-root", kind: "delivery", text: root },
        { id: "workspace-files", kind: "delivery", text: JSON.stringify(subtask?.writeFiles ?? []) },
        { id: "execution-result", kind: "delivery", text: `执行终态：${row.outcome}${row.detail ? `\n执行说明：${reviewText(row.detail, 8192)}` : ""}` },
        reportPath ? { id: "delivery-report", kind: "delivery", text: reportPath }
          : { id: "delivery-report-unavailable", kind: "delivery", text: "本次沟通报告路径缺失或不可用，请在本项验收中说明证据缺口。" },
      ];
      if (row.previous) evidence.push({ id: "prior-reviews", kind: "delivery", text: reviewText(row.previous, 4096) });
      materials.push({ event, criteria, evidence, reportPolicyVersion: row.policyVersion, priorAcceptanceFailures: row.priorFailures });
    }
    if (request.signal.aborted || !granted(permit)) return false;
    const approval = { parentTaskId: task.id, route: request.route, snapshot: { id: randomUUID(), materials } };
    frozen.set(request.signal, { request, permit, approval });
    return true;
  }

  async function readEvidence(request: FrozenCloneReviewRequest, eventId: string, location: EvidenceLocation) {
    const cached = frozen.get(request.signal);
    if (!cached || request.signal.aborted || !granted(cached.permit)
      || cached.approval.snapshot.id !== request.snapshot.id || cached.request.reviewRunId !== request.reviewRunId || !cached.request.events.some(event => event.eventId === eventId)) {
      throw new Error("本轮验收已失效");
    }
    const root = location.root === "workspace" ? cached.permit.owner.root : communicationRoot(request.parentTaskId);
    let path = location.path;
    if (location.root === "communication" && !isAbsolute(location.path)) {
      const material = cached.approval.snapshot.materials.find(item => item.event.eventId === eventId);
      const reportPath = material?.evidence.find(item => item.id === "delivery-report")?.text;
      if (path !== reportPath) path = communicationReference(root, reportPath ?? "", location.path);
    }
    try {
      return (await readWorkspaceEvidence(root, path)).text;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return `文件读取失败（${code ?? (error as Error).message}），请核对路径并按需重试。无法取得判断所需证据时提交 acceptance inconclusive。`;
    }
  }

  return { issue, readEvidence, sameGrant, hasPermit: (taskId: string) => permits.has(taskId), observeCompletion, observeVersion, readApprovedMaterial, revoke: (taskId: string) => { retained.delete(taskId); return permits.delete(taskId); } };
}
