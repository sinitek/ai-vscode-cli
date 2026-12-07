import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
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
const REPORT_TEXT_BYTES = 24 * 1024;
const MAX_REPORTED_PATHS = 8;
type Owner = Readonly<{ taskId: string; workspace: string; tab: string; session: string; root: string; route: CloneReviewRoute }>;
type Permit = Readonly<{ owner: Owner; grant: LoopPlusReviewScope; plan: LoopTaskRecord["loopPlusAcceptancePlan"]; expiresAt: number;
  completed: Map<string, string> }>;
type Approval = ReturnType<NonNullable<LoopPlusEffectiveCloneReview["readApprovedMaterial"]>>;
type Request = Omit<FrozenCloneReviewRequest, "snapshot">;
type ReportDiagnostic = (reason: ReviewDiagnosticReason) => void;
type EvidenceFiles = Map<string, Promise<Awaited<ReturnType<typeof readWorkspaceEvidence>> | "missing" | undefined>>;

function readEventFile(files: EvidenceFiles, root: string, path: string) {
  const key = resolve(root, path);
  let file = files.get(key);
  if (!file) {
    file = readWorkspaceEvidence(root, path).catch((error: NodeJS.ErrnoException) =>
      error?.code === "ENOENT" || error?.code === "ENOTDIR" ? "missing" as const : undefined);
    files.set(key, file);
  }
  return file;
}

function reviewText(text: string, maxBytes: number): string {
  if (!isLoopPlusReviewText(text)) return "该项文本不可提供，请记录证据缺口。";
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes ? text : bytes.subarray(0, maxBytes).toString("utf8") + "（内容已截取）";
}

function communicationReference(root: string, reportPath: string, citation: string) {
  const path = citation.replace(/\\/gu, "/");
  if (isAbsolute(path)) return reviewRelativePath(root, path);
  if (!path || win32.parse(path).root || path.includes(":")) return;
  const fromRoot = /^(?:subtasks\/|reviews\/|main-task\.md$)/u.test(path);
  return reviewRelativePath(root, resolve(root, fromRoot ? "." : dirname(reportPath), path));
}

function reportedFilePaths(report: string, root: string, communicationDir: string, reportPath: string, writeFiles: readonly string[]) {
  const paths = new Set<string>();
  const exactPaths = new Set<string>();
  const unavailable = new Set<string>();
  const restrictedReferences = new Set<string>();
  const external = new Set<string>();
  const readable = new Set<string>();
  const attachments = new Set<string>();
  const relativeAttachments = new Map<string, { path: string; link: boolean }>();
  // Compare the advisory write list only to paths actually cited in the report.
  const declared = new Set(writeFiles.map(path => resolve(root, path.replace(/\\/gu, "/"))));
  const extension = /\.(?:[cm]?[jt]s|tsx|jsx|py|json|md|txt|log|yml|yaml|toml|rs|go|java|c|h|cpp|css|html)$/iu;
  const accept = (candidate: string, origin: "mention" | "argument" | "link") => {
    const value = candidate.trim().replace(/:\d+(?::\d+)?$/u, "").replace(/\\/gu, "/");
    const isCommunicationPath = origin === "link" || isAbsolute(value) || /^(?:subtasks\/|reviews\/|main-task\.md$)/u.test(value);
    const attachment = isCommunicationPath ? communicationReference(communicationDir, reportPath, value) : undefined;
    if (attachment && attachment !== reportPath) attachments.add(attachment);
    if (isAbsolute(value)) {
      if (relative(join(communicationDir, reportPath), value) === "") return;
      const local = relative(root, value);
      if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) {
        if (!attachment) external.add(value);
        return;
      }
    }
    const anchored = isAbsolute(value) || /^\.\.?[/\\]/u.test(value);
    const namedDelivery = declared.has(resolve(root, value.replace(/\\/gu, "/")));
    const exact = origin !== "mention" || anchored || namedDelivery;
    const denied = exact ? unavailable : restrictedReferences;
    const path = reviewRelativePath(root, value);
    if (path && attachment && !isAbsolute(value) && attachment !== reportPath && !relativeAttachments.get(path)?.link) {
      relativeAttachments.set(path, { path: attachment, link: origin === "link" });
    }
    // A reviewer can explicitly request a referenced text file even when its type
    // is outside the automatic preview list. All reads still go through the text reader.
    if (path) readable.add(path);
    if (!extension.test(value) && !/(?:^|[/\\])\.gitignore$/u.test(value)) {
      // Dotted method and package names also occur in prose, inline code and CLI arguments.
      // Only an explicitly referenced file can create a gap for an unsupported type.
      if ((origin === "link" || namedDelivery || /[/\\]/u.test(value)) && /^[^\s]+\.[a-z][a-z0-9]{0,9}$/iu.test(win32.basename(value))) denied.add(value);
      return;
    }
    if (!path) {
      if (!attachment || origin !== "link") denied.add(value);
      return;
    }
    paths.add(path);
    if (exact) exactPaths.add(path);
  };
  const tokens = (text: string, origin: "mention" | "argument") => {
    for (const match of text.matchAll(/(?:^|[\s("'，。；、：])([^\s()`"'，。；、：]*?\.[a-z][a-z0-9]{0,9}(?::\d+(?::\d+)?)?)(?=\.?($|[\s)"',;，。；、：]))/giu)) accept(match[1], origin);
  };
  const argumentsIn = (command: string) => {
    const unquoted = command.replace(/"([^"\r\n]*)"|'([^'\r\n]*)'/gu, (_, double: string | undefined, single: string) => {
      accept(double ?? single, "argument");
      return " ";
    });
    tokens(unquoted, "argument");
  };
  const outsideShell = report.replace(/^`{3}(?:sh|bash|zsh|shell|powershell|pwsh|cmd|bat)[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gimu,
    (_, commands: string) => { argumentsIn(commands); return "\n"; });
  // Consume complete quoted paths before tokenizing prose. A component of a
  // rejected absolute path or a filename containing spaces is never a grant.
  const prose = outsideShell.replace(/`([^`\r\n]{1,2048})`/gu, (_, candidate: string) => {
    if (/^\s*(?:(?:cd|node|npm|npx|pnpm|yarn|bun|git|java|javac|cat)\s|[\w.-]+\s+-[\w-])/u.test(candidate)) argumentsIn(candidate);
    else accept(candidate, "mention");
    return " ";
  });
  // Consume the complete Markdown destination so its line fragment never
  // becomes part of the path passed to the workspace permission check.
  const remaining = prose.replace(/\]\((?:<([^<>\r\n]+)>|([^()\s<>]+))\)/gu,
    (_, enclosed: string | undefined, plain: string) => {
      const destination = (enclosed ?? plain).split("#", 1)[0];
      if (destination && !/^[a-z][\w+.-]*:\/\//iu.test(destination)) accept(destination, "link");
      return "] ";
    });
  tokens(remaining, "mention");
  const all = [...exactPaths, ...[...paths].filter(path => !exactPaths.has(path))];
  return { paths: all.slice(0, MAX_REPORTED_PATHS), readable, attachments, relativeAttachments, exactPaths, omitted: Math.max(0, exactPaths.size - MAX_REPORTED_PATHS),
    omittedReferences: Math.max(0, all.length - Math.max(MAX_REPORTED_PATHS, exactPaths.size)),
    unavailable: unavailable.size, restrictedReferences: restrictedReferences.size, external: external.size };
}

// Keep the report, dispatch, gap notices and file names intact. Share the remaining
// space among pinned files, retaining both ends of each long source in FIFO order.
function fitReviewSources(evidence: CloneReviewMaterial["evidence"][number][], budget: number) {
  let remaining = budget - evidence.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0);
  if (remaining >= 0) return evidence;
  const sources = evidence.flatMap((item, index) => {
    if (!/^reported-(?:communication-)?source-\d+$/u.test(item.id)) return [];
    const start = item.text.indexOf("\n") + 1;
    const body = Buffer.from(item.text.slice(start));
    remaining += body.length;
    return [{ index, prefix: item.text.slice(0, start), body }];
  }).sort((a, b) => a.body.length - b.body.length);
  const marker = "\n（文件过长，中段已省略）\n";
  for (const [i, { index, prefix, body }] of sources.entries()) {
    const share = Math.floor(remaining / (sources.length - i));
    if (body.length <= share) { remaining -= body.length; continue; }
    if (share < 256) break;
    const half = Math.floor((share - Buffer.byteLength(marker)) / 2);
    let end = half, start = body.length - half;
    while ((body[end] & 0xc0) === 0x80) end--;
    while ((body[start] & 0xc0) === 0x80) start++;
    evidence[index] = { ...evidence[index], text: prefix + body.toString("utf8", 0, end) + marker + body.toString("utf8", start) };
    remaining -= end + Buffer.byteLength(marker) + body.length - start;
  }
  let left = budget;
  const bounded = evidence.filter(item => {
    const bytes = Buffer.byteLength(item.text);
    if (bytes > left) return false;
    left -= bytes;
    return true;
  });
  if (bounded.length !== evidence.length) bounded.push({ id: "material-budget-unavailable", kind: "delivery",
    text: "部分材料超过本事件的输入预算，证据不完整。" });
  return bounded;
}

type RecoveryHistory = {
  readRuns: () => readonly TaskRunRecord[];
  readMessages: (cli: TaskRunRecord["cli"], sessionId: string) => readonly import("../webview/types").ChatMessage[];
};

export function createLoopPlusReviewMaterials(history?: RecoveryHistory, communicationRoot = (id: string) => getLoopCommunicationPaths(id).dir) {
  const permits = new Map<string, Permit>();
  const frozen = new WeakMap<AbortSignal, { request: Request; permit: Permit; approval: NonNullable<Approval>;
    reads: EvidenceFiles; readable: Map<string, { workspace: Set<string>; communication: Set<string> }> }>();
  const activeBatches = new WeakMap<Permit, AbortSignal>();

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
    const permit = permits.get(task.id);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    if (!permit) return reject("permit-missing");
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
    // Reconnecting Codex gives the current configuration a new opaque binding ID.
    // A new batch can obtain a fresh permit from its own native main turn.
    if (signed.route.configId !== route.configId) return reject(renewForNewBatch && route.cli === "codex" ? "permit-binding-changed" : "route-changed");
    const pending = selectParallelReviewItems(previewCloneReviewItems(snapshot), snapshot.seenAttempts);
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
      // Workspace evidence is pinned when first read. Receipt completion uses
      // that exact content and must not stat or reread paths after review.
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
    const reads: EvidenceFiles = new Map();
    const readable = new Map<string, { workspace: Set<string>; communication: Set<string> }>();
    const communicationDir = communicationRoot(task.id);
    for (const [i, row] of rows.entries()) {
      if (!row || request.signal.aborted || permits.get(task.id) !== permit) return false;
      const event = request.events[i];
      const subtask = task.subTasks?.find(subtask => subtask.id === event.subtaskId);
      const recorded = subtask?.communicationFile;
      const reportPath = recorded && reviewRelativePath(communicationDir, recorded);
      const handoff = reportedFilePaths([subtask?.prompt, row.detail].filter(Boolean).join("\n"), root, communicationDir, reportPath || "", subtask?.writeFiles ?? []);
      const paths = handoff.readable;
      for (const declared of subtask?.writeFiles ?? []) {
        const path = reviewRelativePath(root, declared);
        if (path) paths.add(path);
      }
      readable.set(event.eventId, { workspace: paths, communication: handoff.attachments });
      const evidence: CloneReviewMaterial["evidence"][number][] = [
        { id: "dispatch", kind: "delivery", text: row.brief || event.subtaskId },
        { id: "execution-result", kind: "delivery", text: `执行终态：${row.outcome}${row.detail ? `\n执行说明：${reviewText(row.detail, 8192)}` : ""}` },
        reportPath ? { id: "delivery-report", kind: "delivery", text: reportPath }
          : { id: "delivery-report-unavailable", kind: "delivery", text: "本次沟通报告路径缺失或不可用，请在本项验收中说明证据缺口。" },
      ];
      if (reportPath) {
        const fileReport = await readWorkspaceEvidence(communicationDir, reportPath).catch(() => undefined);
        if (fileReport?.text) {
          const report = fileReport.text;
          evidence.push({ id: "delivery-report-content", kind: "delivery", text: reviewText(report, REPORT_TEXT_BYTES) });
          if (fileReport.size > REPORT_TEXT_BYTES) {
            evidence.push({ id: "delivery-report-truncated-unavailable", kind: "delivery",
              text: "报告正文未完整提供，无法核对省略部分的证据引用。" });
          }
          const sourceEvidence = reportedFilePaths(report, root, communicationDir, reportPath, subtask?.writeFiles ?? []);
          for (const path of sourceEvidence.readable) paths.add(path);
          for (const path of sourceEvidence.attachments) handoff.attachments.add(path);
          const selectedPaths = sourceEvidence.paths.slice(0, MAX_REPORTED_PATHS);
          const mappedAttachments = new Set(selectedPaths.flatMap(path => {
            const attachment = sourceEvidence.relativeAttachments.get(path);
            return attachment ? [attachment.path] : [];
          }));
          const remainingAttachmentSlots = Math.max(0, MAX_REPORTED_PATHS - selectedPaths.length);
          const standaloneAttachments = [...sourceEvidence.attachments].filter(path => !mappedAttachments.has(path));
          const selectedAttachments = standaloneAttachments.slice(0, remainingAttachmentSlots);
          for (const [index, path] of selectedPaths.entries()) {
            if (request.signal.aborted || permits.get(task.id) !== permit) return false;
            // Markdown destinations are relative to the report. Older reports
            // also use workspace-relative links and plain workspace file names.
            const sibling = sourceEvidence.relativeAttachments.get(path);
            const first = sibling?.link ? [communicationDir, sibling.path] as const : [root, path] as const;
            let file = await readEventFile(reads, ...first);
            let sourcePath = first[1];
            if (file === "missing" && sibling) {
              const fallback = sibling.link ? [root, path] as const : [communicationDir, sibling.path] as const;
              file = await readEventFile(reads, ...fallback);
              if (file && file !== "missing") sourcePath = fallback[1];
            }
            const content = file && file !== "missing" ? file.text : undefined;
            if (content === undefined && !sourceEvidence.exactPaths.has(path)) {
              evidence.push({ id: `reported-reference-${index + 1}`, kind: "delivery",
                text: `${path}\n报告提及此相对路径，${file === "missing" ? "本工作区中未找到" : "宿主未能读取其内容"}。请结合实际交付说明该引用的作用。` });
            } else {
              evidence.push({ id: content !== undefined ? `reported-source-${index + 1}` : `reported-source-unavailable-${index + 1}`, kind: "delivery",
                text: content !== undefined ? `${sourcePath}\n${content}` : `${path}\n文件缺失或不可读取，请记录证据缺口。` });
            }
          }
          for (const [index, path] of selectedAttachments.entries()) {
            if (request.signal.aborted || permits.get(task.id) !== permit) return false;
            const file = await readEventFile(reads, communicationDir, path);
            evidence.push({ id: file && file !== "missing" ? `reported-communication-source-${index + 1}` : `reported-communication-source-unavailable-${index + 1}`,
              kind: "delivery", text: file && file !== "missing" ? `${path}\n${file.text}` : `${path}\n文件缺失或不可读取，请记录证据缺口。` });
          }
          if (sourceEvidence.external) evidence.push({ id: "reported-reference-external", kind: "delivery",
            text: `报告中有 ${sourceEvidence.external} 个工作区以外的路径。宿主只提供本任务已获准的冻结证据。` });
          if (sourceEvidence.restrictedReferences) evidence.push({ id: "reported-reference-restricted", kind: "delivery",
            text: `报告中提及 ${sourceEvidence.restrictedReferences} 个受文件读取规则限制的路径。请根据本项已提供的材料说明其与交付的关系。` });
          if (sourceEvidence.omitted) evidence.push({ id: "reported-source-limit", kind: "delivery",
            text: `报告另引用了 ${sourceEvidence.omitted} 个工作区文件，超过单项最多读取 ${MAX_REPORTED_PATHS} 个的限制，请记录未读取证据缺口。` });
          const omittedAttachments = standaloneAttachments.length - selectedAttachments.length;
          if (sourceEvidence.omittedReferences) evidence.push({ id: "reported-reference-limit", kind: "delivery",
            text: `本事件已达到 ${MAX_REPORTED_PATHS} 个文件的读取上限，报告另提及 ${sourceEvidence.omittedReferences} 个路径未读取。请核对其与交付的关系。` });
          if (omittedAttachments) evidence.push({ id: "reported-communication-reference-limit", kind: "delivery",
            text: `本事件最多补读 ${MAX_REPORTED_PATHS} 个文件，另有 ${omittedAttachments} 个沟通附件未读取。` });
          if (sourceEvidence.unavailable) evidence.push({ id: "reported-source-unavailable", kind: "delivery",
            text: `报告另引用了 ${sourceEvidence.unavailable} 个工作区路径，未附文件预览。请按派发要求判断其与交付的关系。` });
        } else {
          evidence.push({ id: "delivery-report-content-unavailable", kind: "delivery",
            text: "沟通报告缺失、超限或不可读取，请记录证据缺口。" });
        }
      }
      if (row.previous) evidence.push({ id: "prior-reviews", kind: "delivery", text: reviewText(row.previous, 4096) });
      // Each three-event session shares the 192 KiB freeze budget. Reserve room
      // for an explicit gap even when a single report cites several large files.
      const budget = 64 * 1024 - 256 - criteria.reduce((n, item) => n + Buffer.byteLength(item.text), 0);
      const bounded = fitReviewSources(evidence, budget);
      materials.push({ event, criteria, evidence: bounded, reportPolicyVersion: row.policyVersion, priorAcceptanceFailures: row.priorFailures });
    }
    if (request.signal.aborted || permits.get(task.id) !== permit) return false;
    const approval = { parentTaskId: task.id, route: request.route, snapshot: { id: randomUUID(), materials } };
    frozen.set(request.signal, { request, permit, approval, reads, readable });
    return true;
  }

  async function readEvidence(request: FrozenCloneReviewRequest, eventId: string, location: EvidenceLocation) {
    const cached = frozen.get(request.signal);
    if (!cached || request.signal.aborted || permits.get(request.parentTaskId) !== cached.permit
      || cached.approval.snapshot.id !== request.snapshot.id || cached.request.reviewRunId !== request.reviewRunId || !cached.request.events.some(event => event.eventId === eventId)) {
      throw new Error("本轮验收已失效");
    }
    const root = location.root === "workspace" ? cached.permit.owner.root : communicationRoot(request.parentTaskId);
    let path = reviewRelativePath(root, location.path);
    const allowed = cached.readable.get(eventId)?.[location.root];
    if (location.root === "communication") {
      const material = cached.approval.snapshot.materials.find(item => item.event.eventId === eventId);
      const reportPath = material?.evidence.find(item => item.id === "delivery-report")?.text;
      if (path && path === reportPath) {
        return material?.evidence.find(item => item.id === "delivery-report-content")?.text ?? "报告缺失或不可读取。";
      }
      if (!path || !allowed?.has(path)) path = communicationReference(root, reportPath ?? "", location.path);
    }
    if (!path) return "该路径不可读取。";
    if (!allowed?.has(path)) return "本项材料中缺失该文件引用。";
    const file = await readEventFile(cached.reads, root, path);
    return file && file !== "missing" ? file.text : "文件缺失或不可读取。";
  }

  return { issue, readEvidence, sameGrant, hasPermit: (taskId: string) => permits.has(taskId), observeCompletion, observeVersion, readApprovedMaterial, revoke: (taskId: string) => permits.delete(taskId) };
}
