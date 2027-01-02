/** Pure v1 Data Mapper: decode untrusted snapshots, validate their graph,
 * migrate legacy integration records, and copy trusted records on return.
 * Owns no active scheduler state and performs no scheduling or I/O.
 */
import { normalizeLoopWriteFiles } from "./loopParallel";
import { readLoopPlusDependsOn } from "./loopPlusDependencies";
import { readLoopPlusRepairParts } from "./loopPlusRepairAnalysis";
import { knownLatestAttempts } from "./loopPlusReviewSelection";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  normalizeLoopPlusAcceptanceCriterionResults,
  usesLoopPlusAcceptanceCriteria,
  isLoopPlusAcceptancePolicyVersion,
  type LoopPlusAcceptancePolicyVersion,
} from "./loopPlusAcceptancePolicy";
import {
  LOOP_PLUS_SCHEDULER_VERSION,
  CLONE_REVIEW_EVENT_MAX,
  getLoopPlusDefaultAcceptanceCheckNames,
  buildLoopPlusFinishEventId,
  parseLoopPlusFinishEventId,
  findConflict,
  ordinaryRunningCount,
  validateDependencyGraph,
  isOutcome,
  isSettledLoopPlusAttempt,
  isPositiveInteger,
  isNonNegativeInteger,
  isRecord,
} from "./loopPlusSchedulerRules";
import type {
  LoopPlusSchedulerSnapshot,
  LoopPlusExecutionRecord,
  LoopPlusExecutionState,
  LoopPlusExecutionOutcome,
  LoopPlusReviewItem,
  LoopPlusReviewAcceptance,
  LoopPlusSeenAttempt,
  LoopPlusAttemptDisposition,
} from "./loopPlusScheduler";
import { normalizeStoredLoopSubtaskFailure } from "./loopSubtaskFailure";
import type { LoopRouteCapabilityBlock } from "./loopRouteCapabilityGuard";

export function readFrozenCloneReviewPrefix(value: unknown, current: LoopPlusReviewItem | null,
  queue: readonly LoopPlusReviewItem[]): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > CLONE_REVIEW_EVENT_MAX) return undefined;
  const prefix = (current ? [current, ...queue.slice(0, value.length - 1)] : queue.slice(0, value.length)).map(({ eventId }) => eventId);
  return prefix.length === value.length && prefix.every((id, index) => id === value[index]) ? prefix : undefined;
}

export function readSnapshot(value: unknown): LoopPlusSchedulerSnapshot {
  if (!isRecord(value)) {
    invalidSnapshot("snapshot");
  }
  if (value.version !== LOOP_PLUS_SCHEDULER_VERSION) {
    invalidSnapshot("version");
  }
  if (!isPositiveInteger(value.maxConcurrency)) {
    invalidSnapshot("maxConcurrency");
  }
  if (typeof value.parentStopped !== "boolean" || typeof value.completed !== "boolean") {
    invalidSnapshot("flags");
  }
  if (typeof value.wakePending !== "boolean") {
    invalidSnapshot("wakePending");
  }
  if (!isNonNegativeInteger(value.seq) || !isNonNegativeInteger(value.wakeSeq)) {
    invalidSnapshot("seq");
  }
  const running = readExecutions(value.running, "running");
  const pending = readExecutions(value.pending, "pending");
  const reportQueue = value.reportQueue === undefined ? [] : readReviews(value.reportQueue, "reportQueue");
  const reviewQueue = readReviews(value.reviewQueue, "reviewQueue");
  const currentReview = value.currentReview === null ? null : readReview(value.currentReview, "currentReview");
  const frozenCloneReviewEventIds = readFrozenCloneReviewPrefix(value.frozenCloneReviewEventIds, currentReview, reviewQueue);
  if (value.frozenCloneReviewEventIds !== undefined && !frozenCloneReviewEventIds) invalidSnapshot("frozenCloneReviewEventIds");
  const queuedCandidates = (currentReview ? [currentReview, ...reviewQueue] : reviewQueue).slice(frozenCloneReviewEventIds?.length ?? 0);
  const queuedCloneReviewEventIds = readFrozenCloneReviewPrefix(value.queuedCloneReviewEventIds, null, queuedCandidates);
  if (value.queuedCloneReviewEventIds !== undefined && (!frozenCloneReviewEventIds || !queuedCloneReviewEventIds)) {
    invalidSnapshot("queuedCloneReviewEventIds");
  }
  let authorizedCloneReviewBatches: string[][] | undefined;
  if (value.authorizedCloneReviewBatches !== undefined) {
    if (!Array.isArray(value.authorizedCloneReviewBatches) || value.authorizedCloneReviewBatches.length > 2
      || value.authorizedCloneReviewBatches.some(ids => !Array.isArray(ids) || !ids.length
        || ![frozenCloneReviewEventIds, queuedCloneReviewEventIds].some(batch => batch?.length === ids.length
          && batch.every((id, index) => id === ids[index])))) invalidSnapshot("authorizedCloneReviewBatches");
    authorizedCloneReviewBatches = value.authorizedCloneReviewBatches.map(ids => (ids as string[]).slice());
    if (new Set(authorizedCloneReviewBatches.map(ids => JSON.stringify(ids))).size !== authorizedCloneReviewBatches.length) {
      invalidSnapshot("authorizedCloneReviewBatches");
    }
  }
  const seenAttempts = readSeenAttempts(value.seenAttempts);
  const routeCapabilityBlocks = readRouteCapabilityBlocks(value.routeCapabilityBlocks);
  const routeCapabilityHold = readRouteCapabilityHold(value.routeCapabilityHold);
  const snapshot: LoopPlusSchedulerSnapshot = {
    version: LOOP_PLUS_SCHEDULER_VERSION,
    maxConcurrency: value.maxConcurrency,
    phase: "idle",
    parentStopped: value.parentStopped,
    completed: value.completed,
    seq: value.seq,
    wakeSeq: value.wakeSeq,
    wakePending: value.wakePending,
    userMessageQueue: readUserMessages(value.userMessageQueue),
    running,
    pending,
    ...(reportQueue.length > 0 ? { reportQueue } : {}),
    reviewQueue,
    currentReview,
    seenAttempts,
    ...(routeCapabilityBlocks.length ? { routeCapabilityBlocks } : {}),
    ...(routeCapabilityHold ? { routeCapabilityHold } : {}),
    ...(frozenCloneReviewEventIds ? { frozenCloneReviewEventIds } : {}),
    ...(queuedCloneReviewEventIds ? { queuedCloneReviewEventIds } : {}),
    ...(authorizedCloneReviewBatches?.length ? { authorizedCloneReviewBatches } : {}),
  };
  validateAttemptGraph(snapshot);
  if (retireLegacySplitIntegrations(snapshot)) validateAttemptGraph(snapshot);
  return snapshot;
}

// Older hosts queued a same-ID integration attempt after splitting the failed task.
// Close unfinished integration work and keep unrelated frozen receipts in order.
function retireLegacySplitIntegrations(snapshot: LoopPlusSchedulerSnapshot): boolean {
  const previous = new Map<string, LoopPlusSeenAttempt>();
  const retired = new Set<string>();
  const removedEvents = new Set<string>();
  for (const attempt of snapshot.seenAttempts) {
    const source = previous.get(attempt.subtaskId);
    if (source?.repairParts && !source.splitInto && attempt.repairOfAttemptId === source.attemptId
      && attempt.acceptanceGate && attempt.dependsOn?.length === source.repairParts.length
      && attempt.dependsOn.every(id => snapshot.seenAttempts.some(row => row.subtaskId === id && row.acceptanceGate))) {
      source.splitInto = attempt.dependsOn.slice();
      retired.add(source.subtaskId);
    }
    if (retired.has(attempt.subtaskId)) {
      if (!isSettledLoopPlusAttempt(attempt.disposition)) {
        attempt.disposition = "closed";
        removedEvents.add(buildLoopPlusFinishEventId(attempt.subtaskId, attempt.attemptId));
      }
      delete attempt.repairRequired;
      delete attempt.repairDispatch;
      delete attempt.repairOrder;
    }
    previous.set(attempt.subtaskId, attempt);
  }
  if (!retired.size) return false;
  snapshot.running = snapshot.running.filter(item => !retired.has(item.subtaskId));
  snapshot.pending = snapshot.pending.filter(item => !retired.has(item.subtaskId));
  snapshot.reviewQueue = snapshot.reviewQueue.filter(item => !removedEvents.has(item.eventId));
  if (snapshot.frozenCloneReviewEventIds) {
    snapshot.frozenCloneReviewEventIds = snapshot.frozenCloneReviewEventIds.filter(id => !removedEvents.has(id));
    if (!snapshot.frozenCloneReviewEventIds.length) delete snapshot.frozenCloneReviewEventIds;
  }
  if (snapshot.currentReview && removedEvents.has(snapshot.currentReview.eventId)) {
    snapshot.currentReview = snapshot.reviewQueue.shift() ?? null;
  }
  snapshot.seq += 1;
  snapshot.wakePending = !snapshot.parentStopped && !snapshot.completed
    && Boolean(snapshot.currentReview || snapshot.reviewQueue.length || snapshot.reportQueue?.length);
  return true;
}

function readUserMessages(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    invalidSnapshot("userMessageQueue");
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || !item.trim() || item.trim() !== item) {
      invalidSnapshot(`userMessageQueue[${index}]`);
    }
    return item;
  });
}

function readExecutions(value: unknown, field: string): LoopPlusExecutionRecord[] {
  if (!Array.isArray(value)) {
    invalidSnapshot(field);
  }
  return value.map((item, index) => readExecution(item, `${field}[${index}]`, field === "running" ? "running" : "pending"));
}

function readExecution(value: unknown, field: string, state: LoopPlusExecutionState): LoopPlusExecutionRecord {
  if (!isRecord(value) || value.state !== state) {
    invalidSnapshot(field);
  }
  const subtaskId = readRequiredId(value.subtaskId, field);
  const dependsOn = readSnapshotDependsOn(value.dependsOn, subtaskId, field);
  const routeFingerprint = readOptionalRouteFingerprint(value.routeFingerprint, `${field}.routeFingerprint`);
  const routeCapabilityHold = readRouteCapabilityHold(value.routeCapabilityHold, `${field}.routeCapabilityHold`);
  if (value.afterReadyReviews !== undefined && (value.afterReadyReviews !== true || state !== "pending")) invalidSnapshot(field);
  return {
    subtaskId,
    attemptId: readRequiredId(value.attemptId, field),
    ...readOptionalBoolean(value.requiresAcceptance, `${field}.requiresAcceptance`),
    title: readNullableString(value.title, field),
    conflictGroup: readNullableString(value.conflictGroup, field),
    writeFiles: readWriteFiles(value.writeFiles, field),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(routeFingerprint ? { routeFingerprint } : {}),
    ...(routeCapabilityHold ? { routeCapabilityHold } : {}),
    ...(value.afterReadyReviews === true ? { afterReadyReviews: true } : {}),
    state,
  };
}

function readOptionalRouteFingerprint(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.trim() !== value) invalidSnapshot(field);
  return value;
}

function readRouteCapabilityHold(value: unknown, field = "routeCapabilityHold"):
  { reason: "awaiting_route_change"; code: string; routeFingerprint: string; sourceAttemptId: string } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || value.reason !== "awaiting_route_change"
    || typeof value.code !== "string" || !value.code.trim() || value.code.trim() !== value.code
    || typeof value.routeFingerprint !== "string" || !value.routeFingerprint.trim() || value.routeFingerprint.trim() !== value.routeFingerprint
    || typeof value.sourceAttemptId !== "string" || !value.sourceAttemptId.trim() || value.sourceAttemptId.trim() !== value.sourceAttemptId) {
    invalidSnapshot(field);
  }
  return { reason: "awaiting_route_change", code: value.code, routeFingerprint: value.routeFingerprint, sourceAttemptId: value.sourceAttemptId };
}

function readRouteCapabilityBlocks(value: unknown): LoopRouteCapabilityBlock[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalidSnapshot("routeCapabilityBlocks");
  const seen = new Set<string>();
  return value.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.code !== "string" || !entry.code.trim() || entry.code.trim() !== entry.code
      || typeof entry.routeFingerprint !== "string" || !entry.routeFingerprint.trim() || entry.routeFingerprint.trim() !== entry.routeFingerprint
      || typeof entry.sourceAttemptId !== "string" || !entry.sourceAttemptId.trim() || entry.sourceAttemptId.trim() !== entry.sourceAttemptId
      || !isPositiveInteger(entry.hitCount)) invalidSnapshot(`routeCapabilityBlocks[${index}]`);
    const key = `${entry.code}\0${entry.routeFingerprint}`;
    if (seen.has(key)) invalidSnapshot(`routeCapabilityBlocks[${index}]`);
    seen.add(key);
    return { code: entry.code, routeFingerprint: entry.routeFingerprint, sourceAttemptId: entry.sourceAttemptId, hitCount: entry.hitCount };
  });
}

function readReviews(value: unknown, field: string): LoopPlusReviewItem[] {
  if (!Array.isArray(value)) {
    invalidSnapshot(field);
  }
  return value.map((item, index) => readReview(item, `${field}[${index}]`));
}

function readReview(value: unknown, field: string): LoopPlusReviewItem {
  if (!isRecord(value) || !isOutcome(value.outcome)) {
    invalidSnapshot(field);
  }
  const subtaskId = readRequiredId(value.subtaskId, field);
  const attemptId = readRequiredId(value.attemptId, field);
  const eventId = readRequiredId(value.eventId, field);
  const acceptancePolicyVersion = value.acceptancePolicyVersion === undefined
    ? undefined
    : readAcceptancePolicyVersion(value.acceptancePolicyVersion, `${field}.acceptancePolicyVersion`);
  const acceptanceEvidenceVersion = value.acceptanceEvidenceVersion === undefined
    ? undefined
    : readAcceptanceEvidenceVersion(value.acceptanceEvidenceVersion, `${field}.acceptanceEvidenceVersion`);
  if (acceptanceEvidenceVersion && !usesLoopPlusAcceptanceCriteria(acceptancePolicyVersion)) {
    invalidSnapshot(`${field}.acceptanceEvidenceVersion`);
  }
  const parsedEventId = parseLoopPlusFinishEventId(eventId);
  if (
    eventId !== buildLoopPlusFinishEventId(subtaskId, attemptId)
    || !parsedEventId
    || parsedEventId.subtaskId !== subtaskId
    || parsedEventId.attemptId !== attemptId
  ) {
    invalidSnapshot(field);
  }
  return {
    eventId,
    subtaskId,
    attemptId,
    outcome: value.outcome,
    detail: readNullableString(value.detail, field),
    ...(normalizeStoredLoopSubtaskFailure(value.failure) ? { failure: normalizeStoredLoopSubtaskFailure(value.failure) } : {}),
    ...(value.mainReviewOnly === true ? { mainReviewOnly: true } : {}),
    ...(value.mainReviewOnly === true && value.splitReview === true ? { splitReview: true } : {}),
    ...(acceptancePolicyVersion ? { acceptancePolicyVersion } : {}),
    ...(acceptanceEvidenceVersion ? { acceptanceEvidenceVersion } : {}),
  };
}

function readSeenAttempts(value: unknown): LoopPlusSeenAttempt[] {
  if (!Array.isArray(value)) {
    invalidSnapshot("seenAttempts");
  }
  return value.map((item, index) => {
    if (!isRecord(item) || !isDisposition(item.disposition)) {
      invalidSnapshot(`seenAttempts[${index}]`);
    }
    const outcome = readSeenOutcome(item.outcome, `seenAttempts[${index}]`);
    const acceptance = readSeenAcceptance(item.acceptance, `seenAttempts[${index}]`);
    if (item.disposition === "open" && outcome) {
      invalidSnapshot(`seenAttempts[${index}]`);
    }
    if (item.disposition !== "reviewed" && acceptance) {
      invalidSnapshot(`seenAttempts[${index}]`);
    }
    const acceptanceReason = typeof item.acceptanceReason === "string" ? item.acceptanceReason.trim() : undefined;
    if (acceptance === "cancelled" && !acceptanceReason) {
      invalidSnapshot(`seenAttempts[${index}].acceptanceReason`);
    }
    const noRepairReason = typeof item.noRepairReason === "string" ? item.noRepairReason.trim() : undefined;
    if (item.noRepairReason !== undefined && (acceptance !== "failed" || !noRepairReason)) {
      invalidSnapshot(`seenAttempts[${index}].noRepairReason`);
    }
    const repairParts = readLoopPlusRepairParts(item.repairParts);
    const splitWithoutReview = item.disposition === "closed" && Boolean(outcome && repairParts);
    if (item.repairParts !== undefined && (!repairParts || !splitWithoutReview && acceptance !== "failed")) invalidSnapshot(`seenAttempts[${index}].repairParts`);
    if (item.repairRequired !== undefined && (item.repairRequired !== true || !splitWithoutReview && acceptance !== "failed"
      || noRepairReason)) invalidSnapshot(`seenAttempts[${index}].repairRequired`);
    if (item.repairDispatch !== undefined && (item.repairRequired !== true || splitWithoutReview
      || (item.repairDispatch !== "main" && item.repairDispatch !== "parallel"))) invalidSnapshot(`seenAttempts[${index}].repairDispatch`);
    const repairOrder = item.repairOrder;
    if (repairOrder !== undefined && (item.repairDispatch !== "parallel" || typeof repairOrder !== "number"
      || !Number.isSafeInteger(repairOrder) || repairOrder < 1)) invalidSnapshot(`seenAttempts[${index}].repairOrder`);
    const repairDiscardReason = typeof item.repairDiscardReason === "string" ? item.repairDiscardReason.trim() : undefined;
    if (item.repairDiscardReason !== undefined && (!repairDiscardReason || acceptance !== "failed"
      || item.repairRequired || noRepairReason)) invalidSnapshot(`seenAttempts[${index}].repairDiscardReason`);
    if (item.acceptanceGate !== undefined && item.acceptanceGate !== true) invalidSnapshot(`seenAttempts[${index}].acceptanceGate`);
    const reviewReport = item.reviewReport;
    if (reviewReport !== undefined && (!acceptance || typeof reviewReport !== "string" || !reviewReport.trim())) invalidSnapshot(`seenAttempts[${index}].reviewReport`);
    const repairOfAttemptId = item.repairOfAttemptId === undefined ? undefined : readRequiredId(item.repairOfAttemptId, `seenAttempts[${index}].repairOfAttemptId`);
    const acceptancePolicyVersion = item.acceptancePolicyVersion === undefined
      ? undefined
      : readAcceptancePolicyVersion(item.acceptancePolicyVersion, `seenAttempts[${index}].acceptancePolicyVersion`);
    const acceptanceEvidenceVersion = item.acceptanceEvidenceVersion === undefined
      ? undefined
      : readAcceptanceEvidenceVersion(item.acceptanceEvidenceVersion, `seenAttempts[${index}].acceptanceEvidenceVersion`);
    const checks = readSnapshotAcceptanceChecks(item.checks, `seenAttempts[${index}].checks`, acceptancePolicyVersion);
    const acceptancePlanResults = readSnapshotAcceptancePlanResults(
      item.acceptancePlanResults, `seenAttempts[${index}].acceptancePlanResults`, acceptancePolicyVersion,
    );
    const expectedAcceptancePlanKeys = readSnapshotAcceptancePlanKeys(
      item.expectedAcceptancePlanKeys, `seenAttempts[${index}].expectedAcceptancePlanKeys`,
    );
    const repairGuidance = typeof item.repairGuidance === "string" ? item.repairGuidance.trim() : undefined;
    if (item.checks !== undefined && !checks || item.acceptancePlanResults !== undefined && !acceptancePlanResults
      || item.expectedAcceptancePlanKeys !== undefined && !expectedAcceptancePlanKeys
      || item.repairGuidance !== undefined && (acceptance !== "failed" || !repairGuidance)) invalidSnapshot(`seenAttempts[${index}].reviewEvidence`);
    if ((acceptance === "cancelled" && (checks || acceptancePlanResults || expectedAcceptancePlanKeys || repairGuidance))
      || (acceptance !== "failed" && repairGuidance)) invalidSnapshot(`seenAttempts[${index}].reviewEvidence`);
    if (expectedAcceptancePlanKeys !== undefined
      && !sameAcceptancePlanKeys(expectedAcceptancePlanKeys, acceptancePlanResults)) {
      invalidSnapshot(`seenAttempts[${index}].acceptancePlanResults`);
    }
    if (acceptanceEvidenceVersion && !usesLoopPlusAcceptanceCriteria(acceptancePolicyVersion)) {
      invalidSnapshot(`seenAttempts[${index}].acceptanceEvidenceVersion`);
    }
    if (acceptanceEvidenceVersion && acceptance !== "cancelled"
      && (expectedAcceptancePlanKeys === undefined
        || !acceptancePlanResults
        || !sameAcceptancePlanKeys(expectedAcceptancePlanKeys, acceptancePlanResults)
        || !checks
        || !getLoopPlusDefaultAcceptanceCheckNames(acceptancePolicyVersion).every((name) => checks.some((check) => check.name === name))
        || checks.length !== getLoopPlusDefaultAcceptanceCheckNames(acceptancePolicyVersion).length
        || checks.some((check) => !getLoopPlusDefaultAcceptanceCheckNames(acceptancePolicyVersion).includes(check.name)))) {
      invalidSnapshot(`seenAttempts[${index}].reviewEvidence`);
    }
    const subtaskId = readRequiredId(item.subtaskId, `seenAttempts[${index}]`);
    const dependsOn = readSnapshotDependsOn(item.dependsOn, subtaskId, `seenAttempts[${index}]`);
    const splitInto = readLoopPlusDependsOn(item.splitInto, subtaskId);
    if (item.splitInto !== undefined && (!splitInto || !repairParts || splitInto.length !== repairParts.length
      || item.repairRequired || item.repairDiscardReason)) invalidSnapshot(`seenAttempts[${index}].splitInto`);
    const replacesAttemptId = item.replacesAttemptId === undefined
      ? undefined
      : readRequiredId(item.replacesAttemptId, `seenAttempts[${index}].replacesAttemptId`);
    return {
      subtaskId,
      attemptId: readRequiredId(item.attemptId, `seenAttempts[${index}]`),
      disposition: item.disposition,
      ...readOptionalBoolean(item.requiresAcceptance, `seenAttempts[${index}].requiresAcceptance`),
      ...(outcome ? { outcome } : {}),
      ...(normalizeStoredLoopSubtaskFailure(item.failure) ? { failure: normalizeStoredLoopSubtaskFailure(item.failure) } : {}),
      ...(acceptance ? { acceptance } : {}),
      ...(acceptancePolicyVersion ? { acceptancePolicyVersion } : {}),
      ...(acceptanceEvidenceVersion ? { acceptanceEvidenceVersion } : {}),
      ...(acceptanceReason ? { acceptanceReason } : {}),
      ...(noRepairReason ? { noRepairReason } : {}),
      ...(repairDiscardReason ? { repairDiscardReason } : {}),
      ...(repairParts ? { repairParts } : {}),
      ...(splitInto?.length ? { splitInto } : {}),
      ...(item.acceptanceGate ? { acceptanceGate: true } : {}),
      ...(reviewReport ? { reviewReport } : {}),
      ...(item.parallelReviewed === true && item.disposition === "reviewed" && acceptance ? { parallelReviewed: true as const } : {}),
      ...(repairOfAttemptId ? { repairOfAttemptId } : {}),
      ...(checks ? { checks } : {}),
      ...(acceptancePlanResults ? { acceptancePlanResults } : {}),
      ...(expectedAcceptancePlanKeys !== undefined ? { expectedAcceptancePlanKeys } : {}),
      ...(repairGuidance ? { repairGuidance } : {}),
      ...(item.repairRequired === true ? { repairRequired: true } : {}),
      ...(item.repairDispatch ? { repairDispatch: item.repairDispatch } : {}),
      ...(repairOrder !== undefined ? { repairOrder } : {}),
      ...(dependsOn !== undefined ? { dependsOn } : {}),
      ...(replacesAttemptId ? { replacesAttemptId } : {}),
    };
  });
}

function validateAttemptGraph(input: {
  maxConcurrency: number;
  running: LoopPlusExecutionRecord[];
  pending: LoopPlusExecutionRecord[];
  reviewQueue: LoopPlusReviewItem[];
  reportQueue?: LoopPlusReviewItem[];
  currentReview: LoopPlusReviewItem | null;
  seenAttempts: LoopPlusSeenAttempt[];
  parentStopped: boolean;
  completed: boolean;
}): void {
  if (input.running.length > input.maxConcurrency && ordinaryRunningCount(input.running, input.seenAttempts) > input.maxConcurrency) {
    invalidSnapshot("maxConcurrency");
  }
  const acceptedRunning: LoopPlusExecutionRecord[] = [];
  for (const record of input.running) {
    if (findConflict(record, acceptedRunning)) {
      invalidSnapshot("running");
    }
    acceptedRunning.push(record);
  }
  const seenById = new Map<string, LoopPlusSeenAttempt>();
  for (const seen of input.seenAttempts) {
    if (seenById.has(seen.attemptId)) {
      invalidSnapshot("seenAttempts");
    }
    seenById.set(seen.attemptId, seen);
  }
  const placed = new Map<string, { subtaskId: string; kind: LoopPlusAttemptDisposition; execution?: LoopPlusExecutionRecord }>();
  for (const record of input.running) {
    placeAttempt(placed, record.attemptId, record.subtaskId, "open", record);
  }
  for (const record of input.pending) {
    placeAttempt(placed, record.attemptId, record.subtaskId, "open", record);
  }
  for (const item of input.reportQueue ?? []) {
    placeAttempt(placed, item.attemptId, item.subtaskId, "finished");
    const seen = seenById.get(item.attemptId);
    if (item.outcome !== "completed" || seen?.requiresAcceptance !== false || seen.outcome !== item.outcome) {
      invalidSnapshot("reportQueue");
    }
  }
  for (const item of input.reviewQueue) {
    if (item.outcome === "completed"
      && seenById.get(item.attemptId)?.requiresAcceptance === false) {
      invalidSnapshot("reviewQueue");
    }
    placeAttempt(placed, item.attemptId, item.subtaskId, "finished");
  }
  if (input.currentReview) {
    if (input.currentReview.outcome === "completed"
      && seenById.get(input.currentReview.attemptId)?.requiresAcceptance === false) {
      invalidSnapshot("currentReview");
    }
    placeAttempt(placed, input.currentReview.attemptId, input.currentReview.subtaskId, "finished");
  }
  const unreviewedSubtasks = new Set<string>();
  for (const actual of placed.values()) {
    if (unreviewedSubtasks.has(actual.subtaskId)) {
      invalidSnapshot("active_subtask");
    }
    unreviewedSubtasks.add(actual.subtaskId);
  }
  for (const seen of input.seenAttempts) {
    const actual = placed.get(seen.attemptId);
    if (isSettledLoopPlusAttempt(seen.disposition)) {
      if (actual) {
        invalidSnapshot("seenAttempts");
      }
      if (seen.disposition === "reported" && (seen.requiresAcceptance !== false || seen.outcome !== "completed")) {
        invalidSnapshot("seenAttempts");
      }
      continue;
    }
    if (!actual || actual.kind !== seen.disposition || actual.subtaskId !== seen.subtaskId) {
      invalidSnapshot("seenAttempts");
    }
    const execution = actual.execution;
    if (execution) {
      if ((execution.requiresAcceptance !== false) !== (seen.requiresAcceptance !== false)) {
        invalidSnapshot("requiresAcceptance");
      }
      if (!sameStringArray(execution.dependsOn ?? [], seen.dependsOn ?? [])) {
        invalidSnapshot("dependsOn");
      }
    }
  }
  for (const attemptId of placed.keys()) {
    if (!seenById.has(attemptId)) {
      invalidSnapshot("seenAttempts");
    }
  }
  validateReplacementLinks(input.seenAttempts);
  const latestAttempts = knownLatestAttempts(input.seenAttempts);
  if (input.seenAttempts.some(item => item.splitInto?.some(id => !latestAttempts.get(id)?.acceptanceGate))) {
    invalidSnapshot("splitInto");
  }
  if (input.seenAttempts.some((item) => item.repairRequired && latestAttempts.get(item.subtaskId) !== item)) {
    invalidSnapshot("repairRequired");
  }
  if (validateDependencyGraph(latestAttempts, [])) {
    invalidSnapshot("dependsOn");
  }
  const workLeft = input.running.length > 0
    || input.pending.length > 0
    || (input.reportQueue?.length ?? 0) > 0
    || input.seenAttempts.some((item) => item.repairRequired)
    || input.reviewQueue.length > 0
    || input.currentReview !== null;
  if (input.completed && (workLeft || input.parentStopped)) {
    invalidSnapshot("completed");
  }
}

function placeAttempt(
  placed: Map<string, { subtaskId: string; kind: LoopPlusAttemptDisposition; execution?: LoopPlusExecutionRecord }>,
  attemptId: string,
  subtaskId: string,
  kind: LoopPlusAttemptDisposition,
  execution?: LoopPlusExecutionRecord,
): void {
  if (placed.has(attemptId)) {
    invalidSnapshot("attemptId");
  }
  placed.set(attemptId, { subtaskId, kind, execution });
}

function readWriteFiles(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    invalidSnapshot(field);
  }
  return normalizeLoopWriteFiles(value);
}

function readSnapshotDependsOn(value: unknown, subtaskId: string, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  const parsed = readLoopPlusDependsOn(value, subtaskId);
  if (parsed === null) invalidSnapshot(`${field}.dependsOn`);
  return parsed.length > 0 ? parsed : undefined;
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function readRequiredId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    invalidSnapshot(field);
  }
  return value.trim();
}

function readNullableString(value: unknown, field: string): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    invalidSnapshot(field);
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function copyExecution(record: LoopPlusExecutionRecord): LoopPlusExecutionRecord {
  return {
    subtaskId: record.subtaskId,
    attemptId: record.attemptId,
    ...(record.requiresAcceptance !== undefined ? { requiresAcceptance: record.requiresAcceptance } : {}),
    title: record.title,
    conflictGroup: record.conflictGroup,
    writeFiles: record.writeFiles.slice(),
    ...(record.dependsOn !== undefined ? { dependsOn: record.dependsOn.slice() } : {}),
    ...(record.routeFingerprint ? { routeFingerprint: record.routeFingerprint } : {}),
    ...(record.routeCapabilityHold ? { routeCapabilityHold: { ...record.routeCapabilityHold } } : {}),
    ...(record.afterReadyReviews ? { afterReadyReviews: true } : {}),
    state: record.state,
  };
}

export function copyReview(record: LoopPlusReviewItem): LoopPlusReviewItem {
  return {
    eventId: record.eventId,
    subtaskId: record.subtaskId,
    attemptId: record.attemptId,
    outcome: record.outcome,
    detail: record.detail,
    ...(record.failure ? { failure: { ...record.failure } } : {}),
    ...(record.mainReviewOnly ? { mainReviewOnly: true } : {}),
    ...(record.splitReview ? { splitReview: true } : {}),
    ...(record.acceptancePolicyVersion ? { acceptancePolicyVersion: record.acceptancePolicyVersion } : {}),
    ...(record.acceptanceEvidenceVersion ? { acceptanceEvidenceVersion: record.acceptanceEvidenceVersion } : {}),
  };
}

function validateReplacementLinks(seenAttempts: readonly LoopPlusSeenAttempt[]): void {
  const byId = new Map<string, LoopPlusSeenAttempt>();
  const previousBySubtask = new Map<string, LoopPlusSeenAttempt>();
  const replaced = new Set<string>();
  for (const [index, attempt] of seenAttempts.entries()) {
    const sourceId = attempt.replacesAttemptId;
    if (sourceId) {
      const source = byId.get(sourceId);
      if (!source || source.subtaskId !== attempt.subtaskId || source.disposition !== "closed"
        || previousBySubtask.get(attempt.subtaskId) !== source || replaced.has(sourceId)) {
        invalidSnapshot(`seenAttempts[${index}].replacesAttemptId`);
      }
      replaced.add(sourceId);
    }
    byId.set(attempt.attemptId, attempt);
    previousBySubtask.set(attempt.subtaskId, attempt);
  }
}

export function copySeen(record: LoopPlusSeenAttempt): LoopPlusSeenAttempt {
  return {
    subtaskId: record.subtaskId,
    attemptId: record.attemptId,
    disposition: record.disposition,
    ...(record.requiresAcceptance !== undefined ? { requiresAcceptance: record.requiresAcceptance } : {}),
    ...(record.outcome ? { outcome: record.outcome } : {}),
    ...(record.failure ? { failure: { ...record.failure } } : {}),
    ...(record.acceptance ? { acceptance: record.acceptance } : {}),
    ...(record.acceptancePolicyVersion ? { acceptancePolicyVersion: record.acceptancePolicyVersion } : {}),
    ...(record.acceptanceEvidenceVersion ? { acceptanceEvidenceVersion: record.acceptanceEvidenceVersion } : {}),
    ...(record.acceptanceReason ? { acceptanceReason: record.acceptanceReason } : {}),
    ...(record.repairDiscardReason ? { repairDiscardReason: record.repairDiscardReason } : {}),
    ...(record.noRepairReason ? { noRepairReason: record.noRepairReason } : {}),
    ...(record.reviewReport ? { reviewReport: record.reviewReport } : {}),
    ...(record.parallelReviewed ? { parallelReviewed: true } : {}),
    ...(record.repairOfAttemptId ? { repairOfAttemptId: record.repairOfAttemptId } : {}),
    ...(record.checks ? { checks: record.checks.map(item => ({ ...item,
      ...(item.criteria ? { criteria: item.criteria.map(criterion => ({ ...criterion })) } : {}) })) } : {}),
    ...(record.acceptancePlanResults ? { acceptancePlanResults: record.acceptancePlanResults.map(item => ({ ...item,
      ...(item.criteria ? { criteria: item.criteria.map(criterion => ({ ...criterion })) } : {}) })) } : {}),
    ...(record.expectedAcceptancePlanKeys !== undefined ? { expectedAcceptancePlanKeys: record.expectedAcceptancePlanKeys.slice() } : {}),
    ...(record.repairGuidance ? { repairGuidance: record.repairGuidance } : {}),
    ...(record.repairParts ? { repairParts: record.repairParts.map(part => ({ ...part })) } : {}),
    ...(record.splitInto ? { splitInto: record.splitInto.slice() } : {}),
    ...(record.acceptanceGate ? { acceptanceGate: true } : {}),
    ...(record.repairRequired ? { repairRequired: true } : {}),
    ...(record.repairDispatch ? { repairDispatch: record.repairDispatch } : {}),
    ...(record.repairOrder !== undefined ? { repairOrder: record.repairOrder } : {}),
    ...(record.dependsOn !== undefined ? { dependsOn: record.dependsOn.slice() } : {}),
    ...(record.replacesAttemptId ? { replacesAttemptId: record.replacesAttemptId } : {}),
  };
}

function readSeenAcceptance(value: unknown, field: string): LoopPlusReviewAcceptance | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value !== "passed" && value !== "failed" && value !== "cancelled") {
    invalidSnapshot(field);
  }
  return value;
}

function readSeenOutcome(value: unknown, field: string): LoopPlusExecutionOutcome | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isOutcome(value)) {
    invalidSnapshot(field);
  }
  return value;
}

export function readSnapshotAcceptanceChecks(
  value: unknown,
  field: string,
  policyVersion?: LoopPlusAcceptancePolicyVersion,
): LoopPlusSeenAttempt["checks"] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 12) invalidSnapshot(field);
  const checks = value.map(item => {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim() || typeof item.passed !== "boolean"
      || item.detail !== undefined && (typeof item.detail !== "string" || !item.detail.trim())) invalidSnapshot(field);
    const name = item.name.trim();
    const criteria = item.criteria === undefined
      ? undefined
      : normalizeLoopPlusAcceptanceCriterionResults(item.criteria, getLoopPlusDefaultAcceptanceCriteria(name, policyVersion ?? 1));
    if (item.criteria !== undefined && !criteria
      || usesLoopPlusAcceptanceCriteria(policyVersion) && !criteria
      || criteria && item.passed !== deriveLoopPlusAcceptanceItemPassed(criteria)) invalidSnapshot(field);
    return {
      name,
      passed: item.passed,
      ...(item.detail ? { detail: item.detail.trim() } : {}),
      ...(criteria ? { criteria } : {}),
    };
  });
  if (new Set(checks.map(item => item.name)).size !== checks.length) invalidSnapshot(field);
  return checks;
}

export function readSnapshotAcceptancePlanResults(
  value: unknown,
  field: string,
  policyVersion?: LoopPlusAcceptancePolicyVersion,
): LoopPlusSeenAttempt["acceptancePlanResults"] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 12) invalidSnapshot(field);
  const results = value.map(item => {
    if (!isRecord(item) || typeof item.key !== "string" || !item.key.trim() || typeof item.passed !== "boolean"
      || item.reason !== undefined && (typeof item.reason !== "string" || !item.reason.trim())) invalidSnapshot(field);
    const key = item.key.trim();
    const criteria = item.criteria === undefined
      ? undefined
      : normalizeLoopPlusAcceptanceCriterionResults(item.criteria, getLoopPlusAdditionalAcceptanceCriteria(key, policyVersion ?? 1));
    if (item.criteria !== undefined && !criteria
      || usesLoopPlusAcceptanceCriteria(policyVersion) && !criteria
      || criteria && item.passed !== deriveLoopPlusAcceptanceItemPassed(criteria)) invalidSnapshot(field);
    return {
      key,
      passed: item.passed,
      ...(item.reason ? { reason: item.reason.trim() } : {}),
      ...(criteria ? { criteria } : {}),
    };
  });
  if (new Set(results.map(item => item.key)).size !== results.length) invalidSnapshot(field);
  return results;
}

export function readSnapshotAcceptancePlanKeys(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 12) invalidSnapshot(field);
  const keys = value.map(item => {
    if (typeof item !== "string" || !item.trim()) invalidSnapshot(field);
    return item.trim();
  });
  if (new Set(keys).size !== keys.length) invalidSnapshot(field);
  return keys;
}

export function sameAcceptancePlanKeys(
  expectedKeys: readonly string[],
  results: readonly { key: string }[] | undefined,
): boolean {
  return Boolean(results && results.length === expectedKeys.length
    && expectedKeys.every(key => results.some(result => result.key === key)));
}

function readAcceptancePolicyVersion(value: unknown, field: string): LoopPlusAcceptancePolicyVersion {
  if (isLoopPlusAcceptancePolicyVersion(value)) return value;
  invalidSnapshot(field);
}

function readAcceptanceEvidenceVersion(value: unknown, field: string): 1 {
  if (value === 1) return value;
  invalidSnapshot(field);
}

function isDisposition(value: unknown): value is LoopPlusAttemptDisposition {
  return value === "open" || value === "finished" || value === "reviewed" || value === "reported" || value === "closed";
}

function readOptionalBoolean(value: unknown, field: string): { requiresAcceptance?: boolean } {
  if (value === undefined) return {};
  if (typeof value !== "boolean") invalidSnapshot(field);
  return { requiresAcceptance: value };
}

function invalidSnapshot(reason: string): never {
  throw new Error(`Invalid Loop+ scheduler snapshot: ${reason}`);
}
