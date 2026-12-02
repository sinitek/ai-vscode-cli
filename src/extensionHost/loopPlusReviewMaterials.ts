import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, lstat, realpath, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, TextDecoder } from "node:util";
import {
  LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_DEFINITIONS,
  LOOP_PLUS_DEFAULT_ACCEPTANCE_GROUPS,
  LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID,
} from "../loopPlusAcceptancePlan";
import { isLoopPlusReviewText, LOOP_PLUS_REVIEW_MAX_FILE_BYTES, safeReviewPath, type LocalReviewFile, type LoopPlusReviewScope } from "../loopPlusReviewScope";
import { normalizeLoopWriteFiles } from "../loopParallel";
import type { LoopTaskRecord } from "../loopTaskStore";
import { previewCloneReviewItems, type LoopPlusSchedulerSnapshot } from "../loopPlusScheduler";
import { assignCloneReviewMaterials, CLONE_REVIEW_EVENT_MAX, CLONE_REVIEW_TIME_MAX_MS, type CloneReviewMaterial, type CloneReviewRoute, type FrozenCloneReviewRequest } from "../loopplusclonereview";
import type { TaskRunRecord } from "../promptRunState";
import { renderLoopCommunicationMarkdown } from "../loopCommunicationFilePreview";
import { checkPublicModule, committedText, publicModulePaths, readReviewGit, ReviewGitReadError } from "./loopPlusPublicModuleCheck";
import type { ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";
import type { CloneReviewOwner, LoopPlusAttemptRequest } from "./loopPlusOrchestration";
import type { LoopPlusEffectiveCloneReview } from "./loopplusclonereviewintegration";

const PERMIT_MAX_AGE_MS = 10 * 60_000;
const MAX_PERMITS = 32;
const MAX_FILES = 12;
const MAX_REVIEWER_INPUT_BYTES = 96 * 1024;
const OPTIONAL_GIT_READ_MS = 15_000;
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const digest = (value: unknown) => sha(JSON.stringify(value));
const stat = (file: string) => lstat(file, { bigint: true });
const statId = ({ dev, ino, mode, nlink, size, mtimeNs, ctimeNs }: Awaited<ReturnType<typeof stat>>) =>
  [dev, ino, mode, nlink, size, mtimeNs, ctimeNs].join(":");
const directoryId = ({ dev, ino, mode }: Awaited<ReturnType<typeof stat>>) => [dev, ino, mode].join(":");

type Owner = Readonly<{ taskId: string; workspace: string; tab: string; session: string; root: string; route: CloneReviewRoute }>;
type PackageContract = Readonly<{ base: string; manifest: string }>;
type Permit = Readonly<{ owner: Owner; grant: LoopPlusReviewScope; scope: readonly LocalReviewFile[]; contract?: PackageContract; planId: string; expiresAt: number;
  completed: Map<string, { attemptId: string; items: readonly LocalReviewFile[]; readOnlyDelivery: boolean }> }>;
type Approval = ReturnType<NonNullable<LoopPlusEffectiveCloneReview["readApprovedMaterial"]>>;
type Request = Omit<FrozenCloneReviewRequest, "snapshot">;
type ReportDiagnostic = (reason: ReviewDiagnosticReason) => void;

function materialReadSignal(owner?: AbortSignal, expiresAt?: number): AbortSignal {
  const remaining = expiresAt === undefined ? CLONE_REVIEW_TIME_MAX_MS : Math.max(0, Math.min(CLONE_REVIEW_TIME_MAX_MS, expiresAt - Date.now()));
  const deadline = AbortSignal.timeout(remaining);
  return owner ? AbortSignal.any([owner, deadline]) : deadline;
}

async function workspaceIdentity(root: string): Promise<string> {
  const directory = await stat(root);
  if (!directory.isDirectory() || await realpath(root) !== root) throw new Error("invalid review root");
  return directoryId(directory);
}

async function workspaceHead(root: string, signal: AbortSignal, report?: ReportDiagnostic, required = false): Promise<string | undefined> {
  try {
    try {
      await stat(join(root, ".git"));
    } catch (error) {
      if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new ReviewGitReadError();
    }
    const readSignal = required ? signal : AbortSignal.any([signal, AbortSignal.timeout(OPTIONAL_GIT_READ_MS)]);
    const stdout = await readReviewGit(root, ["rev-parse", "--show-toplevel", "HEAD"], 8192, readSignal, () => report?.("material-git-retry"));
    const result = stdout.toString("utf8").trimEnd().split(/\r?\n/u);
    if (result.length !== 2 || await realpath(result[0]) !== root || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(result[1])) {
      throw new ReviewGitReadError();
    }
    return result[1];
  } catch (error) {
    signal.throwIfAborted();
    if (required) throw error;
    report?.("material-git-unavailable");
    return undefined;
  }
}

function safeDeclaredFile(path: string): boolean {
  return path === ".gitignore" || safeReviewPath(path) || (path.startsWith(".tmp/") && safeReviewPath(path.slice(5)));
}

function localFileCheck(path: string): LocalReviewFile {
  return { path, check: path.startsWith(".tmp/") ? "path-state" : "text-file" };
}

// A declared temporary path may be a directory, a binary artifact or the target of a cleanup.
// Only record its presence/type. Never enumerate or open its contents.
async function temporaryPathState(root: string, relative: string) {
  const ids = [];
  let pathname = root;
  const parts = relative.split("/");
  for (const [index, part] of parts.entries()) {
    pathname = join(pathname, part);
    let entry;
    try { entry = await stat(pathname); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { ids, state: "不存在" };
    }
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !(index === parts.length - 1 && entry.isFile() && entry.nlink === 1n))) {
      throw new Error("invalid temporary delivery");
    }
    ids.push(index === parts.length - 1 ? statId(entry) : directoryId(entry));
    if (index === parts.length - 1) return { ids, state: entry.isDirectory() ? "目录存在" : "文件存在" };
  }
  throw new Error("invalid temporary path");
}

async function readDelivery(root: string, allowed: LocalReviewFile) {
  if (allowed.check === "path-state") {
    const state = await temporaryPathState(root, allowed.path);
    return { allowed, buffer: Buffer.from(state.state), stillCurrent: async () =>
      isDeepStrictEqual(await temporaryPathState(root, allowed.path), state) };
  }
  let pathname = root;
  const parts = allowed.path.split("/");
  const directories = [{ pathname, identity: directoryId(await stat(pathname)) }];
  for (const part of parts.slice(0, -1)) {
    pathname = join(pathname, part);
    const directory = await stat(pathname);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error("invalid review directory");
    directories.push({ pathname, identity: directoryId(directory) });
  }
  pathname = join(pathname, parts.at(-1)!);
  const before = await stat(pathname);
  if (!before.isFile() || before.nlink !== 1n) throw new Error("invalid review file");
  const identity = statId(before);
  const stillCurrent = async () => statId(await stat(pathname)) === identity
    && (await Promise.all(directories.map(async dir => directoryId(await stat(dir.pathname)) === dir.identity))).every(Boolean);
  if (before.size > BigInt(LOOP_PLUS_REVIEW_MAX_FILE_BYTES)) {
    if (allowed.check !== "text-file") throw new Error("invalid review file");
    return { allowed: { ...allowed, check: "path-state" as const }, buffer: Buffer.from(`文件存在，共 ${before.size} 字节`), stillCurrent };
  }
  const fd = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (statId(await fd.stat({ bigint: true })) !== identity) throw new Error("file changed");
    const buffer = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead: count } = await fd.read(buffer, offset, buffer.length - offset, offset);
      if (!count) throw new Error("short read");
      offset += count;
    }
    if (!await stillCurrent() || statId(await fd.stat({ bigint: true })) !== identity) throw new Error("file changed");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    if (!isLoopPlusReviewText(text)) throw new Error("unsupported review content");
    return { allowed, buffer, stillCurrent };
  } finally {
    await fd.close();
  }
}

type RecoveryHistory = {
  readRuns: () => readonly TaskRunRecord[];
  readMessages: (cli: TaskRunRecord["cli"], sessionId: string) => readonly import("../webview/types").ChatMessage[];
};

export function createLoopPlusReviewMaterials(history?: RecoveryHistory) {
  const permits = new Map<string, Permit>();
  const frozen = new WeakMap<AbortSignal, { request: Request; permit: Permit; approval: NonNullable<Approval>;
    current: (signal: AbortSignal, report?: ReportDiagnostic) => Promise<boolean>;
    planId: string; deliveryDigests: readonly string[]; probes: number }>();
  const attempted = new WeakSet<AbortSignal>();

  function sameGrant(task: LoopTaskRecord, tab: string, root: string, route: CloneReviewRoute, grant: LoopPlusReviewScope) {
    const permit = permits.get(task.id);
    return !!permit && permit.planId === digest(task.loopPlusAcceptancePlan ?? null) && isDeepStrictEqual(grant, permit.grant)
      && isDeepStrictEqual(permit.owner, { taskId: task.id, workspace: task.workspaceKey, tab, session: task.sessionId, root, route });
  }

  async function issue(task: LoopTaskRecord, tab: string, root: string, route: CloneReviewRoute, grant: LoopPlusReviewScope, signal?: AbortSignal) {
    if (!task.sessionId || task.cli !== route.cli || task.status !== "running" || signal?.aborted
      || grant.output !== "acceptance-check-results" || grant.checks.includes("other") || grant.planId !== (task.loopPlusAcceptancePlan?.id ?? LOOP_PLUS_SYSTEM_ACCEPTANCE_PLAN_ID)
      || !isDeepStrictEqual(grant.checks, task.loopPlusAcceptancePlan?.checks ?? [])) return;
    if (sameGrant(task, tab, root, route, grant)) return;
    permits.delete(task.id);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    const latest = new Map(snapshot?.seenAttempts.map(attempt => [attempt.subtaskId, attempt]));
    const scopedFiles = new Map(grant.previewFiles.map(file => [file.path.toLowerCase(), file]));
    for (const { id, writeFiles } of task.subTasks ?? []) {
      const disposition = latest.get(id)?.disposition;
      if (disposition && disposition !== "open" && disposition !== "finished") continue;
      for (const path of writeFiles ?? []) {
        if (scopedFiles.size >= MAX_FILES) break;
        if (safeDeclaredFile(path) && !scopedFiles.has(path.toLowerCase())) {
          scopedFiles.set(path.toLowerCase(), path === ".gitignore" || path.startsWith(".tmp/") ? localFileCheck(path) : { path, check: "delivery-source" });
        }
      }
    }
    if (scopedFiles.size > MAX_FILES) return;
    let scope = [...scopedFiles.values()];
    try {
      if (permits.size >= MAX_PERMITS) {
        for (const [id, permit] of permits) if (permit.expiresAt <= Date.now()) permits.delete(id);
      }
      if (permits.size >= MAX_PERMITS) return;
      const owner = Object.freeze({ taskId: task.id, workspace: task.workspaceKey, tab, session: task.sessionId, root, route });
      const permit: Permit = { owner, scope, grant, planId: digest(task.loopPlusAcceptancePlan ?? null), expiresAt: Date.now() + PERMIT_MAX_AGE_MS, completed: new Map() };
      permits.set(task.id, permit);
      if (await realpath(root) !== root) return;
      const observed = await readDelivery(root, { path: "package.json", check: "public-esm" });
      const paths = publicModulePaths(observed.buffer.toString("utf8"));
      if (!paths.length) return;
      for (const path of paths) scopedFiles.set(path.toLowerCase(), { path, check: "public-esm" });
      scope = [...scopedFiles.values()];
      if (scope.length > MAX_FILES) return;
      const readSignal = materialReadSignal(signal);
      const base = await workspaceHead(root, readSignal);
      if (!base) return;
      const manifest = await committedText(root, base, "package.json", readSignal);
      if (manifest !== observed.buffer.toString("utf8") || !await observed.stillCurrent() || signal?.aborted || permits.get(task.id) !== permit) return;
      permits.set(task.id, { ...permit, contract: { base, manifest }, scope });
    } catch { return; }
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
    for (const [id, completion] of permit.completed) if (!outstanding.has(completion.attemptId)) permit.completed.delete(id);
    permit.completed.delete(request.subtaskId);
    const readOnlyDelivery = request.execution?.role === "general" && request.writeFiles.length === 0;
    if (request.writeFiles.length > MAX_FILES || !request.writeFiles.length && !readOnlyDelivery) return;
    const declared = task.subTasks?.find(subtask => subtask.id === request.subtaskId)?.writeFiles;
    const normalized = normalizeLoopWriteFiles(request.writeFiles);
    const recordedPathsMatch = declared?.length === request.writeFiles.length && normalized.length === declared.length
      && request.writeFiles.every(safeDeclaredFile) && declared.every(safeDeclaredFile)
      && isDeepStrictEqual(active.writeFiles, normalized) && isDeepStrictEqual(normalizeLoopWriteFiles(declared), normalized);
    const items: LocalReviewFile[] = [];
    for (const path of recordedPathsMatch ? declared : request.writeFiles) {
      const permitted = permit.scope.find(item => item.path === path);
      if (permitted) items.push(permitted);
      else if (recordedPathsMatch) {
        // Dispatch can follow the initial grant. Only a local check result is in scope for these files.
        items.push(localFileCheck(path));
      } else return;
    }
    permit.completed.set(request.subtaskId, { attemptId: request.attemptId, items, readOnlyDelivery });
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
    const paths = subtask.writeFiles ?? [];
    const readOnlyDelivery = subtask.taskType === "general" && paths.length === 0;
    if ((!paths.length && !readOnlyDelivery) || paths.length > MAX_FILES || !paths.every(safeDeclaredFile)) return;
    const items = paths.map(path => permit.grant.previewFiles.find(item => item.path === path)
      ?? permit.scope.find(item => item.path === path && item.check === "public-esm")
      ?? localFileCheck(path));
    permit.completed.set(event.subtaskId, { attemptId: event.attemptId, items, readOnlyDelivery });
  }

  function boundPermit(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string,
    reportDiagnostic?: (reason: ReviewDiagnosticReason) => void, renewForNewBatch = false) {
    const reject = (reason: ReviewDiagnosticReason) => { reportDiagnostic?.(reason); return undefined; };
    const permit = permits.get(task.id);
    const snapshot = task.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    if (!permit) return reject("permit-missing");
    if (permit.expiresAt <= Date.now() && !renewForNewBatch) return reject("permit-expired");
    if (request.signal.aborted) return reject("cancelled");
    if (request.expiresAt <= Date.now()) return reject("timeout");
    if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) return reject("task-inactive");
    if (!snapshot) return reject("missing-snapshot");
    if (digest(task.loopPlusAcceptancePlan ?? null) !== permit.planId) return reject("material-conflict");
    if (request.parentTaskId !== owner.taskId || owner.taskId !== task.id || owner.target.cli !== request.route.cli
      || !isDeepStrictEqual(permit.owner, { taskId: task.id, workspace: task.workspaceKey, tab: owner.target.tabId,
        session: owner.target.sessionId, root, route: request.route }) || task.sessionId !== permit.owner.session) return reject("identity-mismatch");
    const pending = previewCloneReviewItems(snapshot);
    const latestBySubtask = new Map(snapshot.seenAttempts.map(attempt => [attempt.subtaskId, attempt]));
    let runs: readonly TaskRunRecord[] | undefined;
    for (const [index, event] of request.events.entries()) {
      const live = pending[index];
      const latest = latestBySubtask.get(event.subtaskId);
      if (live?.eventId !== event.eventId || live.subtaskId !== event.subtaskId || live.attemptId !== event.attemptId
        || latest?.attemptId !== event.attemptId) return reject("batch-changed");
      if (live.outcome !== "completed" || latest.disposition !== "finished" || latest.outcome !== "completed") return reject("attempt-not-completed");
      if (renewForNewBatch && history && permit.completed.get(event.subtaskId)?.attemptId !== event.attemptId) {
        restoreCompletion(permit, task, event, live.detail, runs ??= history.readRuns());
      }
      if (permit.completed.get(event.subtaskId)?.attemptId !== event.attemptId) return reject("completion-unobserved");
    }
    // Admission has freshly verified this route. Renew only the existing authority for a new batch.
    if (renewForNewBatch && permit.expiresAt < request.expiresAt) {
      const renewed = { ...permit, expiresAt: Date.now() + PERMIT_MAX_AGE_MS };
      permits.set(task.id, renewed);
      return renewed;
    }
    return permit;
  }

  function readApprovedMaterial(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string): Approval {
    const cached = frozen.get(request.signal);
    return cached && cached.permit === boundPermit(request, owner, task, root) && cached.planId === digest(task.loopPlusAcceptancePlan ?? null)
      && isDeepStrictEqual(cached.request, request) ? cached.approval : undefined;
  }

  async function observeVersion(request: Request, owner: CloneReviewOwner, task: LoopTaskRecord, root: string,
    reportDiagnostic?: ReportDiagnostic): Promise<boolean> {
    const reject = (reason: ReviewDiagnosticReason): false => {
      reportDiagnostic?.(reason);
      return false;
    };
    if (!request.events.length || request.events.length > CLONE_REVIEW_EVENT_MAX) return reject("invalid-request");
    const permit = boundPermit(request, owner, task, root, reportDiagnostic, !attempted.has(request.signal));
    if (!permit) return false;
    const readSignal = materialReadSignal(request.signal, request.expiresAt);
    const onRetry = () => reportDiagnostic?.("material-git-retry");
    try {
      const plan = task.loopPlusAcceptancePlan;
      const planId = digest(plan ?? null);
      const scheduler = task.loopPlus as LoopPlusSchedulerSnapshot;
      const pending = new Map([scheduler.currentReview, ...scheduler.reviewQueue].flatMap(item => item ? [[item.eventId, item] as const] : []));
      const deliveries = request.events.map((event) => {
        const item = pending.get(event.eventId);
        const completion = permit.completed.get(event.subtaskId);
        if (item?.eventId !== event.eventId || !completion || completion.attemptId !== event.attemptId) return undefined;
        if (completion.items.length) return { files: completion.items, detail: undefined as string | undefined };
        const detail = item.detail;
        return completion.readOnlyDelivery && detail && Buffer.byteLength(detail) <= LOOP_PLUS_REVIEW_MAX_FILE_BYTES
          && isLoopPlusReviewText(detail) ? { files: [], detail } : undefined;
      });
      if (deliveries.some(delivery => !delivery)) {
        return reject("missing-readonly-delivery");
      }
      const selectedPaths = new Set(deliveries.flatMap(delivery => delivery!.files
        .map(file => file.path.replace(/\\/gu, "/").toLowerCase())));
      const requiresPackageContract = deliveries.some(delivery => delivery!.files.some(file => file.check === "public-esm"));
      if (requiresPackageContract) selectedPaths.add("package.json");
      if (selectedPaths.size) {
        for (const running of scheduler.running) {
          const declared = new Set(running.writeFiles.map(path => path.replace(/\\/gu, "/").toLowerCase()));
          const subtask = task.subTasks?.find(candidate => candidate.id === running.subtaskId);
          if (!declared.size) {
            if (subtask?.taskType !== "general") {
              return reject("active-write-conflict");
            }
          } else if ([...declared].some(path => [...selectedPaths].some(selected =>
            selected === path || selected.startsWith(path + "/") || path.startsWith(selected + "/")))) {
            return reject("active-write-conflict");
          }
        }
      }
      const cached = frozen.get(request.signal);
      if (cached) {
        const currentDeliveryDigests = deliveries.map(delivery => digest(delivery!.detail ?? null));
        if (++cached.probes <= 7 && isDeepStrictEqual(currentDeliveryDigests, cached.deliveryDigests)
          && readApprovedMaterial(request, owner, task, root) && await cached.current(readSignal, reportDiagnostic)) return true;
        frozen.delete(request.signal);
        return reject(cached.probes > 7 ? "material-probe-limit" : "material-drift");
      }
      if (attempted.has(request.signal)) return reject("duplicate");
      attempted.add(request.signal);
      const directory = await workspaceIdentity(root);
      const base = await workspaceHead(root, readSignal, reportDiagnostic);
      const groups = deliveries.map(delivery => delivery!.files.map(file =>
        !base && file.check === "public-esm" ? localFileCheck(file.path) : file));
      const paths = groups.flat().map(item => item.path.toLowerCase());
      if (new Set(paths).size !== paths.length || groups.some(group => group.length > MAX_FILES)) return reject("material-limit");
      const needsContract = groups.some(group => group.some(item => item.check === "public-esm"));
      const contract = permit.contract;
      const manifestFile = needsContract ? await readDelivery(root, { path: "package.json", check: "public-esm" }) : undefined;
      if (needsContract && (!contract || base !== contract.base || manifestFile?.buffer.toString("utf8") !== contract.manifest)) {
        return reject("material-drift");
      }
      const inputs = await Promise.all(groups.map(group => Promise.all(group.map(item => readDelivery(root, item)))));
      const files = inputs.flat();
      const observed = manifestFile ? [...files, manifestFile] : files;
      const groupBudgets = assignCloneReviewMaterials(inputs).flatMap(assignment => {
        const bytes = assignment.flat().reduce((sum, file) => sum + file.buffer.length, manifestFile?.buffer.length ?? 0);
        const budget = { remaining: MAX_REVIEWER_INPUT_BYTES - bytes };
        return assignment.map(() => budget);
      });
      if (groupBudgets.some(budget => budget.remaining < 0)) return reject("material-limit");
      const codeStateDigest = digest([randomBytes(24).toString("hex"), directory, base, permit.scope,
        observed.map(file => [file.allowed.path, sha(file.buffer)]), deliveries.map(delivery => delivery!.detail ?? null)]);
      const current = async (signal: AbortSignal, report?: ReportDiagnostic) => {
        if (base) {
          const liveBase = await workspaceHead(root, signal, report, needsContract);
          if (liveBase !== undefined && liveBase !== base) return false;
        }
        signal.throwIfAborted();
        if (await workspaceIdentity(root) !== directory || !(await Promise.all(observed.map(file => file.stillCurrent()))).every(Boolean)
          || boundPermit(request, owner, task, root) !== permit) return false;
        const live = task.loopPlus as LoopPlusSchedulerSnapshot;
        const details = new Map([live.currentReview, ...live.reviewQueue].flatMap(item => item ? [[item.eventId, item.detail] as const] : []));
        return request.events.every((event, index) => deliveries[index]!.detail === undefined || details.get(event.eventId) === deliveries[index]!.detail);
      };
      const baseline = LOOP_PLUS_DEFAULT_ACCEPTANCE_GROUPS.flatMap(group => group.checks.map(id => ({ id: id.replace(/ /gu, "-"), text: group.guidance })));
      const selected = plan ? LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_DEFINITIONS
        .filter(item => item.key !== "other" && plan.checks.includes(item.key))
        .map(item => ({ id: item.key, text: item.promptRule ?? item.label })) : [];
      if (plan?.checks.includes("other") && plan.otherText) return reject("material-conflict");
      const isolated = needsContract ? await mkdtemp(join(tmpdir(), "loopplus-review-input-")) : undefined;
      try {
        const materials = [];
        for (const [index, event] of request.events.entries()) {
          const criteria: { id: string; text: string }[] = [...baseline, ...selected];
          const evidence: CloneReviewMaterial["evidence"][number][] = [
            { id: "version", kind: "test", text: `共同版本 ${codeStateDigest}。子任务原生执行已成功完成。历史检查未证明在此版本执行，不能计为通过。` },
          ];
          if (deliveries[index]!.detail) {
            evidence.push({ id: "delivery-report", kind: "delivery" as const, text: deliveries[index]!.detail! });
          }
          for (const [fileIndex, file] of inputs[index].entries()) {
              const input = file.buffer;
              const id = `check-${fileIndex + 1}`;
              if (file.allowed.check === "public-esm" && base) {
                const before = await committedText(root, base, file.allowed.path, readSignal, onRetry);
                groupBudgets[index].remaining -= Buffer.byteLength(before);
                if (!isolated || groupBudgets[index].remaining < 0) return reject("material-limit");
                if (before === input.toString("utf8")) return reject("material-drift");
                const slot = String(files.indexOf(file));
                await writeFile(join(isolated, `before-${slot}`), before, { flag: "wx", mode: 0o400 });
                await writeFile(join(isolated, `after-${slot}`), input, { flag: "wx", mode: 0o400 });
                const checked = await checkPublicModule(isolated, slot);
                criteria.push({ id: `public-contract-${fileIndex + 1}`, text: checked.criterion });
                evidence.push({ id, kind: "test", text: checked.evidence });
                continue;
              }
              if (file.allowed.check === "delivery-source") {
                evidence.push({ id, kind: "delivery", text: `已声明交付文件 ${file.allowed.path} 的冻结内容\n${input.toString("utf8")}` });
              } else if (file.allowed.check === "path-state") {
                evidence.push({ id, kind: "test", text: `本机核对了本项声明的第 ${fileIndex + 1} 个路径，状态为「${input.toString("utf8")}」。内容、归属和功能仍需主审验证。` });
              } else if (file.allowed.check === "text-file") {
                evidence.push({ id, kind: "test", text: `已核实派发声明中的文件 ${file.allowed.path} 为非空 UTF-8 文本，共 ${input.length} 字节。功能和运行结果待主任务核对。` });
              } else {
                const html = renderLoopCommunicationMarkdown(input.toString("utf8"));
                const headings = [...html.matchAll(/<h1>([\s\S]*?)<\/h1>/gu)];
                const passed = headings.length === 1 && !!headings[0][1].replace(/<[^>]*>/gu, "").trim();
                evidence.push({ id, kind: "test", text: `Markdown 预览唯一非空一级标题：${passed ? "通过" : "失败"}。其余体验与交付要求待核对。` });
              }
          }
          materials.push({ event, criteria, evidence });
        }
        if (!await current(readSignal, reportDiagnostic)) return reject("material-drift");
        const approval = { parentTaskId: task.id, route: request.route, codeStateDigest, snapshot: { id: codeStateDigest, materials } };
        frozen.set(request.signal, { request, approval, current, planId, permit,
          deliveryDigests: Object.freeze(deliveries.map(delivery => digest(delivery!.detail ?? null))), probes: 2 });
        return true;
      } finally {
        if (isolated) await rm(isolated, { recursive: true, force: true });
      }
    } catch (error) {
      frozen.delete(request.signal);
      if (request.signal.aborted) return reject("cancelled");
      if (readSignal.aborted) return reject("timeout");
      if (error instanceof ReviewGitReadError) return reject(error.timedOut ? "timeout" : "material-git-read-failed");
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return reject("material-path-missing");
      return reject("material-read-failed");
    }
  }

  return { issue, sameGrant, hasPermit: (taskId: string) => permits.has(taskId), observeCompletion, observeVersion, readApprovedMaterial, revoke: (taskId: string) => permits.delete(taskId) };
}
