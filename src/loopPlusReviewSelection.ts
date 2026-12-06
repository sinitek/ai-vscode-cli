import { collectLoopPlusSplitReviewIds } from "./loopPlusRepairAnalysis";
import {
  LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1,
  type LoopPlusAcceptancePolicyVersion,
} from "./loopPlusAcceptancePolicy";
import type {
  LoopPlusDependencyBlock,
  LoopPlusReviewItem,
  LoopPlusSchedulerSnapshot,
  LoopPlusSeenAttempt,
} from "./loopPlusScheduler";

/** Resolves the active attempt for each logical task while retaining retired split sources. */
export function knownLatestAttempts(attempts: readonly LoopPlusSeenAttempt[]): Map<string, LoopPlusSeenAttempt> {
  const latest = new Map<string, LoopPlusSeenAttempt>();
  for (const attempt of attempts) {
    // Retired split sources remain the dependency identity after legacy attempts close.
    if (attempt.splitInto || !latest.get(attempt.subtaskId)?.splitInto) latest.set(attempt.subtaskId, attempt);
  }
  return latest;
}

/** Only explicit split replacements impose a pass gate on every current leaf. */
export function unmetSplitParts(
  source: LoopPlusSeenAttempt | undefined,
  latest: ReadonlyMap<string, LoopPlusSeenAttempt>,
): LoopPlusSeenAttempt[] | undefined {
  if (!source?.repairParts || !source.splitInto && !source.repairRequired) return undefined;
  const unmet: LoopPlusSeenAttempt[] = [];
  const pending = [source];
  const visited = new Set<string>();
  while (pending.length) {
    const attempt = pending.pop()!;
    if (visited.has(attempt.subtaskId)) continue;
    visited.add(attempt.subtaskId);
    if (attempt.splitInto) {
      for (let index = attempt.splitInto.length - 1; index >= 0; index -= 1) pending.push(latest.get(attempt.splitInto[index])!);
    } else if (attempt.disposition !== "reviewed" || attempt.acceptance !== "passed" || attempt.outcome !== "completed") {
      unmet.push(attempt);
    }
  }
  return unmet;
}

/** Preview the dependency- and policy-ordered events without changing the scheduler snapshot. */
export function previewCloneReviewItems(snapshot: LoopPlusSchedulerSnapshot, maxItems: number): LoopPlusReviewItem[] {
  const candidates = snapshot.currentReview ? [snapshot.currentReview, ...snapshot.reviewQueue] : snapshot.reviewQueue;
  if (snapshot.frozenCloneReviewEventIds) return candidates.slice(0, snapshot.frozenCloneReviewEventIds.length);
  return planReviewBatch(candidates, snapshot.seenAttempts, maxItems).items;
}

/** Select only finished latest attempts, preserving the frozen event order. */
export function selectParallelReviewItems(
  items: readonly LoopPlusReviewItem[],
  attempts: readonly LoopPlusSeenAttempt[],
): LoopPlusReviewItem[] {
  if (items[0]?.mainReviewOnly) return [];
  const latest = knownLatestAttempts(attempts);
  const selected = new Set<string>();
  return items.filter(item => {
    const attempt = latest.get(item.subtaskId);
    if (item.mainReviewOnly || attempt?.attemptId !== item.attemptId
      || attempt.disposition !== "finished" || attempt.outcome !== item.outcome) return false;
    if (attempt.dependsOn?.some(id => {
      const dependency = latest.get(id);
      const parts = unmetSplitParts(dependency, latest);
      if (parts) return parts.length > 0;
      return !selected.has(id) && (!dependency || !isReviewDependencyProcessed(dependency));
    })) return false;
    selected.add(item.subtaskId);
    return true;
  });
}

/** Computes an ordered eligible batch and its blockers; all scheduler inputs remain untouched. */
export function planReviewBatch(
  inputCandidates: readonly LoopPlusReviewItem[],
  seenAttempts: readonly LoopPlusSeenAttempt[],
  maxItems: number,
): { items: LoopPlusReviewItem[]; selectedEvents: Set<string>; dependencyBlocks: LoopPlusDependencyBlock[] } {
  let candidates = inputCandidates;
  const splits = collectLoopPlusSplitReviewIds(candidates, seenAttempts);
  if (splits.size) candidates = candidates.slice().sort((left, right) => Number(splits.has(right.eventId)) - Number(splits.has(left.eventId)));
  const latest = knownLatestAttempts(seenAttempts);
  const seenByAttempt = new Map<string, LoopPlusSeenAttempt>();
  for (const attempt of seenAttempts) seenByAttempt.set(attempt.attemptId, attempt);
  const candidateIndex = new Map<string, number>();
  for (let index = 0; index < candidates.length; index += 1) candidateIndex.set(candidates[index].attemptId, index);

  const outgoing = candidates.map(() => [] as number[]);
  const incoming = candidates.map(() => [] as number[]);
  const indegree = candidates.map(() => 0);
  const directBlocks: LoopPlusDependencyBlock[][] = candidates.map(() => []);
  for (let index = 0; index < candidates.length; index += 1) {
    const item = candidates[index];
    const eventAttempt = seenByAttempt.get(item.attemptId);
    for (const dependencyId of eventAttempt?.dependsOn ?? []) {
      const dependency = latest.get(dependencyId);
      const parts = unmetSplitParts(dependency, latest);
      if (parts) {
        for (const part of parts) directBlocks[index].push({
          subtaskId: item.subtaskId, attemptId: item.attemptId, dependencyId: part.subtaskId,
          dependencyAttemptId: part.attemptId, reason: dependencyBlockReason(part),
        });
        continue;
      }
      if (dependency && isReviewDependencyProcessed(dependency)) continue;
      if (dependency?.disposition === "finished") {
        const prerequisiteIndex = candidateIndex.get(dependency.attemptId);
        if (prerequisiteIndex !== undefined) {
          outgoing[prerequisiteIndex].push(index);
          incoming[index].push(prerequisiteIndex);
          indegree[index] += 1;
          continue;
        }
      }
      directBlocks[index].push({
        subtaskId: item.subtaskId, attemptId: item.attemptId, dependencyId,
        dependencyAttemptId: dependency?.attemptId ?? null,
        reason: dependency ? dependencyReviewBlockReason(dependency) : "execution_pending",
      });
    }
  }

  const ready = new StableIndexHeap();
  for (let index = 0; index < candidates.length; index += 1) {
    if (indegree[index] === 0 && directBlocks[index].length === 0) ready.push(index);
  }
  const selectedIndexes: number[] = [];
  let batchPolicyVersion: LoopPlusAcceptancePolicyVersion | undefined;
  while (ready.size > 0 && selectedIndexes.length < maxItems) {
    const index = ready.pop();
    const policyVersion = reviewPolicyVersion(candidates[index]);
    batchPolicyVersion ??= policyVersion;
    if (policyVersion !== batchPolicyVersion) continue;
    selectedIndexes.push(index);
    for (const dependent of outgoing[index]) {
      indegree[dependent] -= 1;
      if (indegree[dependent] === 0 && directBlocks[dependent].length === 0) ready.push(dependent);
    }
  }

  const items = selectedIndexes.map(index => candidates[index]);
  const selectedEvents = new Set(items.map(({ eventId }) => eventId));
  const dependencyBlocks: LoopPlusDependencyBlock[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    if (selectedEvents.has(candidates[index].eventId)) continue;
    dependencyBlocks.push(...directBlocks[index]);
    for (const dependencyIndex of incoming[index]) {
      if (selectedEvents.has(candidates[dependencyIndex].eventId)) continue;
      const prerequisite = candidates[dependencyIndex];
      dependencyBlocks.push({
        subtaskId: candidates[index].subtaskId,
        attemptId: candidates[index].attemptId,
        dependencyId: prerequisite.subtaskId,
        dependencyAttemptId: prerequisite.attemptId,
        reason: dependencyReviewBlockReason(latest.get(prerequisite.subtaskId)!),
      });
    }
  }
  return { items, selectedEvents, dependencyBlocks };
}

function isReviewDependencyProcessed(attempt: LoopPlusSeenAttempt): boolean {
  return attempt.disposition === "reviewed" || attempt.disposition === "reported" || attempt.disposition === "closed";
}

function reviewPolicyVersion(item: LoopPlusReviewItem): LoopPlusAcceptancePolicyVersion {
  return item.acceptancePolicyVersion ?? LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1;
}

function dependencyReviewBlockReason(attempt: LoopPlusSeenAttempt): LoopPlusDependencyBlock["reason"] {
  if (attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return "closed";
  if (attempt.disposition === "open") return "execution_pending";
  if (attempt.requiresAcceptance === false && attempt.outcome === "completed") return "report_pending";
  if (attempt.outcome === "failed" || attempt.outcome === "stopped") return "failed";
  return "review_pending";
}

function dependencyBlockReason(attempt: LoopPlusSeenAttempt): LoopPlusDependencyBlock["reason"] {
  if (attempt.disposition === "closed" || attempt.acceptance === "cancelled" || attempt.repairDiscardReason) return "closed";
  if (attempt.outcome === "failed" || attempt.outcome === "stopped"
    || (attempt.disposition === "reviewed" && attempt.acceptance === "failed")) return "failed";
  if (attempt.disposition === "open") return "execution_pending";
  if (attempt.requiresAcceptance === false) return "report_pending";
  return "review_pending";
}

class StableIndexHeap {
  private readonly values: number[] = [];
  get size(): number { return this.values.length; }
  push(value: number): void {
    let index = this.values.length;
    this.values.push(value);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.values[parent] <= value) break;
      this.values[index] = this.values[parent];
      index = parent;
    }
    this.values[index] = value;
  }
  pop(): number {
    const first = this.values[0];
    const last = this.values.pop() as number;
    if (this.values.length === 0) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      if (left >= this.values.length) break;
      const right = left + 1;
      const child = right < this.values.length && this.values[right] < this.values[left] ? right : left;
      if (this.values[child] >= last) break;
      this.values[index] = this.values[child];
      index = child;
    }
    this.values[index] = last;
    return first;
  }
}
