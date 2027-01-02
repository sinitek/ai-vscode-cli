import test = require("node:test");
import assert = require("node:assert/strict");

import { buildLoopSubtaskExecutionPlan } from "../../loopParallel";
import {
  buildLoopPlusFinishEventId,
  classifyLoopPlusFailedExecutionAcceptance,
  createLoopPlusScheduler,
  LOOP_PLUS_FAILED_EXECUTION_REPAIR_GUIDANCE,
  markLoopPlusExecutionCheckFailed,
  previewCloneReviewItems,
  selectParallelReviewItems,
  type LoopPlusExecutionRecord,
  type LoopPlusScheduler,
  type LoopPlusSchedulerHostContract,
  type LoopPlusSubtaskSpec,
} from "../../loopPlusScheduler";
import {
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1,
  LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2,
} from "../../loopPlusAcceptancePolicy";
import { getLoopPlusDefaultAcceptanceCheckNames, LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "../../loopPlusAcceptancePlan";

import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";
import type { LoopSubtaskFailure } from "../../loopSubtaskFailure";

function spec(
  name: string,
  writeFiles: string[] = [`src/${name}.ts`],
  conflictGroup?: string,
): LoopPlusSubtaskSpec {
  return {
    subtaskId: name,
    attemptId: `${name}-1`,
    title: name,
    writeFiles,
    ...(conflictGroup ? { conflictGroup } : {}),
  };
}

function attemptIds(records: readonly { attemptId: string }[]): string[] {
  return records.map((record) => record.attemptId);
}

test("parallel review selects persisted execution outcomes with the same frozen attempt", () => {
  for (const outcome of ["completed", "failed", "stopped", "unconfirmed"] as const) {
    let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    scheduler.dispatch([spec("reviewable-" + outcome)]);
    scheduler.finish({ subtaskId: "reviewable-" + outcome, attemptId: "reviewable-" + outcome + "-1", outcome,
      detail: "执行结果保存在验收队列中。" });
    scheduler = freezeQueuedReviewsAsV1(scheduler);
    const snapshot = scheduler.snapshot();
    const event = snapshot.currentReview!;
    assert.deepEqual(selectParallelReviewItems([event], snapshot.seenAttempts).map(item => item.outcome), [outcome]);
    const acceptance = outcome === "failed" || outcome === "stopped" ? "failed" : "passed";
    assert.equal(scheduler.submitReviewBatch([event.eventId], acceptance).ok, true);
    const reviewed = scheduler.snapshot().seenAttempts[0];
    assert.equal(reviewed.acceptance, outcome === "failed" || outcome === "stopped" ? "failed" : "passed");
    assert.equal(reviewed.outcome, outcome === "unconfirmed" ? "completed" : outcome);
  }
});

test("Loop+ retains structured failure by attempt and restores legacy snapshots without it", () => {
  const failures: LoopSubtaskFailure[] = [
    { code: "GROK_RESPONSES_STREAM_INCOMPATIBLE", category: "protocol_incompatible", retryDisposition: "route_change_required", providerEvent: "response.audio.done" },
    { code: "UNKNOWN", category: "unknown", retryDisposition: "manual_review", detail: "普通未知错误" },
    { code: "ABORT_ERR", category: "cancelled", retryDisposition: "never" },
  ];
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch(failures.map((failure, index) => ({ ...spec(`failure-${index}`), attemptId: `failure-${index}-attempt` })));
  failures.forEach((failure, index) => {
    const subtaskId = `failure-${index}`;
    assert.equal(scheduler.finish({ subtaskId, attemptId: `${subtaskId}-attempt`, outcome: "failed", detail: failure.detail ?? failure.code, failure }).applied, true);
  });
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() }).snapshot();
  assert.deepEqual([restored.currentReview, ...restored.reviewQueue].filter(Boolean).map(item => item?.failure?.code), failures.map(item => item.code));
  assert.deepEqual(restored.seenAttempts.map(item => [item.subtaskId, item.attemptId, item.failure?.category]), [
    ["failure-0", "failure-0-attempt", "protocol_incompatible"],
    ["failure-1", "failure-1-attempt", "unknown"],
    ["failure-2", "failure-2-attempt", "cancelled"],
  ]);
  const currentReview = scheduler.snapshot().currentReview;
  const { failure: _currentFailure, ...legacyCurrentReview } = currentReview!;
  const legacy = { ...scheduler.snapshot(), currentReview: legacyCurrentReview,
    reviewQueue: scheduler.snapshot().reviewQueue.map(({ failure: _failure, ...item }) => item),
    seenAttempts: scheduler.snapshot().seenAttempts.map(({ failure: _failure, ...item }) => item) };
  const legacyRestored = createLoopPlusScheduler({ snapshot: legacy }).snapshot();
  assert.equal(legacyRestored.currentReview?.failure, undefined);
  assert.equal(legacyRestored.seenAttempts[0]?.failure, undefined);
});

test("Loop+ holds same-route retry and resumes a changed route while retaining block history", () => {
  const failure: LoopSubtaskFailure = {
    code: "GROK_RESPONSES_STREAM_INCOMPATIBLE",
    category: "protocol_incompatible",
    retryDisposition: "route_change_required",
    routeFingerprint: "loop-route-v1-grok",
  };
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ ...spec("route-task"), routeFingerprint: failure.routeFingerprint }]);
  assert.equal(scheduler.finish({ subtaskId: "route-task", attemptId: "route-task-1", outcome: "failed", failure }).applied, true);
  const cancelledEvent = scheduler.snapshot().currentReview!;
  assert.equal(scheduler.submitReviewBatch([cancelledEvent.eventId], [{ eventId: cancelledEvent.eventId,
    acceptance: "cancelled", reason: "route test setup", acceptancePolicyVersion: cancelledEvent.acceptancePolicyVersion,
    acceptanceEvidenceVersion: cancelledEvent.acceptanceEvidenceVersion }]).ok, true);

  const blocked = scheduler.dispatch([{ ...spec("route-task"), attemptId: "route-task-2", routeFingerprint: failure.routeFingerprint }]);
  assert.equal(blocked.started.length, 0);
  assert.equal(blocked.decisions[0]?.admission, "pending");
  assert.deepEqual(scheduler.snapshot().pending[0]?.routeCapabilityHold, {
    reason: "awaiting_route_change",
    code: failure.code,
    routeFingerprint: failure.routeFingerprint,
    sourceAttemptId: "route-task-1",
  });
  assert.deepEqual(scheduler.snapshot().routeCapabilityHold, scheduler.snapshot().pending[0]?.routeCapabilityHold);

  const blockedSnapshot = scheduler.snapshot();
  const restored = createLoopPlusScheduler({ snapshot: blockedSnapshot });
  assert.deepEqual(restored.snapshot().routeCapabilityBlocks, [{
    code: failure.code, routeFingerprint: failure.routeFingerprint, sourceAttemptId: "route-task-1", hitCount: 1,
  }]);
  assert.deepEqual(restored.snapshot().routeCapabilityHold, blockedSnapshot.routeCapabilityHold);

  const changed = restored.dispatch([{ ...spec("route-task"), attemptId: "route-task-3", routeFingerprint: "loop-route-v1-grok-new" }]);
  assert.deepEqual(attemptIds(changed.started), ["route-task-3"]);
  assert.equal(restored.snapshot().routeCapabilityHold, undefined);
  assert.equal(restored.snapshot().routeCapabilityBlocks?.[0]?.sourceAttemptId, "route-task-1");
});

test("Loop+ only records route-change failures and legacy snapshots remain readable", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  const failures: LoopSubtaskFailure[] = [
    { code: "UNKNOWN", category: "unknown", retryDisposition: "manual_review", routeFingerprint: "route-a" },
    { code: "ECONNRESET", category: "transient_transport", retryDisposition: "same_route_allowed", routeFingerprint: "route-a" },
    { code: "ABORT_ERR", category: "cancelled", retryDisposition: "never", routeFingerprint: "route-a" },
  ];
  failures.forEach((failure, index) => {
    const id = `non-route-${index}`;
    scheduler.dispatch([{ ...spec(id), routeFingerprint: "route-a" }]);
    scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: index === 2 ? "stopped" : "failed", failure });
    const cancelledEvent = scheduler.snapshot().currentReview!;
    assert.equal(scheduler.submitReviewBatch([cancelledEvent.eventId], [{ eventId: cancelledEvent.eventId,
      acceptance: "cancelled", reason: "route test setup", acceptancePolicyVersion: cancelledEvent.acceptancePolicyVersion,
      acceptanceEvidenceVersion: cancelledEvent.acceptanceEvidenceVersion }]).ok, true);
  });
  assert.equal(scheduler.snapshot().routeCapabilityBlocks, undefined);

  const legacy = scheduler.snapshot();
  delete legacy.routeCapabilityBlocks;
  delete legacy.routeCapabilityHold;
  legacy.pending.forEach(item => { delete item.routeFingerprint; delete item.routeCapabilityHold; });
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: legacy }));
});

function reviewEvent(name: string, attemptId = `${name}-1`): string {
  return buildLoopPlusFinishEventId(name, attemptId);
}

function freezeQueuedReviewsAsV1(scheduler: LoopPlusScheduler): LoopPlusScheduler {
  const snapshot = scheduler.snapshot();
  if (snapshot.currentReview) {
    snapshot.currentReview.acceptancePolicyVersion = LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1;
    delete snapshot.currentReview.acceptanceEvidenceVersion;
  }
  snapshot.reviewQueue.forEach((item) => {
    item.acceptancePolicyVersion = LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1;
    delete item.acceptanceEvidenceVersion;
  });
  return createLoopPlusScheduler({ snapshot });
}

function v2PassingChecks() {
  return getLoopPlusDefaultAcceptanceCheckNames(2).map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name, 2).map((criterion) => ({ ...criterion, passed: true,
      detail: `verified ${criterion.id}` }));
    return { name, passed: true, detail: "all high-priority criteria verified", criteria };
  });
}

const selectedAcceptancePlanKeys = ["maintainability", "performance", "ui_aesthetics"] as const;

function v2PassingPlanResults(keys: readonly string[] = []) {
  return keys.map((key) => ({
    key,
    passed: true,
    reason: `evidence for ${key}`,
    criteria: getLoopPlusAdditionalAcceptanceCriteria(key, 2).map((criterion) => ({
      ...criterion,
      passed: true,
      detail: `verified ${criterion.id}`,
    })),
  }));
}

for (const boundary of ["restore input", "snapshot output"] as const) {
  test(`scheduler isolates nested data from external mutations to ${boundary}`, () => {
    let scheduler = schedulerWithMixedReviewPolicies(["snapshot-reviewed"], { "snapshot-reviewed": 2 });
    const eventId = scheduler.prepareReviewBatch(1).items[0]!.eventId;
    assert.equal(scheduler.submitReviewBatch([eventId], [{
      eventId,
      acceptance: "passed",
      acceptancePolicyVersion: LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2,
      checks: v2PassingChecks(),
      acceptancePlanResults: v2PassingPlanResults(["maintainability"]),
      expectedAcceptancePlanKeys: ["maintainability"],
    }]).ok, true);
    const dispatched = scheduler.dispatch([
      { ...spec("snapshot-running"), dependsOn: ["snapshot-reviewed"] },
      { ...spec("snapshot-pending"), dependsOn: ["snapshot-running"] },
    ]);
    assert.deepEqual(attemptIds(dispatched.started), ["snapshot-running-1"]);

    const external = scheduler.snapshot();
    if (boundary === "restore input") scheduler = createLoopPlusScheduler({ snapshot: external });
    const reviewed = external.seenAttempts.find((attempt) => attempt.subtaskId === "snapshot-reviewed")!;
    for (const item of [...external.running, ...external.pending]) {
      item.writeFiles[0] = "src/external-mutation.ts";
      item.dependsOn![0] = "external-mutation";
    }
    reviewed.checks!.find((check) => check.name === "tests")!.criteria!
      .find((criterion) => criterion.id === "explicit_verification")!.detail = "external check mutation";
    reviewed.acceptancePlanResults!.find((result) => result.key === "maintainability")!.criteria!
      .find((criterion) => criterion.id === "safe_maintenance")!.passed = false;

    const observed = scheduler.snapshot();
    assert.deepEqual(observed.running.map((item) => ({ writeFiles: item.writeFiles, dependsOn: item.dependsOn })),
      [{ writeFiles: ["src/snapshot-running.ts"], dependsOn: ["snapshot-reviewed"] }]);
    assert.deepEqual(observed.pending.map((item) => ({ writeFiles: item.writeFiles, dependsOn: item.dependsOn })),
      [{ writeFiles: ["src/snapshot-pending.ts"], dependsOn: ["snapshot-running"] }]);
    const accepted = observed.seenAttempts.find((attempt) => attempt.subtaskId === "snapshot-reviewed")!;
    assert.equal(accepted.acceptance, "passed");
    assert.equal(accepted.checks!.find((check) => check.name === "tests")!.criteria!
      .find((criterion) => criterion.id === "explicit_verification")!.detail, "verified explicit_verification");
    assert.equal(accepted.acceptancePlanResults!.find((result) => result.key === "maintainability")!.criteria!
      .find((criterion) => criterion.id === "safe_maintenance")!.passed, true);
  });
}

function schedulerWithMixedReviewPolicies(
  order: readonly string[],
  versions: Readonly<Record<string, 1 | 2 | 3 | 4 | 5 | 6>>,
  dependencies: Readonly<Record<string, readonly string[]>> = {},
): LoopPlusScheduler {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: order.length });
  for (const name of order) {
    scheduler.dispatch([spec(name)]);
    scheduler.finish({ subtaskId: name, attemptId: `${name}-1`, outcome: "completed" });
  }
  const snapshot = scheduler.snapshot();
  const queue = [snapshot.currentReview, ...snapshot.reviewQueue].filter((item) => item !== null);
  const bySubtask = new Map(queue.map((item) => {
    const acceptancePolicyVersion = versions[item.subtaskId];
    const review = { ...item, acceptancePolicyVersion };
    if (acceptancePolicyVersion === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1) {
      delete review.acceptanceEvidenceVersion;
    } else {
      review.acceptanceEvidenceVersion = 1;
    }
    return [item.subtaskId, review] as const;
  }));
  snapshot.currentReview = bySubtask.get(order[0]!) ?? null;
  snapshot.reviewQueue = order.slice(1).map((name) => bySubtask.get(name)!);
  for (const attempt of snapshot.seenAttempts) {
    const dependsOn = dependencies[attempt.subtaskId];
    if (dependsOn) attempt.dependsOn = [...dependsOn];
  }
  return createLoopPlusScheduler({ snapshot, maxConcurrency: order.length });
}

test("clone review preview is read-only and matches the scheduler's next prepared batch", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  for (const name of ["preview-a", "preview-b", "preview-c"]) {
    scheduler.dispatch([spec(name)]);
    scheduler.finish({ subtaskId: name, attemptId: `${name}-1`, outcome: "completed" });
  }
  const snapshot = scheduler.snapshot();
  const before = structuredClone(snapshot);
  const preview = previewCloneReviewItems(snapshot);
  assert.deepEqual(snapshot, before);
  assert.deepEqual(preview.map(item => item.subtaskId), ["preview-a", "preview-b", "preview-c"]);
  assert.deepEqual(scheduler.prepareReviewBatch(4).items.map(item => item.eventId), preview.map(item => item.eventId));
});

test("refreshes restored concurrency from host policy without losing queued work or running attempts", () => {
  const initial = createLoopPlusScheduler({ maxConcurrency: 6 });
  const specs = Array.from({ length: 10 }, (_, index) => spec(`item-${index}`));
  initial.dispatch(specs);
  const raised = createLoopPlusScheduler({ snapshot: initial.snapshot(), maxConcurrency: 10 });
  assert.equal(raised.snapshot().maxConcurrency, 10);
  assert.equal(raised.promotePending().started.length, 4);
  assert.equal(raised.snapshot().running.length, 10);
  assert.equal(raised.snapshot().pending.length, 0);
  assert.deepEqual(raised.snapshot().seenAttempts, initial.snapshot().seenAttempts);

  const lowered = createLoopPlusScheduler({ snapshot: raised.snapshot(), maxConcurrency: 2 });
  assert.equal(lowered.snapshot().maxConcurrency, 10);
  assert.deepEqual(lowered.snapshot().running, raised.snapshot().running);
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: lowered.snapshot() }));

  const empty = createLoopPlusScheduler({ maxConcurrency: 10 });
  const lowerEmpty = createLoopPlusScheduler({ snapshot: empty.snapshot(), maxConcurrency: 2 });
  assert.equal(lowerEmpty.dispatch(specs).started.length, 2);
  assert.equal(lowerEmpty.snapshot().pending.length, 8);

  const invalid = initial.snapshot();
  invalid.maxConcurrency = 1;
  assert.throws(() => createLoopPlusScheduler({ snapshot: invalid, maxConcurrency: 10 }), /Invalid Loop\+ scheduler snapshot/);
});

test("a nine-item freeze preserves nine of ten FIFO items across restore and rejects partial acceptance", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  const names = Array.from({ length: 10 }, (_, i) => `delivery-${i}`);
  for (const name of names) {
    scheduler.dispatch([spec(name)]);
    assert.equal(scheduler.finish({ subtaskId: name, attemptId: `${name}-1`, outcome: "completed" }).applied, true);
  }
  const ordinary = scheduler.prepareReviewBatch(4);
  assert.deepEqual(ordinary.items.map(({ subtaskId }) => subtaskId), names.slice(0, 4));
  const frozen = scheduler.prepareReviewBatch(9, true);
  assert.deepEqual(frozen.items.map(({ subtaskId }) => subtaskId), names.slice(0, 9));
  assert.deepEqual(frozen.view.currentReview?.eventId, frozen.items[0].eventId);
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.deepEqual(restored.prepareReviewBatch(4).items.map(({ subtaskId }) => subtaskId), names.slice(0, 9));
  const ids = frozen.items.map(({ eventId }) => eventId);
  assert.equal(restored.submitReviewBatch(ids.slice(0, 2), "passed").ok, false);
  assert.deepEqual(restored.prepareReviewBatch(4).items.map(({ subtaskId }) => subtaskId), names.slice(0, 9));
  assert.equal(restored.submitReviewBatch(ids, ids.map(eventId => ({ eventId, acceptance: "passed",
    acceptancePolicyVersion: 6, checks: loopPlusAcceptanceChecksFixture(), expectedAcceptancePlanKeys: [], acceptancePlanResults: [] }))).ok, true);
  assert.deepEqual(restored.prepareReviewBatch(4).items.map(item => item.subtaskId), names.slice(9));
});

test("a fallback accepts only its current frozen identity and leaves the overflow eligible for a new batch", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (let index = 0; index < 9; index += 1) {
    const delivery = spec(`delivery-${index}`);
    scheduler.dispatch([delivery]);
    scheduler.finish({ subtaskId: delivery.subtaskId, attemptId: delivery.attemptId, outcome: "completed" });
  }
  const ids = scheduler.prepareReviewBatch(9, true).items.map(item => item.eventId);
  scheduler.requeueCurrentReview();
  const original = scheduler.snapshot();
  assert.equal(scheduler.fallbackToMainReview(ids.slice().reverse()), undefined);
  assert.deepEqual(scheduler.snapshot(), original);

  const ordinary = ids.slice(0, 4);
  assert.deepEqual(scheduler.fallbackToMainReview(ids), ordinary);
  const saved = scheduler.snapshot();
  assert.ok(saved.currentReview?.mainReviewOnly);
  assert.deepEqual(saved.reviewQueue.slice(3).map(item => item.eventId), ids.slice(4));
  assert.ok(saved.reviewQueue.slice(3).every(item => !item.mainReviewOnly));
  const restored = createLoopPlusScheduler({ snapshot: saved });
  assert.deepEqual(restored.fallbackToMainReview(ordinary), ordinary);
  assert.equal(restored.fallbackToMainReview(ids), undefined);
  assert.equal(restored.submitReviewBatch(ids, "passed").ok, false);
  assert.deepEqual(restored.snapshot(), saved);
});

test("V2 frozen reviews persist high verdicts and failed suggestions independently across restore", () => {
  const scheduler = schedulerWithMixedReviewPolicies(["policy-v2"], { "policy-v2": 2 });
  const batch = scheduler.prepareReviewBatch(1);
  const checks = getLoopPlusDefaultAcceptanceCheckNames(2).map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name, 2).map((criterion) => ({
      ...criterion,
      passed: criterion.id !== "extra_coverage",
      detail: `evidence for ${criterion.id}`,
    }));
    return { name, passed: criteria.filter((criterion) => criterion.priority === "high").every((criterion) => criterion.passed),
      detail: "high-priority evidence checked", criteria };
  });
  assert.equal(batch.items[0]?.acceptancePolicyVersion, 2);
  assert.equal(batch.items[0]?.acceptanceEvidenceVersion, 1);
  assert.equal(checks.find((check) => check.name === "tests")?.passed, true);
  assert.equal(checks.find((check) => check.name === "tests")?.criteria?.some((criterion) => !criterion.passed), true);
  const eventId = batch.items[0]!.eventId;
  assert.equal(scheduler.submitReviewBatch([eventId], [{ eventId, acceptance: "passed", acceptancePolicyVersion: 2,
    checks, acceptancePlanResults: [], expectedAcceptancePlanKeys: [] }]).ok, true);
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  const saved = restored.snapshot().seenAttempts[0];
  assert.equal(saved?.acceptance, "passed");
  assert.equal(saved?.acceptancePolicyVersion, 2);
  assert.equal(saved?.checks?.find((check) => check.name === "tests")?.criteria?.find((criterion) => criterion.id === "extra_coverage")?.passed, false);

  const legacyV1 = JSON.parse(JSON.stringify(scheduler.snapshot())) as ReturnType<typeof scheduler.snapshot>;
  const legacyV1Attempt = legacyV1.seenAttempts[0]!;
  delete legacyV1Attempt.acceptancePolicyVersion;
  delete legacyV1Attempt.acceptanceEvidenceVersion;
  delete legacyV1Attempt.expectedAcceptancePlanKeys;
  legacyV1Attempt.checks?.forEach((check) => { delete check.criteria; });
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: legacyV1 }));
});

test("V2 restore rejects missing selected acceptance keys while preserving empty plans and V1 records", () => {
  const scheduler = schedulerWithMixedReviewPolicies(["selected-reviews"], { "selected-reviews": 2 });
  const eventId = scheduler.prepareReviewBatch(1).items[0]!.eventId;
  assert.equal(scheduler.submitReviewBatch([eventId], [{
    eventId,
    acceptance: "passed",
    acceptancePolicyVersion: LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2,
    checks: v2PassingChecks(),
    acceptancePlanResults: v2PassingPlanResults(selectedAcceptancePlanKeys),
    expectedAcceptancePlanKeys: [...selectedAcceptancePlanKeys],
  }]).ok, true);
  const complete = scheduler.snapshot();
  assert.deepEqual(complete.seenAttempts[0]?.expectedAcceptancePlanKeys, selectedAcceptancePlanKeys);
  assert.equal(complete.seenAttempts[0]?.acceptanceEvidenceVersion, 1);
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(complete)) }));

  const legacyV2 = JSON.parse(JSON.stringify(complete)) as typeof complete;
  const legacyV2Attempt = legacyV2.seenAttempts[0]!;
  delete legacyV2Attempt.acceptanceEvidenceVersion;
  delete legacyV2Attempt.expectedAcceptancePlanKeys;
  const restoredLegacyV2 = createLoopPlusScheduler({ snapshot: legacyV2 }).snapshot().seenAttempts[0];
  assert.equal(restoredLegacyV2?.acceptance, "passed");
  assert.equal(restoredLegacyV2?.acceptancePolicyVersion, LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2);
  assert.deepEqual(restoredLegacyV2?.acceptancePlanResults?.map((result) => result.key), selectedAcceptancePlanKeys);

  const corruptions: Array<{ label: string; apply: (attempt: typeof complete.seenAttempts[number]) => void }> = [
    { label: "remove one selected plan result", apply: (attempt) => { attempt.acceptancePlanResults?.splice(1, 1); } },
    { label: "clear selected plan results", apply: (attempt) => { attempt.acceptancePlanResults = []; } },
    { label: "remove plan results", apply: (attempt) => { delete attempt.acceptancePlanResults; } },
    { label: "remove expected plan keys", apply: (attempt) => { delete attempt.expectedAcceptancePlanKeys; } },
    { label: "remove required checks", apply: (attempt) => { delete attempt.checks; } },
    { label: "remove required check criteria", apply: (attempt) => { delete attempt.checks?.[0]?.criteria; } },
  ];
  for (const corruption of corruptions) {
    const snapshot = JSON.parse(JSON.stringify(complete)) as typeof complete;
    corruption.apply(snapshot.seenAttempts[0]!);
    assert.throws(() => createLoopPlusScheduler({ snapshot }), /Invalid Loop\+ scheduler snapshot/, corruption.label);
  }

  const noSelection = schedulerWithMixedReviewPolicies(["no-selected-reviews"], { "no-selected-reviews": 2 });
  const emptyEventId = noSelection.prepareReviewBatch(1).items[0]!.eventId;
  assert.equal(noSelection.submitReviewBatch([emptyEventId], [{
    eventId: emptyEventId,
    acceptance: "passed",
    acceptancePolicyVersion: LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2,
    checks: v2PassingChecks(),
    acceptancePlanResults: [],
    expectedAcceptancePlanKeys: [],
  }]).ok, true);
  const emptySnapshot = noSelection.snapshot();
  assert.equal(emptySnapshot.seenAttempts[0]?.acceptanceEvidenceVersion, 1);
  assert.deepEqual(emptySnapshot.seenAttempts[0]?.expectedAcceptancePlanKeys, []);
  assert.deepEqual(emptySnapshot.seenAttempts[0]?.acceptancePlanResults, []);
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(emptySnapshot)) }));

  const legacy = JSON.parse(JSON.stringify(complete)) as typeof complete;
  const legacyAttempt = legacy.seenAttempts[0]!;
  delete legacyAttempt.acceptancePolicyVersion;
  delete legacyAttempt.acceptanceEvidenceVersion;
  delete legacyAttempt.expectedAcceptancePlanKeys;
  legacyAttempt.checks?.forEach((check) => { delete check.criteria; });
  legacyAttempt.acceptancePlanResults?.forEach((result) => { delete result.criteria; });
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: legacy }));
});

test("V3 scheduler derives verdicts from high criteria and preserves failed execution outcomes", () => {
  const makeChecks = (failedId?: string) => getLoopPlusDefaultAcceptanceCheckNames(3).map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name, 3).map((criterion) => ({ ...criterion,
      passed: criterion.id !== failedId, detail: `verified ${criterion.id}` }));
    return { name, passed: criteria.filter((criterion) => criterion.priority === "high").every((criterion) => criterion.passed),
      detail: "high-priority evidence checked", criteria };
  });
  for (const outcome of ["completed", "failed", "stopped"] as const) {
    let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    scheduler.dispatch([spec(`verdict-${outcome}`)]);
    scheduler.finish({ subtaskId: `verdict-${outcome}`, attemptId: `verdict-${outcome}-1`, outcome });
    const snapshot = scheduler.snapshot();
    snapshot.currentReview!.acceptancePolicyVersion = 3;
    scheduler = createLoopPlusScheduler({ snapshot });
    const eventId = scheduler.prepareReviewBatch(1).items[0]!.eventId;
    const result = scheduler.submitReviewBatch([eventId], [{ eventId, acceptance: "failed", acceptancePolicyVersion: 3,
      repairGuidance: "检查真实执行结果并复验。", checks: makeChecks(),
      acceptancePlanResults: [], expectedAcceptancePlanKeys: [] }]);
    assert.equal(result.ok, true, outcome);
    const saved = scheduler.snapshot().seenAttempts[0];
    assert.equal(saved?.acceptance, outcome === "completed" ? "passed" : "failed", outcome);
    assert.equal(saved?.repairRequired, outcome === "completed" ? undefined : true, outcome);
  }
  let highFailure = createLoopPlusScheduler({ maxConcurrency: 1 });
  highFailure.dispatch([spec("high-failure")]);
  highFailure.finish({ subtaskId: "high-failure", attemptId: "high-failure-1", outcome: "completed" });
  const snapshot = highFailure.snapshot();
  snapshot.currentReview!.acceptancePolicyVersion = 3;
  highFailure = createLoopPlusScheduler({ snapshot });
  const eventId = highFailure.prepareReviewBatch(1).items[0]!.eventId;
  assert.equal(highFailure.submitReviewBatch([eventId], [{ eventId, acceptance: "passed", acceptancePolicyVersion: 3,
    repairGuidance: "修复高优先级交付缺口并复验。", checks: makeChecks("required_delivery"),
    acceptancePlanResults: [], expectedAcceptancePlanKeys: [] }]).ok, true);
  assert.equal(highFailure.snapshot().seenAttempts[0]?.acceptance, "failed");
});

test("mixed policy review batches honor dependency readiness without releasing skipped-version successors", () => {
  const olderWaitsForLater = schedulerWithMixedReviewPolicies(
    ["v1-dependent", "v2-prerequisite", "v2-independent"],
    { "v1-dependent": 1, "v2-prerequisite": 2, "v2-independent": 2 },
    { "v1-dependent": ["v2-prerequisite"] },
  );
  const laterBatch = olderWaitsForLater.prepareReviewBatch(4);
  assert.deepEqual(laterBatch.items.map(({ subtaskId }) => subtaskId), ["v2-prerequisite", "v2-independent"]);
  assert.ok(laterBatch.items.every(({ acceptancePolicyVersion }) => acceptancePolicyVersion === 2));
  assert.equal(laterBatch.items.some(({ subtaskId }) => subtaskId === "v1-dependent"), false);
  assert.equal(olderWaitsForLater.submitReviewBatch(laterBatch.items.map(({ eventId }) => eventId),
    laterBatch.items.map(({ eventId }) => ({ eventId, acceptance: "passed" as const,
      acceptancePolicyVersion: 2 as const, checks: v2PassingChecks(), acceptancePlanResults: [], expectedAcceptancePlanKeys: [] }))).ok, true);
  assert.deepEqual(olderWaitsForLater.prepareReviewBatch(4).items.map(({ subtaskId }) => subtaskId), ["v1-dependent"]);

  const laterWaitsForOlder = schedulerWithMixedReviewPolicies(
    ["v2-dependent", "v1-prerequisite"],
    { "v2-dependent": 2, "v1-prerequisite": 1 },
    { "v2-dependent": ["v1-prerequisite"] },
  );
  const earlierBatch = laterWaitsForOlder.prepareReviewBatch(4);
  assert.deepEqual(earlierBatch.items.map(({ subtaskId }) => subtaskId), ["v1-prerequisite"]);
  assert.equal(laterWaitsForOlder.submitReviewBatch(earlierBatch.items.map(({ eventId }) => eventId), "passed").ok, true);
  const laterSuccessor = laterWaitsForOlder.prepareReviewBatch(4).items;
  assert.deepEqual(laterSuccessor.map(({ subtaskId }) => subtaskId), ["v2-dependent"]);
  assert.equal(laterSuccessor[0]?.acceptancePolicyVersion, 2);

  const restoredLegacyBatch = schedulerWithMixedReviewPolicies(
    ["v1-first", "v1-second", "late-v2"],
    { "v1-first": 1, "v1-second": 1, "late-v2": 2 },
  );
  const frozenV1 = restoredLegacyBatch.prepareReviewBatch(4).items;
  assert.deepEqual(frozenV1.map(({ subtaskId }) => subtaskId), ["v1-first", "v1-second"]);
  assert.ok(frozenV1.every(({ acceptancePolicyVersion }) => acceptancePolicyVersion === 1));
  assert.equal(restoredLegacyBatch.submitReviewBatch(frozenV1.map(({ eventId }) => eventId), "passed").ok, true);
  assert.deepEqual(restoredLegacyBatch.prepareReviewBatch(4).items.map(({ subtaskId }) => subtaskId), ["late-v2"]);
});

test("updates admission capacity without changing queues or starting work outside a host transition", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  scheduler.dispatch(Array.from({ length: 10 }, (_, index) => spec(`item-${index}`)));
  const before = scheduler.snapshot();
  scheduler.updateMaxConcurrency(10);
  assert.deepEqual(scheduler.snapshot(), { ...before, maxConcurrency: 10, seq: before.seq + 1 });
  assert.equal(scheduler.promotePending().started.length, 4);
  const raised = scheduler.snapshot();
  scheduler.updateMaxConcurrency(10);
  assert.deepEqual(scheduler.snapshot(), raised);
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => scheduler.updateMaxConcurrency(invalid), /Invalid Loop\+ maxConcurrency/);
    assert.deepEqual(scheduler.snapshot(), raised);
  }
});

test("lowered admission capacity drains running reservations before promoting pending work", () => {
  for (const restored of [false, true]) {
    let scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
    scheduler.dispatch(Array.from({ length: 10 }, (_, index) => spec(`item-${index}`)));
    if (restored) {
      scheduler = createLoopPlusScheduler({ snapshot: scheduler.snapshot(), maxConcurrency: 2 });
    } else {
      scheduler.updateMaxConcurrency(2);
    }
    for (let index = 0; index < 5; index += 1) {
      const result = scheduler.finish({ subtaskId: `item-${index}`, attemptId: `item-${index}-1`, outcome: "completed" });
      assert.equal(result.started.length, index < 4 ? 0 : 1);
      assert.equal(result.view.running.length, Math.max(5 - index, 2));
      const snapshot = scheduler.snapshot();
      assert.equal(snapshot.maxConcurrency, Math.max(5 - index, 2));
      assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot }));
    }
    assert.equal(scheduler.snapshot().pending.length, 3);
    assert.equal(scheduler.snapshot().seenAttempts.filter((item) => item.disposition === "open").length, 5);
  }
});

test("reviews the first finished sibling immediately while the other keeps running", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const dispatched = scheduler.dispatch([spec("alpha"), spec("beta")]);

  assert.deepEqual(attemptIds(dispatched.started), ["alpha-1", "beta-1"]);
  assert.equal(scheduler.snapshot().phase, "waiting");

  const finished = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "completed",
  });
  assert.equal(finished.applied, true);
  assert.equal(finished.wake, true);
  assert.equal(finished.eventId, reviewEvent("alpha"));
  assert.equal(finished.view.phase, "reviewing");
  assert.equal(finished.view.currentReview?.attemptId, "alpha-1");
  assert.equal(finished.view.reviewQueue.length, 0);
  assert.deepEqual(attemptIds(finished.view.running), ["beta-1"]);
  assert.equal(finished.view.visibleReviewCount, 1);

  const claimed = scheduler.claimNextReview();
  assert.equal(claimed.ok, true);
  assert.equal(claimed.reason, "already_held");
  assert.equal(claimed.item?.attemptId, "alpha-1");
  assert.equal(claimed.item?.eventId, reviewEvent("alpha"));
  assert.equal(claimed.view.phase, "reviewing");
  assert.deepEqual(attemptIds(claimed.view.running), ["beta-1"]);
  assert.equal(claimed.view.reviewQueue.length, 0);

  const submitted = scheduler.submitReview(reviewEvent("alpha"));
  assert.equal(submitted.ok, true);
  assert.equal(submitted.followUp, "wait");
  assert.equal(submitted.view.currentReview, null);
  assert.deepEqual(attemptIds(submitted.view.running), ["beta-1"]);
  assert.equal(submitted.view.phase, "waiting");
  assert.equal(scheduler.complete().ok, false);
});

test("reports successful no-acceptance attempts to the parent and preserves FIFO acknowledgement across restore", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const dispatched = scheduler.dispatch([
    { ...spec("report-a"), requiresAcceptance: false },
    { ...spec("report-b"), requiresAcceptance: false },
  ]);
  assert.deepEqual(attemptIds(dispatched.started), ["report-a-1", "report-b-1"]);

  const first = scheduler.finish({ subtaskId: "report-a", attemptId: "report-a-1", outcome: "completed", detail: "命令和结果已记录" });
  assert.equal(first.wake, true);
  assert.equal(first.view.currentReview, null);
  assert.deepEqual(attemptIds(first.view.reviewQueue), []);
  assert.deepEqual(attemptIds(first.view.reportQueue ?? []), ["report-a-1"]);
  assert.equal(first.view.canComplete, false);

  scheduler.finish({ subtaskId: "report-b", attemptId: "report-b-1", outcome: "completed" });
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  const reportIds = (restored.snapshot().reportQueue ?? []).map((item) => item.eventId);
  assert.deepEqual(reportIds, [reviewEvent("report-a"), reviewEvent("report-b")]);
  assert.equal(restored.acknowledgeReports([reportIds[1] ?? ""]), false);
  assert.deepEqual((restored.snapshot().reportQueue ?? []).map((item) => item.eventId), reportIds);
  assert.equal(restored.complete().blockers.includes("report_queue"), true);

  assert.equal(restored.acknowledgeReports([reportIds[0] ?? ""]), true);
  assert.deepEqual((restored.snapshot().reportQueue ?? []).map((item) => item.eventId), [reviewEvent("report-b")]);
  assert.equal(restored.complete().blockers.includes("report_queue"), true);
  assert.equal(restored.acknowledgeReports([reportIds[1] ?? ""]), true);
  assert.equal(restored.snapshot().seenAttempts.every((item) => item.disposition === "reported"), true);
  assert.equal(restored.snapshot().seenAttempts.some((item) => item.acceptance !== undefined), false);
  assert.equal(restored.complete().ok, true);
});

test("routes failed or stopped no-acceptance attempts through the normal acceptance queue", () => {
  for (const outcome of ["failed", "stopped"] as const) {
    let scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    scheduler.dispatch([spec("first-review")]);
    scheduler.finish({ subtaskId: "first-review", attemptId: "first-review-1", outcome: "completed" });
    scheduler.dispatch([{ ...spec(`not-exempt-${outcome}`), requiresAcceptance: false }]);
    const result = scheduler.finish({
      subtaskId: `not-exempt-${outcome}`,
      attemptId: `not-exempt-${outcome}-1`,
      outcome,
    });
    scheduler = freezeQueuedReviewsAsV1(scheduler);
    assert.equal(result.wake, false);
    assert.ok(result.view.currentReview);
    assert.equal(result.view.reportQueue?.length ?? 0, 0);
    assert.equal(result.view.blockers.includes("current_review"), true);
    assert.equal(result.view.reviewQueue[0]?.outcome, outcome);
    const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
    assert.deepEqual(restored.snapshot(), scheduler.snapshot());
    assert.equal(restored.submitReview(reviewEvent("first-review")).ok, true);
    restored.claimNextReview();
    assert.equal(restored.snapshot().currentReview?.outcome, outcome);
    const currentRestored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(restored.snapshot())) });
    assert.deepEqual(currentRestored.snapshot(), restored.snapshot());
    assert.equal(currentRestored.submitReviewBatch([reviewEvent(`not-exempt-${outcome}`)], "failed").ok, true);
    assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: currentRestored.snapshot() }));
  }
});

test("rejects unsuccessful reports and successful exempt attempts placed into acceptance on restore", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ ...spec("report"), requiresAcceptance: false }]);
  scheduler.finish({ subtaskId: "report", attemptId: "report-1", outcome: "completed" });
  for (const outcome of ["failed", "stopped"] as const) {
    const invalidReport = scheduler.snapshot();
    invalidReport.reportQueue![0].outcome = outcome;
    invalidReport.seenAttempts[0].outcome = outcome;
    assert.throws(() => createLoopPlusScheduler({ snapshot: invalidReport }), /snapshot: reportQueue/);
  }
  for (const placement of ["currentReview", "reviewQueue"] as const) {
    const invalidReview = scheduler.snapshot();
    const item = invalidReview.reportQueue!.shift()!;
    if (placement === "currentReview") invalidReview.currentReview = item;
    else invalidReview.reviewQueue.push(item);
    assert.throws(() => createLoopPlusScheduler({ snapshot: invalidReview }), new RegExp(`snapshot: ${placement}`));
  }
  scheduler.acknowledgeReports([reviewEvent("report")]);
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: scheduler.snapshot() }));
  for (const outcome of ["failed", "stopped"] as const) {
    const invalidSettled = scheduler.snapshot();
    invalidSettled.seenAttempts[0].outcome = outcome;
    assert.throws(() => createLoopPlusScheduler({ snapshot: invalidSettled }), /snapshot: seenAttempts/);
  }
});

test("keeps completions that arrive during review in a stable FIFO queue", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([spec("alpha"), spec("beta"), spec("gamma")]);
  const first = scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  const claimed = scheduler.claimNextReview();
  const wakeSeq = claimed.view.wakeSeq;
  const seqBeforeArrivals = claimed.view.seq;

  const beta = scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  const gamma = scheduler.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "failed" });
  assert.equal(first.wake, true);
  assert.equal(beta.wake, false);
  assert.equal(gamma.wake, false);
  assert.equal(gamma.view.wakeSeq, wakeSeq);
  assert.deepEqual(attemptIds(gamma.view.reviewQueue), ["beta-1", "gamma-1"]);
  assert.equal(gamma.view.currentReview?.attemptId, "alpha-1");
  assert.equal(gamma.view.visibleReviewCount, 3);

  const duplicate = scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  assert.equal(duplicate.applied, false);
  assert.equal(duplicate.reason, "duplicate");
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["beta-1", "gamma-1"]);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");

  const secondClaim = scheduler.claimNextReview();
  assert.equal(secondClaim.reason, "already_held");
  assert.equal(secondClaim.item?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(secondClaim.view.reviewQueue), ["beta-1", "gamma-1"]);

  const mismatch = scheduler.submitReview("loop-plus-finish:other:attempt");
  assert.equal(mismatch.reason, "mismatch");
  assert.equal(scheduler.snapshot().seq, gamma.view.seq);
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["beta-1", "gamma-1"]);

  const submitted = scheduler.submitReview(reviewEvent("alpha"));
  assert.equal(submitted.followUp, "claim_next");
  assert.deepEqual(attemptIds(submitted.view.reviewQueue), ["beta-1", "gamma-1"]);
  const seqAfterSubmit = scheduler.snapshot().seq;
  const repeated = scheduler.submitReview(reviewEvent("alpha"));
  assert.equal(repeated.ok, true);
  assert.equal(repeated.reason, "submitted");
  assert.equal(scheduler.snapshot().seq, seqAfterSubmit);
  assert.equal(scheduler.snapshot().currentReview, null);
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["beta-1", "gamma-1"]);
  assert.equal(scheduler.claimNextReview().item?.attemptId, "beta-1");
  assert.equal(scheduler.claimNextReview().reason, "already_held");
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["gamma-1"]);
  assert.ok(scheduler.snapshot().seq > seqBeforeArrivals);
});

test("confirms a queued review prefix together and leaves a later arrival", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([spec("alpha"), spec("beta"), spec("gamma"), spec("delta")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "failed" });
  assert.equal(scheduler.submitReview(reviewEvent("alpha")).ok, true);
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["beta-1", "gamma-1"]);

  scheduler.finish({ subtaskId: "delta", attemptId: "delta-1", outcome: "stopped" });
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "beta-1");
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["gamma-1", "delta-1"]);
  const skipped = scheduler.submitReviewBatch([reviewEvent("beta"), reviewEvent("delta")]);
  assert.equal(skipped.reason, "mismatch");
  assert.equal(scheduler.submitReviewBatch([reviewEvent("beta"), reviewEvent("beta")]).reason, "invalid_event");
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "beta-1");

  const batch = [reviewEvent("beta"), reviewEvent("gamma")];
  const submitted = scheduler.submitReviewBatch(batch);
  assert.equal(submitted.ok, true);
  assert.equal(scheduler.snapshot().currentReview, null);
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["delta-1"]);
  assert.equal(scheduler.submitReviewBatch(batch).ok, true);
  assert.equal(scheduler.snapshot().seq, submitted.view.seq);
});

test("ignores duplicate notifications and stale attempts without touching the new run", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  const queued = scheduler.snapshot();
  const duplicate = scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "failed" });
  assert.equal(duplicate.reason, "duplicate");
  assert.equal(duplicate.wake, false);
  assert.deepEqual(scheduler.snapshot(), queued);

  const blocked = scheduler.dispatch([{ ...spec("alpha"), attemptId: "alpha-2" }]);
  assert.equal(blocked.rejected[0]?.reason, "active_subtask");
  assert.equal(scheduler.claimNextReview().item?.attemptId, "alpha-1");
  assert.equal(scheduler.submitReview(reviewEvent("alpha")).ok, true);

  const restarted = scheduler.dispatch([{ ...spec("alpha"), attemptId: "alpha-2" }]);
  assert.deepEqual(attemptIds(restarted.started), ["alpha-2"]);
  const waiting = scheduler.dispatch([spec("beta")]);
  assert.equal(waiting.decisions[0]?.admission, "pending");
  assert.equal(waiting.decisions[0]?.concurrencyBlocked, true);
  const beforeStale = scheduler.snapshot();

  const stale = scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "stopped" });
  assert.equal(stale.applied, false);
  assert.equal(stale.reason, "stale_attempt");
  assert.deepEqual(stale.started, []);
  assert.deepEqual(scheduler.snapshot(), beforeStale);

  const unknown = scheduler.finish({ subtaskId: "missing", attemptId: "missing-1", outcome: "failed" });
  assert.equal(unknown.reason, "unknown_attempt");
  assert.deepEqual(scheduler.snapshot(), beforeStale);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["alpha-2"]);
  assert.deepEqual(attemptIds(scheduler.snapshot().pending), ["beta-1"]);
});

test("separates an unsettled logical id from a duplicate candidate and does not replay accepted work", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 8 });
  const clean = scheduler.dispatch([spec("alpha"), spec("beta")]);
  assert.deepEqual(clean.rejected, []);
  assert.deepEqual(attemptIds(clean.started).sort(), ["alpha-1", "beta-1"]);

  const collided = scheduler.dispatch([
    { ...spec("alpha"), attemptId: "alpha-2" },
    { ...spec("gamma"), attemptId: "gamma-1" },
    { ...spec("gamma"), attemptId: "gamma-2" },
    { ...spec("delta"), attemptId: "delta-1" },
  ]);
  assert.deepEqual(collided.rejected.map((item) => [item.attemptId, item.reason]), [
    ["alpha-2", "active_subtask"],
    ["gamma-2", "duplicate_subtask"],
  ]);
  assert.deepEqual(attemptIds(collided.started).sort(), ["delta-1", "gamma-1"]);
  assert.equal(scheduler.snapshot().seenAttempts.filter((item) => item.subtaskId === "alpha").length, 1);
  assert.equal(scheduler.snapshot().seenAttempts.filter((item) => item.attemptId === "gamma-1").length, 1);
  assert.equal(scheduler.snapshot().seenAttempts.some((item) => item.attemptId === "alpha-2" || item.attemptId === "gamma-2"), false);

  const replay = scheduler.dispatch([
    { ...spec("alpha"), attemptId: "alpha-3" },
    { ...spec("gamma"), attemptId: "gamma-3" },
    { ...spec("delta"), attemptId: "delta-2" },
  ]);
  assert.deepEqual(replay.rejected.map((item) => item.reason), ["active_subtask", "active_subtask", "active_subtask"]);
  assert.deepEqual(replay.started, []);
  assert.deepEqual(replay.decisions, []);

  const correction = scheduler.dispatch([{ ...spec("epsilon"), attemptId: "epsilon-1" }]);
  assert.deepEqual(correction.rejected, []);
  assert.deepEqual(attemptIds(correction.started), ["epsilon-1"]);
  assert.deepEqual(
    scheduler.snapshot().seenAttempts.map((item) => item.attemptId).sort(),
    ["alpha-1", "beta-1", "delta-1", "epsilon-1", "gamma-1"],
  );
});

test("an unsettled logical id occupies the batch so a later copy is a duplicate", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 8 });
  const initial = scheduler.dispatch([spec("alpha"), spec("beta")]);
  assert.deepEqual(attemptIds(initial.started).sort(), ["alpha-1", "beta-1"]);
  const seenBefore = scheduler.snapshot().seenAttempts.map((item) => item.attemptId).sort();

  const mixed = scheduler.dispatch([
    { subtaskId: "alpha" },
    { ...spec("alpha"), attemptId: "alpha-1" },
    { ...spec("alpha"), attemptId: "alpha-2" },
    { ...spec("alpha"), attemptId: "alpha-3" },
    { ...spec("alpha"), attemptId: "alpha-2" },
    { ...spec("gamma"), attemptId: "gamma-1" },
    { ...spec("gamma"), attemptId: "gamma-2" },
  ]);
  assert.deepEqual(mixed.rejected.map((item) => [item.attemptId, item.reason]), [
    ["", "invalid_spec"],
    ["alpha-1", "duplicate_attempt"],
    ["alpha-2", "active_subtask"],
    ["alpha-3", "duplicate_subtask"],
    ["alpha-2", "duplicate_subtask"],
    ["gamma-2", "duplicate_subtask"],
  ]);
  assert.deepEqual(attemptIds(mixed.started), ["gamma-1"]);
  assert.deepEqual(mixed.decisions.map((item) => item.attemptId), ["gamma-1"]);
  assert.deepEqual(
    scheduler.snapshot().seenAttempts.map((item) => item.attemptId).sort(),
    [...seenBefore, "gamma-1"].sort(),
  );
  assert.equal(scheduler.snapshot().seenAttempts.some((item) => item.attemptId === "alpha-2" || item.attemptId === "alpha-3"), false);

  const replay = scheduler.dispatch([
    { ...spec("alpha"), attemptId: "alpha-4" },
    { ...spec("gamma"), attemptId: "gamma-3" },
    { ...spec("beta"), attemptId: "beta-2" },
  ]);
  assert.deepEqual(replay.rejected.map((item) => [item.attemptId, item.reason]), [
    ["alpha-4", "active_subtask"],
    ["gamma-3", "active_subtask"],
    ["beta-2", "active_subtask"],
  ]);
  assert.deepEqual(replay.started, []);
  assert.deepEqual(replay.decisions, []);
  assert.deepEqual(
    scheduler.snapshot().seenAttempts.map((item) => item.attemptId).sort(),
    [...seenBefore, "gamma-1"].sort(),
  );

  const stopped = createLoopPlusScheduler({ maxConcurrency: 2 });
  stopped.stopParent();
  const stoppedBatch = stopped.dispatch([spec("delta"), { ...spec("delta"), attemptId: "delta-2" }]);
  assert.deepEqual(stoppedBatch.rejected.map((item) => [item.attemptId, item.reason]), [
    ["delta-1", "parent_stopped"],
    ["delta-2", "parent_stopped"],
  ]);
  assert.deepEqual(stopped.snapshot().seenAttempts, []);

  const finished = createLoopPlusScheduler({ maxConcurrency: 2 });
  assert.equal(finished.complete().ok, true);
  const completedBatch = finished.dispatch([spec("delta"), { ...spec("delta"), attemptId: "delta-2" }]);
  assert.deepEqual(completedBatch.rejected.map((item) => item.reason), ["completed", "completed"]);
  assert.deepEqual(finished.snapshot().seenAttempts, []);
});

test("can dispatch after a review while an older task is still running", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  assert.equal(scheduler.claimNextReview().item?.attemptId, "alpha-1");

  const added = scheduler.dispatch([spec("delta")]);
  assert.deepEqual(attemptIds(added.started), ["delta-1"]);
  assert.equal(added.view.currentReview?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(added.view.running), ["beta-1", "delta-1"]);

  const submitted = scheduler.submitReview(reviewEvent("alpha"));
  assert.equal(submitted.followUp, "wait");
  assert.equal(scheduler.complete().ok, false);
  assert.deepEqual(scheduler.getCompletionBlockers(), ["running"]);
  assert.equal(scheduler.wait().action, "wait");
  assert.equal(scheduler.wait().view.wake, false);
});

test("waiting for a still-running task does not spin or invent wake edges", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  const ready = scheduler.snapshot();
  for (let index = 0; index < 20; index += 1) {
    const assessment = scheduler.wait();
    assert.equal(assessment.action, "review");
    assert.equal(assessment.view.wake, true);
    assert.equal(assessment.view.visibleReviewCount, 1);
  }
  assert.deepEqual(scheduler.snapshot(), ready);

  scheduler.claimNextReview();
  scheduler.submitReview(reviewEvent("alpha"));
  const waiting = scheduler.snapshot();
  for (let index = 0; index < 20; index += 1) {
    const assessment = scheduler.wait();
    assert.equal(assessment.action, "wait");
    assert.equal(assessment.view.wake, false);
    assert.equal(assessment.view.canComplete, false);
    assert.deepEqual(assessment.view.blockers, ["running"]);
  }
  assert.deepEqual(scheduler.snapshot(), waiting);
  assert.equal(waiting.phase, "waiting");
  assert.equal(waiting.wakePending, false);
});

test("blocks final completion until running, pending, queued, and current reviews are gone", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([
    spec("alpha", ["src/shared.ts"]),
    spec("beta", ["src/shared.ts"]),
  ]);
  assert.deepEqual(scheduler.getCompletionBlockers(), ["running", "pending"]);
  assert.equal(scheduler.complete().ok, false);
  assert.equal(scheduler.snapshot().completed, false);

  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");
  assert.deepEqual(scheduler.getCompletionBlockers(), ["running", "current_review"]);

  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  assert.deepEqual(scheduler.getCompletionBlockers(), ["review_queue", "current_review"]);
  assert.equal(scheduler.submitReview(reviewEvent("alpha")).followUp, "claim_next");
  assert.deepEqual(scheduler.getCompletionBlockers(), ["review_queue"]);
  assert.equal(scheduler.claimNextReview().reason, "claimed");
  assert.deepEqual(scheduler.getCompletionBlockers(), ["current_review"]);
  const submitted = scheduler.submitReview(reviewEvent("beta"));
  assert.equal(submitted.followUp, "may_complete");
  assert.equal(submitted.view.phase, "idle");
  assert.equal(scheduler.wait().view.canComplete, true);

  const completed = scheduler.complete();
  assert.equal(completed.ok, true);
  assert.equal(completed.alreadyCompleted, false);
  assert.equal(completed.view.phase, "completed");
  assert.equal(scheduler.wait().action, "completed");
  assert.equal(scheduler.wait().view.wake, false);
  assert.equal(scheduler.complete().alreadyCompleted, true);
  assert.equal(scheduler.dispatch([spec("gamma")]).rejected[0]?.reason, "completed");
  assert.equal(scheduler.snapshot().phase, "completed");
});

test("turns a local failure or stop into a review without stopping siblings", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([spec("alpha"), spec("beta"), spec("gamma")]);

  const failed = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "failed",
    detail: "alpha failed",
  });
  assert.equal(failed.wake, true);
  assert.equal(failed.item?.outcome, "failed");
  assert.equal(failed.item?.detail, "alpha failed");
  assert.deepEqual(attemptIds(failed.view.running), ["beta-1", "gamma-1"]);
  assert.equal(failed.view.phase, "reviewing");

  scheduler.claimNextReview();
  const stopped = scheduler.finish({
    subtaskId: "beta",
    attemptId: "beta-1",
    outcome: "stopped",
  });
  assert.equal(stopped.wake, false);
  assert.equal(stopped.item?.outcome, "stopped");
  assert.deepEqual(attemptIds(stopped.view.running), ["gamma-1"]);
  assert.deepEqual(attemptIds(stopped.view.reviewQueue), ["beta-1"]);
  assert.equal(scheduler.snapshot().parentStopped, false);

  const added = scheduler.dispatch([spec("delta")]);
  assert.deepEqual(attemptIds(added.started), ["delta-1"]);
  assert.equal(added.view.currentReview?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["gamma-1", "delta-1"]);
});

test("parent stop forbids new starts and wakes without dropping reviewable work", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha", ["src/alpha.ts"]), spec("beta", ["src/beta.ts"])]);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["alpha-1"]);
  assert.equal(scheduler.snapshot().pending[0]?.attemptId, "beta-1");

  const stopped = scheduler.stopParent();
  assert.equal(stopped.reason, "stopped");
  assert.equal(stopped.view.phase, "stopped");
  assert.equal(stopped.view.wake, false);
  const seqAfterStop = stopped.view.seq;
  assert.equal(scheduler.stopParent().reason, "already_stopped");
  assert.equal(scheduler.snapshot().seq, seqAfterStop);

  const rejected = scheduler.dispatch([spec("gamma")]);
  assert.equal(rejected.rejected[0]?.reason, "parent_stopped");
  assert.deepEqual(rejected.started, []);
  assert.equal(scheduler.snapshot().seq, seqAfterStop);

  const finished = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "stopped",
  });
  assert.equal(finished.applied, true);
  assert.equal(finished.wake, false);
  assert.deepEqual(finished.started, []);
  assert.equal(finished.view.wakeSeq, 0);
  assert.deepEqual(attemptIds(finished.view.pending), ["beta-1"]);
  assert.deepEqual(attemptIds(finished.view.running), []);
  assert.deepEqual(attemptIds(finished.view.reviewQueue), ["alpha-1"]);
  assert.equal(scheduler.claimNextReview().reason, "parent_stopped");
  assert.deepEqual(scheduler.getCompletionBlockers(), ["parent_stopped", "pending", "review_queue"]);
  assert.equal(scheduler.complete().ok, false);

  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())),
  });
  assert.equal(restored.snapshot().phase, "stopped");
  assert.deepEqual(attemptIds(restored.snapshot().pending), ["beta-1"]);
  assert.deepEqual(attemptIds(restored.snapshot().reviewQueue), ["alpha-1"]);
  assert.equal(restored.dispatch([spec("delta")]).rejected[0]?.reason, "parent_stopped");
  assert.equal(restored.wait().action, "stopped");
  assert.equal(restored.wait().view.wake, false);
});

test("restores a snapshot without losing reviews, pending work, or dedupe history", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([
    spec("holder", ["src/shared.ts"]),
    spec("alpha"),
    spec("gamma"),
  ]);
  const pendingBeta = scheduler.dispatch([spec("beta", ["src/shared.ts"])]);
  assert.equal(pendingBeta.decisions[0]?.admission, "pending");
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "failed" });
  scheduler.claimNextReview();
  const saved = scheduler.snapshot();
  saved.reviewQueue.push({
    eventId: reviewEvent("foreign"),
    subtaskId: "foreign",
    attemptId: "foreign-1",
    outcome: "completed",
    detail: null,
  });

  assert.equal(scheduler.snapshot().reviewQueue.length, 1);
  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())),
  });
  assert.deepEqual(restored.snapshot(), scheduler.snapshot());
  assert.equal(restored.snapshot().currentReview?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(restored.snapshot().reviewQueue), ["gamma-1"]);
  assert.deepEqual(attemptIds(restored.snapshot().pending), ["beta-1"]);
  assert.deepEqual(attemptIds(restored.snapshot().running), ["holder-1"]);
  assert.equal(restored.claimNextReview().reason, "already_held");

  const duplicate = restored.finish({
    subtaskId: "gamma",
    attemptId: "gamma-1",
    outcome: "completed",
  });
  assert.equal(duplicate.reason, "duplicate");
  assert.deepEqual(attemptIds(restored.snapshot().reviewQueue), ["gamma-1"]);

  const invalid = scheduler.snapshot();
  invalid.completed = true;
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: invalid }),
    /Invalid Loop\+ scheduler snapshot: completed/,
  );
  const wrongVersion = scheduler.snapshot();
  (wrongVersion as { version: number }).version = 2;
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: wrongVersion }),
    /Invalid Loop\+ scheduler snapshot: version/,
  );
  assert.throws(() => createLoopPlusScheduler({ maxConcurrency: 0 }), /Invalid Loop\+ maxConcurrency/);
  assert.throws(() => createLoopPlusScheduler(), /Invalid Loop\+ maxConcurrency/);
});

test("uses loopParallel conflict rules for running tasks without reserving pending write scopes", () => {
  const fresh = createLoopPlusScheduler({ maxConcurrency: 2 });
  const sameBatch = fresh.dispatch([
    spec("left", ["src/shared.ts"]),
    spec("right", ["src/shared.ts"]),
  ]);
  assert.equal(sameBatch.decisions[0]?.admission, "started");
  assert.equal(sameBatch.decisions[1]?.admission, "pending");
  assert.equal(sameBatch.decisions[1]?.block?.reason, "writeFiles");
  assert.equal(sameBatch.decisions[1]?.block?.otherAttemptId, "left-1");

  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([
    spec("parent", ["src/shared"]),
    spec("grouped", ["src/grouped.ts"], "model-store"),
    spec("editor", ["src/extension.ts"]),
  ]);
  const admitted = scheduler.dispatch([
    spec("child", ["./src/shared/writeScope.ts"]),
    spec("same-group", ["src/other-group.ts"], "MODEL-store"),
    spec("windows", ["SRC\\Extension.ts"]),
    spec("clear", ["docs/readme.md"]),
  ]);
  const decisionByAttempt = new Map(admitted.decisions.map((decision) => [decision.attemptId, decision]));
  const child = decisionByAttempt.get("child-1");
  const sameGroup = decisionByAttempt.get("same-group-1");
  const windows = decisionByAttempt.get("windows-1");
  const clear = decisionByAttempt.get("clear-1");
  assert.equal(child?.admission, "pending");
  assert.equal(sameGroup?.admission, "pending");
  assert.equal(windows?.admission, "pending");
  assert.equal(clear?.admission, "started");

  const directoryPlan = buildLoopSubtaskExecutionPlan([
    { id: "parent-1", writeFiles: ["src/shared"] },
    { id: "child-1", writeFiles: ["./src/shared/writeScope.ts"] },
  ]);
  const groupPlan = buildLoopSubtaskExecutionPlan([
    { id: "grouped-1", conflictGroup: "model-store" },
    { id: "same-group-1", conflictGroup: "MODEL-store" },
  ]);
  const filePlan = buildLoopSubtaskExecutionPlan([
    { id: "editor-1", writeFiles: ["src/extension.ts"] },
    { id: "windows-1", writeFiles: ["SRC\\Extension.ts"] },
  ]);
  assert.equal(child?.block?.reason, directoryPlan.conflicts[0]?.reason);
  assert.equal(child?.block?.value, directoryPlan.conflicts[0]?.value);
  assert.equal(sameGroup?.block?.reason, "conflictGroup");
  assert.equal(sameGroup?.block?.value, groupPlan.conflicts[0]?.value);
  assert.equal(windows?.block?.reason, filePlan.conflicts[0]?.reason);
  assert.equal(windows?.block?.value, filePlan.conflicts[0]?.value);
  assert.deepEqual(attemptIds(admitted.started), ["clear-1"]);

  const reserved = createLoopPlusScheduler({ maxConcurrency: 1 });
  reserved.dispatch([spec("holder", ["src/holder.ts"])]);
  const waiting = reserved.dispatch([spec("queued", ["src/queued.ts"])]);
  assert.equal(waiting.decisions[0]?.admission, "pending");
  assert.equal(waiting.decisions[0]?.concurrencyBlocked, true);
  const overlapping = reserved.dispatch([spec("overlap", ["./SRC/Queued.ts"])]);
  assert.equal(overlapping.decisions[0]?.admission, "pending");
  assert.equal(overlapping.decisions[0]?.concurrencyBlocked, true);
  assert.equal(overlapping.decisions[0]?.block, null);
  assert.deepEqual(overlapping.started, []);

  const released = reserved.finish({ subtaskId: "holder", attemptId: "holder-1", outcome: "completed" });
  assert.deepEqual(attemptIds(released.started), ["queued-1"]);
  assert.deepEqual(attemptIds(released.view.pending), ["overlap-1"]);
  const next = reserved.finish({ subtaskId: "queued", attemptId: "queued-1", outcome: "completed" });
  assert.deepEqual(attemptIds(next.started), ["overlap-1"]);
  assert.deepEqual(next.view.pending, []);
});

for (const firstFinished of ["alpha", "gamma"]) {
  test(`backfills around pending write scopes and starts the oldest eligible attempt once (${firstFinished} finishes first)`, () => {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
    const admitted = scheduler.dispatch([
      spec("alpha", ["x.ts"]),
      spec("beta", ["x.ts", "y.ts"]),
      spec("gamma", ["y.ts"]),
    ]);
    assert.deepEqual(attemptIds(admitted.started), ["alpha-1", "gamma-1"]);
    assert.deepEqual(attemptIds(admitted.view.pending), ["beta-1"]);
    assert.equal(admitted.decisions[1]?.block?.reason, "writeFiles");
    assert.equal(admitted.decisions[1]?.block?.otherAttemptId, "alpha-1");
    assert.equal(admitted.decisions[1]?.concurrencyBlocked, false);
    assert.equal(admitted.decisions[2]?.admission, "started");

    const first = scheduler.finish({
      subtaskId: firstFinished, attemptId: `${firstFinished}-1`, outcome: "completed",
    });
    assert.deepEqual(first.started, []);
    assert.deepEqual(attemptIds(first.view.pending), ["beta-1"]);
    const remaining = firstFinished === "alpha" ? "gamma" : "alpha";
    const waiting = scheduler.dispatch([spec("delta", ["x.ts", "y.ts"])]);
    assert.equal(waiting.decisions[0]?.block?.otherAttemptId, `${remaining}-1`);
    assert.equal(waiting.decisions[0]?.concurrencyBlocked, false);
    assert.deepEqual(attemptIds(waiting.view.pending), ["beta-1", "delta-1"]);
    const beforeDuplicate = scheduler.snapshot();
    assert.deepEqual(scheduler.promotePending().started, []);
    assert.equal(scheduler.finish({
      subtaskId: firstFinished, attemptId: `${firstFinished}-1`, outcome: "completed",
    }).reason, "duplicate");
    assert.deepEqual(scheduler.snapshot(), beforeDuplicate);

    const second = scheduler.finish({
      subtaskId: remaining, attemptId: `${remaining}-1`, outcome: "completed",
    });
    assert.deepEqual(attemptIds(second.started), ["beta-1"]);
    assert.deepEqual(attemptIds(second.view.pending), ["delta-1"]);
    assert.deepEqual(scheduler.promotePending().started, []);
    assert.equal(scheduler.dispatch([spec("beta", ["x.ts", "y.ts"])]).rejected[0]?.reason, "duplicate_attempt");
    assert.deepEqual(scheduler.finish({
      subtaskId: remaining, attemptId: `${remaining}-1`, outcome: "completed",
    }).started, []);
    const final = scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
    assert.deepEqual(attemptIds(final.started), ["delta-1"]);
  });
}

test("pending conflict groups do not reserve resources but newly promoted tasks do", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  const admitted = scheduler.dispatch([
    spec("alpha", ["x.ts"]),
    spec("beta", ["x.ts"], "shared-model"),
    spec("gamma", ["y.ts"], "SHARED-model"),
    spec("delta", ["z.ts"], "shared-model"),
  ]);
  assert.deepEqual(attemptIds(admitted.started), ["alpha-1", "gamma-1"]);
  assert.deepEqual(attemptIds(admitted.view.pending), ["beta-1", "delta-1"]);
  assert.equal(admitted.decisions[3]?.block?.reason, "conflictGroup");
  assert.equal(admitted.decisions[3]?.block?.otherAttemptId, "gamma-1");
  assert.equal(admitted.decisions[3]?.concurrencyBlocked, false);
  assert.deepEqual(scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" }).started, []);
  const finished = scheduler.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "completed" });
  assert.deepEqual(attemptIds(finished.started), ["beta-1"]);
  assert.deepEqual(attemptIds(finished.view.pending), ["delta-1"]);
});

for (const restored of [false, true]) {
  test(`applies FIFO backfill on capacity increase with newly promoted conflicts (restored=${restored})`, () => {
    let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    const queued = scheduler.dispatch([
      spec("alpha", ["x.ts"]),
      spec("beta", ["x.ts", "y.ts"]),
      spec("gamma", ["y.ts"]),
      spec("delta", ["y.ts"]),
    ]);
    assert.deepEqual(attemptIds(queued.started), ["alpha-1"]);
    assert.equal(queued.decisions[1]?.block?.otherAttemptId, "alpha-1");
    for (const decision of queued.decisions.slice(2)) {
      assert.equal(decision.block, null);
      assert.equal(decision.concurrencyBlocked, true);
    }
    if (restored) {
      scheduler = createLoopPlusScheduler({
        snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())), maxConcurrency: 3,
      });
    } else {
      scheduler.updateMaxConcurrency(3);
    }
    assert.deepEqual(attemptIds(scheduler.snapshot().running), ["alpha-1"]);
    const promoted = scheduler.promotePending();
    assert.deepEqual(attemptIds(promoted.started), ["gamma-1"]);
    assert.deepEqual(attemptIds(promoted.view.pending), ["beta-1", "delta-1"]);
    assert.deepEqual(scheduler.promotePending().started, []);
    assert.deepEqual(scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" }).started, []);
    const freed = scheduler.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "completed" });
    assert.deepEqual(attemptIds(freed.started), ["beta-1"]);
    assert.deepEqual(attemptIds(freed.view.pending), ["delta-1"]);
  });
}

test("parent stop prevents safe backfill until explicit resume after restoration", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([
    spec("alpha", ["x.ts"]), spec("beta", ["x.ts", "y.ts"]), spec("gamma", ["y.ts"]),
  ]);
  scheduler.stopParent();
  scheduler.updateMaxConcurrency(3);
  const stopped = scheduler.snapshot();
  assert.deepEqual(scheduler.promotePending().started, []);
  assert.deepEqual(scheduler.snapshot(), stopped);
  assert.deepEqual(scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "stopped" }).started, []);
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  assert.deepEqual(restored.promotePending().started, []);
  assert.deepEqual(attemptIds(restored.snapshot().pending), ["beta-1", "gamma-1"]);
  const resumed = restored.resumeParent();
  assert.deepEqual(attemptIds(resumed.started), ["beta-1"]);
  assert.deepEqual(attemptIds(resumed.view.pending), ["gamma-1"]);
  assert.deepEqual(restored.promotePending().started, []);
});

test("counts already-running work against concurrency and promotes the oldest eligible task", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const initial = scheduler.dispatch([spec("alpha"), spec("beta")]);
  assert.deepEqual(attemptIds(initial.started), ["alpha-1", "beta-1"]);

  const overflow = scheduler.dispatch([spec("gamma"), spec("delta")]);
  assert.deepEqual(overflow.started, []);
  assert.equal(overflow.decisions[0]?.concurrencyBlocked, true);
  assert.equal(overflow.decisions[1]?.concurrencyBlocked, true);
  assert.equal(scheduler.snapshot().running.length, 2);

  const finished = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "completed",
  });
  assert.deepEqual(attemptIds(finished.started), ["gamma-1"]);
  assert.deepEqual(attemptIds(finished.view.running), ["beta-1", "gamma-1"]);
  assert.deepEqual(attemptIds(finished.view.pending), ["delta-1"]);
  assert.equal(finished.view.currentReview?.attemptId, "alpha-1");
  assert.equal(finished.view.reviewQueue.length, 0);
});

test("host launches only attempts the scheduler started and wakes on one finish edge", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const launched: string[] = [];
  const wakes: number[] = [];
  const persisted: string[] = [];
  const host: LoopPlusSchedulerHostContract = {
    maxConcurrency: 1,
    launchAttempts: (attempts) => {
      launched.push(...attemptIds(attempts));
    },
    wakeMainReviewer: (signal) => {
      wakes.push(signal.wakeSeq);
    },
    persistSnapshot: (snapshot) => {
      persisted.push(String(snapshot.seq));
    },
  };

  const first = scheduler.dispatch([spec("alpha", ["src/alpha.ts"]), spec("beta", ["src/beta.ts"])]);
  host.launchAttempts(first.started);
  host.persistSnapshot(scheduler.snapshot());
  const started = first.started[0] as LoopPlusExecutionRecord;
  started.writeFiles.push("src/evil.ts");
  assert.deepEqual(scheduler.snapshot().running[0]?.writeFiles, ["src/alpha.ts"]);
  assert.deepEqual(launched, ["alpha-1"]);

  const finished = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "completed",
  });
  if (finished.wake) {
    host.wakeMainReviewer({ wakeSeq: finished.view.wakeSeq });
  }
  host.launchAttempts(finished.started);
  const duplicate = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "completed",
  });
  if (duplicate.wake) {
    host.wakeMainReviewer({ wakeSeq: duplicate.view.wakeSeq });
  }
  host.launchAttempts(duplicate.started);

  assert.deepEqual(launched, ["alpha-1", "beta-1"]);
  assert.deepEqual(wakes, [1]);
  assert.deepEqual(duplicate.started, []);
  assert.deepEqual(persisted, ["1"]);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "beta-1");
});

test("requeues the held review ahead of later items when the consumer is recovered", () => {
  const scheduler: LoopPlusScheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  assert.equal(scheduler.requeueCurrentReview().requeued, false);
  assert.equal(scheduler.snapshot().seq, 0);

  scheduler.dispatch([spec("alpha"), spec("beta")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  assert.equal(scheduler.claimNextReview().item?.attemptId, "alpha-1");
  assert.equal(scheduler.snapshot().wakePending, false);

  const recovered = scheduler.requeueCurrentReview();
  assert.equal(recovered.requeued, true);
  assert.equal(recovered.item?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(recovered.view.reviewQueue), ["alpha-1", "beta-1"]);
  assert.equal(recovered.view.currentReview, null);
  assert.equal(recovered.view.wake, true);
  assert.equal(recovered.view.visibleReviewCount, 2);

  const claimed = scheduler.claimNextReview();
  assert.equal(claimed.item?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(claimed.view.reviewQueue), ["beta-1"]);
  assert.equal(claimed.view.wake, false);
});

test("keeps colon-bearing finish identities distinct and ignores a repeated old confirmation", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const left = { subtaskId: "a:b", attemptId: "c", title: "left", writeFiles: ["src/left.ts"] };
  const right = { subtaskId: "a", attemptId: "b:c", title: "right", writeFiles: ["src/right.ts"] };
  scheduler.dispatch([left, right]);
  const finishedLeft = scheduler.finish({ subtaskId: "a:b", attemptId: "c", outcome: "completed" });
  const finishedRight = scheduler.finish({ subtaskId: "a", attemptId: "b:c", outcome: "completed" });
  const legacyEventId = "loop-plus-finish:a:b:c";
  assert.equal(finishedLeft.eventId, buildLoopPlusFinishEventId("a:b", "c"));
  assert.equal(finishedRight.eventId, buildLoopPlusFinishEventId("a", "b:c"));
  assert.notEqual(finishedLeft.eventId, finishedRight.eventId);
  assert.notEqual(finishedLeft.eventId, legacyEventId);
  assert.notEqual(finishedRight.eventId, legacyEventId);
  assert.equal(scheduler.snapshot().currentReview?.eventId, finishedLeft.eventId);
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["b:c"]);

  assert.equal(scheduler.submitReview(finishedLeft.eventId ?? "").followUp, "claim_next");
  const claimed = scheduler.claimNextReview();
  assert.equal(claimed.reason, "claimed");
  assert.equal(claimed.item?.eventId, finishedRight.eventId);
  const seq = scheduler.snapshot().seq;
  const repeated = scheduler.submitReview(finishedLeft.eventId ?? "");
  assert.equal(repeated.ok, true);
  assert.equal(repeated.reason, "submitted");
  assert.equal(scheduler.snapshot().seq, seq);
  assert.equal(scheduler.snapshot().currentReview?.subtaskId, "a");
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "b:c");
  assert.equal(scheduler.snapshot().reviewQueue.length, 0);

  const legacy = scheduler.submitReview(legacyEventId);
  assert.equal(legacy.reason, "mismatch");
  assert.equal(scheduler.snapshot().seq, seq);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "b:c");
});

test("round-trips colon and unicode event identities through snapshot JSON", () => {
  const subtaskId = "任务:甲";
  const attemptId = "第1次:🙂";
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{
    subtaskId,
    attemptId,
    title: "标题:甲",
    writeFiles: ["src/任务.ts"],
  }]);
  const finished = scheduler.finish({
    subtaskId,
    attemptId,
    outcome: "completed",
    detail: "明细:完成",
  });
  const eventId = buildLoopPlusFinishEventId(subtaskId, attemptId);
  assert.equal(finished.eventId, eventId);
  assert.equal(eventId.startsWith("loop-plus-finish:"), false);

  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())),
  });
  assert.deepEqual(restored.snapshot(), scheduler.snapshot());
  assert.equal(restored.snapshot().currentReview?.eventId, eventId);
  assert.equal(restored.submitReview(eventId).ok, true);
  assert.equal(restored.snapshot().currentReview, null);
});

test("rejects unpublished ambiguous event ids instead of remapping the confirmation", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "a:b", attemptId: "c", writeFiles: ["src/left.ts"] }]);
  scheduler.finish({ subtaskId: "a:b", attemptId: "c", outcome: "completed" });
  const ambiguous = scheduler.snapshot();
  assert.ok(ambiguous.currentReview);
  ambiguous.currentReview.eventId = "loop-plus-finish:a:b:c";
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: ambiguous }),
    /Invalid Loop\+ scheduler snapshot: currentReview/,
  );

  const otherTuple = scheduler.snapshot();
  assert.ok(otherTuple.currentReview);
  otherTuple.currentReview.subtaskId = "a";
  otherTuple.currentReview.attemptId = "b:c";
  otherTuple.currentReview.eventId = "loop-plus-finish:a:b:c";
  const seen = otherTuple.seenAttempts.find((item) => item.attemptId === "c");
  assert.ok(seen);
  seen.subtaskId = "a";
  seen.attemptId = "b:c";
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: otherTuple }),
    /Invalid Loop\+ scheduler snapshot: currentReview/,
  );
  assert.equal(scheduler.snapshot().currentReview?.subtaskId, "a:b");
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "c");
});

test("parent stop rejects a current review before it can be claimed or confirmed", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  const finished = scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  assert.equal(finished.wake, true);
  assert.equal(finished.view.currentReview?.attemptId, "alpha-1");
  const wakeSeq = finished.view.wakeSeq;

  scheduler.stopParent();
  const claim = scheduler.claimNextReview();
  assert.equal(claim.ok, false);
  assert.equal(claim.reason, "parent_stopped");
  assert.equal(claim.item, null);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");

  const seq = scheduler.snapshot().seq;
  const late = scheduler.submitReview(reviewEvent("alpha"));
  assert.equal(late.ok, false);
  assert.equal(late.reason, "parent_stopped");
  assert.equal(late.followUp, "stopped");
  assert.equal(scheduler.snapshot().seq, seq);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");
  assert.equal(scheduler.snapshot().reviewQueue.length, 0);

  const sibling = scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "stopped" });
  assert.equal(sibling.applied, true);
  assert.equal(sibling.wake, false);
  assert.deepEqual(sibling.started, []);
  assert.equal(sibling.view.wakeSeq, wakeSeq);
  assert.deepEqual(attemptIds(sibling.view.running), []);
  assert.deepEqual(attemptIds(sibling.view.reviewQueue), ["beta-1"]);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");
  assert.equal(scheduler.claimNextReview().reason, "parent_stopped");
});

test("parent stop after a claim still rejects the held review and a late confirmation", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha"), spec("beta", ["src/beta.ts"])]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  assert.equal(scheduler.claimNextReview().reason, "already_held");
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);

  scheduler.stopParent();
  const claim = scheduler.claimNextReview();
  assert.equal(claim.ok, false);
  assert.equal(claim.reason, "parent_stopped");
  assert.equal(claim.item, null);
  const seq = scheduler.snapshot().seq;
  const late = scheduler.submitReview(reviewEvent("alpha"));
  assert.equal(late.ok, false);
  assert.equal(late.reason, "parent_stopped");
  assert.equal(scheduler.snapshot().seq, seq);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);
  assert.deepEqual(attemptIds(scheduler.snapshot().pending), []);
});

test("resumeParent keeps queued reviews and does not relaunch old running attempts", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([
    spec("alpha"),
    spec("beta"),
    spec("gamma", ["src/beta.ts"]),
  ]);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["alpha-1", "beta-1"]);
  assert.deepEqual(attemptIds(scheduler.snapshot().pending), ["gamma-1"]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.stopParent();

  const blocked = scheduler.resumeParent();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "running_outstanding");
  assert.deepEqual(blocked.started, []);
  assert.equal(blocked.wake, false);
  assert.equal(scheduler.snapshot().parentStopped, true);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);
  assert.equal(scheduler.snapshot().currentReview?.attemptId, "alpha-1");

  const stoppedBeta = scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "stopped" });
  assert.equal(stoppedBeta.wake, false);
  assert.deepEqual(stoppedBeta.started, []);
  const seenBefore = scheduler.snapshot().seenAttempts.map((item) => `${item.subtaskId}:${item.attemptId}:${item.disposition}`);
  const resumed = scheduler.resumeParent();
  assert.equal(resumed.ok, true);
  assert.equal(resumed.reason, "resumed");
  assert.deepEqual(attemptIds(resumed.started), ["gamma-1"]);
  assert.equal(resumed.wake, true);
  assert.equal(resumed.view.wake, true);
  assert.equal(resumed.view.currentReview, null);
  assert.deepEqual(attemptIds(resumed.view.reviewQueue), ["alpha-1", "beta-1"]);
  assert.deepEqual(attemptIds(resumed.view.running), ["gamma-1"]);
  assert.deepEqual(attemptIds(resumed.view.pending), []);
  assert.equal(resumed.view.phase, "review_ready");
  assert.deepEqual(
    scheduler.snapshot().seenAttempts.map((item) => `${item.subtaskId}:${item.attemptId}:${item.disposition}`),
    seenBefore,
  );
  assert.equal(scheduler.claimNextReview().item?.attemptId, "alpha-1");
  assert.deepEqual(attemptIds(scheduler.snapshot().reviewQueue), ["beta-1"]);

  const wakeSeq = scheduler.snapshot().wakeSeq;
  const running = attemptIds(scheduler.snapshot().running);
  const again = scheduler.resumeParent();
  assert.equal(again.ok, false);
  assert.equal(again.reason, "not_stopped");
  assert.deepEqual(again.started, []);
  assert.equal(scheduler.snapshot().wakeSeq, wakeSeq);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), running);

  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())),
  });
  assert.equal(restored.snapshot().parentStopped, false);
  assert.equal(restored.resumeParent().reason, "not_stopped");
});

test("resumeParent refuses a completed scheduler and a restored stopped snapshot stays stopped", () => {
  const stopped = createLoopPlusScheduler({ maxConcurrency: 1 });
  stopped.dispatch([spec("alpha"), spec("beta")]);
  stopped.stopParent();
  stopped.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "stopped" });
  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(stopped.snapshot())),
  });
  assert.equal(restored.snapshot().phase, "stopped");
  assert.equal(restored.snapshot().parentStopped, true);
  assert.deepEqual(attemptIds(restored.snapshot().running), []);
  assert.deepEqual(attemptIds(restored.snapshot().pending), ["beta-1"]);
  assert.deepEqual(attemptIds(restored.snapshot().reviewQueue), ["alpha-1"]);
  assert.equal(restored.claimNextReview().reason, "parent_stopped");

  const finished = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(finished.complete().ok, true);
  const seq = finished.snapshot().seq;
  const resumed = finished.resumeParent();
  assert.equal(resumed.ok, false);
  assert.equal(resumed.reason, "completed");
  assert.deepEqual(resumed.started, []);
  assert.equal(resumed.wake, false);
  assert.equal(finished.snapshot().phase, "completed");
  assert.equal(finished.snapshot().seq, seq);
});

test("rejects snapshots that violate dispatch invariants instead of repairing them", () => {
  const crowded = createLoopPlusScheduler({ maxConcurrency: 2 });
  crowded.dispatch([spec("alpha"), spec("beta")]);
  const overCapacity = crowded.snapshot();
  overCapacity.maxConcurrency = 1;
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: overCapacity }),
    /Invalid Loop\+ scheduler snapshot: maxConcurrency/,
  );
  assert.equal(crowded.snapshot().phase, "waiting");
  assert.deepEqual(attemptIds(crowded.snapshot().running), ["alpha-1", "beta-1"]);

  const conflicting = createLoopPlusScheduler({ maxConcurrency: 2 });
  conflicting.dispatch([spec("alpha", ["src/shared.ts"]), spec("beta", ["src/other.ts"])]);
  const overlapped = conflicting.snapshot();
  const beta = overlapped.running.find((item) => item.attemptId === "beta-1");
  assert.ok(beta);
  beta.writeFiles = ["src/shared.ts"];
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: overlapped }),
    /Invalid Loop\+ scheduler snapshot: running/,
  );

  const active = createLoopPlusScheduler({ maxConcurrency: 1 });
  active.dispatch([spec("alpha")]);
  active.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  const duplicateSubtask = active.snapshot();
  duplicateSubtask.reviewQueue.push({
    eventId: reviewEvent("alpha", "alpha-2"),
    subtaskId: "alpha",
    attemptId: "alpha-2",
    outcome: "failed",
    detail: null,
  });
  duplicateSubtask.seenAttempts.push({
    subtaskId: "alpha",
    attemptId: "alpha-2",
    disposition: "finished",
  });
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: duplicateSubtask }),
    /Invalid Loop\+ scheduler snapshot: active_subtask/,
  );
  assert.equal(active.snapshot().phase, "reviewing");
  assert.equal(active.snapshot().currentReview?.attemptId, "alpha-1");
  assert.equal(active.snapshot().reviewQueue.length, 0);
});

test("returns an unstarted reservation to pending and promotes that same attempt once", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([
    spec("alpha"),
    spec("beta"),
    spec("gamma", ["src/beta.ts"]),
  ]);
  const finished = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "completed",
    detail: "alpha done",
  });
  assert.equal(finished.applied, true);
  assert.deepEqual(attemptIds(finished.started), ["beta-1"]);
  assert.equal(finished.started[0]?.state, "running");
  const seen = scheduler.snapshot().seenAttempts.map((item) => `${item.subtaskId}:${item.attemptId}:${item.disposition}`);
  const wakeSeq = scheduler.snapshot().wakeSeq;
  const eventId = scheduler.snapshot().currentReview?.eventId;
  const released = scheduler.releaseUnstarted(["beta-1", "beta-1", "missing", "alpha-1"]);
  assert.deepEqual(attemptIds(released.released), ["beta-1"]);
  assert.equal(released.released[0]?.state, "pending");
  assert.deepEqual(attemptIds(scheduler.snapshot().running), []);
  assert.deepEqual(attemptIds(scheduler.snapshot().pending), ["beta-1", "gamma-1"]);
  assert.equal(scheduler.snapshot().parentStopped, false);
  assert.equal(scheduler.snapshot().currentReview?.eventId, eventId);
  assert.equal(scheduler.snapshot().currentReview?.detail, "alpha done");
  assert.equal(scheduler.snapshot().wakeSeq, wakeSeq);
  assert.deepEqual(
    scheduler.snapshot().seenAttempts.map((item) => `${item.subtaskId}:${item.attemptId}:${item.disposition}`),
    seen,
  );
  const seq = scheduler.snapshot().seq;
  const again = scheduler.releaseUnstarted(["beta-1"]);
  assert.deepEqual(again.released, []);
  assert.equal(scheduler.snapshot().seq, seq);

  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())),
  });
  assert.deepEqual(attemptIds(restored.snapshot().pending), ["beta-1", "gamma-1"]);
  assert.equal(restored.snapshot().currentReview?.attemptId, "alpha-1");
  const promoted = restored.promotePending();
  assert.deepEqual(attemptIds(promoted.started), ["beta-1"]);
  assert.equal(promoted.started[0]?.state, "running");
  assert.deepEqual(attemptIds(restored.snapshot().running), ["beta-1"]);
  assert.deepEqual(attemptIds(restored.snapshot().pending), ["gamma-1"]);
  const twice = restored.promotePending();
  assert.deepEqual(twice.started, []);
  assert.deepEqual(attemptIds(restored.snapshot().running), ["beta-1"]);
  assert.equal(restored.snapshot().wakeSeq, wakeSeq);
});

test("parent stop keeps release and promote from bypassing the stop gate", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.stopParent();
  const seq = scheduler.snapshot().seq;
  const seen = scheduler.snapshot().seenAttempts.map((item) => `${item.subtaskId}:${item.attemptId}:${item.disposition}`);
  const released = scheduler.releaseUnstarted(["beta-1"]);
  assert.deepEqual(released.released, []);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);
  assert.deepEqual(attemptIds(scheduler.snapshot().pending), []);
  assert.equal(scheduler.snapshot().parentStopped, true);
  const promoted = scheduler.promotePending();
  assert.deepEqual(promoted.started, []);
  assert.equal(scheduler.snapshot().seq, seq);
  assert.equal(scheduler.snapshot().parentStopped, true);
  assert.deepEqual(
    scheduler.snapshot().seenAttempts.map((item) => `${item.subtaskId}:${item.attemptId}:${item.disposition}`),
    seen,
  );
  assert.equal(scheduler.resumeParent().reason, "running_outstanding");
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);
});

test("queues user speech separately from reviews and still loads snapshots without the field", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha")]);
  assert.equal(scheduler.enqueueUserMessage("   ").queued, false);
  const first = scheduler.enqueueUserMessage("  first message  ");
  const second = scheduler.enqueueUserMessage("second message");
  assert.equal(first.queued, true);
  assert.equal(second.depth, 2);
  assert.deepEqual(scheduler.snapshot().userMessageQueue, ["first message", "second message"]);
  assert.equal(scheduler.snapshot().currentReview, null);
  assert.deepEqual(scheduler.snapshot().reviewQueue, []);
  assert.deepEqual(scheduler.getCompletionBlockers(), ["running", "user_messages"]);
  assert.equal(scheduler.complete().ok, false);

  const acked = scheduler.ackUserMessages(1);
  assert.deepEqual(acked.acked, ["first message"]);
  assert.deepEqual(scheduler.snapshot().userMessageQueue, ["second message"]);
  assert.deepEqual(scheduler.ackUserMessages(0).acked, []);

  scheduler.stopParent();
  assert.equal(scheduler.enqueueUserMessage("late").queued, false);
  assert.deepEqual(scheduler.snapshot().userMessageQueue, ["second message"]);

  const legacy = JSON.parse(JSON.stringify(scheduler.snapshot())) as { userMessageQueue?: string[] };
  delete legacy.userMessageQueue;
  const restored = createLoopPlusScheduler({ snapshot: legacy });
  assert.deepEqual(restored.snapshot().userMessageQueue, []);

  const invalid = scheduler.snapshot();
  invalid.userMessageQueue = [" padded "];
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: invalid }),
    /Invalid Loop\+ scheduler snapshot: userMessageQueue/,
  );
});

test("keeps the execution outcome after review and still loads a legacy attempt without one", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha")]);
  const finished = scheduler.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "stopped",
  });
  assert.equal(finished.applied, true);
  assert.equal(scheduler.snapshot().seenAttempts[0]?.outcome, "stopped");
  assert.equal(scheduler.snapshot().seenAttempts[0]?.disposition, "finished");
  assert.equal(scheduler.submitReview(reviewEvent("alpha")).ok, true);
  assert.equal(scheduler.snapshot().seenAttempts[0]?.disposition, "reviewed");
  assert.equal(scheduler.snapshot().seenAttempts[0]?.outcome, "stopped");

  const legacy = scheduler.snapshot();
  delete legacy.seenAttempts[0]?.outcome;
  const restored = createLoopPlusScheduler({ snapshot: legacy });
  assert.equal(restored.snapshot().seenAttempts[0]?.disposition, "reviewed");
  assert.equal(restored.snapshot().seenAttempts[0]?.outcome, undefined);

  const invalid = scheduler.snapshot();
  (invalid.seenAttempts[0] as { outcome?: string }).outcome = "nope";
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: invalid }),
    /Invalid Loop\+ scheduler snapshot: seenAttempts\[0\]/,
  );

  const running = createLoopPlusScheduler({ maxConcurrency: 1 });
  running.dispatch([spec("beta")]);
  const open = running.snapshot();
  open.seenAttempts[0]!.outcome = "completed";
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: open }),
    /Invalid Loop\+ scheduler snapshot: seenAttempts\[0\]/,
  );
});

test("records each review verdict without failing the successful siblings", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([spec("alpha"), spec("beta"), spec("gamma")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "failed" });
  scheduler = freezeQueuedReviewsAsV1(scheduler);
  const batch = [reviewEvent("alpha"), reviewEvent("beta"), reviewEvent("gamma")];
  const before = scheduler.snapshot();
  assert.equal(scheduler.submitReviewBatch(batch, [
    { eventId: reviewEvent("beta"), acceptance: "failed" },
    { eventId: reviewEvent("alpha"), acceptance: "passed" },
    { eventId: reviewEvent("gamma"), acceptance: "passed" },
  ]).reason, "invalid_event");
  assert.deepEqual(scheduler.snapshot().seenAttempts.map((item) => item.disposition), before.seenAttempts.map((item) => item.disposition));

  assert.equal(scheduler.submitReviewBatch(batch, [
    { eventId: reviewEvent("alpha"), acceptance: "passed" },
    { eventId: reviewEvent("beta"), acceptance: "failed" },
    { eventId: reviewEvent("gamma"), acceptance: "passed" },
  ]).ok, true);
  const seen = (attemptId: string) => scheduler.snapshot().seenAttempts.find((item) => item.attemptId === attemptId);
  assert.equal(seen("alpha-1")?.outcome, "completed");
  assert.equal(seen("alpha-1")?.acceptance, "passed");
  assert.equal(seen("beta-1")?.outcome, "completed");
  assert.equal(seen("beta-1")?.acceptance, "failed");
  assert.equal(seen("gamma-1")?.outcome, "failed");
  assert.equal(seen("gamma-1")?.acceptance, "failed");
});

test("records repair acceptance as failed and keeps a clean accept passed", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "beta", attemptId: "beta-1", outcome: "failed" });
  scheduler = freezeQueuedReviewsAsV1(scheduler);
  const batch = [reviewEvent("alpha"), reviewEvent("beta")];
  assert.equal(scheduler.submitReviewBatch(batch, "failed").ok, true);
  const alpha = scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "alpha-1");
  const beta = scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "beta-1");
  assert.equal(alpha?.disposition, "reviewed");
  assert.equal(alpha?.outcome, "completed");
  assert.equal(alpha?.acceptance, "failed");
  assert.equal(beta?.outcome, "failed");
  assert.equal(beta?.acceptance, "failed");
  assert.equal(scheduler.submitReviewBatch(batch, "passed").ok, true);
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "alpha-1")?.acceptance, "failed");

  let passed = createLoopPlusScheduler({ maxConcurrency: 1 });
  passed.dispatch([spec("gamma")]);
  passed.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "completed" });
  passed = freezeQueuedReviewsAsV1(passed);
  assert.equal(passed.submitReviewBatch([reviewEvent("gamma")], "passed").ok, true);
  assert.equal(passed.snapshot().seenAttempts[0]?.acceptance, "passed");

  let stopped = createLoopPlusScheduler({ maxConcurrency: 1 });
  stopped.dispatch([spec("delta")]);
  stopped.finish({ subtaskId: "delta", attemptId: "delta-1", outcome: "stopped" });
  stopped = freezeQueuedReviewsAsV1(stopped);
  assert.equal(stopped.submitReviewBatch([reviewEvent("delta")], "passed").ok, true);
  assert.equal(stopped.snapshot().seenAttempts[0]?.outcome, "stopped");
  assert.equal(stopped.snapshot().seenAttempts[0]?.acceptance, "failed");

  const plain = createLoopPlusScheduler({ maxConcurrency: 1 });
  plain.dispatch([spec("epsilon")]);
  plain.finish({ subtaskId: "epsilon", attemptId: "epsilon-1", outcome: "completed" });
  assert.equal(plain.submitReview(reviewEvent("epsilon")).ok, true);
  assert.equal(plain.snapshot().seenAttempts[0]?.acceptance, undefined);

  const restored = createLoopPlusScheduler({
    snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())),
  });
  assert.equal(restored.snapshot().seenAttempts.find((item) => item.attemptId === "alpha-1")?.acceptance, "failed");

  const invalid = passed.snapshot();
  (invalid.seenAttempts[0] as { acceptance?: string }).acceptance = "maybe";
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: invalid }),
    /Invalid Loop\+ scheduler snapshot: seenAttempts\[0\]/,
  );

  const open = createLoopPlusScheduler({ maxConcurrency: 1 });
  open.dispatch([spec("zeta")]);
  const openSnapshot = open.snapshot();
  openSnapshot.seenAttempts[0]!.acceptance = "failed";
  assert.throws(
    () => createLoopPlusScheduler({ snapshot: openSnapshot }),
    /Invalid Loop\+ scheduler snapshot: seenAttempts\[0\]/,
  );
});

test("failed review cannot opt out of automatic repair and persists its guidance", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler = freezeQueuedReviewsAsV1(scheduler);
  const review = scheduler.snapshot().currentReview;
  assert.ok(review);
  assert.equal(scheduler.submitReviewBatch([review.eventId], [{
    eventId: review.eventId,
    acceptance: "failed",
    noRepairReason: "旧逻辑不得免除返工",
  }]).ok, false);
  assert.equal(scheduler.snapshot().currentReview?.eventId, review.eventId);
  assert.equal(scheduler.submitReviewBatch([review.eventId], [{
    eventId: review.eventId,
    acceptance: "failed",
    repairGuidance: "修复失败检查指出的问题并运行针对性复验。",
  }]).ok, true);
  const seen = scheduler.snapshot().seenAttempts[0];
  assert.equal(seen?.acceptance, "failed");
  assert.equal(seen?.repairGuidance, "修复失败检查指出的问题并运行针对性复验。");
  assert.equal(seen?.repairRequired, true);
  assert.equal(seen?.disposition, "reviewed");
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() }).snapshot().seenAttempts[0];
  assert.equal(restored?.repairGuidance, seen?.repairGuidance);
  assert.equal(restored?.repairRequired, true);
});

test("discard targets the offered waiting repair and preserves its failed verdict across recovery", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha")]);
  scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  scheduler = freezeQueuedReviewsAsV1(scheduler);
  const eventId = scheduler.snapshot().currentReview!.eventId;
  assert.ok(scheduler.submitReviewBatch([eventId], [{ eventId, acceptance: "failed",
    reason: "缺少接口字段", repairGuidance: "补齐字段", reviewReport: "接口核对结果" }]).ok);
  const snapshot = scheduler.snapshot();
  snapshot.seenAttempts[0].repairDispatch = "main";
  scheduler = createLoopPlusScheduler({ snapshot });
  const close = { subtaskId: "alpha", action: "close" as const, waitingRepair: { attemptId: "alpha-1", reason: "旧接口已退役" } };
  assert.equal(scheduler.applyControls([{ ...close, waitingRepair: { ...close.waitingRepair, reason: " " } }]).ok, false);
  assert.equal(scheduler.applyControls([close, { subtaskId: "missing", action: "close" }]).ok, false);
  assert.ok(scheduler.applyControls([close], { dryRun: true }).ok);
  assert.deepEqual(scheduler.snapshot(), snapshot);
  const dispatched = createLoopPlusScheduler({ snapshot });
  dispatched.dispatch([{ ...spec("alpha"), attemptId: "alpha-2" }]);
  assert.equal(dispatched.applyControls([close]).ok, false);
  assert.deepEqual(attemptIds(dispatched.snapshot().running), ["alpha-2"]);

  assert.ok(scheduler.applyControls([close]).ok);
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  const { repairRequired, repairDispatch, ...review } = snapshot.seenAttempts[0];
  assert.deepEqual(restored.snapshot().seenAttempts, [{ ...review, repairDiscardReason: close.waitingRepair.reason }]);
  assert.deepEqual(restored.getCompletionBlockers(), []);
  assert.equal(restored.applyControls([close]).ok, false);
  restored.dispatch([{ ...spec("beta"), dependsOn: ["alpha"] }]);
  assert.deepEqual(restored.getDependencyBlocks().map(item => item.reason), ["closed"]);
});

test("close frees a concurrency slot and does not create an acceptance event", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["alpha-1"]);
  assert.deepEqual(attemptIds(scheduler.snapshot().pending), ["beta-1"]);

  const closed = scheduler.applyControls([{ subtaskId: "alpha", action: "close" }]);
  assert.equal(closed.ok, true);
  assert.equal(closed.reason, "applied");
  assert.deepEqual(attemptIds(closed.closed), ["alpha-1"]);
  assert.deepEqual(attemptIds(closed.started), ["beta-1"]);
  assert.deepEqual(attemptIds(scheduler.snapshot().running), ["beta-1"]);
  assert.deepEqual(scheduler.snapshot().pending, []);
  assert.deepEqual(scheduler.snapshot().reviewQueue, []);
  assert.equal(scheduler.snapshot().currentReview, null);
  const alpha = scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "alpha-1");
  assert.equal(alpha?.disposition, "closed");
  assert.equal(alpha?.outcome, "stopped");
  assert.equal(scheduler.snapshot().seenAttempts.some((item) => item.disposition === "reviewed"), false);

  const stale = scheduler.finish({ subtaskId: "alpha", attemptId: "alpha-1", outcome: "completed" });
  assert.equal(stale.applied, false);
  assert.equal(stale.reason, "duplicate");
  assert.deepEqual(scheduler.snapshot().reviewQueue, []);

  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.deepEqual(restored.snapshot(), scheduler.snapshot());
  assert.equal(restored.finish({
    subtaskId: "alpha",
    attemptId: "alpha-1",
    outcome: "stopped",
  }).applied, false);
});

test("reprompt replaces the open attempt and a conflicting dry run leaves the snapshot unchanged", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([spec("alpha", ["src/shared.ts"]), spec("beta", ["src/beta.ts"])]);
  const beforeConflict = scheduler.snapshot();
  const dryRun = scheduler.applyControls([{
    subtaskId: "beta",
    action: "reprompt",
    replacement: {
      subtaskId: "beta",
      attemptId: "beta-2",
      title: "beta",
      writeFiles: ["src/shared.ts"],
    },
  }], { dryRun: true });
  assert.equal(dryRun.ok, false);
  assert.equal(dryRun.reason, "conflict");
  assert.equal(dryRun.block?.otherSubtaskId, "alpha");
  assert.deepEqual(dryRun.closed, []);
  assert.deepEqual(scheduler.snapshot(), beforeConflict);
  const rejected = scheduler.applyControls([{
    subtaskId: "beta",
    action: "reprompt",
    replacement: {
      subtaskId: "beta",
      attemptId: "beta-2",
      title: "beta",
      writeFiles: ["src/shared.ts"],
    },
  }]);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, "conflict");
  assert.deepEqual(scheduler.snapshot(), beforeConflict);

  const replaced = scheduler.applyControls([
    { subtaskId: "alpha", action: "close" },
    {
      subtaskId: "beta",
      action: "reprompt",
      replacement: {
        subtaskId: "beta",
        attemptId: "beta-2",
        title: "beta",
        writeFiles: ["src/shared.ts"],
      },
    },
  ]);
  assert.equal(replaced.ok, true);
  assert.deepEqual(attemptIds(replaced.closed), ["alpha-1", "beta-1"]);
  assert.deepEqual(attemptIds(replaced.started), ["beta-2"]);
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "beta-1")?.disposition, "closed");
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "beta-2")?.disposition, "open");
  assert.equal(scheduler.finish({
    subtaskId: "beta",
    attemptId: "beta-1",
    outcome: "completed",
  }).reason, "stale_attempt");
  assert.deepEqual(scheduler.snapshot().reviewQueue, []);

  const held = createLoopPlusScheduler({ maxConcurrency: 1 });
  held.dispatch([spec("gamma")]);
  held.finish({ subtaskId: "gamma", attemptId: "gamma-1", outcome: "completed" });
  const beforeHeld = held.snapshot();
  const notOpen = held.applyControls([{ subtaskId: "gamma", action: "close" }]);
  assert.equal(notOpen.ok, false);
  assert.equal(notOpen.reason, "not_open");
  assert.deepEqual(held.snapshot(), beforeHeld);
});

test("撤销验收持久保存原因、保持批次顺序且不放行依赖", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([spec("old"), spec("keep"), { ...spec("next"), dependsOn: ["old"] }]);
  scheduler.finish({ subtaskId: "old", attemptId: "old-1", outcome: "failed" });
  scheduler.finish({ subtaskId: "keep", attemptId: "keep-1", outcome: "completed" });
  const ids = scheduler.prepareReviewBatch(4).items.map((item) => item.eventId);
  const before = scheduler.snapshot();
  assert.equal(scheduler.submitReviewBatch(ids, [
    { eventId: ids[1], acceptance: "passed" },
    { eventId: ids[0], acceptance: "cancelled", reason: "需求已取消" },
  ]).ok, false);
  for (const reason of [undefined, " "]) {
    assert.equal(scheduler.submitReviewBatch(ids, [
      { eventId: ids[0], acceptance: "cancelled", reason },
      { eventId: ids[1], acceptance: "passed" },
    ]).ok, false);
    assert.deepEqual(scheduler.snapshot(), before);
  }
  const reason = "最新确认的需求已不再包含这次交付。".repeat(5);
  const verdicts = [
    { eventId: ids[0], acceptance: "cancelled" as const, acceptancePolicyVersion: 6 as const, reason },
    { eventId: ids[1], acceptance: "passed" as const, acceptancePolicyVersion: 6 as const,
      checks: loopPlusAcceptanceChecksFixture(), acceptancePlanResults: [], expectedAcceptancePlanKeys: [] },
  ];
  assert.equal(scheduler.submitReviewBatch(ids, verdicts).ok, true);
  assert.equal(scheduler.wait().view.visibleReviewCount, 0);
  assert.equal(scheduler.promotePending().started.length, 0);
  assert.equal(scheduler.wait().view.dependencyBlocks?.[0].reason, "closed");
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  const old = restored.snapshot().seenAttempts.find((item) => item.subtaskId === "old");
  assert.equal(old?.acceptance, "cancelled");
  assert.equal(old?.acceptanceReason, reason);
  assert.equal(old?.outcome, "failed");
  assert.equal(restored.complete().ok, false);
  const settled = restored.snapshot();
  assert.equal(restored.submitReviewBatch(ids, verdicts).ok, true);
  assert.deepEqual(restored.snapshot(), settled);
  const invalid = restored.snapshot();
  delete invalid.seenAttempts.find((item) => item.subtaskId === "old")!.acceptanceReason;
  assert.throws(() => createLoopPlusScheduler({ snapshot: invalid }), /Invalid Loop\+ scheduler snapshot/);
  assert.equal(restored.applyControls([{ subtaskId: "next", action: "close" }]).ok, true);
  assert.equal(restored.complete().ok, true);
});

test("reprompt records the replaced attempt and still loads a snapshot without that link", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("alpha"), spec("beta")]);
  assert.equal(scheduler.applyControls([{ subtaskId: "beta", action: "close" }]).ok, true);
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "beta-1")?.replacesAttemptId, undefined);
  const replacement = (attemptId: string, writeFiles: string[]) => ({
    subtaskId: "alpha",
    attemptId,
    title: "alpha",
    writeFiles,
  });
  assert.equal(scheduler.applyControls([{
    subtaskId: "alpha",
    action: "reprompt",
    replacement: replacement("alpha-2", ["src/alpha-2.ts"]),
  }]).ok, true);
  assert.equal(scheduler.applyControls([{
    subtaskId: "alpha",
    action: "reprompt",
    replacement: replacement("alpha-3", ["src/alpha-3.ts"]),
  }]).ok, true);
  const seen = (attemptId: string) => scheduler.snapshot().seenAttempts.find((item) => item.attemptId === attemptId);
  assert.equal(seen("alpha-1")?.disposition, "closed");
  assert.equal(seen("alpha-1")?.replacesAttemptId, undefined);
  assert.equal(seen("alpha-2")?.replacesAttemptId, "alpha-1");
  assert.equal(seen("alpha-2")?.disposition, "closed");
  assert.equal(seen("alpha-3")?.replacesAttemptId, "alpha-2");
  assert.equal(seen("alpha-3")?.disposition, "open");
  const saved = JSON.parse(JSON.stringify(scheduler.snapshot()));
  assert.equal(createLoopPlusScheduler({ snapshot: saved }).snapshot().seenAttempts
    .find((item) => item.attemptId === "alpha-3")?.replacesAttemptId, "alpha-2");

  const legacy = JSON.parse(JSON.stringify(saved));
  delete legacy.seenAttempts.find((item: { attemptId: string }) => item.attemptId === "alpha-3").replacesAttemptId;
  assert.equal(createLoopPlusScheduler({ snapshot: legacy }).snapshot().seenAttempts
    .find((item) => item.attemptId === "alpha-3")?.replacesAttemptId, undefined);

  for (const sourceId of ["missing", "beta-1", "alpha-1", "alpha-3", " "]) {
    const invalid = JSON.parse(JSON.stringify(saved));
    invalid.seenAttempts.find((item: { attemptId: string }) => item.attemptId === "alpha-3").replacesAttemptId = sourceId;
    assert.throws(
      () => createLoopPlusScheduler({ snapshot: invalid }),
      /seenAttempts\[\d+\]\.replacesAttemptId/,
    );
  }
});

test("failed or stopped execution keeps reject, coerce, invalid submission, and persisted acceptance apart", () => {
  assert.deepEqual(classifyLoopPlusFailedExecutionAcceptance({
    stage: "apply_decision",
    stepKind: "review",
    decisionStatus: "completed",
    events: [{ outcome: "failed" }],
  }), { effect: "reject_decision", reasonCode: "state.review_batch.failed_cannot_pass" });
  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "apply_decision",
    stepKind: "review",
    decisionStatus: "accept",
    events: [{ outcome: "stopped", reviewAcceptance: "passed" }],
  }).effect, "reject_decision");
  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "apply_decision",
    stepKind: "review",
    decisionStatus: "accept",
    events: [{ outcome: "failed", reviewAcceptance: "failed" }],
  }).effect, "unchanged");

  const missingGuidance = classifyLoopPlusFailedExecutionAcceptance({
    stage: "submit_review",
    outcome: "stopped",
    declaredAcceptance: "failed",
    eventDetail: "lost-process",
    reviewReason: "报告原因",
  });
  assert.equal(missingGuidance.effect, "coerce_verdict");
  if (missingGuidance.effect !== "coerce_verdict") return;
  assert.equal(missingGuidance.verdictRepairGuidance, LOOP_PLUS_FAILED_EXECUTION_REPAIR_GUIDANCE);
  assert.equal(missingGuidance.reportRepairGuidance, "检查本任务实际产物，完成尚未交付的部分并运行针对性复验。");
  assert.equal(missingGuidance.reason, "lost-process，必须修复并复验。");
  assert.equal(missingGuidance.reportReason, "报告原因");
  assert.equal(missingGuidance.failureCheck, "tests");
  const current = classifyLoopPlusFailedExecutionAcceptance({ stage: "submit_review", policyVersion: 6,
    outcome: "failed", declaredAcceptance: "passed", eventDetail: "执行中断" });
  assert.ok(current.effect === "coerce_verdict");
  const failed = markLoopPlusExecutionCheckFailed(loopPlusAcceptanceChecksFixture()[0], current.failureDetail, current.failureCheck);
  assert.equal(failed.passed, false);
  assert.equal(failed.criteria?.[0].detail, "执行中断");
  assert.equal(missingGuidance.repairRequired, true);
  const keptGuidance = classifyLoopPlusFailedExecutionAcceptance({
    stage: "submit_review",
    outcome: "failed",
    declaredAcceptance: "passed",
    repairGuidance: "已有修复句",
    reportRepairGuidance: "报告修复句",
    reason: "已有原因",
    eventDetail: "detail",
  });
  assert.equal(keptGuidance.effect, "coerce_verdict");
  if (keptGuidance.effect !== "coerce_verdict") return;
  assert.equal(keptGuidance.verdictRepairGuidance, "已有修复句");
  assert.equal(keptGuidance.reportRepairGuidance, "报告修复句");
  assert.equal(keptGuidance.reason, "已有原因");
  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "submit_review",
    outcome: "failed",
    declaredAcceptance: "cancelled",
    eventDetail: "detail",
  }).effect, "unchanged");

  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "scheduler_submission",
    policyVersion: 2,
    bareBatchAcceptance: true,
    declaredAcceptance: "passed",
  }).effect, "invalid_submission");
  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "scheduler_submission",
    policyVersion: 2,
    outcome: "failed",
    declaredAcceptance: "passed",
    checksAllPassed: true,
  }).effect, "invalid_submission");
  assert.deepEqual(classifyLoopPlusFailedExecutionAcceptance({
    stage: "scheduler_submission",
    policyVersion: 1,
    bareBatchAcceptance: true,
    declaredAcceptance: "passed",
    outcome: "failed",
  }), {
    effect: "record",
    acceptance: "passed",
    promoteUnconfirmedToCompleted: false,
    dropRepairGuidance: false,
    repairRequired: false,
  });

  assert.deepEqual(classifyLoopPlusFailedExecutionAcceptance({
    stage: "persist",
    policyVersion: 2,
    checksAllPassed: false,
    declaredAcceptance: "passed",
    outcome: "stopped",
  }), {
    effect: "record",
    acceptance: "failed",
    promoteUnconfirmedToCompleted: false,
    dropRepairGuidance: false,
    repairRequired: true,
  });
  assert.deepEqual(classifyLoopPlusFailedExecutionAcceptance({
    stage: "persist",
    declaredAcceptance: "passed",
    outcome: "unconfirmed",
  }), {
    effect: "record",
    acceptance: "passed",
    promoteUnconfirmedToCompleted: true,
    dropRepairGuidance: false,
    repairRequired: false,
  });
  assert.deepEqual(classifyLoopPlusFailedExecutionAcceptance({
    stage: "decision_evidence",
    policyVersion: 2,
    outcome: "failed",
    declaredAcceptance: "passed",
    checksAllPassed: true,
  }), {
    effect: "record",
    acceptance: "failed",
    promoteUnconfirmedToCompleted: false,
    dropRepairGuidance: false,
    repairRequired: false,
  });
  assert.deepEqual(classifyLoopPlusFailedExecutionAcceptance({
    stage: "decision_evidence",
    policyVersion: 1,
    outcome: "failed",
    declaredAcceptance: "passed",
    checksAllPassed: true,
  }), {
    effect: "record",
    acceptance: "passed",
    promoteUnconfirmedToCompleted: false,
    dropRepairGuidance: false,
    repairRequired: false,
  });
  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "ready_completion",
    outcome: "stopped",
    declaredAcceptance: "passed",
  }).effect, "reject_decision");
  assert.equal(classifyLoopPlusFailedExecutionAcceptance({
    stage: "ready_completion",
    outcome: "completed",
    declaredAcceptance: "passed",
  }).effect, "record");

  const tests = markLoopPlusExecutionCheckFailed({ name: "tests", passed: true, detail: "ok", criteria: [{
    id: "explicit_verification", priority: "high", passed: true, detail: "ok",
  }] }, "lost-process", "tests");
  const contracts = markLoopPlusExecutionCheckFailed({ name: "contracts", passed: true, detail: "ok" }, "lost-process", "tests");
  assert.equal(tests.passed, false);
  assert.equal(tests.detail, "lost-process");
  assert.equal(tests.criteria?.[0]?.passed, false);
  assert.equal(contracts.passed, true);
  assert.equal(contracts.detail, "ok");

  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("open")]);
  scheduler.finish({ subtaskId: "open", attemptId: "open-1", outcome: "unconfirmed" });
  const eventId = scheduler.prepareReviewBatch(1).items[0]!.eventId;
  assert.equal(scheduler.submitReviewBatch([eventId], [{
    eventId,
    acceptance: "passed",
    acceptancePolicyVersion: 6,
    checks: loopPlusAcceptanceChecksFixture(),
    acceptancePlanResults: [],
    expectedAcceptancePlanKeys: [],
  }]).ok, true);
  assert.equal(scheduler.snapshot().seenAttempts[0]?.acceptance, "passed");
  assert.equal(scheduler.snapshot().seenAttempts[0]?.outcome, "completed");
  assert.equal(scheduler.complete().ok, true);
});


test("restored V4, V5 and new V6 work retain distinct checks after persistence", () => {
  let scheduler = schedulerWithMixedReviewPolicies(["old", "previous", "new"], { old: 4, previous: 5, new: 6 });
  for (const version of [4, 5, 6] as const) {
    const resumed = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
    const [event] = resumed.prepareReviewBatch(4).items;
    assert.equal(event.acceptancePolicyVersion, version);
    const checks = loopPlusAcceptanceChecksFixture({}, version);
    assert.equal(checks.length, version === 4 ? 3 : version === 5 ? 2 : 1);
    assert.equal(resumed.submitReviewBatch([event.eventId], [{ eventId: event.eventId,
      acceptance: "passed", acceptancePolicyVersion: version, checks,
      expectedAcceptancePlanKeys: [], acceptancePlanResults: [],
    }]).ok, true);
    scheduler = createLoopPlusScheduler({ snapshot: resumed.snapshot() });
  }
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() }).snapshot();
  assert.deepEqual(restored.seenAttempts.map(item => item.checks?.length), [3, 2, 1]);
});

test("restored V2 work and new V6 work submit independently with their original schemas", () => {
  const scheduler = schedulerWithMixedReviewPolicies(["old", "new"], { old: 2, new: 6 });
  const old = scheduler.prepareReviewBatch(4, true).items;
  assert.deepEqual(old.map(item => item.subtaskId), ["old"]);
  const resumed = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  const verdict = { eventId: old[0].eventId, acceptance: "passed" as const, acceptancePolicyVersion: 2 as const,
    acceptancePlanResults: [], expectedAcceptancePlanKeys: [] };
  assert.throws(() => resumed.submitReviewBatch([verdict.eventId], [{ ...verdict, checks: loopPlusAcceptanceChecksFixture() }]), /review.checks/u);
  assert.equal(resumed.submitReviewBatch([verdict.eventId], [{ ...verdict, checks: v2PassingChecks() }]).ok, true);
  const next = resumed.prepareReviewBatch(4).items[0];
  assert.equal(next.acceptancePolicyVersion, 6);
  assert.equal(resumed.submitReviewBatch([next.eventId], [{ ...verdict, eventId: next.eventId, acceptancePolicyVersion: 6,
    checks: loopPlusAcceptanceChecksFixture() }]).ok, true);
  const restored = createLoopPlusScheduler({ snapshot: resumed.snapshot() }).snapshot();
  assert.deepEqual(restored.seenAttempts.map(item => item.checks?.flatMap(check => check.criteria ?? []).length), [47, 1]);
});

test("two frozen review batches persist authorization and advance only in FIFO order", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (const id of ["pipeline-a", "pipeline-b", "pipeline-c"]) {
    scheduler.dispatch([spec(id)]);
    scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: "completed" });
  }
  scheduler = freezeQueuedReviewsAsV1(scheduler);
  const a = scheduler.prepareReviewBatch(1, true).items.map(item => item.eventId);
  const b = scheduler.prepareQueuedReviewBatch(1).items.map(item => item.eventId);
  assert.equal(scheduler.authorizeCloneReviewBatch(a), true);
  assert.equal(scheduler.authorizeCloneReviewBatch(b), true);
  assert.equal(scheduler.authorizeCloneReviewBatch([reviewEvent("pipeline-c")]), false);
  scheduler = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.deepEqual(scheduler.snapshot().authorizedCloneReviewBatches, [a, b]);
  assert.equal(scheduler.submitReviewBatch(b, "passed").ok, false);
  assert.equal(scheduler.submitReviewBatch(a, "passed").ok, true);
  assert.deepEqual(scheduler.snapshot().frozenCloneReviewEventIds, b);
  assert.equal(scheduler.snapshot().queuedCloneReviewEventIds, undefined);
  assert.deepEqual(scheduler.snapshot().authorizedCloneReviewBatches, [b]);
  assert.equal(scheduler.submitReviewBatch(b, "passed").ok, true);
  assert.deepEqual(scheduler.snapshot().reviewQueue.map(item => item.eventId), [reviewEvent("pipeline-c")]);
});

test("queued review skips dependencies on the held batch and reopens reservations after fallback", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (const id of ["pipeline-a", "pipeline-dependent", "pipeline-free"]) {
    scheduler.dispatch([{ ...spec(id), ...(id === "pipeline-dependent" ? { dependsOn: ["pipeline-a"] } : {}) }]);
    scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: "completed" });
  }
  scheduler = freezeQueuedReviewsAsV1(scheduler);
  const a = scheduler.prepareReviewBatch(1, true).items.map(item => item.eventId);
  const b = scheduler.prepareQueuedReviewBatch(9).items.map(item => item.eventId);
  assert.deepEqual(b, [reviewEvent("pipeline-free")]);
  scheduler.authorizeCloneReviewBatch(a);
  scheduler.authorizeCloneReviewBatch(b);
  scheduler.fallbackToMainReview(a);
  assert.equal(scheduler.snapshot().queuedCloneReviewEventIds, undefined);
  assert.equal(scheduler.snapshot().authorizedCloneReviewBatches, undefined);
  assert.equal(scheduler.snapshot().seenAttempts.filter(item => item.disposition === "finished").length, 3);
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: scheduler.snapshot() }));
});
