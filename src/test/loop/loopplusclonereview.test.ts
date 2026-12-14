import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignCloneReviewMaterials, cloneReviewDefinitions, freezeCloneReviewRequest,
  reviewFromCloneReceipt, type CloneReviewRequest,
} from "../../loopplusclonereview";
import { parseCloneReviewReceipts } from "../../extensionHost/loopPlusReviewReceipts";
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";
import { getLoopPlusDefaultAcceptanceCheckNames } from "../../loopPlusAcceptancePlan";

function input(count = 3) {
  const events = Array.from({ length: count }, (_, index) => ({ eventId: `event-${index + 1}`, subtaskId: `task-${index + 1}`, attemptId: "a1" }));
  return {
    parentTaskId: "parent", reviewRunId: "run", expiresAt: Date.now() + 10_000,
    route: { cli: "codex", model: "model", thinking: "high", configId: "a".repeat(64), mainSessionId: "main" },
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

test("verified policy ratings bind each criterion to its own frozen evidence and preserve priority", () => {
  const sample = input(1);
  const material = sample.snapshot.materials[0];
  material.criteria = [...getLoopPlusDefaultAcceptanceCheckNames(2), "maintainability"].map(text => ({ id: text.replace(/ /gu, "-"), text }));
  const request = freezeCloneReviewRequest(sample)!;
  const checks = material.criteria.map(({ id }) => {
    const defs = cloneReviewDefinitions(id, 2);
    return { criterionId: id, verdict: "pass", evidenceIds: ["source"], ratings: [
      ["pass", "source", "交付与要求相符", defs.filter(def => def.priority === "high").map(def => def.id)],
      ["fail", "source", "发现可选改进", defs.filter(def => def.priority !== "high").map(def => def.id)],
    ] };
  });
  const parse = (items: unknown[]) => parseCloneReviewReceipts(request, request.snapshot.materials, JSON.stringify([{
    ...material.event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId,
    snapshotId: request.snapshot.id, verdict: "pass", checks: items,
  }]))?.[0];
  const receipt = parse(checks);
  assert.ok(receipt);
  const review = reviewFromCloneReceipt(receipt, ["maintainability"], material.evidence);
  assert.equal(review?.acceptance, "passed");
  assert.equal(review?.acceptancePlanResults?.[0].criteria?.find(item => item.priority === "medium")?.passed, false);
  assert.equal(review?.repairGuidance, undefined);
  assert.equal(reviewFromCloneReceipt(receipt, ["maintainability"], []), undefined);
  assert.equal(reviewFromCloneReceipt(receipt, ["maintainability"], [{ id: "source", kind: "test" }]), undefined);
  const first = checks[0];
  for (const ratings of [
    [...first.ratings, first.ratings[0]],
    [["pass", "source", "未经核实", ["unknown"]]],
    [["pass", "other-event", "证据来自其它事件", first.ratings[0][3]]],
    [["fail", "source", "高优先级要求失败", first.ratings[0][3]]],
    [first.ratings[1]],
  ]) {
    assert.equal(parse([{ ...first, ratings }, ...checks.slice(1)]), undefined);
  }
});

test("formal receipts use the ordinary V1–V6 personal report, frozen criteria and repeated-failure rules", () => {
  const request = freezeCloneReviewRequest(input(1))!;
  const material = request.snapshot.materials[0];
  const event = material.event;
  const parse = (report: unknown, version: 1 | 2 | 3 | 4 | 5 | 6 = 3, prior = 0, selected = false) => parseCloneReviewReceipts(request,
    [{ ...material, reportPolicyVersion: version, priorAcceptanceFailures: prior,
      criteria: selected ? [...material.criteria, { id: "maintainability", text: "检查可维护性" }] : material.criteria }],
    JSON.stringify([{ ...event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId, snapshotId: request.snapshot.id, report }]))?.[0].report;
  const checks = loopPlusAcceptanceChecksFixture({}, 3);
  const pass = { reviewEventId: event.eventId, acceptance: "passed", reason: "交付与说明均已核对", checks, acceptancePlanResults: [] };
  const fail = { ...pass, acceptance: "failed", checks: loopPlusAcceptanceChecksFixture({ "dispatched work": { passed: false, detail: "缺少必要的接口验证记录。" } }, 3),
    repairGuidance: "补齐接口验证并交付复验记录。" };
  assert.equal(parse(pass)?.acceptance, "passed");
  assert.equal(parse({ ...pass, checks: loopPlusAcceptanceChecksFixture({}, 4) }, 4)?.acceptance, "passed");
  assert.equal(parse({ ...pass, checks: loopPlusAcceptanceChecksFixture({}, 5) }, 5)?.acceptance, "passed");
  assert.equal(parse({ ...pass, checks: loopPlusAcceptanceChecksFixture() }, 6)?.acceptance, "passed");
  assert.equal(parse(pass, 2), undefined);
  const legacyChecks = checks.map(check => ({ ...check, criteria: cloneReviewDefinitions(check.name.replace(/ /gu, "-"), 2)
    .map(({ id, priority }) => ({ id, priority, passed: true, detail: "旧批次证据" })) }));
  assert.equal(parse({ ...pass, checks: legacyChecks }, 2)?.acceptance, "passed");
  assert.equal(parse({ ...pass, acceptancePlanResults: undefined })?.acceptance, "passed");
  assert.equal(parse(fail)?.acceptance, "failed");
  const v1Checks = checks.map(({ criteria, ...check }) => check);
  assert.equal(parse({ ...pass, checks: v1Checks }, 1)?.acceptance, "passed");
  for (const invalid of [{ ...pass, checks: v1Checks }, { ...pass, reviewEventId: "other" }, { ...pass, reason: "invalid\u0000detail" },
    { ...pass, subtaskIds: ["other"] }, { ...fail, acceptance: "passed" }, { ...fail, repairGuidance: undefined },
    { ...pass, checks: checks.slice(1) }, { verdict: "inconclusive", checks: [] }]) assert.equal(parse(invalid), undefined);
  assert.equal(parse(fail, 3, 1), undefined);
  assert.equal(parse({ ...fail, repairAnalysis: { requirementGap: "字段缺失", failedApproach: "只改了文案", verification: "运行契约测试核对返回值" } }, 3, 1)?.acceptance, "failed");
  assert.equal(parse(pass, 3, 0, true), undefined);
  const criterion = { key: "maintainability", passed: true, reason: "维护成本已核对",
    criteria: cloneReviewDefinitions("maintainability", 3).map(({ id, priority }) => ({ id, priority, passed: true, detail: "已核对本项交付" })) };
  assert.equal(parse({ ...pass, acceptancePlanResults: [criterion] }, 3, 0, true)?.acceptancePlanResults?.[0].key, criterion.key);
});
