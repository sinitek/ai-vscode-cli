// Shared encodings and pure constraints for live admission and snapshot validation.
// Scheduler types are erased: this module never imports the scheduler at runtime.
import { buildLoopSubtaskExecutionPlan, type LoopParallelCandidate } from "./loopParallel";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION } from "./loopPlusAcceptancePolicy";
import { collectLoopPlusRepairRounds } from "./loopPlusRepairAnalysis";
import type {
  LoopPlusAttemptDisposition,
  LoopPlusConflictBlock,
  LoopPlusExecutionOutcome,
  LoopPlusExecutionRecord,
  LoopPlusSeenAttempt,
} from "./loopPlusScheduler";

export const LOOP_PLUS_SCHEDULER_VERSION = 1;
const EXECUTION_OUTCOMES: readonly LoopPlusExecutionOutcome[] = ["completed", "failed", "stopped", "unconfirmed"];
const LOOP_PLUS_FINISH_EVENT_PREFIX = "loop-plus-finish#";

/**
 * Unpublished snapshots used `loop-plus-finish:${subtaskId}:${attemptId}`.
 * Those ids were never released and are ambiguous when either part contains
 * a colon. Current ids use a different prefix plus length prefixes, so an old
 * confirmation cannot address a different tuple. Restore rejects any event id
 * that is not the canonical encoding of its stored subtask and attempt.
 */
export function buildLoopPlusFinishEventId(subtaskId: string, attemptId: string): string {
  return `${LOOP_PLUS_FINISH_EVENT_PREFIX}${encodeLoopPlusIdPart(subtaskId)}${encodeLoopPlusIdPart(attemptId)}`;
}

function encodeLoopPlusIdPart(value: string): string {
  return `${value.length}:${value}`;
}

export function parseLoopPlusFinishEventId(eventId: string): { subtaskId: string; attemptId: string } | null {
  if (!eventId.startsWith(LOOP_PLUS_FINISH_EVENT_PREFIX)) {
    return null;
  }
  const first = readEncodedLoopPlusIdPart(eventId, LOOP_PLUS_FINISH_EVENT_PREFIX.length);
  if (!first) {
    return null;
  }
  const second = readEncodedLoopPlusIdPart(eventId, first.next);
  if (!second || second.next !== eventId.length) {
    return null;
  }
  return { subtaskId: first.value, attemptId: second.value };
}

function readEncodedLoopPlusIdPart(value: string, start: number): { value: string; next: number } | null {
  const separator = value.indexOf(":", start);
  if (separator <= start) {
    return null;
  }
  const lengthText = value.slice(start, separator);
  if (!/^[1-9][0-9]*$/.test(lengthText)) {
    return null;
  }
  const length = Number(lengthText);
  if (!Number.isSafeInteger(length)) {
    return null;
  }
  const valueStart = separator + 1;
  const valueEnd = valueStart + length;
  if (valueEnd > value.length) {
    return null;
  }
  return { value: value.slice(valueStart, valueEnd), next: valueEnd };
}

export function findConflict(
  candidate: LoopPlusExecutionRecord,
  others: readonly LoopPlusExecutionRecord[],
): LoopPlusConflictBlock | null {
  for (const other of others) {
    const plan = buildLoopSubtaskExecutionPlan([toCandidate(other), toCandidate(candidate)]);
    const conflict = plan.conflicts[0];
    if (!conflict) {
      continue;
    }
    return {
      reason: conflict.reason,
      value: conflict.value,
      otherSubtaskId: other.subtaskId,
      otherAttemptId: other.attemptId,
    };
  }
  return null;
}

function toCandidate(record: LoopPlusExecutionRecord): LoopParallelCandidate {
  return {
    id: record.attemptId,
    ...(record.title ? { title: record.title } : {}),
    ...(record.conflictGroup ? { conflictGroup: record.conflictGroup } : {}),
    writeFiles: record.writeFiles,
  };
}

export function ordinaryRunningCount(running: readonly LoopPlusExecutionRecord[], attempts: readonly LoopPlusSeenAttempt[]): number {
  const { repairRoundByAttempt } = collectLoopPlusRepairRounds(attempts);
  return running.filter(record => !repairRoundByAttempt.has(record.attemptId)).length;
}

export function validateDependencyGraph(
  historical: Map<string, LoopPlusSeenAttempt>,
  candidates: readonly { subtaskId: string; dependsOn?: readonly string[] }[],
  invalid?: Set<string>,
): string | null {
  const graph = new Map<string, readonly string[]>();
  for (const [id, attempt] of historical) {
    graph.set(id, attempt.splitInto ?? attempt.dependsOn ?? []);
  }
  for (const candidate of candidates) graph.set(candidate.subtaskId, candidate.dependsOn ?? []);
  for (const [id, dependencies] of graph) {
    for (const dependency of dependencies) {
      if (!graph.has(dependency)) {
        invalid?.add(id);
        return `Unknown dependency "${dependency}" referenced by "${id}".`;
      }
    }
  }
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of graph.keys()) indegree.set(id, 0);
  for (const [id, dependencies] of graph) {
    indegree.set(id, dependencies.length);
    for (const dependency of dependencies) {
      const list = dependents.get(dependency) ?? [];
      list.push(id);
      dependents.set(dependency, list);
    }
  }
  const ready: string[] = [];
  for (const [id, count] of indegree) if (count === 0) ready.push(id);
  let visited = 0;
  for (let cursor = 0; cursor < ready.length; cursor += 1) {
    const id = ready[cursor];
    visited += 1;
    for (const dependent of dependents.get(id) ?? []) {
      const count = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, count);
      if (count === 0) ready.push(dependent);
    }
  }
  if (visited === graph.size) return null;
  for (const [id, count] of indegree) if (count > 0) invalid?.add(id);
  return "Dependency graph contains a cycle.";
}

export function isOutcome(value: unknown): value is LoopPlusExecutionOutcome {
  return typeof value === "string" && EXECUTION_OUTCOMES.some((outcome) => outcome === value);
}

export function isSettledLoopPlusAttempt(disposition: LoopPlusAttemptDisposition): boolean {
  return disposition === "reviewed" || disposition === "reported" || disposition === "closed";
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Stable acceptance versions and frozen-prefix limits; legacy entry modules re-export these.
export const LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES = ["dispatched work"] as const;
export const V5_ACCEPTANCE_CHECKS = ["dispatched work", "tests"] as const;
export const V4_ACCEPTANCE_CHECKS = ["dispatched work", "tests", "artifacts"] as const;

export const LEGACY_ACCEPTANCE_CHECKS = [
  "dispatched work", "contracts", "tests", "artifacts", "unauthorized changes", "omissions and regressions",
] as const;

export function getLoopPlusDefaultAcceptanceCheckNames(policyVersion: number = LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION): readonly string[] {
  return policyVersion >= 6 ? LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES
    : policyVersion === 5 ? V5_ACCEPTANCE_CHECKS
    : policyVersion === 4 ? V4_ACCEPTANCE_CHECKS : LEGACY_ACCEPTANCE_CHECKS;
}

export function loopPlusExecutionFailureCheck(policyVersion = 1): string {
  return getLoopPlusDefaultAcceptanceCheckNames(policyVersion).includes("tests") ? "tests" : "dispatched work";
}

export const CLONE_REVIEW_SESSION_MAX = 3;
export const CLONE_REVIEW_EVENTS_PER_SESSION = 3;
export const CLONE_REVIEW_EVENT_MAX = CLONE_REVIEW_SESSION_MAX * CLONE_REVIEW_EVENTS_PER_SESSION;
