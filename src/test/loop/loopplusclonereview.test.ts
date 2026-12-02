import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignCloneReviewMaterials, freezeCloneReviewRequest, parseCloneReviewReceipts, type CloneReviewRequest,
} from "../../loopplusclonereview";

function input(count = 3) {
  const events = Array.from({ length: count }, (_, index) => ({ eventId: `event-${index + 1}`, subtaskId: `task-${index + 1}`, attemptId: "a1" }));
  return {
    parentTaskId: "parent", reviewRunId: "run", expiresAt: Date.now() + 10_000,
    route: { cli: "codex", model: "model", thinking: "high", configDigest: "a".repeat(64), mainSessionId: "main" },
    events,
    snapshot: { id: "frozen", materials: events.map((event) => ({ event: { ...event },
      criteria: [{ id: "criterion", text: "Verify" }], evidence: [{ id: "source", kind: "source", text: "Synthetic evidence" }],
    })) },
    signal: new AbortController().signal,
  } satisfies CloneReviewRequest;
}

test("copies and freezes only requested route, ordered events and material; shares cancellation", () => {
  const original = input();
  const request = freezeCloneReviewRequest(original)!;
  assert.deepEqual(request, original);
  original.snapshot.materials[0].evidence[0].text = "late delivery";
  original.events[0].attemptId = "a2";
  original.route.model = "another-model";
  assert.equal(request.snapshot.materials[0].evidence[0].text, "Synthetic evidence");
  assert.equal(request.events[0].attemptId, "a1");
  assert.equal(request.route.model, "model");
  assert.equal(request.signal, original.signal);
  assert.ok(Object.isFrozen(request.snapshot.materials[0].criteria[0]));
});

test("refuses absent, mismatched, duplicate or over-budget input", () => {
  assert.equal(freezeCloneReviewRequest({ ...input(), snapshot: undefined }), undefined);
  const mismatched = input();
  mismatched.snapshot.materials[1].event.attemptId = "next";
  assert.equal(freezeCloneReviewRequest(mismatched), undefined);
  const duplicate = input();
  duplicate.events[1].eventId = duplicate.events[0].eventId;
  assert.equal(freezeCloneReviewRequest(duplicate), undefined);
  const oversized = input();
  oversized.snapshot.materials[0].evidence[0].text = "中".repeat(65_536);
  assert.equal(freezeCloneReviewRequest(oversized), undefined);
});

test("balances one through nine FIFO items across at most three sessions and rejects ten", () => {
  const sizes = [[1], [1,1], [1,1,1], [2,1,1], [2,2,1], [2,2,2], [3,2,2], [3,3,2], [3,3,3]];
  for (const [index, expected] of sizes.entries()) {
    const request = freezeCloneReviewRequest(input(index + 1))!;
    const groups = assignCloneReviewMaterials(request.snapshot.materials);
    assert.deepEqual(groups.map(group => group.length), expected);
    assert.deepEqual(groups.flat().map(({ event }) => event), request.events);
  }
  const excess = input(10);
  assert.equal(freezeCloneReviewRequest(excess), undefined);
  assert.throws(() => assignCloneReviewMaterials(excess.snapshot.materials), RangeError);
});

test("requires matching parent, run, snapshot, event, subtask and attempt; sanitizes output", () => {
  const request = freezeCloneReviewRequest(input())!;
  const materials = request.snapshot.materials.slice(0, 1);
  const valid = { ...materials[0].event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
    snapshotId: request.snapshot.id, verdict: "pass", checks: [{ criterionId: "criterion", verdict: "pass", evidenceIds: ["source"] }] };
  const parse = (value: unknown) => parseCloneReviewReceipts(request, materials, JSON.stringify(value));
  assert.deepEqual(parse([{ ...valid, leakedText: "never return free-form text" }]), [valid]);
  for (const field of ["parentTaskId", "reviewRunId", "snapshotId", "eventId", "subtaskId", "attemptId"]) {
    assert.equal(parse([{ ...valid, [field]: "another" }]), undefined, field);
  }
  for (const evidenceIds of [[], ["not-in-snapshot"], ["source", "source"]]) {
    assert.equal(parse([{ ...valid, checks: [{ ...valid.checks[0], evidenceIds }] }]), undefined);
  }
  assert.equal(parse([{ ...valid, checks: [] }]), undefined);
  assert.equal(parse([{ ...valid, verdict: "fail" }]), undefined);
  for (const verdict of ["fail", "inconclusive"]) {
    assert.deepEqual(parse([{ ...valid, verdict, checks: [{ ...valid.checks[0], verdict }] }])?.[0].verdict, verdict);
  }
  assert.equal(parse([valid, valid]), undefined);
});
