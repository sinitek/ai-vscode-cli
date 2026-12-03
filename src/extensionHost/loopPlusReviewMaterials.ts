import { createHash, randomUUID } from "node:crypto";
import { join, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_DEFINITIONS,
  LOOP_PLUS_DEFAULT_ACCEPTANCE_GROUPS,
  DEFAULT_ACCEPTANCE_CHECK_LABELS,
  LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID,
} from "../loopPlusAcceptancePlan";
import { isLoopPlusReviewText, type LoopPlusReviewScope } from "../loopPlusReviewScope";
import type { LoopTaskRecord } from "../loopTaskStore";
import { collectLoopPlusReviewHistory } from "../loopPlusRepairAnalysis";
import { previewCloneReviewItems, selectParallelReviewItems, type LoopPlusSchedulerSnapshot } from "../loopPlusScheduler";
import { CLONE_REVIEW_EVENT_MAX, type CloneReviewMaterial, type CloneReviewMaterialVersion, type CloneReviewRoute, type FrozenCloneReviewRequest } from "../loopplusclonereview";
import type { TaskRunRecord } from "../promptRunState";
import { getLoopCommunicationPaths } from "../loopTaskStore";
import { readCommunicationReport, readWorkspaceEvidence, reviewRelativePath, type EvidenceLocation } from "./loopPlusReviewEvidence";
import type { ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";
import type { CloneReviewOwner, LoopPlusAttemptRequest } from "./loopPlusOrchestration";
import type { LoopPlusEffectiveCloneReview } from "./loopplusclonereviewintegration";

const PERMIT_MAX_AGE_MS = 10 * 60_000;
const MAX_PERMITS = 32;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Owner = Readonly<{ taskId: string; workspace: string; tab: string; session: string; root: string; route: CloneReviewRoute }>;
type Permit = Readonly<{ owner: Owner; grant: LoopPlusReviewScope; planId: string; expiresAt: number;
  completed: Map<string, string> }>;
type Approval = ReturnType<NonNullable<LoopPlusEffectiveCloneReview["readApprovedMaterial"]>>;
type Request = Omit<FrozenCloneReviewRequest, "snapshot">;
type ReportDiagnostic = (reason: ReviewDiagnosticReason) => void;
type EvidenceFiles = Map<string, { file: Awaited<ReturnType<typeof readWorkspaceEvidence>>; eventIds: Set<string> }>;

async function readEventFile(files: EvidenceFiles, eventId: string, root: string, path: string) {
  const key = join(root, path);
  let entry = files.get(key);
  if (!entry) {
    const file = await readWorkspaceEvidence(root, path).catch(() => undefined);
    if (!file) return;
    // Concurrent reviewers reading the same path must all see the first pinned version.
    entry = files.get(key) ?? { file, eventIds: new Set<string>() };
    files.set(key, entry);
  }
  entry.eventIds.add(eventId);
  return entry.file;
}

function reviewText(text: string, maxBytes: number): string {
  if (!isLoopPlusReviewText(text)) return "该项文本不可提供，请记录证据缺口。";
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes ? text : bytes.subarray(0, maxBytes).toString("utf8") + "（内容已截取）";
}

type RecoveryHistory = {
  readRuns: () => readonly TaskRunRecord[];
  readMessages: (cli: TaskRunRecord["cli"], sessionId: string) => readonly import("../webview/types").ChatMessage[];
};

export function createLoopPlusReviewMaterials(history?: RecoveryHistory, communicationRoot = (id: string) => getLoopCommunicationPaths(id).dir) {
  const permits = new Map<string, Permit>();
  const frozen = new WeakMap<AbortSignal, { request: Request; permit: Permit; approval: NonNullable<Approval>;
    inputs: string; reads: EvidenceFiles }>();
  const activeBatches = new WeakMap<Permit, AbortSignal>();

  function sameGrant(task: LoopTaskRecord, tab: string, root: string, route: CloneReviewRoute, grant: LoopPlusReviewScope) {
    const permit = permits.get(task.id);
    return !!permit && permit.planId === digest(task.loopPlusAcceptancePlan ?? null) && isDeepStrictEqual(grant, permit.grant)
      && isDeepStrictEqual(permit.owner, { taskId: task.id, workspace: task.workspaceKey, tab, session: task.sessionId, root, route });
  }

  function issue(task: LoopTaskRecord, tab: string, root: string, route: CloneReviewRoute, grant: LoopPlusReviewScope, signal?: AbortSignal) {
    if (!task.id || win32.basename(task.id) !== task.id || /[. ]$|[:\u0000-\u001f]/u.test(task.id)) return;
    if (!task.sessionId || task.cli !== route.cli || task.status !== "running" || signal?.aborted
      || grant.output !== "acceptance-check-results" || grant.planId !== (task.loopPlusAcceptancePlan?.id ?? LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID)
      || !isDeepStrictEqual(grant.checks, task.loopPlusAcceptancePlan?.checks ?? [])) return;
    if (sameGrant(task, tab, root, route, grant)) return;
    permits.delete(task.id);
    for (const [id, permit] of permits) {
      if (permit.expiresAt <= Date.now() && activeBatches.get(permit)?.aborted !== false) permits.delete(id);
    }
    if (permits.size >= MAX_PERMITS) return;
    const owner = { taskId: task.id, workspace: task.workspaceKey, tab, session: task.sessionId, root, route };
    permits.set(task.id, { owner, grant, planId: digest(task.loopPlusAcceptancePlan ?? null), expiresAt: Date.now() + PERMIT_MAX_AGE_MS, completed: new Map() });
  }

  function observeCompletion(request: LoopPlusAttemptRequest, run: TaskRunRecord, task: LoopTaskRecord) {
    const permit = permits.get(request.taskId);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    const active = snapshot?.running.find(item => item.subtaskId === request.subtaskId && item.attemptId === request.attemptId);
    if (!permit || permit.owner.workspace !== task.workspaceKey || permit.owner.session !== task.sessionId
      || task.status !== "running" || task.runtimeInterrupted || task.userStopSource || task.id !== request.taskId
      || run.status !== "end" || !run.sessionId || run.taskRole !== "subtask" || run.loopTaskId !== task.id
      || run.loopSubtaskId !== request.subtaskId || run.loopAttemptId !== request.attemptId || run.loopRound !== request.round
      || run.cli !== request.targetCli || permit.planId !== digest(task.loopPlusAcceptancePlan ?? null)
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
    const permit = permits.get(task.id);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    if (!permit) return reject("permit-missing");
    if (permit.expiresAt <= Date.now() && !renewForNewBatch && activeBatches.get(permit) !== request.signal) return reject("permit-expired");
    if (request.signal.aborted) return reject("cancelled");
    if ((request.expiresAt ?? Infinity) <= Date.now()) return reject("timeout");
    if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) return reject("task-inactive");
    if (!snapshot) return reject("missing-snapshot");
    if (digest(task.loopPlusAcceptancePlan ?? null) !== permit.planId) return reject("material-conflict");
    if (request.parentTaskId !== owner.taskId || owner.taskId !== task.id || owner.target.cli !== request.route.cli
      || !isDeepStrictEqual(permit.owner, { taskId: task.id, workspace: task.workspaceKey, tab: owner.target.tabId,
        session: owner.target.sessionId, root, route: request.route }) || task.sessionId !== permit.owner.session) return reject("identity-mismatch");
    const pending = selectParallelReviewItems(previewCloneReviewItems(snapshot), snapshot.seenAttempts);
    let runs: readonly TaskRunRecord[] | undefined;
    for (const [index, event] of request.events.entries()) {
      const live = pending[index];
      if (live?.eventId !== event.eventId || live.subtaskId !== event.subtaskId || live.attemptId !== event.attemptId) return reject("batch-changed");
      if (renewForNewBatch && history && permit.completed.get(event.subtaskId) !== event.attemptId) {
        restoreCompletion(permit, task, event, live.detail, runs ??= history.readRuns());
      }
      const completion = permit.completed.get(event.subtaskId);
      if (completion !== event.attemptId) return reject("completion-unobserved");
    }
    // Admission has freshly verified this route. Renew only the existing authority for a new batch.
    if (renewForNewBatch && permit.expiresAt < (request.expiresAt ?? Infinity)) {
      const renewed = { ...permit, expiresAt: Date.now() + PERMIT_MAX_AGE_MS };
      if (request.expiresAt === null) activeBatches.set(renewed, request.signal);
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
      if (item?.attemptId !== event.attemptId || completion !== event.attemptId) return undefined;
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
      return { detail, brief, previous, policyVersion: item.acceptancePolicyVersion ?? 1 as const,
        priorFailures: history?.priorAcceptanceFailures };
    });
  }

  function readApprovedMaterial(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string, report?: ReportDiagnostic): Approval {
    const permit = boundPermit(request, owner, task, root, report);
    if (!permit) return;
    const cached = frozen.get(request.signal);
    if (!cached) { report?.("material-missing"); return; }
    if (cached.permit !== permit || cached.permit.planId !== digest(task.loopPlusAcceptancePlan ?? null)
      || !isDeepStrictEqual(cached.request, request)) { report?.("material-conflict"); return; }
    if (cached.inputs !== digest(reviewDeliveries(request, task, permit))) { report?.("material-drift"); return; }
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
      const changed = await Promise.all([...cached.reads.values()].map(async entry => {
        const users = eventIds.filter(id => entry.eventIds.has(id));
        return users.length && !await entry.file.current() ? users : [];
      }));
      const stale = new Set(changed.flat());
      return stale.size ? { staleEventIds: eventIds.filter(id => stale.has(id)) } : true;
    }
    const rows = reviewDeliveries(request, task, permit);
    const checks = task.loopPlusAcceptancePlan?.checks ?? [];
    const criteria = LOOP_PLUS_DEFAULT_ACCEPTANCE_GROUPS.flatMap(group => group.checks.map(name => ({
      id: name.replace(/ /gu, "-"),
      text: rows[0]?.policyVersion === 3 ? DEFAULT_ACCEPTANCE_CHECK_LABELS[name] : group.guidance,
    })));
    for (const item of LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_DEFINITIONS.filter(def => checks.includes(def.key))) {
      criteria.push({ id: item.key, text: item.key === "other" ? reviewText(task.loopPlusAcceptancePlan!.otherText, 8192) : item.promptRule ?? item.label });
    }
    const materials: CloneReviewMaterial[] = [];
    for (const [i, row] of rows.entries()) {
      if (!row || request.signal.aborted) return false;
      const event = request.events[i];
      const recorded = task.subTasks?.find(subtask => subtask.id === event.subtaskId)?.communicationFile;
      const reportPath = recorded && reviewRelativePath(communicationRoot(task.id), recorded);
      const evidence: CloneReviewMaterial["evidence"][number][] = [
        { id: "dispatch", kind: "delivery", text: row.brief || event.subtaskId },
        reportPath ? { id: "delivery-report", kind: "delivery", text: reportPath }
          : { id: "delivery-report-unavailable", kind: "delivery", text: "本次沟通报告路径缺失或不可用，请在本项验收中说明证据缺口。" },
      ];
      if (row.detail) evidence.push({ id: "execution-result", kind: "delivery", text: reviewText(row.detail, 8192) });
      if (row.previous) evidence.push({ id: "prior-reviews", kind: "delivery", text: reviewText(row.previous, 4096) });
      materials.push({ event, criteria, evidence, reportPolicyVersion: row.policyVersion, priorAcceptanceFailures: row.priorFailures });
    }
    if (request.signal.aborted || permits.get(task.id) !== permit) return false;
    const id = digest([randomUUID(), materials]);
    const approval = { parentTaskId: task.id, route: request.route, codeStateDigest: id, snapshot: { id, materials } };
    frozen.set(request.signal, { request, permit, approval, inputs: digest(rows), reads: new Map() });
    return true;
  }

  async function readEvidence(request: FrozenCloneReviewRequest, eventId: string, location: EvidenceLocation) {
    const cached = frozen.get(request.signal);
    if (!cached || request.signal.aborted || permits.get(request.parentTaskId) !== cached.permit
      || cached.request.reviewRunId !== request.reviewRunId || !cached.request.events.some(event => event.eventId === eventId)) {
      throw new Error("本轮验收已失效");
    }
    const root = location.root === "workspace" ? cached.permit.owner.root : communicationRoot(request.parentTaskId);
    const path = reviewRelativePath(root, location.path);
    if (!path) return "该路径不可读取。";
    if (location.root === "communication") {
      const report = await readCommunicationReport(root, path).catch(() => undefined);
      return report ?? "文件缺失、超限或不可读取。";
    }
    const file = await readEventFile(cached.reads, eventId, root, path);
    if (!file) return "文件缺失、超限或不可读取。";
    if (request.signal.aborted || permits.get(request.parentTaskId) !== cached.permit) throw new Error("本轮验收已失效");
    return file.text;
  }

  return { issue, readEvidence, sameGrant, hasPermit: (taskId: string) => permits.has(taskId), observeCompletion, observeVersion, readApprovedMaterial, revoke: (taskId: string) => permits.delete(taskId) };
}
