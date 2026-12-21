import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createHash, randomBytes } from "crypto";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomicallySync } from "./shared/atomicWrite";
import { canMigrateOrdinaryLoopTaskIdentity, commitLoopTaskIdentities, inspectLoopTaskIdentityOwnership, locateOrdinaryLoopTaskMove, LOOP_TASK_IDENTITY_UPDATE_RETRIES, LOOP_TASK_IDENTITY_UPDATE_WAIT_MS, readKnownOrdinaryLoopTaskIdentity, recoverLoopTaskIdentityCatalog, retainOrdinaryLoopTaskIdentities, waitForLoopTaskIdentityUpdateRetry, withLoopTaskIdentityRetention } from "./loopTaskIdentityCatalog";
import { readLoopBlockerRecoveryOptions, type LoopBlocker, type LoopExternalPrerequisite } from "./loopBlocker";
import {
  CLI_LIST,
  createCliRecord,
  type CliName,
  type ThinkingMode,
} from "./cli/types";
import { isTimestampWithinHistoryRetention } from "./historyRetention";
import { logError } from "./logger";
import {
  normalizeLoopAcceptanceChecks,
  normalizeLoopEstimatedRemainingRounds,
  normalizeLoopRoundSummaries,
  type LoopAcceptanceCheck,
  type LoopRoundSummary,
} from "./loopCompletionFields";
import {
  getLegacyLoopStoragePaths,
  isLegacyLoopTaskStorePath,
  migrateLegacyLoopJson,
} from "./loopLegacyMigration";
import { isLoopMainAiFailureLimitReached, normalizeLoopMainAiFailureCount } from "./loopMainFailure";
import {
  normalizeLoopPlusAcceptancePlanSnapshotForStorage,
  type LoopPlusAcceptancePlanSnapshot,
} from "./loopPlusAcceptancePlan";
import { normalizeLoopPlusNextStepPlan, type LoopPlusNextStepPlan } from "./loopPlusNextStepPlan";
import { readLoopPlusDependsOn } from "./loopPlusDependencies";
import { normalizeLoopWriteFiles } from "./loopParallel";
import { parseOrchestratorClarification, type OrchestratorClarification } from "./orchestratorClarification";
import { sanitizePathSegment } from "./shared/pathSegments";
import { isLoopPlusWakeEnabled, readLoopPlusInterruptionSource, type LoopPlusInterruptionSource } from "./loopPlusInterruptionSource";
import { readLoopSubtaskModeField, type LoopSubtaskMode } from "./loopPlusSubtaskMode";
import { parseCliNameField } from "./subtaskCliRoute";
import { INVALID_SUBTASK_CLI_ROUTE } from "./subtaskCliRoute";
import { normalizeLoopSubtaskSession, readLoopContinuationSource, type LoopSubtaskSession } from "./loopSubtaskSession";
import type { LoopPlusSchedulerSnapshot } from "./loopPlusScheduler";
import { mapLoopTaskStoreForStorage } from "./loopTaskRecordMapper";

const DATA_DIR = path.join(os.homedir(), ".sinitek_cli");
const WORKSPACE_KEY_FALLBACK = "no-workspace";
const LOOP_TASK_STORE_DIR = path.join(DATA_DIR, "loop-tasks");
const LOOP_TASK_STORE_FILENAME = "loop-tasks.json";
const LOOP_TASK_STORE_FLAT_FILE = path.join(DATA_DIR, LOOP_TASK_STORE_FILENAME);
const LOOP_COMMUNICATION_DIR = path.join(DATA_DIR, "loop-communications");
const LEGACY_LOOP_STORAGE_PATHS = getLegacyLoopStoragePaths(DATA_DIR);
const LOOP_DEFAULT_MAX_ROUNDS = 20;
const LOOP_MIN_MAX_ROUNDS = 1;
const LOOP_MAX_MAX_ROUNDS = 100;

const loopTaskStoreFileCache = new Map<string, string>();
const CONTROLLED_ROOT_MARKER = ".department-source.json";

function canonicalRouteFile(file: string): string {
  try { return fs.realpathSync(file); } catch { return path.resolve(file); }
}

function isControlledLoopTaskStorePath(filePath: string): boolean {
  let cursor = path.dirname(path.resolve(filePath));
  // Resolve the existing parent once, then probe only its real ancestor chain.
  // This keeps normal writes independent of the number of registered roots.
  while (true) {
    try {
      cursor = fs.realpathSync(cursor);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) return false;
      cursor = parent;
    }
  }
  while (true) {
    try { fs.lstatSync(path.join(cursor, CONTROLLED_ROOT_MARKER)); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return false;
}

export type LoopTaskRole = "main" | "subtask";
export type LoopTaskStatus = "running" | "completed" | "needs-review" | "error" | "stopped";
export type LoopTaskUserStopSource = "ai-panel" | "group-chat";
export type LoopRunStatus = "end" | "error" | "stopped";
export type LoopTaskKind = "development" | "non_development";
/** Loop+ 子任务实施分类。与 LoopTaskRole、LoopTaskKind 无关。 */
export type LoopPlusTaskType = "backend" | "frontend" | "general";
export type LoopSchedulingMode = "classic" | "event_driven";
export type LoopPlusMainPhase = "decomposing";
export type { LoopSubtaskMode } from "./loopPlusSubtaskMode";

export const LOOP_PLUS_TASK_TYPES = ["backend", "frontend", "general"] as const;

export function parseLoopPlusTaskType(value: unknown): LoopPlusTaskType | undefined {
  return value === "backend" || value === "frontend" || value === "general" ? value : undefined;
}

/**
 * 显式分类与旧记录缺字段必须区分。
 * 空值或缺字段返回 undefined，调用方按原子模型/后端路由兼容。
 * 非空未知值或错误数据类型返回 null，调用方必须拒绝。
 */
export function readLoopPlusTaskTypeField(value: unknown): LoopPlusTaskType | undefined | null {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return parseLoopPlusTaskType(trimmed) ?? null;
}

export function resolveLoopSchedulingMode(value: unknown): LoopSchedulingMode {
  return typeof value === "string" && value.trim() === "event_driven" ? "event_driven" : "classic";
}

/** Host-only provenance from a successfully submitted failed review and its dispatch. */
export type LoopSubtaskRepairSource = {
  subtaskId: string;
  attemptId: string;
  finishEventId: string;
};

export type LoopSubtaskRecord = {
  /** Unique current classic Loop invocation identity; absent on legacy records. */
  classicAttemptId?: string;
  classicAttemptPhase?: "launching" | "running" | "finishing";
  launchReservation?: { attemptId: string; state: "waiting" | "claimed" };
  dependsOn?: string[];
  repairSource?: LoopSubtaskRepairSource;
  continueFromSubtaskId?: string;
  executionSession?: LoopSubtaskSession;
  id: string;
  title: string;
  prompt?: string;
  progressWeightPercent?: number;
  /** Classic Loop has already committed this logical subtask's success weight. */
  progressCredited?: true;
  conflictGroup?: string;
  writeFiles?: string[];
  /** Loop+ 实施分类。缺失表示旧记录，启动时走后端/原子模型路由。 */
  taskType?: LoopPlusTaskType;
  /** reprompt 显式声明本次交付包含编码。不从标题或正文猜测。 */
  codingDelivery?: boolean;
  /** Loop+ 主任务派发时的快照；缺省表示需要完整验收。 */
  requiresAcceptance?: boolean;
  skillIds?: string[];
  skillGuidance?: string;
  status: "pending" | "running" | "completed" | "skipped" | "blocked";
  summary?: string;
  executionFailure?: string;
  /** Commit order of this member's latest classic Loop report, including manual continuations. */
  progressReportedAt?: number;
  communicationFile?: string;
  updatedAt?: number;
  lastStartedAt?: number;
};

export type { LoopAcceptanceCheck, LoopRoundSummary } from "./loopCompletionFields";

export type LoopAcceptance = {
  passed: boolean;
  summary?: string;
  checks: LoopAcceptanceCheck[];
};

export type LoopSubtaskDecision = {
  dependsOn?: string[];
  continueFromSubtaskId?: string;
  id?: string;
  title: string;
  prompt: string;
  progressWeightPercent?: number;
  conflictGroup?: string;
  writeFiles?: string[];
  taskType?: LoopPlusTaskType;
  codingDelivery?: boolean;
  /** false 仅跳过完整验收，子任务结果仍须由主任务读取并处理。 */
  requiresAcceptance?: boolean;
  skillIds?: string[];
};

export type ClassicLoopSubtaskControl =
  | { id: string; action: "close"; reason: string }
  | { id: string; action: "reprompt"; title: string; prompt: string };

export type LoopMainDecision = {
  status: "completed" | "continue" | "waiting" | "blocked" | "clarify" | "steer";
  controls?: ClassicLoopSubtaskControl[];
  progressPercent?: number;
  /** Raw work estimate retained for the decision bubble and helper round-trip. */
  progressEstimate?: { delivered: number; implementation: number; verification: number; rework: number };
  batchDelivery?: "none" | "partial" | "all";
  answerConclusion?: string;
  finalSummary?: string;
  blocker?: LoopBlocker;
  /** 宿主解析得到的诊断缺项，不采信模型提供的同名字段。 */
  blockerIssue?: string;
  roundSummaries?: LoopRoundSummary[];
  requirementCoverage?: LoopAcceptanceCheck[];
  acceptance?: LoopAcceptance;
  subtask?: LoopSubtaskDecision;
  subtasks?: LoopSubtaskDecision[];
  clarification?: OrchestratorClarification;
  parallelReason?: string;
  estimatedRemainingRounds?: number;
  blockedSubtaskActions?: Array<{ subtaskId: string; action: "complete" | "continue" | "skip"; evidence?: string }>;
};

export type LoopRoundRecord = {
  round: number;
  role: LoopTaskRole;
  subtaskId?: string;
  status: LoopRunStatus;
  startedAt: number;
  endedAt: number;
  summary?: string;
};

export type LoopPlusAttemptCompletionReceipt = {
  subtaskId: string;
  attemptId: string;
  detail: string | null;
};

export type LoopTaskRecord = {
  id: string;
  cli: CliName;
  workspaceKey: string;
  taskStoreFile: string;
  rootPrompt: string;
  /** Worktree execution preference captured when this task was created. */
  worktreeEnabled?: boolean;
  taskKind?: LoopTaskKind;
  schedulingMode?: LoopSchedulingMode;
  /** 当前父任务的派发/生产并发覆盖，1–30；缺省继承当前全局设置。 */
  dispatchLimit?: number;
  loopPlus?: unknown;
  loopPlusAttemptCompletionReceipts?: LoopPlusAttemptCompletionReceipt[];
  department?: unknown;
  departmentInvalid?: boolean;
  loopPlusMainPhase?: LoopPlusMainPhase;
  loopPlusProgressPercent?: number;
  loopPlusNextStepPlan?: LoopPlusNextStepPlan;
  loopProgressPercent?: number;
  /** Number of supplemental requirements covered by the last progress baseline. */
  loopProgressRequirementCount?: number;
  /** Latest classic subtask report already considered by a progress decision. */
  loopProgressReportAt?: number;
  loopPlusBlockReview?: { state: "pending" | "reviewed"; summary?: string; recoveryOptions?: LoopBlocker["recoveryOptions"] };
  loopPlusBlockerKind?: "admin_required";
  loopPlusMainRecoveryFailureCount?: number;
  /** 启动时确认的验收方案快照；缺失时主模型提示词回落到固定基线检查项。 */
  loopPlusAcceptancePlan?: LoopPlusAcceptancePlanSnapshot;
  /** 新建或续跑时绑定的子任务模式。缺失时由迁移规则解释，不随输入区事后改写。 */
  loopSubtaskMode?: LoopSubtaskMode;
  /** 记录里的模式是非法非空值。执行必须拒绝，不能猜成 fullstack 或 split。 */
  loopSubtaskModeInvalid?: boolean;
  status: LoopTaskStatus;
  /** 当前业务熔断所欠的外部前置。旧暂停记录缺省，允许进入首次核查。 */
  loopExternalPrerequisite?: LoopExternalPrerequisite;
  /** 宿主已失去运行所有权，保留子任务关联以供手动续跑回报。用户主动停止时清除。 */
  runtimeInterrupted?: boolean;
  loopPlusInterruptedAt?: number;
  loopPlusInterruption?: LoopPlusInterruptionSource;
  userStopSource?: LoopTaskUserStopSource;
  createdAt: number;
  updatedAt: number;
  maxRounds?: number;
  currentRound: number;
  communicationDir: string;
  mainCommunicationFile: string;
  sessionId?: string | null;
  /** Native main execution binding; sessionId above remains the local tab/store key. */
  activeSubtaskId?: string | null;
  activeSubtaskIds?: string[];
  subTasks: LoopSubtaskRecord[];
  rounds: LoopRoundRecord[];
  answerConclusion?: string;
  finalSummary?: string;
  estimatedRemainingRounds?: number;
  mainAiFailureCount?: number;
  mainAiFailureLimitReached?: boolean;
  mainAiLastFailureAt?: number;
  mainAiLastFailureMessage?: string;
  mainAiLastFailureCode?: string | null;
  supplementalRequirements?: string[];
  loopOrphanNotices?: import("./loopOrphanNotice").LoopOrphanNotice[];
  pendingClarification?: OrchestratorClarification;
  clarificationCount?: number;
  modelRouting?: LoopTaskModelRouting;
  originProfile?: LoopTaskOriginProfile;
  completionRoundSummaries: LoopRoundSummary[];
  completionRequirementCoverage: LoopAcceptanceCheck[];
};

export type LoopTaskModelRoute = {
  cli?: CliName;
  configId?: string;
  model?: string;
  fallback?: string;
};

export type LoopTaskModelRouting = {
  main: LoopTaskModelRoute;
  /** 子-后端。旧任务的唯一子模型也写在这里。 */
  subtask: LoopTaskModelRoute;
  /** 子-前端。缺失时 Loop+ 前端任务不能启动，旧缺分类任务不读取此字段。 */
  subtaskFrontend?: LoopTaskModelRoute;
  /** 子-全栈。fullstack 模式的编码使用这一路；与后端、前端槽分开保存。 */
  subtaskFullstack?: LoopTaskModelRoute;
};

export type LoopTaskOriginProfile = {
  configId: string;
  mainThinkingMode?: ThinkingMode;
  subtaskThinkingMode?: ThinkingMode;
  subtaskFrontendThinkingMode?: ThinkingMode;
  subtaskFullstackThinkingMode?: ThinkingMode;
  mainOpenCodeVariant?: string;
  subtaskOpenCodeVariant?: string;
  subtaskFrontendOpenCodeVariant?: string;
  subtaskFullstackOpenCodeVariant?: string;
};

export type LoopTaskStore = {
  tasks: LoopTaskRecord[];
};

/** Confirmed file mutations only; failed/unknown I/O revokes completeness until rebuild.
 * Subscribers must not re-enter persistence. No read result is an incremental publication.
 */
export type LoopTaskStoreChange =
  | { type: "replace"; filePath: string; tasks: readonly LoopTaskRecord[] }
  | { type: "invalidate"; filePath?: string };
const loopTaskStoreObservers = new Set<(change: LoopTaskStoreChange) => void>();
export function subscribeLoopTaskStoreChanges(listener: (change: LoopTaskStoreChange) => void): { dispose(): void } {
  loopTaskStoreObservers.add(listener);
  return { dispose: () => { loopTaskStoreObservers.delete(listener); } };
}
function publishLoopTaskStoreChange(change: LoopTaskStoreChange): void {
  for (const listener of loopTaskStoreObservers) {
    try { listener(change); }
    catch (error) {
      // A consumer that cannot apply a mutation must discard its completeness claim.
      try { listener({ type: "invalidate" }); } catch { /* Consumer is unusable. */ }
      void logError("loop-task-store-observer-error", { error: String(error) });
    }
  }
}

/** Strict discovery for complete ownership rebuilds. Does not migrate or swallow directory errors. */
export function listLoopTaskStoreFilesStrict(): string[] {
  const files = new Set<string>();
  const visit = (directory: string, filename: string, allowMissing = true): void => {
    let entries: fs.Dirent[];
    try {
      if (fs.lstatSync(directory).isSymbolicLink()) throw new Error(`Ownership discovery refuses symlink: ${directory}`);
      entries = fs.readdirSync(directory, { withFileTypes: true });
    }
    catch (error) { if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const child = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Ownership discovery refuses symlink: ${child}`);
      if (entry.isDirectory()) visit(child, filename, false);
      else if (entry.isFile() && entry.name === filename) files.add(child);
    }
  };
  visit(LOOP_TASK_STORE_DIR, LOOP_TASK_STORE_FILENAME);
  visit(LEGACY_LOOP_STORAGE_PATHS.taskStoreDir, path.basename(LEGACY_LOOP_STORAGE_PATHS.taskStoreFlatFile));
  for (const file of [LOOP_TASK_STORE_FLAT_FILE, LEGACY_LOOP_STORAGE_PATHS.taskStoreFlatFile]) {
    try { if (!fs.lstatSync(file).isFile()) throw new Error(`Invalid ownership source: ${file}`); files.add(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return [...files];
}

export function recoverLoopTaskStoreIdentityCatalog(): boolean {
  return recoverLoopTaskIdentityCatalog(roots => {
    const files = new Set(listLoopTaskStoreFilesStrict());
    const visit = (directory: string, allowMissing: boolean): void => {
      let entries: fs.Dirent[];
      try {
        if (!fs.lstatSync(directory).isDirectory()) throw new Error("任务身份来源必须为真实目录");
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch (error) {
        if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const entry of entries) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(file, false);
        else if (entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith(".department-")) files.add(file);
        else if (!(entry.isFile() && entry.name.startsWith(".department-"))) throw new Error("任务身份来源包含未知文件");
      }
    };
    for (const root of roots) visit(root, true);
    const stores = new Map<string, readonly LoopTaskRecord[]>();
    for (const file of files) {
      if (!fs.lstatSync(file).isFile()) throw new Error("任务身份来源必须为真实文件");
      stores.set(file, parseLoopTaskStoreBytes(file, fs.readFileSync(file, "utf8"), true, true).tasks);
    }
    return stores;
  });
}

export function buildLoopSessionIdsByCli(
  tasks: readonly Pick<LoopTaskRecord, "cli" | "sessionId">[]
): Record<CliName, Set<string>> {
  const sessionIdsByCli = createCliRecord(() => new Set<string>());
  tasks.forEach((task) => {
    const sessionId = typeof task.sessionId === "string" ? task.sessionId.trim() : "";
    if (sessionId) {
      sessionIdsByCli[task.cli].add(sessionId);
    }
  });
  return sessionIdsByCli;
}

const loopTaskReadUnavailableReasons = [
  "identity-lock-present",
  "identity-catalog-unavailable",
  "committed-move-target-unavailable",
  "task-not-found",
  "candidate-scan-unavailable",
  "store-read-rejected",
  "controlled-root",
  "unknown",
] as const;
/** Fixed classification for one null read. Anything else degrades to unknown. */
export type LoopTaskReadUnavailableReason = typeof loopTaskReadUnavailableReasons[number];
const loopTaskReadUnavailableReasonSet = new Set<string>(loopTaskReadUnavailableReasons);
export function loopTaskReadUnavailableReason(reason: unknown): LoopTaskReadUnavailableReason {
  return typeof reason === "string" && loopTaskReadUnavailableReasonSet.has(reason) ? reason as LoopTaskReadUnavailableReason : "unknown";
}

export type OrdinaryLoopTaskVersion = Pick<LoopTaskRecord, "taskStoreFile" | "updatedAt"> & {
  retainedStatus?: Extract<LoopTaskStatus, "stopped" | "error" | "needs-review">;
  wakeFrom?: LoopTaskStatus;
  explicitResumeFrom?: LoopTaskStatus;
};

type LoopTaskUpdateOptions = {
  allowCompletedToRunning?: boolean;
  expectedOrdinaryRun?: OrdinaryLoopTaskVersion;
  throwOnIdentityLock?: boolean;
};
function logLoopTaskUpdateRejected(stage: string, reason: string): void {
  void logError("loop-task-store-update-rejected", { stage, reason, pid: process.pid }).catch(() => undefined);
}

export class OrdinaryUpdateIdentityLockBusy extends Error {
  constructor(readonly stage: string) {
    super("Loop task identity lock is busy before update commit");
  }
}

class OrdinaryIdentityNotWritable extends Error {}

export class OrdinaryUpdateVersionChanged extends Error {}

export type LoopCommunicationPaths = {
  dir: string;
  mainFile: string;
  subtasksDir: string;
};

function isCliName(value: string): value is CliName {
  return (CLI_LIST as readonly string[]).includes(value);
}

function sanitizeLoopPathSegment(value: string, fallback: string): string {
  return sanitizePathSegment(value, fallback);
}

export function getLoopTaskStoreSessionFile(workspaceKey: string, cli: CliName, sessionId: string): string {
  const workspaceSegment = sanitizeLoopPathSegment(workspaceKey, WORKSPACE_KEY_FALLBACK);
  const sessionSegment = sanitizeLoopPathSegment(sessionId, "session");
  return path.join(LOOP_TASK_STORE_DIR, workspaceSegment, cli, sessionSegment, LOOP_TASK_STORE_FILENAME);
}

function getLoopTaskStorePendingFile(workspaceKey: string, cli: CliName, taskId: string): string {
  const workspaceSegment = sanitizeLoopPathSegment(workspaceKey, WORKSPACE_KEY_FALLBACK);
  const taskSegment = sanitizeLoopPathSegment(taskId, "task");
  return path.join(
    LOOP_TASK_STORE_DIR,
    workspaceSegment,
    cli,
    "__pending__",
    taskSegment,
    LOOP_TASK_STORE_FILENAME
  );
}

export function buildLoopTaskStoreFile(cli: CliName, workspaceKey: string, sessionId: string | null, taskId: string): string {
  if (sessionId && sessionId.trim()) {
    return getLoopTaskStoreSessionFile(workspaceKey, cli, sessionId);
  }
  return getLoopTaskStorePendingFile(workspaceKey, cli, taskId);
}

type LoopTaskCandidateScan = { unavailableReason?: LoopTaskReadUnavailableReason };

/** Same-call discovery failure. ENOENT is a finished empty branch. The log is only the safe category. */
function recordCandidateDiscoveryFailure(scan: LoopTaskCandidateScan, error: unknown, options: LoopTaskStoreReadOptions): void {
  publishLoopTaskStoreChange({ type: "invalidate" });
  void logError("loop-task-store-readdir-error", { reason: "candidate-scan-unavailable" });
  if (options.throwOnError) throw error;
  scan.unavailableReason ??= "candidate-scan-unavailable";
}

function considerFlatLoopTaskCandidate(file: string, files: string[], scan: LoopTaskCandidateScan, options: LoopTaskStoreReadOptions): void {
  if (fs.existsSync(file)) {
    files.push(file);
    return;
  }
  try { fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") recordCandidateDiscoveryFailure(scan, error, options);
  }
}

function collectLoopTaskStoreFilesFromDir(
  dirPath: string,
  filename: string = LOOP_TASK_STORE_FILENAME,
  options: LoopTaskStoreReadOptions = {},
  scan: LoopTaskCandidateScan = {},
): string[] {
  const collected: string[] = [];
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        publishLoopTaskStoreChange({ type: "invalidate" });
        continue;
      }
      recordCandidateDiscoveryFailure(scan, error, options);
      continue;
    }
    entries.forEach((entry) => {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        return;
      }
      if (entry.isFile() && entry.name === filename) {
        collected.push(fullPath);
      }
    });
  }
  return collected;
}

function discoverLoopTaskStoreFiles(options: LoopTaskStoreReadOptions = {}): { files: string[]; unavailableReason?: LoopTaskReadUnavailableReason } {
  const scan: LoopTaskCandidateScan = {};
  const unmigratedLegacyFiles = migrateLegacyLoopStorage(scan, options);
  const files = collectLoopTaskStoreFilesFromDir(LOOP_TASK_STORE_DIR, LOOP_TASK_STORE_FILENAME, options, scan);
  considerFlatLoopTaskCandidate(LOOP_TASK_STORE_FLAT_FILE, files, scan, options);
  files.push(...unmigratedLegacyFiles);
  return { files: Array.from(new Set(files)), unavailableReason: scan.unavailableReason };
}

export function listLoopTaskStoreFiles(options: LoopTaskStoreReadOptions = {}): string[] {
  return discoverLoopTaskStoreFiles(options).files;
}

export function hasPersistedRunningAttempts(task: LoopTaskRecord): boolean {
  const running = (task.loopPlus as { running?: unknown } | undefined)?.running;
  return Array.isArray(running) && running.length > 0;
}

function migrateLegacyLoopStorage(scan: LoopTaskCandidateScan = {}, options: LoopTaskStoreReadOptions = {}): string[] {
  const legacyFiles = collectLoopTaskStoreFilesFromDir(
    LEGACY_LOOP_STORAGE_PATHS.taskStoreDir,
    path.basename(LEGACY_LOOP_STORAGE_PATHS.taskStoreFlatFile),
    options,
    scan,
  );
  considerFlatLoopTaskCandidate(LEGACY_LOOP_STORAGE_PATHS.taskStoreFlatFile, legacyFiles, scan, options);
  if (options.skipLegacyMigration) return legacyFiles;
  // Partial legacy discovery must not migrate, clean empty directories, or otherwise change storage.
  if (scan.unavailableReason) return Array.from(new Set(legacyFiles));
  try {
    for (const file of legacyFiles) {
      if (isControlledLoopTaskStorePath(canonicalRouteFile(file))) return Array.from(new Set(legacyFiles));
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(parsed?.tasks) || parsed.tasks.some((task: LoopTaskRecord) => !task || task.department !== undefined || task.departmentInvalid
        || !canMigrateOrdinaryLoopTaskIdentity(task.id, file)
        || (typeof task.taskStoreFile === "string" && isControlledLoopTaskStorePath(task.taskStoreFile))
        || isControlledLoopTaskStorePath(buildLoopTaskStoreFile(task.cli, task.workspaceKey, task.sessionId ?? null, task.id)))) {
        return Array.from(new Set(legacyFiles));
      }
    }
  } catch { return Array.from(new Set(legacyFiles)); }
  if (!migrateLegacyLoopCommunicationStorage()) {
    return Array.from(new Set(legacyFiles));
  }
  Array.from(new Set(legacyFiles)).forEach(migrateLegacyLoopTaskStoreFile);
  removeEmptyDirectories(LEGACY_LOOP_STORAGE_PATHS.taskStoreDir);
  return Array.from(new Set(legacyFiles)).filter((filePath) => fs.existsSync(filePath));
}

function migrateLegacyLoopTaskStoreFile(filePath: string): void {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.tasks)) {
      throw new Error("legacy Loop task store format invalid");
    }
    if (parsed.tasks.some((task: Partial<LoopTaskRecord>) => task?.department !== undefined || task?.departmentInvalid)) return;
    const migratedJson = migrateLegacyLoopJson(parsed, DATA_DIR).value as LoopTaskStore;
    const migratedStore = ensureLoopTaskStore(migratedJson, { sourceFile: filePath, throwOnError: true });
    for (const task of migratedStore.tasks) {
      const authority = locateOrdinaryLoopTaskMove(task.id);
      if (!authority.available) throw new Error("Loop task migration identity unavailable");
      if (authority.file) {
        const committed = readLoopTaskStore(authority.file, { throwOnError: true }).tasks.find((item) => item.id === task.id);
        if (!committed) throw new Error("Loop task migration destination unavailable");
        continue; // Known stale legacy source: cleanup only, never replay its old fields.
      }
      const targetFile = buildLoopTaskStoreFile(task.cli, task.workspaceKey, task.sessionId ?? null, task.id);
      const migratedTask: LoopTaskRecord = {
        ...task,
        taskStoreFile: targetFile,
      };
      const targetStore = readLoopTaskStore(targetFile, { throwOnError: true });
      const existingIndex = targetStore.tasks.findIndex((item) => item.id === task.id);
      let expectedUpdatedAt = migratedTask.updatedAt;
      // On equal timestamps the already committed destination wins. A retained
      // legacy source is a retry, not evidence that its old state is newer.
      if (existingIndex < 0) {
        targetStore.tasks.push(migratedTask);
      } else if (targetStore.tasks[existingIndex].updatedAt < migratedTask.updatedAt) {
        targetStore.tasks[existingIndex] = migratedTask;
      } else {
        expectedUpdatedAt = targetStore.tasks[existingIndex].updatedAt;
      }
      commitLoopTaskStore(targetFile, targetStore, {
        taskId: task.id, sourceFile: filePath,
        sourceTasks: migratedStore.tasks.filter((item) => {
          const location = locateOrdinaryLoopTaskMove(item.id);
          if (!location.available) throw new Error("Loop task migration identity unavailable");
          return item.id !== task.id && !location.file;
        }), targetFile,
      });
      const persistedTask = readLoopTaskStore(targetFile, { throwOnError: true }).tasks.find((item) => item.id === task.id);
      if (!persistedTask || persistedTask.updatedAt < expectedUpdatedAt || persistedTask.taskStoreFile !== targetFile) {
        throw new Error(`Loop task migration verification failed: ${task.id}`);
      }
      // A retained legacy source may be retried after this task moved again.
      // Resolve all copies before choosing a location instead of caching this one.
      loopTaskStoreFileCache.delete(task.id);
    }
    if (!deleteLoopTaskStoreFile(filePath)) throw new Error("Loop task migration delete failed");
  } catch (error) {
    publishLoopTaskStoreChange({ type: "invalidate", filePath });
    void logError("loop-legacy-task-store-migration-error", { reason: "legacy-migration-unconfirmed" });
  }
}

function migrateLegacyLoopCommunicationStorage(): boolean {
  const sourceDir = LEGACY_LOOP_STORAGE_PATHS.communicationDir;
  if (!fs.existsSync(sourceDir)) {
    return true;
  }
  try {
    const sourceStats = fs.lstatSync(sourceDir);
    if (!sourceStats.isDirectory() || sourceStats.isSymbolicLink()) {
      throw new Error("legacy Loop communication root must be a real directory");
    }
    assertLoopMigrationTreeHasNoSymlinks(sourceDir);
    if (!fs.existsSync(LOOP_COMMUNICATION_DIR)) {
      fs.mkdirSync(path.dirname(LOOP_COMMUNICATION_DIR), { recursive: true });
      fs.renameSync(sourceDir, LOOP_COMMUNICATION_DIR);
      return true;
    }
    const targetStats = fs.lstatSync(LOOP_COMMUNICATION_DIR);
    if (!targetStats.isDirectory() || targetStats.isSymbolicLink()) {
      throw new Error("Loop communication root must be a real directory");
    }
    mergeLegacyLoopDirectory(sourceDir, LOOP_COMMUNICATION_DIR);
    fs.rmSync(sourceDir, { recursive: true, force: true });
    return !fs.existsSync(sourceDir);
  } catch (error) {
    void logError("loop-legacy-communication-migration-error", {
      sourceDir,
      targetDir: LOOP_COMMUNICATION_DIR,
      error: String(error),
    });
    return false;
  }
}

function mergeLegacyLoopDirectory(sourceDir: string, targetDir: string): void {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    const sourceStats = fs.lstatSync(sourcePath);
    if (sourceStats.isSymbolicLink()) {
      throw new Error(`Loop communication migration refuses symlink: ${sourcePath}`);
    }
    if (!fs.existsSync(targetPath)) {
      copyLoopMigrationEntry(sourcePath, targetPath, sourceStats);
      continue;
    }
    const targetStats = fs.lstatSync(targetPath);
    if (targetStats.isSymbolicLink()) {
      throw new Error(`Loop communication migration refuses target symlink: ${targetPath}`);
    }
    if (sourceStats.isDirectory() && targetStats.isDirectory()) {
      mergeLegacyLoopDirectory(sourcePath, targetPath);
      continue;
    }
    if (sourceStats.isFile() && targetStats.isFile() && filesHaveEqualContent(sourcePath, targetPath)) {
      continue;
    }
    copyLoopMigrationConflict(sourcePath, targetPath, sourceStats);
  }
}

function copyLoopMigrationEntry(sourcePath: string, targetPath: string, sourceStats: fs.Stats): void {
  if (sourceStats.isDirectory()) {
    mergeLegacyLoopDirectory(sourcePath, targetPath);
    return;
  }
  if (sourceStats.isFile()) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
    return;
  }
  throw new Error(`Loop communication migration refuses special file: ${sourcePath}`);
}

function assertLoopMigrationTreeHasNoSymlinks(rootDir: string): void {
  const stack = [rootDir];
  while (stack.length > 0) {
    const currentDir = stack.pop() as string;
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const entryPath = path.join(currentDir, entry.name);
      const stats = fs.lstatSync(entryPath);
      if (stats.isSymbolicLink()) {
        throw new Error(`Loop communication migration refuses symlink: ${entryPath}`);
      }
      if (stats.isDirectory()) {
        stack.push(entryPath);
      }
    }
  }
}

function filesHaveEqualContent(left: string, right: string): boolean {
  const leftStats = fs.statSync(left);
  const rightStats = fs.statSync(right);
  return leftStats.size === rightStats.size && fs.readFileSync(left).equals(fs.readFileSync(right));
}

function copyLoopMigrationConflict(sourcePath: string, targetPath: string, sourceStats: fs.Stats): void {
  const extension = path.extname(targetPath);
  const base = targetPath.slice(0, targetPath.length - extension.length);
  let sequence = 0;
  while (true) {
    const suffix = sequence === 0 ? ".pre-loop-migration" : `.pre-loop-migration-${sequence}`;
    const candidate = `${base}${suffix}${extension}`;
    if (!fs.existsSync(candidate)) {
      copyLoopMigrationEntry(sourcePath, candidate, sourceStats);
      return;
    }
    const candidateStats = fs.lstatSync(candidate);
    if (candidateStats.isSymbolicLink()) {
      throw new Error(`Loop communication migration refuses conflict symlink: ${candidate}`);
    }
    if (sourceStats.isFile() && candidateStats.isFile() && filesHaveEqualContent(sourcePath, candidate)) {
      return;
    }
    if (sourceStats.isDirectory() && candidateStats.isDirectory()) {
      mergeLegacyLoopDirectory(sourcePath, candidate);
      return;
    }
    sequence += 1;
  }
}

function removeEmptyDirectories(rootDir: string): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  const rootStats = fs.lstatSync(rootDir);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    return;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      removeEmptyDirectories(path.join(rootDir, entry.name));
    }
  }
  if (fs.existsSync(rootDir) && fs.readdirSync(rootDir).length === 0) {
    fs.rmdirSync(rootDir);
  }
}

/** onUnavailable runs synchronously and only when this call returns null. It is not remembered. */
export type LoopTaskStoreReadOptions = {
  throwOnError?: boolean;
  onUnavailable?: (reason: LoopTaskReadUnavailableReason) => void;
  skipLegacyMigration?: boolean;
  waitForIdentityLock?: boolean;
  throwOnIdentityLock?: boolean;
};

function rememberLatestCandidate(taskId: string, files: readonly string[], options: LoopTaskStoreReadOptions, onUnavailable?: (reason: string) => void): string | null {
  let latest: { filePath: string; updatedAt: number } | undefined;
  for (const filePath of files) {
    const read = readLoopTaskStoreResult(filePath, false, false, false, options.throwOnError);
    if (!read.ok) {
      onUnavailable?.(read.unavailableReason ?? "store-read-rejected");
      return null;
    }
    const task = read.store.tasks.find((item) => item.id === taskId);
    if (task && (!latest || task.updatedAt > latest.updatedAt)) latest = { filePath, updatedAt: task.updatedAt };
  }
  if (latest) {
    loopTaskStoreFileCache.set(taskId, latest.filePath);
    return latest.filePath;
  }
  onUnavailable?.("task-not-found");
  return null;
}

/** Existing move check. A missing move continues; an unreadable committed target never falls back. */
function resolveCommittedOrdinaryMove(taskId: string, options: LoopTaskStoreReadOptions, onUnavailable?: (reason: string) => void): { decided: false } | { decided: true; file: string | null } {
  const moved = locateOrdinaryLoopTaskMove(taskId, onUnavailable);
  if (!moved.available) return { decided: true, file: null };
  if (!moved.file) return { decided: false };
  const read = readLoopTaskStoreResult(moved.file, true, true, false, options.throwOnError);
  if (read.ok && read.store.tasks.some((task) => task.id === taskId)) {
    loopTaskStoreFileCache.set(taskId, moved.file);
    return { decided: true, file: moved.file };
  }
  onUnavailable?.("committed-move-target-unavailable");
  return { decided: true, file: null };
}

function resolveLoopTaskStoreFileForTask(taskId: string, options: LoopTaskStoreReadOptions = {}, onUnavailable?: (reason: string) => void): string | null {
  const committed = resolveCommittedOrdinaryMove(taskId, options, onUnavailable);
  if (committed.decided) return committed.file;
  const cached = loopTaskStoreFileCache.get(taskId);
  if (cached) {
    const cachedStore = readLoopTaskStore(cached, options);
    if (cachedStore.tasks.some((task) => task.id === taskId)) {
      // Updates keep the known file. A reader keeps it only after this scan finishes.
      // Completeness is the directory scan, not another parse of every store.
      if (options.throwOnError) return cached;
      const discovered = discoverLoopTaskStoreFiles(options);
      if (discovered.unavailableReason) {
        onUnavailable?.(discovered.unavailableReason);
        return null;
      }
      // Migration may delete this cached legacy file and commit a target during the scan above.
      // A still-valid cache is not parsed again. A new committed target is checked before other candidates.
      if (loopTaskStoreFileCache.get(taskId) === cached) return cached;
      const migrated = resolveCommittedOrdinaryMove(taskId, options, onUnavailable);
      if (migrated.decided) return migrated.file;
      return rememberLatestCandidate(taskId, discovered.files, options, onUnavailable);
    }
    loopTaskStoreFileCache.delete(taskId);
  }
  // Cold start has no cache. Discovery can commit a target before any ordinary candidate is parsed.
  const discovered = discoverLoopTaskStoreFiles(options);
  if (!options.throwOnError && discovered.unavailableReason) {
    onUnavailable?.(discovered.unavailableReason);
    return null;
  }
  const migrated = resolveCommittedOrdinaryMove(taskId, options, onUnavailable);
  if (migrated.decided) return migrated.file;
  return rememberLatestCandidate(taskId, discovered.files, options, onUnavailable);
}

export function getLoopCommunicationPaths(taskId: string): LoopCommunicationPaths {
  const dir = path.join(LOOP_COMMUNICATION_DIR, taskId);
  return {
    dir,
    mainFile: path.join(dir, "main-task.md"),
    subtasksDir: path.join(dir, "subtasks"),
  };
}

export function archiveLoopPlusReviewerReport(taskId: string, eventId: string, body: string): string {
  return materializeLoopPlusReviewReport(taskId, eventId, "archive", body);
}

export function ensureLoopPlusReviewReport(taskId: string, eventId: string, body: string): string {
  return materializeLoopPlusReviewReport(taskId, eventId, "committed", body);
}

function materializeLoopPlusReviewReport(taskId: string, eventId: string, kind: "archive" | "committed", body: string): string {
  const eventKey = createHash("sha256").update(eventId).digest("hex");
  const expected = Buffer.from(body, "utf8");
  const digest = createHash("sha256").update(expected).digest("hex");
  // Version the path by content so concurrent writers cannot publish different bodies at it.
  const file = path.join(getLoopCommunicationPaths(taskId).dir, "reviews", kind, eventKey, `${digest}.md`);
  try {
    if (fs.readFileSync(file).equals(expected)) return file;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  writeFileAtomicallySync(file, body);
  if (!fs.readFileSync(file).equals(expected)) {
    throw new Error("Loop+ review report content could not be confirmed");
  }
  return file;
}

export function ensureLoopCommunicationFiles(taskId: string, rootPrompt: string): LoopCommunicationPaths {
  const paths = getLoopCommunicationPaths(taskId);
  try {
    fs.mkdirSync(paths.subtasksDir, { recursive: true });
    if (!fs.existsSync(paths.mainFile)) {
      fs.writeFileSync(paths.mainFile, [
        `# Loop 任务沟通文件`,
        ``,
        `- 任务 ID：${taskId}`,
        `- 创建时间：${new Date().toISOString()}`,
        ``,
        `## 原始目标`,
        rootPrompt,
        ``,
        `## 主任务复核记录`,
      ].join("\n"), "utf8");
    }
  } catch (error) {
    void logError("loop-communication-init-error", { taskId, error: String(error) });
  }
  return paths;
}

export function buildLoopSubtaskCommunicationFile(taskId: string, subtaskId: string, round: number, retryCount: number): string {
  const safeSubtaskId = subtaskId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const retrySuffix = retryCount > 0 ? `-retry-${retryCount}` : "";
  return path.join(getLoopCommunicationPaths(taskId).subtasksDir, `round-${round}-${safeSubtaskId}${retrySuffix}.md`);
}

export function prepareLoopSubtaskCommunicationFile(
  task: LoopTaskRecord,
  subtask: LoopSubtaskRecord,
  round: number,
  retryCount: number
): string {
  const filePath = buildLoopSubtaskCommunicationFile(task.id, subtask.id, round, retryCount);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, [
        `# 子任务沟通文件`,
        ``,
        `- Loop 任务 ID：${task.id}`,
        `- 子任务 ID：${subtask.id}`,
        `- 子任务标题：${subtask.title}`,
        `- 建议写入文件/范围：${formatLoopWriteFiles(subtask.writeFiles) ?? "未声明；按子任务指令修改完成任务所需的文件"}`,
        `- 写入约束：建议范围不是硬限制。完成任务确实需要时可以修改其它工作区文件，并在执行报告说明原因。不要修改任务记录、调度状态或其他子任务沟通文件。`,
        `- 轮次：${round}`,
        `- 重试次数：${retryCount}`,
        `- 创建时间：${new Date().toISOString()}`,
        ``,
        `## 执行报告`,
        task.schedulingMode === "event_driven"
          ? `请在本节写清：执行目标、实际修改/操作、涉及文件、验证覆盖范围、命令或操作与结果、未执行或未覆盖项、验证后可能使结果失效的改动、遗留问题、给主任务的建议。主任务直接复用仍覆盖当前改动的执行结果，不为重新证明结果而重跑；实现完整性及已选附加审查仍由主任务判断，开发阶段默认无需测试或构建，明确要求的验证仍按派单交付，收尾统一回归。`
          : `请在本节写清：完成情况、实际修改/操作、涉及文件、结果、遗留问题和给主任务的建议。遵循项目既有规则自主完成工作，可一并完成用户或项目规则要求的验证；已执行的验证请汇报覆盖范围、命令或操作、结果及未完成项，便于主任务复用。补充验证只完成缺失、失败或后续改动影响的部分，不重复已覆盖且仍有效的验证；汇报不清时补充说明，不因缺少报告细节直接重测。明确要求独立验收或交叉复核时仍按独立要求执行，不能用实现自测替代；需要后续安排的独立验证或集成验证请说明要求与范围。没有相关要求时不额外增加验收或测试。`,
        ``,
        `## 待主任务确认`,
        `- 当前状态：无`,
        `- 待确认问题：无`,
        `- 已知事实：无`,
        `- 影响/阻塞步骤：无`,
        `- 可选方案：无`,
        `- 推荐方案：无`,
        ``,
        `如出现必须由主任务或用户确认后才能继续的问题，请立即停止实施，把当前状态改为“待确认”并补全本节；不要在 assistant 回复中提问或复述问题。`,
      ].join("\n"), "utf8");
    }
  } catch (error) {
    void logError("loop-subtask-communication-init-error", { taskId: task.id, subtaskId: subtask.id, filePath, error: String(error) });
  }
  updateLoopSubtaskCommunicationFile(task.id, subtask.id, filePath);
  return filePath;
}

function updateLoopSubtaskCommunicationFile(taskId: string, subtaskId: string, filePath: string): void {
  const task = readLoopTaskRecord(taskId);
  if (!task) {
    return;
  }
  const subTasks = task.subTasks.map((item) => item.id === subtaskId ? { ...item, communicationFile: filePath, updatedAt: Date.now() } : item);
  updateLoopTaskRecord(taskId, { subTasks, updatedAt: Date.now() });
}

export function readLoopTaskRecord(taskId: string, options: LoopTaskStoreReadOptions = {}): LoopTaskRecord | null {
  const deadline = options.waitForIdentityLock ? performance.now() + LOOP_TASK_IDENTITY_UPDATE_WAIT_MS : 0;
  for (let attempt = 0; ; attempt++) {
    const read: { reason: LoopTaskReadUnavailableReason } = { reason: "unknown" };
    const task = readLoopTaskRecordOnce(taskId, options, reason => { read.reason = loopTaskReadUnavailableReason(reason); });
    if (task) return rememberClassicSubtaskSource(task);
    if (!options.waitForIdentityLock || read.reason !== "identity-lock-present" || attempt >= LOOP_TASK_IDENTITY_UPDATE_RETRIES
      || !waitForLoopTaskIdentityUpdateRetry(deadline)) {
      options.onUnavailable?.(read.reason);
      if (options.throwOnIdentityLock && read.reason === "identity-lock-present") {
        throw new OrdinaryUpdateIdentityLockBusy("record-read");
      }
      return null;
    }
  }
}

function readLoopTaskRecordOnce(taskId: string, options: LoopTaskStoreReadOptions, note: (reason: unknown) => void): LoopTaskRecord | null {
  const storeFile = resolveLoopTaskStoreFileForTask(taskId, options, note);
  if (!storeFile) return null;
  const read = readLoopTaskStoreResult(storeFile, false, false, false, options.throwOnError);
  if (!read.ok) {
    note(read.unavailableReason ?? "store-read-rejected");
    return null;
  }
  const task = read.store.tasks.find((item) => item.id === taskId) ?? null;
  if (!task) {
    note("task-not-found");
    return null;
  }
  if (task.taskStoreFile !== storeFile) return { ...task, taskStoreFile: storeFile };
  const ownership = inspectLoopTaskIdentityOwnership(taskId);
  if (ownership !== "ordinary") {
    note(ownership === "identity-lock-present" ? ownership : "identity-catalog-unavailable");
    return null;
  }
  return task;
}

/** An explicit binding requires the current source or a committed move from that source. */
export function readKnownOrdinaryLoopTaskRecord(taskId: string, source?: Pick<LoopTaskRecord, "workspaceKey" | "cli" | "sessionId">, displayOnly = false): LoopTaskRecord | null {
  const bindingFile = source
    ? buildLoopTaskStoreFile(source.cli, source.workspaceKey, source.sessionId ?? null, taskId)
    : undefined;
  const knownFile = loopTaskStoreFileCache.get(taskId) ?? bindingFile;
  const captured = readKnownOrdinaryLoopTaskIdentity(taskId, knownFile, (file, isCommittedSource) => {
    if (isControlledLoopTaskStorePath(canonicalRouteFile(file))) return null;
    return { file, isCommittedSource, raw: fs.readFileSync(file, "utf8") };
  }, displayOnly, bindingFile);
  if (!captured) return null;
  try {
    const matches = parseLoopTaskStoreBytes(captured.file, captured.raw, false, true).tasks.filter((task) => task.id === taskId);
    const task = matches.length === 1 ? matches[0] : null;
    if (!task) return null;
    if (source) {
      if (task.workspaceKey !== source.workspaceKey || task.cli !== source.cli) return null;
      const currentSessionId = task.sessionId ?? null;
      const sourceSessionId = source.sessionId ?? null;
      if (sourceSessionId !== currentSessionId) {
        const currentFile = buildLoopTaskStoreFile(task.cli, task.workspaceKey, currentSessionId, taskId);
        // Older catalog entries hold paths only. A sanitized session segment can
        // represent several different IDs. Pending paths identify the exact task.
        const identifiableSource = sourceSessionId === null
          || (sanitizeLoopPathSegment(sourceSessionId, "session") === sourceSessionId
            && !sourceSessionId.includes("_") && sourceSessionId !== "." && sourceSessionId !== "..");
        if (!captured.isCommittedSource || !identifiableSource || bindingFile === currentFile
          || path.resolve(captured.file) !== path.resolve(currentFile)) return null;
      }
      if (!displayOnly) loopTaskStoreFileCache.set(taskId, captured.file);
    }
    return rememberClassicSubtaskSource({ ...task, taskStoreFile: captured.file });
  } catch {
    reportLoopTaskStoreReadFailure(captured.file);
    return null;
  }
}

export function updateLoopTaskRecord(
  taskId: string,
  patch: Partial<LoopTaskRecord>,
  options: LoopTaskUpdateOptions = {}
): LoopTaskRecord | null {
  let deadline: number | undefined;
  for (let retries = 0; ; retries += 1) {
    try {
      return updateLoopTaskRecordOnce(taskId, patch, options);
    } catch (error) {
      if (error instanceof OrdinaryIdentityNotWritable) {
        logLoopTaskUpdateRejected("identity-check", "controlled-task-identity");
        return null;
      }
      if (!(error instanceof OrdinaryUpdateIdentityLockBusy)) throw error;
      deadline ??= performance.now() + LOOP_TASK_IDENTITY_UPDATE_WAIT_MS;
      if (retries < LOOP_TASK_IDENTITY_UPDATE_RETRIES && waitForLoopTaskIdentityUpdateRetry(deadline)) continue;
      logLoopTaskUpdateRejected(error.stage, "identity-lock-present");
      if (options.throwOnIdentityLock) throw error;
      return null;
    }
  }
}

export function isClassicLoopNeedsReviewRecoveryEligible(task: LoopTaskRecord): boolean {
  return task.schedulingMode !== "event_driven" && task.status === "needs-review"
    && task.finalSummary?.trim().startsWith("### 当前结论") === true
    && !task.userStopSource && !task.runtimeInterrupted && !task.pendingClarification
    && !isLoopMainAiFailureLimitReached(task);
}

export function isClassicLoopBlockedReviewDue(task: LoopTaskRecord): boolean {
  return isClassicLoopNeedsReviewRecoveryEligible(task) && !task.loopExternalPrerequisite;
}

function updateLoopTaskRecordOnce(
  taskId: string,
  patch: Partial<LoopTaskRecord>,
  options: LoopTaskUpdateOptions
): LoopTaskRecord | null {
  const ownership = inspectLoopTaskIdentityOwnership(taskId);
  if (ownership === "identity-lock-present") throw new OrdinaryUpdateIdentityLockBusy("host-route");
  if (ownership !== "ordinary") {
    logLoopTaskUpdateRejected("host-route", ownership);
    return null;
  }
  const storeFile = resolveLoopTaskStoreFileForTask(taskId, { throwOnError: true },
    (reason) => {
      if (reason === "identity-lock-present") throw new OrdinaryUpdateIdentityLockBusy("store-resolution");
      logLoopTaskUpdateRejected("store-resolution", reason);
    });
  if (!storeFile) {
    return null;
  }
  const sourceVersion = loopTaskUpdateFileVersion(storeFile);
  const assertSourceUnchanged = () => assertLoopTaskUpdateFileVersion(storeFile, sourceVersion);
  const read = readLoopTaskStoreResult(storeFile, true, true, false, true);
  if (!read.ok) {
    logLoopTaskUpdateRejected("source-read", "store-read-rejected");
    return null;
  }
  const store = read.store;
  const index = store.tasks.findIndex((task) => task.id === taskId);
  if (index < 0) {
    logLoopTaskUpdateRejected("source-read", "task-not-found");
    return null;
  }
  const existing = store.tasks[index];
  if (existing.department !== undefined || existing.departmentInvalid) return null;
  const expected = options.expectedOrdinaryRun;
  const classicNeedsReviewWake = patch.status === "running" && isClassicLoopBlockedReviewDue(existing);
  if (expected && (existing.status !== (expected.explicitResumeFrom ?? expected.wakeFrom ?? expected.retainedStatus ?? "running")
    || (expected.wakeFrom && (!(isLoopPlusWakeEnabled(existing) || classicNeedsReviewWake) || patch.status !== "running"))
    || (expected.explicitResumeFrom && ((existing.schedulingMode !== "event_driven" && existing.status !== "needs-review") || existing.status === "completed"
      || patch.status !== "running" || patch.userStopSource !== undefined))
    || (expected.retainedStatus && patch.status !== undefined && patch.status !== expected.retainedStatus)
    || existing.updatedAt !== expected.updatedAt || storeFile !== expected.taskStoreFile)) return null;
  if ("department" in patch || "departmentInvalid" in patch || "departmentDeliveries" in patch || "executionSession" in patch || "executionSessionInvalid" in patch) {
    logLoopTaskUpdateRejected("patch-validation", "retired-task-rejected");
    return null;
  }
  const next = mergeLoopTaskRecordPatch(existing, patch, options);
  next.updatedAt = Math.max(next.updatedAt, existing.updatedAt + 1);
  const targetStoreFile = next.taskStoreFile;
  if (!isSameLoopTaskStoreFile(targetStoreFile, storeFile)) {
    const targetVersion = loopTaskUpdateFileVersion(targetStoreFile);
    const targetRead = readLoopTaskStoreResult(targetStoreFile, false, true, false, true);
    if (!targetRead.ok) {
      logLoopTaskUpdateRejected("target-read", "store-read-rejected");
      return null;
    }
    const targetStore = targetRead.store;
    const targetIndex = targetStore.tasks.findIndex((task) => task.id === taskId);
    next.updatedAt = Math.max(next.updatedAt, existing.updatedAt + 1,
      targetIndex >= 0 ? targetStore.tasks[targetIndex].updatedAt + 1 : 0);
    if (targetIndex >= 0) targetStore.tasks[targetIndex] = next;
    else targetStore.tasks.push(next);
    commitLoopTaskStore(targetStoreFile, targetStore, {
      taskId, sourceFile: storeFile, sourceTasks: store.tasks.filter((task) => task.id !== taskId), targetFile: targetStoreFile,
    }, {
      taskId, file: storeFile,
      assertUnchanged: () => {
        assertSourceUnchanged();
        assertLoopTaskUpdateFileVersion(targetStoreFile, targetVersion);
      },
    });
    loopTaskStoreFileCache.set(taskId, targetStoreFile);
    // Target persistence is the commit. Cleanup failure must not make reads select the old copy.
    store.tasks.splice(index, 1);
    try {
      if (store.tasks.length > 0) {
        writeLoopTaskStore(storeFile, store);
      } else if (!deleteLoopTaskStoreFile(storeFile)) {
        throw new Error("Loop task move source cleanup delete failed");
      }
    } catch (error) {
      void logError("loop-task-store-move-cleanup-error", { taskId, filePath: storeFile, targetFile: targetStoreFile, error: String(error) });
    }
    return rememberClassicSubtaskSource(next);
  }
  // A lexical/case/directory alias still refers to the known physical store.
  next.taskStoreFile = storeFile;
  store.tasks[index] = next;
  commitLoopTaskStore(storeFile, store, undefined, { taskId, file: storeFile, assertUnchanged: assertSourceUnchanged });
  loopTaskStoreFileCache.set(taskId, storeFile);
  return rememberClassicSubtaskSource(next);
}

// An in-memory conditional write instruction, never part of the persisted task.
// Ordinary projections cannot use it accidentally by replaying an old JSON snapshot.
const coldAttemptRecoveryWrite = Symbol("coldAttemptRecoveryWrite");
type ColdAttemptRecoveryPatch = Partial<LoopTaskRecord> & {
  [coldAttemptRecoveryWrite]?: {
    id: string; taskStoreFile: string; updatedAt: number; status: LoopTaskStatus;
    attempts: readonly { subtaskId: string; attemptId: string }[];
  };
};

/** Call only after the host has excluded active owners, handles and launches. */
export function withLoopPlusColdAttemptRecovery(
  patch: Partial<LoopTaskRecord>, expected: LoopTaskRecord,
  attempts: readonly { subtaskId: string; attemptId: string }[],
): Partial<LoopTaskRecord> {
  if (!attempts.length) return patch;
  return { ...patch, [coldAttemptRecoveryWrite]: {
    id: expected.id, taskStoreFile: expected.taskStoreFile, updatedAt: expected.updatedAt,
    status: expected.status, attempts: attempts.map(attempt => ({ ...attempt })),
  } } as ColdAttemptRecoveryPatch;
}

/** Shared update semantics; persistence and identity checks belong to the caller. */
export function mergeLoopTaskRecordPatch(
  existing: LoopTaskRecord,
  incoming: Partial<LoopTaskRecord>,
  options: Pick<LoopTaskUpdateOptions, "allowCompletedToRunning" | "expectedOrdinaryRun"> = {},
): LoopTaskRecord {
  const patch = !options.expectedOrdinaryRun && existing.schedulingMode !== "event_driven" && !existing.loopPlus
    && incoming.schedulingMode !== "event_driven" && !incoming.loopPlus
    ? rebaseClassicSubtaskPatch(existing, incoming)
    : incoming;
  const recovery = (patch as ColdAttemptRecoveryPatch)[coldAttemptRecoveryWrite];
  const recoveredAttempts = new Set<string>();
  if (recovery) {
    const before = existing.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    const after = patch.loopPlus as LoopPlusSchedulerSnapshot | undefined;
    const open = (snapshot: LoopPlusSchedulerSnapshot | undefined, subtaskId: string, attemptId: string) =>
      snapshot && !snapshot.completed
      && snapshot.running.some(item => item.subtaskId === subtaskId && item.attemptId === attemptId)
      && snapshot.seenAttempts.some(item => item.subtaskId === subtaskId && item.attemptId === attemptId && item.disposition === "open");
    const awaitingInterruptedReview = (subtaskId: string, attemptId: string) =>
      before && (before.parentStopped || existing.userStopSource || existing.runtimeInterrupted)
      && [before.currentReview, ...before.reviewQueue].some(item => item?.subtaskId === subtaskId && item.attemptId === attemptId
        && (item.outcome === "stopped" || item.outcome === "unconfirmed"));
    if (existing.id !== recovery.id || existing.taskStoreFile !== recovery.taskStoreFile
      || existing.updatedAt !== recovery.updatedAt || existing.status !== recovery.status
      || (patch.id !== undefined && patch.id !== existing.id)
      || (patch.taskStoreFile !== undefined && patch.taskStoreFile !== existing.taskStoreFile)
      || existing.status === "completed" || patch.status !== "running" || after?.parentStopped
      || (existing.userStopSource && (!Object.prototype.hasOwnProperty.call(patch, "userStopSource") || patch.userStopSource !== undefined))
      || recovery.attempts.some(({ subtaskId, attemptId }) => {
        const original = existing.subTasks.find(item => item.id === subtaskId)?.launchReservation;
        const incoming = patch.subTasks?.find(item => item.id === subtaskId)?.launchReservation;
        return original?.attemptId !== attemptId || original.state !== "claimed"
          || incoming?.attemptId !== attemptId || incoming.state !== "waiting"
          || (!open(before, subtaskId, attemptId) && !awaitingInterruptedReview(subtaskId, attemptId)) || !open(after, subtaskId, attemptId)
          || existing.loopPlusAttemptCompletionReceipts?.some(item => item.subtaskId === subtaskId && item.attemptId === attemptId);
      })) throw new OrdinaryUpdateVersionChanged("Cold attempt recovery no longer matches the open task version");
    for (const attempt of recovery.attempts) recoveredAttempts.add(attempt.subtaskId);
  }
  const nextStatus = existing.status === "completed" && patch.status === "running" && options.allowCompletedToRunning !== true
    ? existing.status
    : patch.status ?? existing.status;
  const next: LoopTaskRecord = {
    ...existing,
    ...patch,
    taskStoreFile: typeof patch.taskStoreFile === "string" && patch.taskStoreFile.trim()
      ? patch.taskStoreFile
      : existing.taskStoreFile,
    status: nextStatus,
    subTasks: Array.isArray(patch.subTasks) ? patch.subTasks : existing.subTasks,
    rounds: Array.isArray(patch.rounds) ? patch.rounds : existing.rounds,
    supplementalRequirements: Array.isArray(patch.supplementalRequirements)
      ? patch.supplementalRequirements.map((item) => String(item).trim()).filter(Boolean)
      : existing.supplementalRequirements,
    completionRoundSummaries: Array.isArray(patch.completionRoundSummaries)
      ? patch.completionRoundSummaries
      : existing.completionRoundSummaries,
    completionRequirementCoverage: Array.isArray(patch.completionRequirementCoverage)
      ? patch.completionRequirementCoverage
      : existing.completionRequirementCoverage,
    updatedAt: Math.max(existing.updatedAt, patch.updatedAt ?? Date.now()),
  };
  delete (next as ColdAttemptRecoveryPatch)[coldAttemptRecoveryWrite];
  if (next.schedulingMode === "event_driven") {
    if (nextStatus === "completed" || (nextStatus === "running" && existing.status !== "running"
      && !next.runtimeInterrupted && patch.loopPlusInterruptedAt === undefined)) {
      delete next.loopPlusInterruptedAt;
    } else if (nextStatus !== "running") {
      next.loopPlusInterruptedAt = existing.loopPlusInterruptedAt ?? patch.loopPlusInterruptedAt
        ?? (existing.status === "running" ? patch.updatedAt ?? Date.now() : undefined);
    }
  }
  if (patch.subTasks && existing.loopPlus) {
    const previous = new Map(existing.subTasks.map(task => [task.id, task.launchReservation]));
    next.subTasks = next.subTasks.map(task => {
      const incoming = task.launchReservation;
      const original = previous.get(task.id);
      if (original && (!incoming || (original.attemptId === incoming.attemptId && original.state === "claimed" && incoming.state === "waiting"
        && !recoveredAttempts.has(task.id)))) {
        return { ...task, launchReservation: original };
      }
      return task;
    });
  }
  return rememberClassicSubtaskSource(next);
}

const classicSubtaskSource = Symbol("classicSubtaskSource");
type ClassicSubtaskSource = {
  taskId: string;
  version: number;
  members: ReadonlyMap<string, LoopSubtaskRecord>;
  activeIds: readonly string[];
};
type SourcedClassicSubtask = LoopSubtaskRecord & { [classicSubtaskSource]?: ClassicSubtaskSource };

function classicActiveIds(task: Partial<Pick<LoopTaskRecord, "activeSubtaskIds" | "activeSubtaskId">>): readonly string[] {
  const ids = task.activeSubtaskIds ?? [];
  return task.activeSubtaskId && !ids.includes(task.activeSubtaskId) ? [task.activeSubtaskId, ...ids] : ids;
}

/** Keep the read snapshot through callers' object spreads without adding fields to stored JSON. */
function rememberClassicSubtaskSource(task: LoopTaskRecord): LoopTaskRecord {
  if (task.schedulingMode === "event_driven" || !task.subTasks.length) return task;
  const source: ClassicSubtaskSource = {
    taskId: task.id,
    version: task.updatedAt,
    members: new Map(structuredClone(task.subTasks).map(row => [row.id, row])),
    activeIds: [...classicActiveIds(task)],
  };
  return { ...task, subTasks: task.subTasks.map(row => ({ ...row, [classicSubtaskSource]: source })) };
}

function classicSubtaskState(row: LoopSubtaskRecord) {
  const { [classicSubtaskSource]: _source, executionSession, communicationFile, updatedAt, ...state } = row as SourcedClassicSubtask;
  return {
    executionSession, communicationFile, updatedAt,
    state: Object.fromEntries(Object.entries(state).filter(([, value]) => value !== undefined)),
  };
}

function isSameClassicDispatch(current: LoopSubtaskRecord, original: LoopSubtaskRecord): boolean {
  return current.classicAttemptId === original.classicAttemptId
    && (current.classicAttemptId !== undefined || current.status !== "pending"
      || (original.status === "pending" && current.updatedAt === original.updatedAt));
}

/** Commit compatible metadata independently and keep each execution result as a unit. */
function mergeClassicSubtaskChange(current: LoopSubtaskRecord, base: LoopSubtaskRecord, incoming: LoopSubtaskRecord): LoopSubtaskRecord {
  if (!isSameClassicDispatch(current, base)) return current;
  const original = classicSubtaskState(base);
  const latest = classicSubtaskState(current);
  const proposed = classicSubtaskState(incoming);
  const stateUnchanged = isDeepStrictEqual(latest.state, original.state);

  const executionSession = isDeepStrictEqual(latest.executionSession, original.executionSession)
    ? proposed.executionSession : latest.executionSession;
  const communicationFile = latest.communicationFile === original.communicationFile
    ? proposed.communicationFile : latest.communicationFile;
  const accepted = stateUnchanged || !isDeepStrictEqual(executionSession, latest.executionSession)
    || communicationFile !== latest.communicationFile;
  const updatedAt = accepted && proposed.updatedAt !== undefined
    ? Math.max(latest.updatedAt ?? proposed.updatedAt, proposed.updatedAt) : latest.updatedAt;
  return { ...(stateUnchanged ? incoming : current), executionSession, communicationFile, updatedAt };
}

function mergeUntrackedClassicSubtaskChange(current: LoopSubtaskRecord, incoming: LoopSubtaskRecord): LoopSubtaskRecord {
  const sourceIsNotNewer = incoming.updatedAt === undefined || current.updatedAt === undefined
    || incoming.updatedAt <= current.updatedAt;
  if (!sourceIsNotNewer) return incoming;
  return {
    ...current,
    executionSession: current.executionSession ?? incoming.executionSession,
    communicationFile: current.communicationFile ?? incoming.communicationFile,
  };
}

function rebaseClassicSubtaskPatch(existing: LoopTaskRecord, patch: Partial<LoopTaskRecord>): Partial<LoopTaskRecord> {
  const incoming = patch.subTasks;
  if (!Array.isArray(incoming) || !incoming.length) return patch;
  const latest = new Map(existing.subTasks.map(row => [row.id, row]));
  const sourceOf = (row: SourcedClassicSubtask) => {
    const source = row[classicSubtaskSource];
    return source?.taskId === existing.id ? source : undefined;
  };
  const staleSource = incoming.map(sourceOf).find(source => source && source.version !== existing.updatedAt);
  const subTasks = incoming.flatMap(row => {
    const current = latest.get(row.id);
    const source = sourceOf(row);
    const base = source?.members.get(row.id);
    if (base && source?.version !== existing.updatedAt) {
      return current ? [mergeClassicSubtaskChange(current, base, row)] : [];
    }
    // JSON copies lose in-memory provenance. With no newer member timestamp,
    // accept only independent metadata and retain the committed execution result.
    if (!source && current) {
      return [mergeUntrackedClassicSubtaskChange(current, row)];
    }
    return [row];
  });
  if (!staleSource && incoming.every(row => !!sourceOf(row))) return { ...patch, subTasks };

  const selected = new Map(subTasks.map(row => [row.id, row]));
  for (const current of existing.subTasks) {
    if (selected.has(current.id)) continue;
    const original = staleSource?.members.get(current.id);
    if (!original || !isDeepStrictEqual(classicSubtaskState(current), classicSubtaskState(original))) {
      subTasks.push(current);
      selected.set(current.id, current);
    }
  }
  if (!staleSource || !Array.isArray(patch.activeSubtaskIds) || (patch.status && patch.status !== "running")) return { ...patch, subTasks };

  const originalIds = new Set(staleSource.activeIds);
  const proposedIds = new Set(classicActiveIds(patch));
  const activeIds = new Set(classicActiveIds(existing));
  const canChangeActivity = (id: string) => {
    const current = latest.get(id);
    const original = staleSource.members.get(id);
    return !current || !!original && isSameClassicDispatch(current, original);
  };
  for (const id of originalIds) {
    if (!proposedIds.has(id) && canChangeActivity(id)) activeIds.delete(id);
  }
  for (const id of proposedIds) {
    const merged = selected.get(id);
    if (!originalIds.has(id) && merged && merged.status !== "completed" && merged.status !== "skipped"
      && canChangeActivity(id)) activeIds.add(id);
  }
  const activeSubtaskIds = [...activeIds];
  return { ...patch, subTasks, activeSubtaskIds, activeSubtaskId: activeSubtaskIds[0] ?? null };
}

/** Shared round replacement key: round + role + subtaskId. */
export function mergeLoopTaskRound(task: LoopTaskRecord, round: LoopRoundRecord): LoopTaskRecord {
  const rounds = [...task.rounds];
  const index = rounds.findIndex((item) => item.round === round.round && item.role === round.role && (item.subtaskId ?? null) === (round.subtaskId ?? null));
  if (index >= 0) rounds[index] = { ...rounds[index], ...round }; else rounds.push(round);
  return { ...task, rounds, currentRound: Math.max(task.currentRound, round.round), updatedAt: Date.now() };
}

export function ensureLoopTaskMaxRoundsAtLeast(
  task: LoopTaskRecord,
  minimumMaxRounds: number,
): LoopTaskRecord {
  const normalizedMinimum = resolveLegacyLoopMaxRounds(minimumMaxRounds);
  if (normalizedMinimum <= (task.maxRounds ?? 0)) {
    return task;
  }
  return updateLoopTaskRecord(task.id, {
    maxRounds: normalizedMinimum,
    updatedAt: Date.now(),
  }) ?? {
    ...task,
    maxRounds: normalizedMinimum,
    updatedAt: Date.now(),
  };
}

/** Confirmed append port for hosts that must observe persistence failure. */
export function tryAppendLoopRound(taskId: string, round: LoopRoundRecord): boolean {
  for (let attempt = 0; attempt <= LOOP_TASK_IDENTITY_UPDATE_RETRIES; attempt += 1) {
    const storeFile = resolveLoopTaskStoreFileForTask(taskId);
    if (!storeFile) return false;
    const sourceVersion = loopTaskUpdateFileVersion(storeFile);
    const read = readLoopTaskStoreResult(storeFile, true, true);
    if (!read.ok) return false;
    const index = read.store.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) return false;
    const existing = read.store.tasks[index];
    const next = mergeLoopTaskRound(existing, round);
    next.updatedAt = Math.max(next.updatedAt, existing.updatedAt + 1);
    read.store.tasks[index] = next;
    try {
      commitLoopTaskStore(storeFile, read.store, undefined, {
        taskId, file: storeFile, assertUnchanged: () => assertLoopTaskUpdateFileVersion(storeFile, sourceVersion),
      });
      return true;
    } catch (error) {
      if (!(error instanceof OrdinaryUpdateVersionChanged) || attempt === LOOP_TASK_IDENTITY_UPDATE_RETRIES) return false;
    }
  }
  return false;
}

/** Strict commit entry point; only a genuinely missing task is a no-op. */
export function appendLoopRound(taskId: string, round: LoopRoundRecord, options: { throwOnIdentityLock?: boolean } = {}): void {
  for (let attempt = 0; ; attempt += 1) {
    const storeFile = resolveLoopTaskStoreFileForTask(taskId, { throwOnError: true }, reason => {
      if (options.throwOnIdentityLock && reason === "identity-lock-present") {
        throw new OrdinaryUpdateIdentityLockBusy("round-store-resolution");
      }
    });
    if (!storeFile) return;
    const sourceVersion = loopTaskUpdateFileVersion(storeFile);
    const read = readLoopTaskStoreResult(storeFile, true, true, false, true);
    if (!read.ok) return;
    const index = read.store.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) return;
    const existing = read.store.tasks[index];
    const next = mergeLoopTaskRound(existing, round);
    next.updatedAt = Math.max(next.updatedAt, existing.updatedAt + 1);
    read.store.tasks[index] = next;
    try {
      commitLoopTaskStore(storeFile, read.store, undefined, {
        taskId, file: storeFile, assertUnchanged: () => assertLoopTaskUpdateFileVersion(storeFile, sourceVersion),
      });
      return;
    } catch (error) {
      if (!(error instanceof OrdinaryUpdateVersionChanged) || attempt >= LOOP_TASK_IDENTITY_UPDATE_RETRIES) throw error;
    }
  }
}

export function bindLoopTaskToSession(taskId: string, sessionId: string, options: { throwOnIdentityLock?: boolean } = {}): LoopTaskRecord | null {
  const normalizedSessionId = sessionId.trim();
  if (!normalizedSessionId) {
    return null;
  }
  const task = readLoopTaskRecord(taskId, { ...options, throwOnError: true });
  if (!task) {
    return null;
  }
  const targetStoreFile = getLoopTaskStoreSessionFile(task.workspaceKey, task.cli, normalizedSessionId);
  if (task.sessionId === normalizedSessionId && task.taskStoreFile === targetStoreFile) {
    return task;
  }
  return updateLoopTaskRecord(taskId, {
    sessionId: normalizedSessionId,
    taskStoreFile: targetStoreFile,
    updatedAt: Date.now(),
  }, options);
}

export function bindLoopTaskToRuntimeTarget(
  taskId: string,
  cli: CliName,
  sessionId: string | null,
): LoopTaskRecord | null {
  const task = readLoopTaskRecord(taskId, { throwOnError: true });
  if (!task) {
    return null;
  }
  const normalizedSessionId = typeof sessionId === "string" && sessionId.trim()
    ? sessionId.trim()
    : null;
  const targetStoreFile = buildLoopTaskStoreFile(cli, task.workspaceKey, normalizedSessionId, task.id);
  if (
    task.cli === cli
    && task.sessionId === normalizedSessionId
    && task.taskStoreFile === targetStoreFile
  ) {
    return task;
  }
  return updateLoopTaskRecord(taskId, {
    cli,
    sessionId: normalizedSessionId,
    taskStoreFile: targetStoreFile,
    updatedAt: Date.now(),
  });
}


export {
  normalizeLoopTaskModelRouting, normalizeLoopTaskOriginProfile,
  normalizeLoopPlusProgressPercent, normalizeLoopProgressPercent, normalizeLoopSubtaskProgressWeightPercent,
  startClassicLoopSubtask,
} from "./loopTaskRecordMapper";
import {
  findInvalidLoopSubtaskDependsOnIndex, normalizeLoopTaskRecord as mapLoopTaskRecord,
} from "./loopTaskRecordMapper";

export function normalizeLoopTaskRecord(record: unknown, sourceFile?: string): LoopTaskRecord | null {
  return mapLoopTaskRecord(record, sourceFile, {
    workspaceKeyFallback: WORKSPACE_KEY_FALLBACK,
    now: Date.now,
    shouldUseSourceFile: (file) => !isLegacyLoopTaskStorePath(file, DATA_DIR)
      || fs.existsSync(LEGACY_LOOP_STORAGE_PATHS.communicationDir),
    buildTaskStoreFile: buildLoopTaskStoreFile,
    getCommunicationPaths: getLoopCommunicationPaths,
    readTaskTypeField: readLoopPlusTaskTypeField,
    parseMaxRoundsValue: parseLoopMaxRoundsValue,
  });
}

function ensureLoopTaskStore(
  store?: LoopTaskStore,
  options: { sourceFile?: string; throwOnError?: boolean } = {}
): LoopTaskStore {
  return normalizeLoopTaskStoreForStorage(store, options);
}

export function normalizeLoopTaskStoreForStorage(
  store?: LoopTaskStore,
  options: { sourceFile?: string; preserveExpired?: boolean; throwOnError?: boolean } = {}
): LoopTaskStore {
  return mapLoopTaskStoreForStorage(store, options, {
    now: Date.now(),
    normalizeRecord: normalizeLoopTaskRecord,
    findInvalidDependsOnIndex: findInvalidLoopSubtaskDependsOnIndex,
    isWithinRetention: isTimestampWithinHistoryRetention,
  });
}

// Preserve file identity semantics on case-sensitive volumes while recognizing aliases.
function isSameLoopTaskStoreFile(left: string, right: string): boolean {
  if (path.resolve(left) === path.resolve(right)) return true;
  try {
    const leftStats = fs.statSync(left);
    const rightStats = fs.statSync(right);
    return (leftStats.ino !== 0 && leftStats.dev === rightStats.dev && leftStats.ino === rightStats.ino)
      || fs.realpathSync(left) === fs.realpathSync(right);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export type LoopTaskStoreReadResult = { ok: true; store: LoopTaskStore } | { ok: false; unavailableReason?: LoopTaskReadUnavailableReason };
/** A missing file is empty only for ordinary create/read; rebuild requires every discovered file. */
function parseLoopTaskStoreBytes(filePath: string, raw: string, preserveExpired: boolean, strict: boolean): LoopTaskStore {
  const source = JSON.parse(raw) as { tasks?: unknown } | null;
  if (!Array.isArray(source?.tasks)) throw new Error("Invalid Loop task store");
  const retainLegacyStoragePaths = isLegacyLoopTaskStorePath(filePath, DATA_DIR) && fs.existsSync(LEGACY_LOOP_STORAGE_PATHS.communicationDir);
  const parsed = migrateLegacyLoopJson(source, retainLegacyStoragePaths ? undefined : DATA_DIR).value;
  if (!parsed || !Array.isArray(parsed.tasks)) throw new Error("Invalid Loop task store");
  return normalizeLoopTaskStoreForStorage({ tasks: parsed.tasks as LoopTaskRecord[] }, {
    sourceFile: filePath, preserveExpired, throwOnError: strict,
  });
}

function reportLoopTaskStoreReadFailure(filePath: string): void {
  publishLoopTaskStoreChange({ type: "invalidate", filePath });
  void logError("loop-task-store-read-error", { reason: "store-read-rejected" });
}

export function readLoopTaskStoreResult(filePath: string, requireExisting = false, requireComplete = false, preserveExpired = false, throwOnError = false): LoopTaskStoreReadResult {
  try {
    if (isControlledLoopTaskStorePath(canonicalRouteFile(filePath))) return { ok: false, unavailableReason: "controlled-root" };
    let raw: string;
    try { raw = fs.readFileSync(filePath, "utf8"); }
    catch (error) {
      if (!requireExisting && (error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, store: { tasks: [] } };
      throw error;
    }
    return { ok: true, store: parseLoopTaskStoreBytes(filePath, raw, preserveExpired, requireComplete || throwOnError) };
  } catch (error) {
    reportLoopTaskStoreReadFailure(filePath);
    if (throwOnError) throw error;
    return { ok: false, unavailableReason: "store-read-rejected" };
  }
}

export function readLoopTaskStore(filePath: string, options: LoopTaskStoreReadOptions = {}): LoopTaskStore {
  const result = readLoopTaskStoreResult(filePath, false, false, false, options.throwOnError);
  return result.ok ? result.store : { tasks: [] };
}

/** Strict commit: success confirms file and identity publication; original I/O errors propagate. */
export function writeLoopTaskStore(filePath: string, store: LoopTaskStore): void {
  commitLoopTaskStore(filePath, store);
}

export function appendLoopTaskRecord(filePath: string, record: LoopTaskRecord): void {
  const read = readLoopTaskStoreResult(filePath, false, true, false, true);
  if (!read.ok) throw new Error("Loop task store append target unavailable");
  read.store.tasks.push(record);
  writeLoopTaskStore(filePath, read.store);
}

function commitLoopTaskStore(filePath: string, store: LoopTaskStore,
  move?: { taskId: string; sourceFile: string; sourceTasks: readonly LoopTaskRecord[]; targetFile: string },
  updateSource?: { taskId: string; file: string; assertUnchanged(): void }): void {
  let stage = "store-validation";
  let reason: string | undefined;
  let staged: string | undefined;
  try {
    if (!store || !Array.isArray(store.tasks)) throw new Error("Invalid Loop task store");
    stage = "root-check";
    if (isControlledLoopTaskStorePath(filePath)) {
      reason = "controlled-root";
      throw new Error("Retired Loop task roots are read-only");
    }
    // Check the caller's IDs before retention/normalization can erase an expired record.
    stage = "identity-check";
    for (const task of store.tasks) {
      const ownership = inspectLoopTaskIdentityOwnership(task.id);
      if (ownership === "ordinary") continue;
      if (ownership === "identity-lock-present") throw new OrdinaryUpdateIdentityLockBusy(stage);
      reason = ownership;
      throw new OrdinaryIdentityNotWritable("Controlled task identities require owner transactions");
    }
    stage = "normalize";
    const retainLegacyStoragePaths = isLegacyLoopTaskStorePath(filePath, DATA_DIR)
      && fs.existsSync(LEGACY_LOOP_STORAGE_PATHS.communicationDir);
    const migratedStore = migrateLegacyLoopJson(store, retainLegacyStoragePaths ? undefined : DATA_DIR).value;
    const persisted = normalizeLoopTaskStoreForStorage(migratedStore, { sourceFile: filePath, throwOnError: true });
    const serialized = JSON.stringify(persisted, null, 2);
    if (updateSource && !move) staged = stageLoopTaskStoreBytes(filePath, serialized);
    stage = "identity-commit";
    if (!commitLoopTaskIdentities(new Map([[filePath, persisted.tasks]]), () => {
      if (staged) {
        assertWritableLoopTaskFile(filePath);
        fs.renameSync(staged, filePath);
        staged = undefined;
      } else writeLoopTaskStoreBytes(filePath, serialized);
      return true;
    }, undefined, {
      atomicWrite: true, move, updateSource,
      hashes: { [path.resolve(filePath)]: createHash("sha256").update(serialized).digest("hex") },
      onLockContention: () => {
        if (updateSource) throw new OrdinaryUpdateIdentityLockBusy(stage);
        reason = "identity-lock-contended";
      },
    })) throw new Error("Loop task identity commit was not confirmed");
    for (const task of persisted.tasks) loopTaskStoreFileCache.set(task.id, filePath);
    publishLoopTaskStoreChange({ type: "replace", filePath, tasks: persisted.tasks });
    return;
  } catch (error) {
    if (error instanceof OrdinaryUpdateIdentityLockBusy) throw error;
    publishLoopTaskStoreChange({ type: "invalidate", filePath });
    void logError("loop-task-store-write-error", {
      filePath: path.basename(filePath), stage, pid: process.pid,
      reason: reason ?? "store-write-failed",
      errorName: error instanceof Error ? error.name : typeof error,
      errorCode: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined,
    }).catch(() => undefined);
    throw error;
  } finally {
    if (staged) { try { fs.unlinkSync(staged); } catch {} }
  }
}

function loopTaskUpdateFileVersion(file: string): string | null {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
    return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function assertLoopTaskUpdateFileVersion(file: string, expected: string | null): void {
  if (loopTaskUpdateFileVersion(file) !== expected) throw new OrdinaryUpdateVersionChanged("Loop task update input changed before commit");
}

// Byte mutation only: callers must hold the identity writer gate until publication.
function assertWritableLoopTaskFile(filePath: string): void {
  if (isControlledLoopTaskStorePath(filePath)) throw new Error("Retired Loop task roots are read-only");
  try {
    if (!fs.lstatSync(filePath).isFile()) throw new Error("Loop task store target must be a regular file");
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

function stageLoopTaskStoreBytes(filePath: string, serialized: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  assertWritableLoopTaskFile(filePath);
  const staged = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomBytes(12).toString("hex")}.stage`);
  const descriptor = fs.openSync(staged, "wx", 0o600);
  try { try { fs.writeFileSync(descriptor, serialized, "utf8"); } finally { fs.closeSync(descriptor); } }
  catch (error) { try { fs.unlinkSync(staged); } catch {} throw error; }
  return staged;
}

function writeLoopTaskStoreBytes(filePath: string, serialized: string): void {
  const staged = stageLoopTaskStoreBytes(filePath, serialized);
  try { fs.renameSync(staged, filePath); }
  catch (error) { try { fs.unlinkSync(staged); } catch {} throw error; }
}

/** Boolean compatibility port for callers that explicitly handle uncommitted writes. */
export function tryWriteLoopTaskStore(filePath: string, store: LoopTaskStore): boolean {
  try {
    writeLoopTaskStore(filePath, store);
    return true;
  } catch {
    return false;
  }
}

/** Confirmed deletion, shared by migration and retention. Failure never publishes an empty file. */
export function deleteLoopTaskStoreFile(filePath: string): boolean {
  try {
    assertWritableLoopTaskFile(filePath);
    if (!commitLoopTaskIdentities(new Map([[filePath, []]]), () => {
      try { fs.unlinkSync(filePath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      return true;
    }, undefined, { atomicWrite: true })) return false;
    for (const [id, cached] of loopTaskStoreFileCache) if (cached === filePath) loopTaskStoreFileCache.delete(id);
    publishLoopTaskStoreChange({ type: "replace", filePath, tasks: [] });
    return true;
  } catch (error) {
    publishLoopTaskStoreChange({ type: "invalidate", filePath });
    void logError("loop-task-store-delete-error", { filePath, error: String(error) });
    return false;
  }
}

export function cleanupLoopTaskStoreRetention(): void {
  try {
    const filePaths = listLoopTaskStoreFiles();
    filePaths.forEach((filePath) => {
      try {
        let retained: LoopTaskStore | undefined;
        const committed = retainOrdinaryLoopTaskIdentities(filePath, (destinations, ownedTaskIds) => {
          // Complete validation precedes expiry or stale-copy filtering; unknown identity
          // aborts the whole file before this callback, never becoming an empty task list.
          const read = readLoopTaskStoreResult(filePath, true, true, true);
          if (!read.ok || read.store.tasks.some((task) => ownedTaskIds.has(task.id))) return null;
          retained = normalizeLoopTaskStoreForStorage({ tasks: read.store.tasks.filter((task) => {
            const destination = destinations.get(task.id);
            return !destination || isSameLoopTaskStoreFile(destination, filePath);
          }) }, { sourceFile: filePath });
          return { tasks: retained.tasks, write: () => {
            if (isControlledLoopTaskStorePath(filePath)) throw new Error("Retired Loop task roots are read-only");
            if (retained!.tasks.length) writeLoopTaskStoreBytes(filePath, JSON.stringify(retained, null, 2));
            else fs.unlinkSync(filePath);
            return true;
          } };
        });
        if (!committed || !retained) return;
        for (const [id, cached] of loopTaskStoreFileCache) if (cached === filePath) loopTaskStoreFileCache.delete(id);
        retained.tasks.forEach((task) => loopTaskStoreFileCache.set(task.id, filePath));
        publishLoopTaskStoreChange({ type: "replace", filePath, tasks: retained.tasks });
      } catch (error) {
        publishLoopTaskStoreChange({ type: "invalidate", filePath });
        void logError("loop-task-store-retention-cleanup-error", { filePath, error: String(error) });
      }
    });
  } catch (error) {
    publishLoopTaskStoreChange({ type: "invalidate" });
    void logError("loop-task-store-retention-cleanup-error", { error: String(error) });
  }
}

function collectRetainedLoopTaskIds(): Set<string> {
  const retainedTaskIds = new Set<string>();
  const filePaths = listLoopTaskStoreFiles();
  filePaths.forEach((filePath) => {
    const store = readLoopTaskStore(filePath);
    store.tasks.forEach((task) => {
      retainedTaskIds.add(task.id);
    });
  });
  return retainedTaskIds;
}

function getLatestMtimeMsInTree(rootPath: string): number {
  let latestMtimeMs = 0;
  const stack = [rootPath];
  while (stack.length > 0) {
    const currentPath = stack.pop() as string;
    let stats: fs.Stats;
    try {
      stats = fs.statSync(currentPath);
    } catch {
      continue;
    }
    if (Number.isFinite(stats.mtimeMs)) {
      latestMtimeMs = Math.max(latestMtimeMs, stats.mtimeMs);
    }
    if (!stats.isDirectory()) {
      continue;
    }
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.forEach((entry) => {
      stack.push(path.join(currentPath, entry.name));
    });
  }
  return latestMtimeMs;
}

export function cleanupLoopCommunicationRetention(): void {
  try {
    if (!fs.existsSync(LOOP_COMMUNICATION_DIR)) {
      return;
    }
    const now = Date.now();
    const retainedTaskIds = collectRetainedLoopTaskIds();
    withLoopTaskIdentityRetention((ownedTaskIds) => {
      const entries = fs.readdirSync(LOOP_COMMUNICATION_DIR, { withFileTypes: true });
      entries.forEach((entry) => {
        if (!entry.isDirectory()) {
          return;
        }
        const taskId = entry.name;
        // The ordinary retention scanner cannot prove deletion in an unavailable owned source.
        if (retainedTaskIds.has(taskId) || ownedTaskIds.has(taskId)) {
          return;
        }
        const dirPath = path.join(LOOP_COMMUNICATION_DIR, taskId);
        const latestTouchedAt = getLatestMtimeMsInTree(dirPath);
        if (isTimestampWithinHistoryRetention(latestTouchedAt, now)) {
          return;
        }
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
        } catch (error) {
          void logError("loop-communication-retention-delete-error", {
            taskId,
            dirPath,
            error: String(error),
          });
        }
      });
      if (fs.existsSync(LOOP_COMMUNICATION_DIR) && fs.readdirSync(LOOP_COMMUNICATION_DIR).length === 0) {
        fs.rmSync(LOOP_COMMUNICATION_DIR, { recursive: true, force: true });
      }
    });
  } catch (error) {
    void logError("loop-communication-retention-cleanup-error", { error: String(error) });
  }
}

export function resolveLegacyLoopMaxRounds(value: unknown): number {
  return parseLoopMaxRoundsValue(value) ?? LOOP_DEFAULT_MAX_ROUNDS;
}

function parseLoopMaxRoundsValue(value: unknown): number | null {
  const numeric = typeof value === "number"
    ? value
    : (typeof value === "string" && value.trim() ? Number(value) : Number.NaN);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return Math.min(Math.max(Math.floor(numeric), LOOP_MIN_MAX_ROUNDS), LOOP_MAX_MAX_ROUNDS);
}

function formatLoopWriteFiles(writeFiles?: string[]): string | null {
  if (!Array.isArray(writeFiles) || writeFiles.length === 0) {
    return null;
  }
  return writeFiles.join("、");
}
