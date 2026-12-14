import test = require("node:test");
import assert = require("node:assert/strict");

import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "../../loopPlusAcceptancePlan";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION, deriveLoopPlusAcceptanceItemPassed, getLoopPlusDefaultAcceptanceCriteria } from "../../loopPlusAcceptancePolicy";

const event = (id: string, attempt = `${id}-1`) => buildLoopPlusFinishEventId(id, attempt);
const task = (subtaskId: string, attemptId = `${subtaskId}-1`, dependsOn?: string[], requiresAcceptance?: boolean) => ({
  subtaskId,
  attemptId,
  writeFiles: [`src/${subtaskId}.ts`],
  ...(dependsOn ? { dependsOn } : {}),
  ...(requiresAcceptance !== undefined ? { requiresAcceptance } : {}),
});

type RequestedReview = {
  eventId: string;
  acceptance: "passed" | "failed" | "cancelled";
  reason?: string;
  repairRequired?: true;
  repairParts?: import("../../loopPlusRepairAnalysis").LoopPlusRepairPart[];
};

function submit(
  scheduler: ReturnType<typeof createLoopPlusScheduler>,
  eventIds: readonly string[],
  requested: "passed" | "failed" | readonly RequestedReview[] = "passed",
  verifiedBatch?: Parameters<typeof scheduler.submitReviewBatch>[2],
) {
  const reviews: readonly RequestedReview[] = typeof requested === "string"
    ? eventIds.map((eventId) => ({ eventId, acceptance: requested as RequestedReview["acceptance"] }))
    : requested;
  const snapshot = scheduler.snapshot();
  const queue = [snapshot.currentReview, ...snapshot.reviewQueue].filter((item) => item !== null);
  const verdicts = reviews.map((review) => {
    if (review.acceptance === "cancelled") {
      return { ...review, reason: review.reason ?? "该交付不再需要验收。", acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION };
    }
    const event = queue.find((item) => item.eventId === review.eventId);
    const failedExecution = event?.outcome === "failed" || event?.outcome === "stopped";
    const failedCriterion = review.acceptance === "failed" && !failedExecution ? "required_delivery" : undefined;
    const checks = LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => {
      const criteria = getLoopPlusDefaultAcceptanceCriteria(name).map(({ id, priority }) => ({
        id,
        priority,
        passed: id !== failedCriterion,
        detail: `已核对 ${id} 条件证据。`,
      }));
      return { name, passed: deriveLoopPlusAcceptanceItemPassed(criteria), detail: "高优先级条件已核对。", criteria };
    });
    const effectiveFailure = failedExecution || failedCriterion !== undefined;
    return {
      ...review,
      acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
      acceptanceEvidenceVersion: 1 as const,
      checks,
      acceptancePlanResults: [],
      expectedAcceptancePlanKeys: [],
      ...(effectiveFailure ? { repairGuidance: "修复未通过的高优先级条件并复验。" } : {}),
    };
  });
  return scheduler.submitReviewBatch(eventIds, verdicts, verifiedBatch);
}

test("verified repairs start above the configured limit and restored ordinary work waits for real capacity", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  const repairs = ["a", "b", "c"];
  scheduler.dispatch(repairs.map(id => task(id)));
  for (const id of repairs) scheduler.finish({ ...task(id), outcome: "completed" });
  scheduler.updateMaxConcurrency(1);
  scheduler.dispatch([task("owner"), task("ordinary")]);
  const ids = scheduler.prepareReviewBatch(3, true).items.map(item => item.eventId);
  const failed = ids.map(eventId => ({ eventId, acceptance: "failed" as const, repairRequired: true as const }));
  assert.ok(submit(scheduler, ids, failed, { eventIds: ids }).ok);
  const started = scheduler.dispatch(repairs.map(id => task(id, id + "-2"))).started;
  assert.deepEqual(started.map(item => item.subtaskId), repairs);
  const snapshot = scheduler.snapshot();
  assert.equal(snapshot.maxConcurrency, 1);
  assert.equal(snapshot.running.length, 4);
  assert.deepEqual(snapshot.pending.map(item => item.subtaskId), ["ordinary"]);
  const restored = createLoopPlusScheduler({ snapshot });
  assert.ok(submit(restored, ids, failed, { eventIds: ids }).ok);
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.equal(restored.finish({ ...task("owner"), outcome: "completed" }).started.length, 0);
  for (const id of repairs.slice(0, -1)) assert.equal(restored.finish({ ...task(id, id + "-2"), outcome: "completed" }).started.length, 0);
  assert.deepEqual(restored.finish({ ...task("c", "c-2"), outcome: "completed" }).started.map(item => item.subtaskId), ["ordinary"]);
});

test("new work registered during ready reviews survives reload and starts after the last ready batch", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("a"), task("b")]);
  for (const id of ["a", "b"]) scheduler.finish({ ...task(id), outcome: "completed" });
  const first = scheduler.prepareReviewBatch(1, true).items[0];
  scheduler.dispatch([task("new")], { afterReadyReviews: true });
  assert.deepEqual(scheduler.snapshot().running, []);
  assert.ok(submit(scheduler, [first.eventId]).ok);
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.deepEqual(restored.promotePending().started, []);
  const next = restored.prepareReviewBatch(1, true).items[0];
  assert.ok(submit(restored, [next.eventId]).ok);
  assert.deepEqual(restored.promotePending().started.map(item => item.subtaskId), ["new"]);
});

test("a verified subset cannot consume a dependent ahead of its unresolved prerequisite", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([task("base")]);
  scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  assert.ok(submit(scheduler, [event("base")]).ok);
  scheduler.dispatch([task("child", "child-1", ["base"]), task("independent")]);
  scheduler.dispatch([task("base", "base-2")]);
  for (const [id, attemptId] of [["child", "child-1"], ["base", "base-2"], ["independent", "independent-1"]]) {
    scheduler.finish({ subtaskId: id, attemptId, outcome: "completed" });
  }
  scheduler.requeueCurrentReview();
  const ids = scheduler.prepareReviewBatch(9, true).items.map(item => item.eventId);
  const batch = { eventIds: ids };
  assert.equal(submit(scheduler, [event("child")], "passed", batch).ok, false);
  assert.equal(submit(scheduler, [event("independent")], "passed", { ...batch, eventIds: ids.slice(1) }).ok, false);
  assert.ok(submit(scheduler, [event("independent")], "passed", batch).ok);
  assert.deepEqual(scheduler.snapshot().frozenCloneReviewEventIds, [event("base", "base-2"), event("child")]);
});

test("accepts forward references in a batch and keeps dependency-blocked work pending while independent work fills capacity", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const result = scheduler.dispatch([
    task("tail", "tail-1", ["middle"]),
    task("free"),
    task("middle", "middle-1", ["root"]),
    task("root"),
  ]);
  assert.deepEqual(result.started.map((item) => item.subtaskId), ["free", "root"]);
  assert.deepEqual(result.view.pending.map((item) => item.subtaskId), ["tail", "middle"]);
  assert.deepEqual(scheduler.getDependencyBlocks().map((item) => [item.subtaskId, item.dependencyId, item.reason]), [
    ["tail", "middle", "execution_pending"],
    ["middle", "root", "execution_pending"],
  ]);
  const detached = scheduler.getDependencyBlocks();
  detached[0].dependencyId = "mutated";
  assert.equal(scheduler.getDependencyBlocks()[0]?.dependencyId, "middle");
});

test("promotes a diamond only after each prerequisite reaches its own success boundary", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([
    task("tip", "tip-1", ["left", "right"]),
    task("right", "right-1", ["base"]),
    task("base"),
    task("left", "left-1", ["base"]),
  ]);
  const base = scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  assert.deepEqual(base.started.map((item) => item.subtaskId), ["right", "left"]);
  const right = scheduler.finish({ subtaskId: "right", attemptId: "right-1", outcome: "completed" });
  assert.deepEqual(right.started, []);
  const left = scheduler.finish({ subtaskId: "left", attemptId: "left-1", outcome: "completed" });
  assert.deepEqual(left.started.map((item) => item.subtaskId), ["tip"]);
  scheduler.finish({ subtaskId: "tip", attemptId: "tip-1", outcome: "completed" });
  assert.deepEqual(scheduler.prepareReviewBatch(4).items.map((item) => item.subtaskId), ["base", "right", "left", "tip"]);
});

test("keeps dependents pending when their prerequisite is closed", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("closed"), task("waiting", "waiting-1", ["closed"])]);
  const result = scheduler.applyControls([{ subtaskId: "closed", action: "close" }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.started, []);
  assert.deepEqual(scheduler.getDependencyBlocks().map((item) => item.reason), ["closed"]);
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  assert.deepEqual(restored.promotePending().started, []);
  assert.equal(restored.dispatch([task("closed", "closed-2")]).started[0]?.subtaskId, "closed");
  assert.deepEqual(restored.getDependencyBlocks().map(item => [item.dependencyAttemptId, item.reason]), [["closed-2", "execution_pending"]]);
  assert.equal(restored.finish({ ...task("closed", "closed-2"), outcome: "completed" }).started[0]?.subtaskId, "waiting");
  assert.equal(restored.snapshot().seenAttempts.find(item => item.attemptId === "closed-1")?.disposition, "closed");
});

test("a real replacement must be registered before reprompting a pending successor and retains its other dependencies", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([task("A"), task("keep"), task("B", "B-1", ["A", "keep"])]);
  assert.ok(scheduler.applyControls([{ subtaskId: "A", action: "close" }]).ok);
  const replacement = { subtaskId: "B", action: "reprompt" as const, replacement: task("B", "B-2", ["replacement", "keep"]) };
  const before = scheduler.snapshot();
  assert.equal(scheduler.applyControls([replacement]).ok, false);
  assert.deepEqual(scheduler.snapshot(), before);
  assert.equal(scheduler.dispatch([task("replacement")]).started[0]?.subtaskId, "replacement");
  assert.ok(scheduler.applyControls([replacement]).ok);
  scheduler.finish({ ...task("replacement"), outcome: "completed" });
  assert.deepEqual(scheduler.snapshot().pending.find(item => item.subtaskId === "B")?.dependsOn, ["replacement", "keep"]);
  assert.equal(scheduler.getDependencyBlocks()[0]?.dependencyId, "keep");
  assert.equal(scheduler.finish({ ...task("keep"), outcome: "completed" }).started[0]?.subtaskId, "B");
});

test("department admission still requires successful review or explicit report acknowledgement", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4, requireAcceptedDependencies: true });
  scheduler.dispatch([task("reviewed"), task("reported", "reported-1", [], false), task("next", "next-1", ["reviewed", "reported"])]);
  scheduler.finish({ subtaskId: "reviewed", attemptId: "reviewed-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "reported", attemptId: "reported-1", outcome: "completed" });
  assert.equal(scheduler.snapshot().pending.some((item) => item.subtaskId === "next"), true);
  assert.deepEqual(scheduler.getDependencyBlocks().map((item) => item.reason), ["review_pending", "report_pending"]);
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.deepEqual(restored.getDependencyBlocks(), []);
  assert.deepEqual(restored.promotePending().started.map((item) => item.subtaskId), ["next"]);
  assert.equal(restored.snapshot().reportQueue?.length, 1);
  assert.equal(restored.snapshot().currentReview?.subtaskId, "reviewed");
  submit(scheduler, [event("reviewed")]);
  assert.equal(scheduler.acknowledgeReports([event("reported")]), true);
  assert.equal(scheduler.promotePending().started.some((item) => item.subtaskId === "next"), true);

  scheduler.finish({ subtaskId: "next", attemptId: "next-1", outcome: "completed" });
  submit(scheduler, [event("next")]);
  const repair = scheduler.dispatch([task("reviewed", "reviewed-2")]);
  assert.deepEqual(repair.started.map((item) => item.subtaskId), ["reviewed"]);
  scheduler.finish({ subtaskId: "reviewed", attemptId: "reviewed-2", outcome: "failed" });
  submit(scheduler, [event("reviewed", "reviewed-2")], "failed");
  scheduler.dispatch([task("after-failure", "after-failure-1", ["reviewed"])]);
  assert.equal(scheduler.getDependencyBlocks().some((item) => item.subtaskId === "after-failure" && item.reason === "failed"), true);
});

test("ordinary admission uses execution outcomes even after an acceptance verdict", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("source")]);
  scheduler.finish({ subtaskId: "source", attemptId: "source-1", outcome: "completed" });
  submit(scheduler, [event("source")], "failed");
  assert.deepEqual(scheduler.dispatch([task("successor", "successor-1", ["source"])]).started.map((item) => item.subtaskId), ["successor"]);
  scheduler.dispatch([task("source", "source-2")]);
  scheduler.finish({ subtaskId: "source", attemptId: "source-2", outcome: "stopped" });
  assert.deepEqual(scheduler.dispatch([task("waiting", "waiting-1", ["source"])]).started, []);
  assert.deepEqual(scheduler.getDependencyBlocks().map((item) => [item.dependencyAttemptId, item.reason]), [["source-2", "failed"]]);
});

test("a withdrawn completed delivery cannot admit new dependent work", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("source")]);
  scheduler.finish({ subtaskId: "source", attemptId: "source-1", outcome: "completed" });
  const eventId = event("source");
  assert.ok(submit(scheduler, [eventId], [{ eventId, acceptance: "cancelled" }]).ok);
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.deepEqual(restored.dispatch([task("successor", "successor-1", ["source"])]).started, []);
  assert.deepEqual(restored.getDependencyBlocks().map(item => item.reason), ["closed"]);
});

test("rejects unknown dependencies and cycles atomically without changing scheduler state", () => {
  for (const specs of [
    [task("known"), task("unknown", "unknown-1", ["missing"])],
    [task("a", "a-1", ["b"]), task("b", "b-1", ["a"])],
  ]) {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    const before = scheduler.snapshot();
    const result = scheduler.dispatch(specs);
    assert.equal(result.rejected.length, specs.length);
    assert.ok(result.rejected.every((item) => item.reason === "invalid_dependencies" && !!item.detail));
    assert.deepEqual(scheduler.snapshot(), before);
  }
});

test("failed review repair obligation survives rejected same-ID attempts and clears only on accepted repair", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("A")]);
  scheduler.finish({ subtaskId: "A", attemptId: "A-1", outcome: "completed" });
  const failedEvent = event("A", "A-1");
  assert.equal(submit(scheduler, [failedEvent], [{ eventId: failedEvent, acceptance: "failed", repairRequired: true }]).ok, true);
  const failedSnapshot = scheduler.snapshot();
  assert.equal(failedSnapshot.seenAttempts[0].repairRequired, true);
  assert.equal(scheduler.complete().ok, false);

  const rejectedRepair = scheduler.dispatch([
    task("A", "A-2", ["missing"]), task("independent", "independent-1"),
  ]);
  assert.deepEqual(rejectedRepair.rejected.map((item) => item.subtaskId), ["A"]);
  assert.deepEqual(rejectedRepair.decisions.map((item) => item.subtaskId), ["independent"]);
  assert.equal(scheduler.snapshot().seenAttempts[0].repairRequired, true);

  const reloaded = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())), maxConcurrency: 2 });
  const repaired = reloaded.dispatch([task("A", "A-3")]);
  assert.equal(repaired.rejected.length, 0);
  assert.equal(reloaded.snapshot().seenAttempts[0].repairRequired, undefined);
  assert.equal(reloaded.snapshot().running.concat(reloaded.snapshot().pending).some((item) => item.subtaskId === "A"), true);

  const legacy = JSON.parse(JSON.stringify(failedSnapshot)) as ReturnType<typeof scheduler.snapshot>;
  delete legacy.seenAttempts[0].repairRequired;
  const restoredLegacy = createLoopPlusScheduler({ snapshot: legacy });
  assert.equal(restoredLegacy.snapshot().seenAttempts[0].repairRequired, undefined);
});

test("preflights control replacements before closing attempts and keeps dry runs side-effect free", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("parent"), task("child", "child-1", ["parent"])]);
  const before = scheduler.snapshot();
  const bad = scheduler.applyControls([
    { subtaskId: "parent", action: "reprompt", replacement: task("parent", "parent-2", ["missing"]) },
  ]);
  assert.equal(bad.ok, false);
  assert.deepEqual(scheduler.snapshot(), before);
  const dry = scheduler.applyControls([
    { subtaskId: "parent", action: "reprompt", replacement: task("parent", "parent-2", []) },
  ], { dryRun: true });
  assert.equal(dry.ok, true);
  assert.deepEqual(scheduler.snapshot(), before);
});

test("persists dependencies, accepts legacy snapshots without them, and rejects inconsistent new snapshots", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([task("base"), task("child", "child-1", ["base"])]);
  const snapshot = scheduler.snapshot();
  assert.deepEqual(snapshot.pending[0]?.dependsOn, ["base"]);
  assert.deepEqual(snapshot.seenAttempts[1]?.dependsOn, ["base"]);
  const legacy = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  delete legacy.pending[0]?.dependsOn;
  delete legacy.seenAttempts[1]?.dependsOn;
  assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: legacy }));
  const mismatched = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  mismatched.seenAttempts[1]!.dependsOn = [];
  assert.throws(() => createLoopPlusScheduler({ snapshot: mismatched }), /dependsOn/);
  const unknown = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  unknown.pending[0]!.dependsOn = ["unknown"];
  unknown.seenAttempts[1]!.dependsOn = ["unknown"];
  assert.throws(() => createLoopPlusScheduler({ snapshot: unknown }), /dependsOn/);
});

test("orders a completed dependent behind the newest reprompted prerequisite", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("base"), task("child", "child-1", ["base"])]);
  scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  submit(scheduler, [event("base")]);
  scheduler.promotePending();

  scheduler.dispatch([task("base", "base-2")]);
  scheduler.finish({ subtaskId: "child", attemptId: "child-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "base", attemptId: "base-2", outcome: "completed" });

  const prepared = scheduler.prepareReviewBatch(4);
  assert.deepEqual(prepared.items.map((item) => item.attemptId), ["base-2", "child-1"]);
  assert.equal(prepared.view.currentReview?.attemptId, "base-2");
  assert.deepEqual(prepared.view.reviewQueue.map((item) => item.attemptId), ["child-1"]);
  assert.equal(prepared.dependencyBlocks.length, 0);
  const preparedSeq = prepared.view.seq;
  assert.equal(scheduler.prepareReviewBatch(4).view.seq, preparedSeq);
});

test("orders transitive chain reviews before each dependent's newest attempt", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([task("root")]);
  scheduler.finish({ subtaskId: "root", attemptId: "root-1", outcome: "completed" });
  submit(scheduler, [event("root")]);
  scheduler.promotePending();
  scheduler.dispatch([task("middle", "middle-1", ["root"])]);
  scheduler.finish({ subtaskId: "middle", attemptId: "middle-1", outcome: "completed" });
  submit(scheduler, [event("middle")]);
  scheduler.promotePending();
  scheduler.dispatch([task("leaf", "leaf-1", ["middle"])]);
  scheduler.dispatch([task("middle", "middle-2", ["root"])]);
  scheduler.dispatch([task("root", "root-2")]);
  scheduler.finish({ subtaskId: "leaf", attemptId: "leaf-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "middle", attemptId: "middle-2", outcome: "failed" });
  scheduler.finish({ subtaskId: "root", attemptId: "root-2", outcome: "completed" });

  const prepared = scheduler.prepareReviewBatch(3);
  assert.deepEqual(prepared.items.map((item) => item.attemptId), ["root-2", "middle-2", "leaf-1"]);
  assert.deepEqual(prepared.dependencyBlocks, []);
});

test("blocks only dependents of open or unacknowledged report prerequisites", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([task("base", "base-1", [], false)]);
  scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  assert.equal(scheduler.acknowledgeReports([event("base")]), true);
  scheduler.dispatch([task("child", "child-1", ["base"])]);
  scheduler.dispatch([task("base", "base-2", [], false)]);
  scheduler.dispatch([task("independent")]);
  scheduler.finish({ subtaskId: "child", attemptId: "child-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "independent", attemptId: "independent-1", outcome: "completed" });

  const open = scheduler.prepareReviewBatch(4);
  assert.deepEqual(open.items.map((item) => item.subtaskId), ["independent"]);
  assert.deepEqual(open.dependencyBlocks.map((block) => [block.subtaskId, block.reason]), [["child", "execution_pending"]]);
  open.dependencyBlocks[0]!.dependencyId = "mutated";
  assert.equal(scheduler.prepareReviewBatch(4).dependencyBlocks[0]?.dependencyId, "base");

  scheduler.finish({ subtaskId: "base", attemptId: "base-2", outcome: "completed" });
  const reportPending = scheduler.prepareReviewBatch(4);
  assert.deepEqual(reportPending.items.map((item) => item.subtaskId), ["independent"]);
  assert.deepEqual(reportPending.dependencyBlocks.map((block) => [block.subtaskId, block.reason]), [["child", "report_pending"]]);
  submit(scheduler, [event("independent")]);
  const blockedSeq = scheduler.snapshot().seq;
  const blockedOnly = scheduler.prepareReviewBatch(4);
  assert.deepEqual(blockedOnly.items, []);
  assert.equal(blockedOnly.view.currentReview, null);
  assert.deepEqual(blockedOnly.view.reviewQueue.map((item) => item.subtaskId), ["child"]);
  assert.equal(blockedOnly.view.seq, blockedSeq);
  assert.deepEqual(blockedOnly.dependencyBlocks.map((block) => block.reason), ["report_pending"]);
});

test("uses stable arrival order among ready events and preserves unselected events", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([task("root")]);
  scheduler.finish({ subtaskId: "root", attemptId: "root-1", outcome: "completed" });
  submit(scheduler, [event("root")]);
  scheduler.dispatch([
    task("left", "left-1", ["root"]),
    task("right", "right-1", ["root"]),
  ]);
  scheduler.dispatch([task("root", "root-2")]);
  scheduler.finish({ subtaskId: "right", attemptId: "right-1", outcome: "failed" });
  scheduler.finish({ subtaskId: "left", attemptId: "left-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "root", attemptId: "root-2", outcome: "failed" });
  const beforeSeq = scheduler.snapshot().seq;

  const first = scheduler.prepareReviewBatch(2);
  assert.deepEqual(first.items.map((item) => item.attemptId), ["root-2", "right-1"]);
  assert.deepEqual(first.dependencyBlocks, []);
  assert.equal(first.view.currentReview?.attemptId, "root-2");
  assert.deepEqual(first.view.reviewQueue.map((item) => item.attemptId), ["right-1", "left-1"]);
  assert.equal(first.view.seq, beforeSeq + 1);

  const detached = first.items;
  detached[0].detail = "mutated";
  assert.equal(scheduler.snapshot().currentReview?.detail, null);
});

test("does not let a dependent pass a prerequisite excluded by the four item capacity", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 7 });
  scheduler.dispatch([task("base"), task("child", "child-1", ["base"])]);
  scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  submit(scheduler, [event("base")]);
  scheduler.promotePending();
  scheduler.dispatch([task("base", "base-2"), task("i1"), task("i2"), task("i3"), task("i4")]);
  scheduler.finish({ subtaskId: "child", attemptId: "child-1", outcome: "completed" });
  for (const id of ["i1", "i2", "i3", "i4"]) {
    scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: "completed" });
  }
  scheduler.finish({ subtaskId: "base", attemptId: "base-2", outcome: "completed" });

  const first = scheduler.prepareReviewBatch(4);
  assert.deepEqual(first.items.map((item) => item.subtaskId), ["i1", "i2", "i3", "i4"]);
  assert.deepEqual(first.dependencyBlocks.map((block) => [block.subtaskId, block.dependencyId, block.reason]), [
    ["child", "base", "review_pending"],
  ]);
  submit(scheduler, first.items.map((item) => item.eventId));
  const second = scheduler.prepareReviewBatch(4);
  assert.deepEqual(second.items.map((item) => item.attemptId), ["base-2", "child-1"]);
});

test("orders a re-opened diamond by latest prerequisite attempts", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([task("root")]);
  scheduler.finish({ subtaskId: "root", attemptId: "root-1", outcome: "completed" });
  submit(scheduler, [event("root")]);
  scheduler.promotePending();
  scheduler.dispatch([
    task("left", "left-1", ["root"]),
    task("right", "right-1", ["root"]),
  ]);
  scheduler.finish({ subtaskId: "left", attemptId: "left-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "right", attemptId: "right-1", outcome: "completed" });
  submit(scheduler, [event("left"), event("right")], [
    { eventId: event("left"), acceptance: "passed" },
    { eventId: event("right"), acceptance: "passed" },
  ]);
  scheduler.promotePending();
  scheduler.dispatch([task("tip", "tip-1", ["left", "right"])]);
  scheduler.dispatch([
    task("left", "left-2", ["root"]),
    task("right", "right-2", ["root"]),
    task("root", "root-2"),
  ]);
  scheduler.finish({ subtaskId: "left", attemptId: "left-2", outcome: "failed" });
  scheduler.finish({ subtaskId: "right", attemptId: "right-2", outcome: "completed" });
  scheduler.finish({ subtaskId: "tip", attemptId: "tip-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "root", attemptId: "root-2", outcome: "completed" });

  const expectedClonePrefix = ["root-2", "left-2", "right-2", "tip-1"];
  const frozen = createLoopPlusScheduler({ snapshot: scheduler.snapshot() }).prepareReviewBatch(9, true);
  assert.deepEqual(frozen.items.map(({ attemptId }) => attemptId), expectedClonePrefix);
  assert.deepEqual(frozen.dependencyBlocks, []);

  const prepared = scheduler.prepareReviewBatch(4);
  assert.deepEqual(prepared.items.map((item) => item.attemptId), ["root-2", "left-2", "right-2", "tip-1"]);
  assert.deepEqual(prepared.dependencyBlocks, []);
});

test("accepts a selected failed prerequisite before its completed dependent without releasing execution", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("base")]);
  scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  submit(scheduler, [event("base")]);
  scheduler.promotePending();
  scheduler.dispatch([task("child", "child-1", ["base"])]);
  scheduler.dispatch([task("base", "base-2")]);
  scheduler.dispatch([task("future", "future-1", ["base"])]);
  scheduler.finish({ subtaskId: "child", attemptId: "child-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "base", attemptId: "base-2", outcome: "failed" });

  const prepared = scheduler.prepareReviewBatch(4);
  assert.deepEqual(prepared.items.map((item) => item.attemptId), ["base-2", "child-1"]);
  assert.equal(prepared.items[0]?.outcome, "failed");
  assert.deepEqual(prepared.view.pending.map((item) => item.attemptId), ["future-1"]);
  assert.deepEqual(prepared.view.dependencyBlocks?.map((block) => block.reason), ["failed"]);
  assert.equal(submit(scheduler, [event("base", "base-2"), event("child")], [
    { eventId: event("base", "base-2"), acceptance: "failed" },
    { eventId: event("child"), acceptance: "passed" },
  ]).ok, true);
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "base-2")?.acceptance, "failed");
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "child-1")?.acceptance, "passed");
  assert.deepEqual(scheduler.snapshot().pending.map((item) => item.attemptId), ["future-1"]);
  const before = scheduler.snapshot();
  assert.throws(() => scheduler.prepareReviewBatch(0), RangeError);
  assert.deepEqual(scheduler.snapshot(), before);
  assert.throws(() => scheduler.prepareReviewBatch(Number.MAX_SAFE_INTEGER + 1), RangeError);
});

test("keeps arrival order for unrelated reviews, caps the batch, and is inert when stopped or completed", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 5 });
  scheduler.dispatch([task("a"), task("b"), task("c"), task("d"), task("e")]);
  for (const id of ["a", "b", "c", "d"]) {
    scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: "completed" });
  }
  const first = scheduler.prepareReviewBatch(4);
  assert.deepEqual(first.items.map((item) => item.subtaskId), ["a", "b", "c", "d"]);
  assert.deepEqual(first.view.reviewQueue.map((item) => item.subtaskId), ["b", "c", "d"]);
  scheduler.finish({ subtaskId: "e", attemptId: "e-1", outcome: "completed" });
  const submittedIds = first.items.map((item) => item.eventId);
  assert.equal(submit(scheduler, submittedIds).ok, true);
  assert.deepEqual(scheduler.snapshot().reviewQueue.map((item) => item.subtaskId), ["e"]);

  scheduler.stopParent();
  const stopped = scheduler.snapshot();
  assert.deepEqual(scheduler.prepareReviewBatch(4).items, []);
  assert.deepEqual(scheduler.snapshot(), stopped);

  const completed = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(completed.complete().ok, true);
  const completedSnapshot = completed.snapshot();
  assert.deepEqual(completed.prepareReviewBatch(4).items, []);
  assert.deepEqual(completed.snapshot(), completedSnapshot);
});

test("rejects invalid batch sizes before changing state and restores prepared prefixes", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("one"), task("two")]);
  scheduler.finish({ subtaskId: "one", attemptId: "one-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "two", attemptId: "two-1", outcome: "completed" });
  const before = scheduler.snapshot();
  for (const size of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => scheduler.prepareReviewBatch(size), RangeError);
    assert.deepEqual(scheduler.snapshot(), before);
  }
  const prepared = scheduler.prepareReviewBatch(2);
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  assert.equal(restored.snapshot().currentReview?.attemptId, "one-1");
  assert.deepEqual(restored.snapshot().reviewQueue.map((item) => item.attemptId), ["two-1"]);
});

test("reports the real failed prerequisite reason when capacity defers its review", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  scheduler.dispatch([task("base"), task("child", "child-1", ["base"])]);
  scheduler.finish({ subtaskId: "base", attemptId: "base-1", outcome: "completed" });
  submit(scheduler, [event("base")]);
  scheduler.promotePending();

  scheduler.dispatch([task("base", "base-2"), task("i1"), task("i2"), task("i3"), task("i4")]);
  scheduler.finish({ subtaskId: "child", attemptId: "child-1", outcome: "completed" });
  for (const id of ["i1", "i2", "i3", "i4"]) {
    scheduler.finish({ subtaskId: id, attemptId: `${id}-1`, outcome: "completed" });
  }
  scheduler.finish({ subtaskId: "base", attemptId: "base-2", outcome: "failed" });

  const first = scheduler.prepareReviewBatch(4);
  assert.deepEqual(first.items.map((item) => item.subtaskId), ["i1", "i2", "i3", "i4"]);
  assert.deepEqual(first.dependencyBlocks.map((block) => [block.subtaskId, block.dependencyId, block.dependencyAttemptId, block.reason]), [
    ["child", "base", "base-2", "failed"],
  ]);
  assert.deepEqual(first.view.reviewQueue.map((item) => item.attemptId), ["i2-1", "i3-1", "i4-1", "child-1", "base-2"]);

  assert.equal(submit(scheduler, first.items.map((item) => item.eventId)).ok, true);
  assert.deepEqual(scheduler.prepareReviewBatch(4).items.map((item) => item.attemptId), ["base-2", "child-1"]);
});

test("preserves distinct blocked tuples when valid identifiers contain NUL characters", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([
    task("b\u0000c", "prerequisite-one"),
    task("c", "prerequisite-two"),
    task("x", "a", ["b\u0000c"]),
    task("y", "a\u0000b", ["c"]),
  ]);
  scheduler.finish({ subtaskId: "x", attemptId: "a", outcome: "completed" });
  scheduler.finish({ subtaskId: "y", attemptId: "a\u0000b", outcome: "completed" });

  const first = scheduler.prepareReviewBatch(4);
  assert.deepEqual(first.items, []);
  assert.deepEqual(first.dependencyBlocks.map((block) => [block.attemptId, block.dependencyId, block.dependencyAttemptId, block.reason]), [
    ["a", "b\u0000c", "prerequisite-one", "execution_pending"],
    ["a\u0000b", "c", "prerequisite-two", "execution_pending"],
  ]);
  first.dependencyBlocks[0]!.dependencyId = "mutated";
  assert.equal(scheduler.prepareReviewBatch(4).dependencyBlocks[0]?.dependencyId, "b\u0000c");
});

test("keeps transitive dependent reviews blocked behind an open latest root while independent reviews proceed", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  scheduler.dispatch([task("root"), task("middle", "middle-1", ["root"])]);
  scheduler.finish({ subtaskId: "root", attemptId: "root-1", outcome: "completed" });
  submit(scheduler, [event("root")]);
  scheduler.promotePending();
  scheduler.finish({ subtaskId: "middle", attemptId: "middle-1", outcome: "completed" });
  submit(scheduler, [event("middle")]);
  scheduler.promotePending();

  scheduler.dispatch([task("leaf", "leaf-1", ["middle"])]);
  scheduler.dispatch([task("middle", "middle-2", ["root"])]);
  scheduler.dispatch([task("root", "root-2")]);
  scheduler.dispatch([task("independent")]);
  scheduler.finish({ subtaskId: "leaf", attemptId: "leaf-1", outcome: "completed" });
  scheduler.finish({ subtaskId: "middle", attemptId: "middle-2", outcome: "completed" });
  scheduler.finish({ subtaskId: "independent", attemptId: "independent-1", outcome: "completed" });
  scheduler.dispatch([task("future", "future-1", ["root"])]);

  const before = scheduler.snapshot();
  const prepared = scheduler.prepareReviewBatch(4);
  assert.deepEqual(prepared.items.map((item) => item.subtaskId), ["independent"]);
  assert.deepEqual(prepared.dependencyBlocks.map((block) => [block.subtaskId, block.attemptId, block.dependencyId, block.dependencyAttemptId, block.reason]), [
    ["leaf", "leaf-1", "middle", "middle-2", "review_pending"],
    ["middle", "middle-2", "root", "root-2", "execution_pending"],
  ]);
  assert.deepEqual(prepared.view.reviewQueue.map((item) => item.attemptId), ["leaf-1", "middle-2"]);
  assert.equal(prepared.view.seq, before.seq + 1);
  assert.equal(scheduler.snapshot().pending.some((item) => item.attemptId === "future-1"), true);
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "leaf-1")?.disposition, "finished");
  assert.equal(scheduler.snapshot().seenAttempts.find((item) => item.attemptId === "middle-2")?.disposition, "finished");
  assert.deepEqual(scheduler.promotePending().started, []);
});

test("split repairs retire the source and release successors after independently accepted deliveries", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("source"), task("consumer", "consumer-1", ["source"])]);
  scheduler.finish({ ...task("source"), outcome: "failed" });
  const seed = scheduler.snapshot();
  seed.seenAttempts.unshift(...Array.from({ length: 2 }, (_, index) => ({ subtaskId: "source", attemptId: "prior-" + index,
    disposition: "reviewed" as const, acceptance: "failed" as const, outcome: "failed" as const })));
  scheduler = createLoopPlusScheduler({ snapshot: seed });
  assert.equal(submit(scheduler, [event("source")], "failed").ok, false);
  const repairParts = [{ title: "解析", prompt: "修正解析步骤", verification: "返回字段" },
    { title: "转换", prompt: "修正转换步骤", verification: "保留字段" }];
  const verdict = { eventId: event("source"), acceptance: "failed" as const, repairParts };
  assert.equal(submit(scheduler, [event("source")], [verdict]).ok, true);
  assert.equal(submit(scheduler, [event("source")], [verdict]).ok, true);
  assert.equal(scheduler.dispatch([task("source", "coarse")]).decisions.length, 0);
  assert.equal(scheduler.snapshot().seenAttempts.filter(item => item.repairRequired).length, 1);
  const children = ["parse", "convert"];
  const group = children.map(id => task(id, id + "-1", [], true));
  assert.equal(scheduler.dispatch(group, { splitChildren: new Map([["source", children]]) }).decisions.length, 2);
  assert.deepEqual(scheduler.snapshot().seenAttempts.find(item => item.attemptId === "source-1")?.splitInto, children);
  assert.equal(scheduler.snapshot().pending.some(item => item.subtaskId === "source"), false);
  scheduler = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  for (const id of children) {
    scheduler.finish({ ...task(id), outcome: "completed" });
    assert.equal(scheduler.promotePending().started.length, 0);
    scheduler.claimNextReview();
    assert.equal(submit(scheduler, [event(id)]).ok, true);
  }
  assert.deepEqual(scheduler.promotePending().started.map(item => item.subtaskId), ["consumer"]);
});

test("restoring a cold split plan gates a previously frozen dependent on the split deliveries", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("source"), task("consumer", "consumer-1", ["source"])]);
  scheduler.finish({ ...task("source"), outcome: "completed" });
  scheduler.finish({ ...task("consumer"), outcome: "completed" });
  scheduler.prepareReviewBatch(4, true);
  const seed = scheduler.snapshot();
  seed.seenAttempts.unshift(...Array.from({ length: 3 }, (_, i) => ({
    subtaskId: "source", attemptId: "previous-" + i, disposition: "reviewed" as const, acceptance: "failed" as const,
  })));
  scheduler = createLoopPlusScheduler({ snapshot: seed });
  const decision = { repairParts: [
    { title: "输入", prompt: "归一化空值", verification: "空值返回空数组" },
    { title: "输出", prompt: "检查顺序", verification: "输出保持输入次序" },
  ] };
  assert.equal(scheduler.resolveColdSplit(event("source"), decision), true);
  scheduler = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  assert.equal(scheduler.resolveColdSplit(event("source"), decision), false);
  assert.equal(scheduler.snapshot().seenAttempts.filter(item => item.repairRequired).length, 1);
  const children = ["input", "output"];
  const group = children.map(id => task(id, id + "-1", [], true));
  assert.equal(scheduler.dispatch(group, { splitChildren: new Map([["source", children]]) }).decisions.length, 2);
  assert.equal(scheduler.dispatch(group).decisions.length, 0);
  assert.equal(scheduler.snapshot().pending.some(item => item.subtaskId === "source"), false);
  assert.deepEqual(scheduler.prepareReviewBatch(4).items, []);
  assert.deepEqual(scheduler.snapshot().reviewQueue.map(row => row.subtaskId), ["consumer"]);
});

test("restoring an older split snapshot closes its queued source integration", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("source")]);
  scheduler.finish({ ...task("source"), outcome: "completed" });
  const sourceEvent = event("source");
  const seed = scheduler.snapshot();
  seed.seenAttempts.unshift(...Array.from({ length: 4 }, (_, index) => ({
    subtaskId: "source", attemptId: "prior-" + index, disposition: "reviewed" as const,
    outcome: "completed" as const, acceptance: "failed" as const,
  })));
  scheduler = createLoopPlusScheduler({ snapshot: seed });
  assert.equal(submit(scheduler, [sourceEvent], "failed").ok, false);
  const parts = [
    { title: "解析", prompt: "解析输入", verification: "验证解析结果" },
    { title: "转换", prompt: "转换输入", verification: "验证转换结果" },
  ];
  const verdict = { eventId: sourceEvent, acceptance: "failed" as const, repairParts: parts };
  assert.ok(submit(scheduler, [sourceEvent], [verdict]).ok);
  const children = ["parse", "convert"];
  assert.equal(scheduler.dispatch(children.map(id => task(id, id + "-1", [], true)),
    { splitChildren: new Map([["source", children]]) }).decisions.length, 2);
  const legacy = JSON.parse(JSON.stringify(scheduler.snapshot()));
  const source = legacy.seenAttempts.find((item: { attemptId: string }) => item.attemptId === "source-1");
  delete source.splitInto;
  delete source.repairRequired;
  const runningSource = { ...task("source", "source-integration", children), title: null, conflictGroup: null,
    writeFiles: [], state: "pending" as const };
  legacy.seenAttempts.push({ subtaskId: "source", attemptId: "source-integration", disposition: "open",
    requiresAcceptance: true, acceptanceGate: true, repairOfAttemptId: source.attemptId, dependsOn: children });
  legacy.pending.push(runningSource);
  const inconsistent = JSON.parse(JSON.stringify(legacy));
  inconsistent.pending.at(-1).dependsOn = children.slice().reverse();
  assert.throws(() => createLoopPlusScheduler({ snapshot: inconsistent }), /snapshot: dependsOn/);
  const restored = createLoopPlusScheduler({ snapshot: legacy }).snapshot();
  assert.ok(restored.seq > legacy.seq);
  assert.deepEqual(restored.seenAttempts.find(item => item.attemptId === "source-1")?.splitInto, children);
  assert.equal(restored.seenAttempts.find(item => item.attemptId === "source-integration")?.disposition, "closed");
  assert.equal(restored.pending.some(item => item.subtaskId === "source"), false);
  assert.deepEqual([...restored.running, ...restored.pending].map(item => item.subtaskId), children);
  assert.deepEqual(createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(restored)) }).snapshot(), restored);
});

test("a split successor remains blocked through a nested split until every leaf passes", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 4, requireAcceptedDependencies: true });
  scheduler.dispatch([task("source"), task("consumer", "consumer-1", ["source"])]);
  scheduler.finish({ ...task("source"), outcome: "completed" });
  const seed = scheduler.snapshot();
  const priorFailures = (subtaskId: string) => Array.from({ length: 2 }, (_, index) => ({
    subtaskId, attemptId: subtaskId + "-prior-" + index, disposition: "reviewed" as const,
    outcome: "completed" as const, acceptance: "failed" as const,
  }));
  seed.seenAttempts.unshift(...priorFailures("source"));
  scheduler = createLoopPlusScheduler({ snapshot: seed });
  const sourceRepairParts = [
    { title: "首项", prompt: "处理首项", verification: "检查首项结果" },
    { title: "次项", prompt: "处理次项", verification: "检查次项结果" },
  ];
  assert.equal(submit(scheduler, [event("source")], [{
    eventId: event("source"), acceptance: "failed", reason: "源任务失败", repairParts: sourceRepairParts,
  }]).ok, true);
  const sourceChildren = ["first", "second"];
  assert.equal(scheduler.dispatch(sourceChildren.map(id => task(id, id + "-1", [], true)),
    { splitChildren: new Map([["source", sourceChildren]]) }).decisions.length, 2);
  assert.equal(scheduler.snapshot().pending.some(item => item.subtaskId === "consumer"), true);
  assert.equal(scheduler.snapshot().running.some(item => item.subtaskId === "consumer"), false);

  const nestedSeed = scheduler.snapshot();
  nestedSeed.seenAttempts.unshift(...priorFailures("first"));
  scheduler = createLoopPlusScheduler({ snapshot: nestedSeed });
  scheduler.finish({ ...task("first", "first-1"), outcome: "completed" });
  const nestedRepairParts = [
    { title: "叶项甲", prompt: "处理甲", verification: "检查甲" },
    { title: "叶项乙", prompt: "处理乙", verification: "检查乙" },
  ];
  assert.equal(submit(scheduler, [event("first")], [{
    eventId: event("first"), acceptance: "failed", reason: "首项失败", repairParts: nestedRepairParts,
  }]).ok, true);
  const leaves = ["first-a", "first-b"];
  assert.equal(scheduler.dispatch(leaves.map(id => task(id, id + "-1", [], true)),
    { splitChildren: new Map([["first", leaves]]) }).decisions.length, 2);
  assert.equal(scheduler.snapshot().pending.some(item => item.subtaskId === "consumer"), true);
  assert.equal(scheduler.snapshot().running.some(item => item.subtaskId === "consumer"), false);

  // Ordinary admission remains enabled after a cold restore; explicit split leaves still require acceptance.
  scheduler = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  assert.deepEqual(scheduler.snapshot().pending.find(item => item.subtaskId === "consumer")?.dependsOn, ["source"]);
  assert.deepEqual(scheduler.getDependencyBlocks().map(item => item.dependencyId), ["first-a", "first-b", "second"]);
  const closedLeaves = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  assert.ok(closedLeaves.applyControls(["second", ...leaves].map(subtaskId => ({ subtaskId, action: "close" as const }))).ok);
  assert.equal(closedLeaves.snapshot().running.length, 0);
  assert.deepEqual(closedLeaves.promotePending().started, []);
  assert.deepEqual(closedLeaves.getDependencyBlocks().map(item => [item.dependencyId, item.reason]), [
    ["first-a", "closed"], ["first-b", "closed"], ["second", "closed"],
  ]);
  assert.equal(closedLeaves.dispatch([task("independent")]).started[0]?.subtaskId, "independent");
  assert.equal(closedLeaves.snapshot().pending[0]?.subtaskId, "consumer");
  assert.equal(closedLeaves.dispatch([task("source", "source-reopen")]).decisions.length, 0);

  for (const id of ["second", ...leaves]) {
    scheduler.finish({ ...task(id, id + "-1"), outcome: "completed" });
    assert.equal(scheduler.promotePending().started.length, 0);
    assert.equal(scheduler.getDependencyBlocks().some(item => item.dependencyId === id && item.reason === "review_pending"), true);
    assert.equal(scheduler.claimNextReview().item?.subtaskId, id);
    assert.equal(submit(scheduler, [event(id)]).ok, true);
    if (id !== "first-b") {
      const snapshot = scheduler.snapshot();
      assert.equal(snapshot.pending.some(item => item.subtaskId === "consumer"), true);
      assert.equal(scheduler.snapshot().running.some(item => item.subtaskId === "consumer"), false);
    }
  }
  const promoted = scheduler.promotePending().started;
  assert.equal([...scheduler.snapshot().running, ...promoted].some(item => item.subtaskId === "consumer"), true);
  assert.equal(scheduler.snapshot().pending.some(item => item.subtaskId === "consumer"), false);
  assert.equal(scheduler.snapshot().seenAttempts.some(item => item.subtaskId === "source" && item.acceptanceGate), false);
});

function mixedAttemptSnapshot() {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([task("history-a"), task("history-b")]);
  for (const id of ["history-a", "history-b"]) {
    scheduler.finish({ ...task(id), outcome: "completed" });
    assert.ok(submit(scheduler, [event(id)]).ok);
  }
  scheduler.dispatch([
    task("current"), task("queued"), task("report", "report-1", [], false),
    task("running", "running-1", ["history-a", "history-b"]), task("sibling"),
    task("pending", "pending-1", ["running", "sibling"], false),
  ]);
  for (const id of ["current", "queued", "report"]) scheduler.finish({ ...task(id), outcome: "completed" });
  return scheduler.snapshot();
}

test("restores mixed queue positions and history by attempt identity across repeated JSON round trips", () => {
  const snapshot = mixedAttemptSnapshot();
  assert.deepEqual(snapshot.running.map(item => item.subtaskId), ["running", "sibling"]);
  assert.deepEqual(snapshot.pending.map(item => item.subtaskId), ["pending"]);
  assert.deepEqual(snapshot.reportQueue?.map(item => item.subtaskId), ["report"]);
  assert.deepEqual(snapshot.reviewQueue.map(item => item.subtaskId), ["queued"]);
  assert.equal(snapshot.currentReview?.subtaskId, "current");
  // History order need not match queue order, and an older attempt of an active subtask stays settled.
  snapshot.seenAttempts.unshift({ subtaskId: "report", attemptId: "report-old", disposition: "closed" });
  snapshot.seenAttempts.reverse();
  const restored = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(snapshot)) });
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.deepEqual(createLoopPlusScheduler({ snapshot: restored.snapshot() }).snapshot(), snapshot);

  const legacy = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  delete legacy.reportQueue;
  legacy.seenAttempts = legacy.seenAttempts.filter(item => item.attemptId !== "report-1");
  for (const execution of [...legacy.running, ...legacy.pending]) {
    delete execution.requiresAcceptance;
    delete execution.dependsOn;
  }
  for (const seen of legacy.seenAttempts) {
    delete seen.requiresAcceptance;
    delete seen.dependsOn;
  }
  // Explicit true and an omitted requiresAcceptance both mean acceptance is required.
  legacy.running[0].requiresAcceptance = true;
  const normalized = createLoopPlusScheduler({ snapshot: legacy }).snapshot();
  assert.deepEqual(createLoopPlusScheduler({ snapshot: normalized }).snapshot(), normalized);

  for (const position of ["currentReview", "reviewQueue"] as const) {
    const failed = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
    const item = position === "currentReview" ? failed.currentReview! : failed.reviewQueue[0];
    item.outcome = "failed";
    const seen = failed.seenAttempts.find(row => row.attemptId === item.attemptId)!;
    seen.requiresAcceptance = false;
    seen.outcome = "failed";
    assert.doesNotThrow(() => createLoopPlusScheduler({ snapshot: failed }));
  }
});

test("rejects duplicate, orphaned and mismatched attempt associations with their field diagnostics", () => {
  type Snapshot = ReturnType<typeof mixedAttemptSnapshot>;
  const cases: Array<[string, (snapshot: Snapshot) => void]> = [
    ["seenAttempts", s => { s.seenAttempts.push({ ...s.seenAttempts[0] }); }],
    ["attemptId", s => { s.pending.push({ ...s.running[0], state: "pending" }); }],
    ["attemptId", s => { s.reviewQueue.push({ ...s.currentReview! }); }],
    ["active_subtask", s => {
      const seen = s.seenAttempts.find(row => row.attemptId === "pending-1")!;
      seen.subtaskId = "running";
      delete seen.dependsOn;
      s.pending[0].subtaskId = "running";
      delete s.pending[0].dependsOn;
    }],
    ["seenAttempts", s => { s.running = []; }],
    ["seenAttempts", s => { s.pending = []; }],
    ["seenAttempts", s => { s.reviewQueue = []; }],
    ["seenAttempts", s => { s.currentReview = null; }],
    ["seenAttempts", s => { delete s.reportQueue; }],
    ["seenAttempts", s => { s.seenAttempts = s.seenAttempts.filter(row => row.attemptId !== "running-1"); }],
    ["seenAttempts", s => { s.running[0].subtaskId = "wrong"; }],
    ["seenAttempts", s => { s.seenAttempts.find(row => row.attemptId === "queued-1")!.subtaskId = "wrong"; }],
    ["seenAttempts", s => { s.seenAttempts.find(row => row.attemptId === "report-1")!.disposition = "reported"; }],
    ["reportQueue", s => { s.seenAttempts = s.seenAttempts.filter(row => row.attemptId !== "report-1"); }],
    ["reportQueue", s => { s.seenAttempts.find(row => row.attemptId === "report-1")!.outcome = "failed"; }],
    ["reportQueue", s => { delete s.seenAttempts.find(row => row.attemptId === "report-1")!.requiresAcceptance; }],
    ["reportQueue", s => { s.reportQueue![0].outcome = "failed"; }],
    ["currentReview", s => { s.seenAttempts.find(row => row.attemptId === "current-1")!.requiresAcceptance = false; }],
    ["reviewQueue", s => { s.seenAttempts.find(row => row.attemptId === "queued-1")!.requiresAcceptance = false; }],
    ["requiresAcceptance", s => { s.running[0].requiresAcceptance = false; }],
    ["requiresAcceptance", s => { delete s.pending[0].requiresAcceptance; }],
    ["dependsOn", s => { s.running[0].dependsOn!.reverse(); }],
    ["dependsOn", s => { s.pending[0].dependsOn!.reverse(); }],
  ];
  for (const [field, mutate] of cases) {
    const snapshot = mixedAttemptSnapshot();
    mutate(snapshot);
    assert.throws(() => createLoopPlusScheduler({ snapshot }), {
      message: `Invalid Loop+ scheduler snapshot: ${field}`,
    });
  }
});
