
import { CLI_LIST, type CliName, type ThinkingMode } from "./cli/types";
import { normalizeLoopOrphanNotices } from "./loopOrphanNotice";
import { readLoopBlockerRecoveryOptions, readLoopExternalPrerequisite, type LoopBlocker } from "./loopBlocker";
import { normalizeLoopAcceptanceChecks, normalizeLoopEstimatedRemainingRounds, normalizeLoopRoundSummaries } from "./loopCompletionFields";
import { normalizeLoopMainAiFailureCount } from "./loopMainFailure";
import { normalizeLoopTaskDispatchLimit } from "./loopDispatchLimit";
import { normalizeLoopPlusAcceptancePlanSnapshotForStorage } from "./loopPlusAcceptancePlan";
import { normalizeLoopPlusNextStepPlan } from "./loopPlusNextStepPlan";
import { readLoopPlusDependsOn } from "./loopPlusDependencies";
import { normalizeLoopWriteFiles } from "./loopParallel";
import { parseOrchestratorClarification } from "./orchestratorClarification";
import { readLoopPlusInterruptionSource } from "./loopPlusInterruptionSource";
import { readLoopSubtaskModeField, type LoopSubtaskMode } from "./loopPlusSubtaskMode";
import { INVALID_SUBTASK_CLI_ROUTE, parseCliNameField } from "./subtaskCliRoute";
import { normalizeLoopSubtaskSession, readLoopContinuationSource, type LoopSubtaskSession } from "./loopSubtaskSession";
import type { LoopAcceptanceCheck, LoopRoundSummary } from "./loopCompletionFields";
import type { LoopPlusInterruptionSource } from "./loopPlusInterruptionSource";
import type { LoopRouteCapabilityBlock } from "./loopRouteCapabilityGuard";
import type { LoopRouteCapabilityHold } from "./loopTaskStore";
import { normalizeStoredLoopSubtaskFailure } from "./loopSubtaskFailure";
import type { LoopPlusAcceptancePlanSnapshot } from "./loopPlusAcceptancePlan";
import type { LoopPlusNextStepPlan } from "./loopPlusNextStepPlan";
import type { LoopPlusAttemptCompletionReceipt, LoopPlusMainPhase, LoopPlusTaskType, LoopRunStatus, LoopSchedulingMode, LoopSubtaskRecord, LoopRoundRecord, LoopTaskKind, LoopTaskModelRoute, LoopTaskModelRouting, LoopTaskOriginProfile, LoopTaskRecord, LoopTaskRole, LoopTaskStatus, LoopSubtaskRepairSource } from "./loopTaskStore";

function readRouteCapabilityKey(raw: unknown): Omit<LoopRouteCapabilityBlock, "hitCount"> | undefined {
  const failure = normalizeStoredLoopSubtaskFailure(raw);
  const sourceAttemptId = (raw as Partial<LoopRouteCapabilityBlock> | null)?.sourceAttemptId;
  if (failure?.retryDisposition !== "route_change_required" || !failure.routeFingerprint
    || typeof sourceAttemptId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(sourceAttemptId)) return undefined;
  return { code: failure.code, routeFingerprint: failure.routeFingerprint, sourceAttemptId };
}

function readRouteCapabilityBlocks(raw: unknown): LoopRouteCapabilityBlock[] {
  if (!Array.isArray(raw)) return [];
  const keys = new Set<string>();
  return raw.flatMap(item => {
    const key = readRouteCapabilityKey(item);
    const count = item?.hitCount;
    if (!key || !Number.isSafeInteger(count) || count < 1) return [];
    const identity = key.code + ":" + key.routeFingerprint;
    if (keys.has(identity)) return [];
    keys.add(identity);
    return [{ ...key, hitCount: count }];
  });
}

function readRouteCapabilityHold(raw: unknown): LoopRouteCapabilityHold | undefined {
  if ((raw as Partial<LoopRouteCapabilityHold> | null)?.reason !== "awaiting_route_change") return undefined;
  const key = readRouteCapabilityKey(raw);
  return key && { reason: "awaiting_route_change", ...key };
}

const LOOP_MAX_SKILL_IDS_PER_SUBTASK = 3;
const LOOP_MAX_SKILL_GUIDANCE_LENGTH = 32_000;
const LOOP_SKILL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type LoopTaskRecordMapperEnvironment = {
  workspaceKeyFallback: string;
  now: () => number;
  shouldUseSourceFile: (sourceFile: string) => boolean;
  buildTaskStoreFile: (cli: CliName, workspaceKey: string, sessionId: string | null, taskId: string) => string;
  getCommunicationPaths: (taskId: string) => { dir: string; mainFile: string };
  readTaskTypeField: (value: unknown) => LoopPlusTaskType | undefined | null;
  parseMaxRoundsValue: (value: unknown) => number | null;
};

export type LoopTaskRecordMapperOptions = {
  sourceFile?: string;
  preserveExpired?: boolean;
  throwOnError?: boolean;
};

/** Narrow boundary between persisted task collections and the store facade. */
export function mapLoopTaskStoreForStorage(
  store: { tasks?: unknown } | undefined,
  options: LoopTaskRecordMapperOptions,
  dependencies: {
    now: number;
    normalizeRecord: (record: unknown, sourceFile?: string) => LoopTaskRecord | null;
    findInvalidDependsOnIndex: (record: unknown) => number | null;
    isWithinRetention: (updatedAt: number, now: number) => boolean;
  },
): { tasks: LoopTaskRecord[] } {
  const tasks = Array.isArray(store?.tasks)
    ? store.tasks
      .map((record) => {
        if (options.throwOnError) {
          const invalidDependsOnIndex = dependencies.findInvalidDependsOnIndex(record);
          if (invalidDependsOnIndex !== null) {
            throw new Error(`Loop task record has invalid subTasks[${invalidDependsOnIndex}].dependsOn`);
          }
        }
        const normalized = dependencies.normalizeRecord(record, options.sourceFile);
        if (!normalized && options.throwOnError) {
          throw new Error("Invalid Loop task record");
        }
        return normalized;
      })
      .filter((record): record is LoopTaskRecord => Boolean(record))
      .filter((record) => options.preserveExpired || dependencies.isWithinRetention(record.updatedAt, dependencies.now))
    : [];
  return { tasks };
}

function normalizeStoredLoopSchedulingMode(value: unknown): LoopSchedulingMode | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  if (normalized === "classic" || normalized === "event_driven") {
    return normalized;
  }
  return undefined;
}

function preserveLoopPlusSnapshot(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string") {
      return undefined;
    }
    return JSON.parse(serialized) as unknown;
  } catch {
    return value;
  }
}

function normalizeLoopPlusAttemptCompletionReceipts(value: unknown): LoopPlusAttemptCompletionReceipt[] {
  if (!Array.isArray(value)) return [];
  const receipts = new Map<string, LoopPlusAttemptCompletionReceipt | null>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { subtaskId, attemptId, detail, failure: rawFailure } = item as Partial<LoopPlusAttemptCompletionReceipt>;
    if (typeof attemptId !== "string" || !attemptId || attemptId !== attemptId.trim()) continue;
    const valid = typeof subtaskId === "string" && subtaskId !== "" && subtaskId === subtaskId.trim()
      && (detail === null || typeof detail === "string");
    const failure = normalizeStoredLoopSubtaskFailure(rawFailure);
    receipts.set(attemptId, !receipts.has(attemptId) && valid ? {
      subtaskId, attemptId, detail, ...(failure ? { failure } : {}),
    } : null);
  }
  return [...receipts.values()].filter((item): item is LoopPlusAttemptCompletionReceipt => item !== null);
}


export function startClassicLoopSubtask(member: LoopSubtaskRecord, startedAt: number): LoopSubtaskRecord {
  const { executionFailure: _failureText, failure: _failure, progressReportedAt: _report, ...current } = member;
  return { ...current, status: "running", summary: undefined, updatedAt: startedAt, lastStartedAt: startedAt };
}

export function normalizeLoopTaskRecord(record: unknown, sourceFile: string | undefined, environment: LoopTaskRecordMapperEnvironment): LoopTaskRecord | null {
  if (!record || typeof record !== "object") {
    return null;
  }
  const raw = record as Partial<LoopTaskRecord>;
  if (Array.isArray(raw.subTasks) && raw.subTasks.some(hasInvalidLoopSubtaskDependencies)) return null;
  const cli = typeof raw.cli === "string" && (CLI_LIST as readonly string[]).includes(raw.cli) ? raw.cli : null;
  if (typeof raw.id !== "string" || !raw.id.trim() || !cli || typeof raw.rootPrompt !== "string") {
    return null;
  }
  if (findInvalidLoopSubtaskDependsOnIndex(record) !== null) return null;
  const createdAt = typeof raw.createdAt === "number" ? raw.createdAt : environment.now();
  const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : createdAt;
  const status = normalizeLoopTaskStatus(raw.status);
  const legacyStop = raw.finalSummary === "用户已从 AI 面板 中止任务。" ? "ai-panel"
    : raw.finalSummary === "用户已从 Loop 群聊 中止任务。" ? "group-chat" : undefined;
  const userStopSource = raw.userStopSource === "ai-panel" || raw.userStopSource === "group-chat" ? raw.userStopSource
    : status === "stopped" ? legacyStop : undefined;
  // Older classic resumes cleared the flag but carried the old stop text into
  // running. Do not infer a second user stop when reconciling that run.
  const staleStopSummary = status === "running" && raw.schedulingMode !== "event_driven" && !userStopSource && legacyStop;
  const loopPlusInterruption = readLoopPlusInterruptionSource(
    (raw as { loopPlusInterruption?: unknown }).loopPlusInterruption,
  );
  const workspaceKey = typeof raw.workspaceKey === "string" ? raw.workspaceKey : environment.workspaceKeyFallback;
  const sessionId = typeof raw.sessionId === "string" ? raw.sessionId : null;
  const normalizedSourceFile = sourceFile && (
    environment.shouldUseSourceFile(sourceFile)
  ) ? sourceFile : undefined;
  const taskStoreFile = typeof raw.taskStoreFile === "string" && raw.taskStoreFile.trim()
    ? raw.taskStoreFile
    : (normalizedSourceFile ?? environment.buildTaskStoreFile(cli, workspaceKey, sessionId, raw.id));
  const subTasks = Array.isArray(raw.subTasks)
    ? raw.subTasks.map((item) => normalizeLoopSubtaskRecord(item, environment.readTaskTypeField)).filter((item): item is LoopSubtaskRecord => Boolean(item))
    : [];
  const rounds = Array.isArray(raw.rounds)
    ? raw.rounds.map((item) => normalizeLoopRoundRecord(item, environment.now)).filter((item): item is LoopRoundRecord => Boolean(item))
    : [];
  const completionRoundSummaries = Array.isArray(raw.completionRoundSummaries)
    ? normalizeLoopRoundSummaries(raw.completionRoundSummaries)
    : [];
  const completionRequirementCoverage = normalizeLoopAcceptanceChecks(
    (raw as { completionRequirementCoverage?: unknown }).completionRequirementCoverage
  );
  const pendingClarification = parseOrchestratorClarification(
    (raw as { pendingClarification?: unknown }).pendingClarification,
    `clarify-${raw.id}`,
  ) ?? undefined;
  const clarificationCountRaw = (raw as { clarificationCount?: unknown }).clarificationCount;
  const clarificationCount = typeof clarificationCountRaw === "number" && Number.isFinite(clarificationCountRaw)
    ? Math.max(0, Math.floor(clarificationCountRaw))
    : 0;
  const supplementalRequirements = Array.isArray((raw as { supplementalRequirements?: unknown }).supplementalRequirements)
    ? (raw as { supplementalRequirements: unknown[] }).supplementalRequirements
      .map((item) => String(item).trim())
      .filter(Boolean)
    : [];
  const modelRouting = normalizeLoopTaskModelRouting((raw as { modelRouting?: unknown }).modelRouting);
  const originProfile = normalizeLoopTaskOriginProfile((raw as { originProfile?: unknown }).originProfile);
  const taskKind = normalizeLoopTaskKind((raw as { taskKind?: unknown }).taskKind);
  const schedulingMode = normalizeStoredLoopSchedulingMode((raw as { schedulingMode?: unknown }).schedulingMode);
  const routeCapabilityBlocks = schedulingMode !== "event_driven" ? readRouteCapabilityBlocks(raw.routeCapabilityBlocks) : [];
  const routeCapabilityHold = status === "running" && !userStopSource && schedulingMode !== "event_driven"
    ? readRouteCapabilityHold(raw.routeCapabilityHold) : undefined;
  let activeSubtaskId = typeof raw.activeSubtaskId === "string" ? raw.activeSubtaskId : null;
  const activeSubtaskIds = Array.isArray(raw.activeSubtaskIds)
    ? raw.activeSubtaskIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    : activeSubtaskId?.trim() ? [activeSubtaskId] : [];
  if (status === "running" && !userStopSource && !raw.runtimeInterrupted && schedulingMode !== "event_driven"
    && raw.department === undefined && !raw.departmentInvalid) {
    // Older hosts retained "completed" on redispatch and only recorded the new start time.
    const active = new Set([activeSubtaskId, ...activeSubtaskIds]);
    subTasks.forEach((member, index) => {
      const start = member.lastStartedAt;
      const updated = member.updatedAt;
      if (member.status !== "completed" || start === undefined || updated === undefined
        || !(start > updated) || (member.progressReportedAt ?? -1) >= start) return;
      const memberRuns = rounds.filter(run => run.role === "subtask" && run.subtaskId === member.id);
      if (memberRuns.some(run => run.endedAt >= start)) return;
      if (!active.has(member.id)) {
        // A subsequent refill could drop the still-executing sibling because it looked completed.
        if (!memberRuns.some(run => run.status === "end" && run.endedAt <= updated)) return;
        active.add(member.id);
        activeSubtaskIds.push(member.id);
        activeSubtaskId ??= activeSubtaskIds[0];
      }
      subTasks[index] = startClassicLoopSubtask(member, start);
    });
  }
  let loopPlusInterruptedAt = raw.loopPlusInterruptedAt;
  if (loopPlusInterruptedAt !== undefined && !Number.isFinite(loopPlusInterruptedAt)) loopPlusInterruptedAt = 0;
  if (loopPlusInterruptedAt === undefined && status === "running" && !Number.isFinite(raw.updatedAt)) loopPlusInterruptedAt = 0;
  const loopPlus = preserveLoopPlusSnapshot((raw as { loopPlus?: unknown }).loopPlus);
  const completionReceipts = status !== "completed"
    ? normalizeLoopPlusAttemptCompletionReceipts(raw.loopPlusAttemptCompletionReceipts) : [];
  const legacyMaxRounds = environment.parseMaxRoundsValue(raw.maxRounds);
  const loopPlusMainPhase = normalizeLoopPlusMainPhase(
    (raw as { loopPlusMainPhase?: unknown }).loopPlusMainPhase,
  );
  const loopPlusProgressPercent = normalizeLoopPlusProgressPercent(raw.loopPlusProgressPercent);
  const loopPlusNextStepPlan = normalizeLoopPlusNextStepPlan((raw as { loopPlusNextStepPlan?: unknown }).loopPlusNextStepPlan);
  const loopProgressPercent = normalizeLoopProgressPercent(raw.loopProgressPercent);
  const rawAcceptancePlan = (raw as { loopPlusAcceptancePlan?: unknown }).loopPlusAcceptancePlan;
  const blockReview = (raw as { loopPlusBlockReview?: unknown }).loopPlusBlockReview;
  const recoveryOptions = blockReview && typeof blockReview === "object" && "recoveryOptions" in blockReview
    ? readLoopBlockerRecoveryOptions(blockReview.recoveryOptions) : undefined;
  const loopPlusBlockReview = blockReview && typeof blockReview === "object" && !Array.isArray(blockReview)
    && ("state" in blockReview) && (blockReview.state === "pending" || blockReview.state === "reviewed")
    ? {
      state: blockReview.state as "pending" | "reviewed",
      ...(recoveryOptions ? { recoveryOptions } : {}),
      ...("summary" in blockReview && typeof blockReview.summary === "string" && blockReview.summary.trim()
        ? { summary: blockReview.summary.trim() }
        : {}),
    }
    : undefined;
  const loopSubtaskMode = readLoopSubtaskModeField((raw as { loopSubtaskMode?: unknown }).loopSubtaskMode);
  const loopPlusAcceptancePlan = normalizeLoopPlusAcceptancePlanSnapshotForStorage(rawAcceptancePlan);
  return {
    id: raw.id,
    cli,
    workspaceKey,
    taskStoreFile,
    rootPrompt: raw.rootPrompt,
    ...(typeof raw.worktreeEnabled === "boolean" ? { worktreeEnabled: raw.worktreeEnabled } : {}),
    ...(taskKind ? { taskKind } : {}),
    ...(schedulingMode ? { schedulingMode } : {}),
    ...(loopPlus !== undefined ? { loopPlus } : {}),
    ...(completionReceipts.length ? { loopPlusAttemptCompletionReceipts: completionReceipts } : {}),
    ...(raw.department !== undefined ? { department: raw.department } : {}),
    ...(raw.departmentInvalid === true ? { departmentInvalid: true } : {}),
    ...(loopPlusMainPhase ? { loopPlusMainPhase } : {}),
    ...(loopPlusProgressPercent !== undefined ? { loopPlusProgressPercent } : {}),
    ...(loopPlusNextStepPlan ? { loopPlusNextStepPlan } : {}),
    ...(loopProgressPercent !== undefined ? { loopProgressPercent } : {}),
    ...(typeof raw.loopProgressRequirementCount === "number" && Number.isSafeInteger(raw.loopProgressRequirementCount)
      && raw.loopProgressRequirementCount >= 0 ? { loopProgressRequirementCount: raw.loopProgressRequirementCount } : {}),
    ...(typeof raw.loopProgressReportAt === "number" && Number.isSafeInteger(raw.loopProgressReportAt)
      && raw.loopProgressReportAt >= 0 ? { loopProgressReportAt: raw.loopProgressReportAt } : {}),
    ...(loopPlusBlockReview ? { loopPlusBlockReview } : {}),
    ...(schedulingMode === "event_driven" && raw.loopPlusBlockerKind === "admin_required" ? { loopPlusBlockerKind: raw.loopPlusBlockerKind } : {}),
    ...(raw.loopPlusMainRecoveryFailureCount !== undefined ? {
      loopPlusMainRecoveryFailureCount: normalizeLoopMainAiFailureCount(raw.loopPlusMainRecoveryFailureCount),
    } : {}),
    ...(loopPlusAcceptancePlan ? { loopPlusAcceptancePlan } : {}),
    ...(normalizeLoopTaskDispatchLimit(raw.dispatchLimit) !== undefined ? { dispatchLimit: raw.dispatchLimit as number } : {}),
    ...(loopSubtaskMode ? { loopSubtaskMode } : {}),
    ...(loopSubtaskMode === null ? { loopSubtaskModeInvalid: true } : {}),
    status,
    ...(loopPlusInterruption ? { loopPlusInterruption } : {}),
    ...(raw.runtimeInterrupted === true ? { runtimeInterrupted: true } : {}),
    ...(schedulingMode === "event_driven" && loopPlusInterruptedAt !== undefined ? { loopPlusInterruptedAt } : {}),
    ...(userStopSource ? { userStopSource } : {}),
    createdAt,
    updatedAt,
    ...(legacyMaxRounds !== null ? { maxRounds: legacyMaxRounds } : {}),
    currentRound: typeof raw.currentRound === "number" ? raw.currentRound : 0,
    communicationDir: typeof raw.communicationDir === "string" ? raw.communicationDir : environment.getCommunicationPaths(raw.id).dir,
    mainCommunicationFile: typeof raw.mainCommunicationFile === "string" ? raw.mainCommunicationFile : environment.getCommunicationPaths(raw.id).mainFile,
    sessionId,
    activeSubtaskId,
    activeSubtaskIds,
    ...(routeCapabilityBlocks.length ? { routeCapabilityBlocks } : {}),
    ...(routeCapabilityHold ? { routeCapabilityHold } : {}),
    subTasks,
    rounds,
    ...(normalizeLoopOrphanNotices(raw.loopOrphanNotices) ? { loopOrphanNotices: normalizeLoopOrphanNotices(raw.loopOrphanNotices) } : {}),
    answerConclusion: typeof raw.answerConclusion === "string" ? raw.answerConclusion : undefined,
    finalSummary: !staleStopSummary && typeof raw.finalSummary === "string" ? raw.finalSummary : undefined,
    loopExternalPrerequisite: status === "needs-review" ? readLoopExternalPrerequisite(raw.loopExternalPrerequisite) : undefined,
    estimatedRemainingRounds: normalizeLoopEstimatedRemainingRounds(
      (raw as { estimatedRemainingRounds?: unknown }).estimatedRemainingRounds
    ),
    mainAiFailureCount: normalizeLoopMainAiFailureCount(
      (raw as { mainAiFailureCount?: unknown }).mainAiFailureCount
    ),
    mainAiFailureLimitReached: Boolean((raw as { mainAiFailureLimitReached?: unknown }).mainAiFailureLimitReached),
    mainAiLastFailureAt: typeof (raw as { mainAiLastFailureAt?: unknown }).mainAiLastFailureAt === "number"
      ? (raw as { mainAiLastFailureAt: number }).mainAiLastFailureAt
      : undefined,
    mainAiLastFailureMessage: typeof (raw as { mainAiLastFailureMessage?: unknown }).mainAiLastFailureMessage === "string"
      ? (raw as { mainAiLastFailureMessage: string }).mainAiLastFailureMessage
      : undefined,
    mainAiLastFailureCode: raw.mainAiLastFailureCode === undefined ? undefined
      : typeof raw.mainAiLastFailureCode === "string" ? raw.mainAiLastFailureCode : null,
    supplementalRequirements,
    ...(pendingClarification ? { pendingClarification } : {}),
    ...(clarificationCount ? { clarificationCount } : {}),
    ...(modelRouting ? { modelRouting } : {}),
    ...(originProfile ? { originProfile } : {}),
    completionRoundSummaries,
    completionRequirementCoverage,
  };
}

export function normalizeLoopTaskModelRouting(value: unknown): LoopTaskModelRouting | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as { main?: unknown; subtask?: unknown; subtaskFrontend?: unknown; subtaskFullstack?: unknown };
  const main = normalizeLoopTaskModelRoute(raw.main);
  const subtask = normalizeLoopTaskModelRoute(raw.subtask);
  const subtaskFrontend = normalizeLoopTaskModelRoute(raw.subtaskFrontend);
  const subtaskFullstack = normalizeLoopTaskModelRoute(raw.subtaskFullstack);
  if (!main && !subtask && !subtaskFrontend && !subtaskFullstack) {
    return undefined;
  }
  return {
    main: main ?? {},
    subtask: subtask ?? {},
    ...(subtaskFrontend ? { subtaskFrontend } : {}),
    ...(subtaskFullstack ? { subtaskFullstack } : {}),
  };
}

export function normalizeLoopTaskOriginProfile(value: unknown): LoopTaskOriginProfile | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as {
    configId?: unknown;
    mainThinkingMode?: unknown;
    subtaskThinkingMode?: unknown;
    subtaskFrontendThinkingMode?: unknown;
    subtaskFullstackThinkingMode?: unknown;
    mainOpenCodeVariant?: unknown;
    subtaskOpenCodeVariant?: unknown;
    subtaskFrontendOpenCodeVariant?: unknown;
    subtaskFullstackOpenCodeVariant?: unknown;
  };
  const configId = typeof raw.configId === "string" ? raw.configId.trim() : "";
  if (!configId) {
    return undefined;
  }
  const mainThinkingMode = normalizeLoopOriginThinkingMode(raw.mainThinkingMode);
  const subtaskThinkingMode = normalizeLoopOriginThinkingMode(raw.subtaskThinkingMode);
  const subtaskFrontendThinkingMode = normalizeLoopOriginThinkingMode(raw.subtaskFrontendThinkingMode);
  const subtaskFullstackThinkingMode = normalizeLoopOriginThinkingMode(raw.subtaskFullstackThinkingMode);
  const mainOpenCodeVariant = normalizeLoopOriginVariant(raw.mainOpenCodeVariant);
  const subtaskOpenCodeVariant = normalizeLoopOriginVariant(raw.subtaskOpenCodeVariant);
  const subtaskFrontendOpenCodeVariant = normalizeLoopOriginVariant(raw.subtaskFrontendOpenCodeVariant);
  const subtaskFullstackOpenCodeVariant = normalizeLoopOriginVariant(raw.subtaskFullstackOpenCodeVariant);
  return {
    configId,
    ...(mainThinkingMode ? { mainThinkingMode } : {}),
    ...(subtaskThinkingMode ? { subtaskThinkingMode } : {}),
    ...(subtaskFrontendThinkingMode ? { subtaskFrontendThinkingMode } : {}),
    ...(subtaskFullstackThinkingMode ? { subtaskFullstackThinkingMode } : {}),
    ...(mainOpenCodeVariant ? { mainOpenCodeVariant } : {}),
    ...(subtaskOpenCodeVariant ? { subtaskOpenCodeVariant } : {}),
    ...(subtaskFrontendOpenCodeVariant ? { subtaskFrontendOpenCodeVariant } : {}),
    ...(subtaskFullstackOpenCodeVariant ? { subtaskFullstackOpenCodeVariant } : {}),
  };
}

const LOOP_ORIGIN_THINKING_MODES = ["off", "on", "low", "medium", "high", "xhigh", "ultra", "max"] as const;

function normalizeLoopOriginThinkingMode(value: unknown): ThinkingMode | undefined {
  return typeof value === "string" && (LOOP_ORIGIN_THINKING_MODES as readonly string[]).includes(value)
    ? value as ThinkingMode
    : undefined;
}

function normalizeLoopOriginVariant(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  return normalized || undefined;
}

function normalizeLoopTaskModelRoute(value: unknown): LoopTaskModelRoute | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const raw = value as { cli?: unknown; configId?: unknown; model?: unknown; fallback?: unknown };
  const parsedCli = parseCliNameField(raw.cli);
  if (!parsedCli.ok) {
    return { fallback: INVALID_SUBTASK_CLI_ROUTE };
  }
  const configId = typeof raw.configId === "string" && raw.configId.trim() ? raw.configId.trim() : undefined;
  const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined;
  const fallback = typeof raw.fallback === "string" && raw.fallback.trim() ? raw.fallback.trim() : undefined;
  if (!parsedCli.cli && !configId && !model && !fallback) {
    return null;
  }
  return {
    ...(parsedCli.cli ? { cli: parsedCli.cli } : {}),
    ...(configId ? { configId } : {}),
    ...(model ? { model } : {}),
    ...(fallback ? { fallback } : {}),
  };
}

/** Retain an invalid sentinel rather than silently granting completion after corrupt recovery. */
function normalizeLoopSubtaskRepairSource(value: unknown): LoopSubtaskRepairSource {
  const invalid = { subtaskId: "", attemptId: "", finishEventId: "" };
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== 3 || ![raw.subtaskId, raw.attemptId, raw.finishEventId]
    .every((item) => typeof item === "string" && item.length > 0 && item.length <= 2048 && item.trim() === item)) return invalid;
  return { subtaskId: raw.subtaskId as string, attemptId: raw.attemptId as string, finishEventId: raw.finishEventId as string };
}

function normalizeLoopSubtaskRecord(record: unknown, readTaskTypeField: LoopTaskRecordMapperEnvironment["readTaskTypeField"]): LoopSubtaskRecord | null {
  if (!record || typeof record !== "object") {
    return null;
  }
  const raw = record as Partial<LoopSubtaskRecord>;
  if (typeof raw.id !== "string" || !raw.id.trim() || typeof raw.title !== "string") {
    return null;
  }
  const dependsOn = readLoopPlusDependsOn((raw as { dependsOn?: unknown }).dependsOn, raw.id);
  if (!dependsOn) return null;
  const status = raw.status === "pending" || raw.status === "running" || raw.status === "completed" || raw.status === "skipped" || raw.status === "blocked"
    ? raw.status
    : "pending";
  const skillIds = normalizeLoopSkillIds((raw as { skillIds?: unknown }).skillIds);
  const skillGuidance = normalizeLoopSkillGuidance((raw as { skillGuidance?: unknown }).skillGuidance);
  const taskType = readTaskTypeField((raw as { taskType?: unknown }).taskType);
  const codingDelivery = (raw as { codingDelivery?: unknown }).codingDelivery === true;
  const requiresAcceptance = typeof (raw as { requiresAcceptance?: unknown }).requiresAcceptance === "boolean"
    ? (raw as { requiresAcceptance: boolean }).requiresAcceptance
    : undefined;
  const continueFromSubtaskId = readLoopContinuationSource(raw.continueFromSubtaskId);
  const executionSession = normalizeLoopSubtaskSession(raw.executionSession);
  const progressWeightPercent = normalizeLoopSubtaskProgressWeightPercent(raw.progressWeightPercent);
  const reservation = raw.launchReservation;
  const failure = status === "blocked" ? normalizeStoredLoopSubtaskFailure(raw.failure) : undefined;
  const routeCapabilityHold = status !== "completed" && status !== "skipped"
    ? readRouteCapabilityHold(raw.routeCapabilityHold) : undefined;
  return {
    id: raw.id,
    title: raw.title,
    ...(reservation && typeof reservation.attemptId === "string" && reservation.attemptId.trim()
      && (reservation.state === "waiting" || reservation.state === "claimed")
      ? { launchReservation: { attemptId: reservation.attemptId, state: reservation.state } } : {}),
    ...(Object.prototype.hasOwnProperty.call(raw, "dependsOn") ? { dependsOn } : {}),
    prompt: typeof raw.prompt === "string" ? raw.prompt : undefined,
    ...(progressWeightPercent !== undefined ? { progressWeightPercent } : {}),
    ...(raw.progressCredited === true ? { progressCredited: true } : {}),
    ...(continueFromSubtaskId ? { continueFromSubtaskId } : {}),
    ...(executionSession ? { executionSession } : {}),
    ...(Object.prototype.hasOwnProperty.call(raw, "repairSource")
      ? { repairSource: normalizeLoopSubtaskRepairSource(raw.repairSource) } : {}),
    conflictGroup: typeof raw.conflictGroup === "string" ? raw.conflictGroup : undefined,
    writeFiles: normalizeLoopWriteFiles((raw as { writeFiles?: unknown }).writeFiles),
    ...(taskType ? { taskType } : {}),
    ...(codingDelivery ? { codingDelivery } : {}),
    ...(requiresAcceptance !== undefined ? { requiresAcceptance } : {}),
    ...(skillIds && skillGuidance ? { skillIds, skillGuidance } : {}),
    status,
    summary: typeof raw.summary === "string" ? raw.summary : undefined,
    ...(status === "blocked" && typeof raw.executionFailure === "string" ? { executionFailure: raw.executionFailure } : {}),
    ...(failure ? { failure } : {}),
    ...(routeCapabilityHold ? { routeCapabilityHold } : {}),
    ...(typeof raw.progressReportedAt === "number" && Number.isSafeInteger(raw.progressReportedAt) && raw.progressReportedAt >= 0
      ? { progressReportedAt: raw.progressReportedAt } : {}),
    communicationFile: typeof raw.communicationFile === "string" ? raw.communicationFile : undefined,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : undefined,
    ...(typeof raw.lastStartedAt === "number" && Number.isFinite(raw.lastStartedAt)
      ? { lastStartedAt: raw.lastStartedAt }
      : {}),
    ...(typeof raw.classicAttemptId === "string" && raw.classicAttemptId.trim() === raw.classicAttemptId
      && raw.classicAttemptId.length > 0 ? { classicAttemptId: raw.classicAttemptId } : {}),
    ...(["launching", "running", "finishing"].includes(raw.classicAttemptPhase ?? "")
      ? { classicAttemptPhase: raw.classicAttemptPhase } : {}),
  };
}

export function normalizeLoopPlusProgressPercent(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value * 10 % 1 === 0 && value >= 0 && value <= 100
    ? value
    : undefined;
}

export function normalizeLoopProgressPercent(value: unknown): number | undefined {
  return normalizeLoopPlusProgressPercent(value);
}

export function normalizeLoopSubtaskProgressWeightPercent(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value * 10 % 1 === 0 && value >= 0.1 && value <= 100
    ? value
    : undefined;
}

function normalizeLoopPlusMainPhase(value: unknown): LoopPlusMainPhase | undefined {
  return value === "decomposing" ? "decomposing" : undefined;
}

export function findInvalidLoopSubtaskDependsOnIndex(record: unknown): number | null {
  if (!record || typeof record !== "object" || !Array.isArray((record as { subTasks?: unknown }).subTasks)) {
    return null;
  }
  const subTasks = (record as { subTasks: unknown[] }).subTasks;
  for (let index = 0; index < subTasks.length; index += 1) {
    const subtask = subTasks[index];
    if (!subtask || typeof subtask !== "object" || Array.isArray(subtask)) continue;
    const raw = subtask as { id?: unknown; dependsOn?: unknown };
    if (!Object.prototype.hasOwnProperty.call(raw, "dependsOn")) continue;
    const subtaskId = typeof raw.id === "string" ? raw.id.trim() : "";
    if (readLoopPlusDependsOn(raw.dependsOn, subtaskId) === null) return index;
  }
  return null;
}

function hasInvalidLoopSubtaskDependencies(subtask: unknown): boolean {
  if (!subtask || typeof subtask !== "object") return false;
  const { id, dependsOn } = subtask as { id?: unknown; dependsOn?: unknown };
  return readLoopPlusDependsOn(dependsOn, typeof id === "string" ? id.trim() : "") === null;
}

function normalizeLoopTaskKind(value: unknown): LoopTaskKind | undefined {
  return value === "development" || value === "non_development" ? value : undefined;
}

function normalizeLoopSkillIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const skillIds: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const skillId = item.trim();
    if (!skillId || !LOOP_SKILL_ID_PATTERN.test(skillId) || skillIds.includes(skillId)) {
      continue;
    }
    skillIds.push(skillId);
    if (skillIds.length >= LOOP_MAX_SKILL_IDS_PER_SUBTASK) {
      break;
    }
  }
  return skillIds.length > 0 ? skillIds : undefined;
}

function normalizeLoopSkillGuidance(value: unknown): string | undefined {
  if (
    typeof value !== "string"
    || !value.trim()
    || value.length > LOOP_MAX_SKILL_GUIDANCE_LENGTH
  ) {
    return undefined;
  }
  return value;
}

function normalizeLoopRoundRecord(record: unknown, now: () => number): LoopRoundRecord | null {
  if (!record || typeof record !== "object") {
    return null;
  }
  const raw = record as Partial<LoopRoundRecord>;
  if (typeof raw.round !== "number" || !isLoopTaskRole(raw.role)) {
    return null;
  }
  if (raw.status !== "end" && raw.status !== "error" && raw.status !== "stopped") {
    return null;
  }
  return {
    round: raw.round,
    role: raw.role,
    subtaskId: typeof raw.subtaskId === "string" ? raw.subtaskId : undefined,
    status: raw.status,
    startedAt: typeof raw.startedAt === "number" ? raw.startedAt : now(),
    endedAt: typeof raw.endedAt === "number" ? raw.endedAt : now(),
    summary: typeof raw.summary === "string" ? raw.summary : undefined,
  };
}

function normalizeLoopTaskStatus(value: unknown): LoopTaskStatus {
  if (value === "sleeping") {
    return "needs-review";
  }
  if (
    value === "running"
    || value === "completed"
    || value === "needs-review"
    || value === "error"
    || value === "stopped"
  ) {
    return value;
  }
  return "stopped";
}

function isLoopTaskRole(value: unknown): value is LoopTaskRole {
  return value === "main" || value === "subtask";
}
