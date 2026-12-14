import assert = require("node:assert/strict");
import test = require("node:test");
import {
  buildLoopPlusAcceptancePriorityPromptLines,
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  normalizeLoopPlusAcceptanceCriterionResults,
  LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
  isLoopPlusAcceptancePolicyVersion,
} from "../../loopPlusAcceptancePolicy";
import { getLoopPlusDefaultAcceptanceCheckNames, LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "../../loopPlusAcceptancePlan";
import { normalizeLoopAcceptanceChecks } from "../../loopCompletionFields";
import { normalizeLoopPlusDecision, readLoopPlusPersonalReview } from "../../loopPlusDecision";
import { buildLoopPlusAcceptanceFeedbackSection } from "../../loopPlusAcceptancePlan";

const definitions = getLoopPlusDefaultAcceptanceCriteria("tests", 2);
const valid = definitions.map(({ id, priority }) => ({ id, priority, passed: true, detail: "验证证据" }));

const REQUIRED_HIGH_BY_BASELINE: Readonly<Record<string, readonly string[]>> = {
  "dispatched work": ["explicit_requirements", "required_delivery", "core_correctness_contracts", "security_privacy_authorization",
    "data_version_integrity", "necessary_performance_usability", "fifo_recovery_fallback", "required_verification"],
  tests: ["explicit_verification", "core_correctness_contracts", "security_privacy_authorization", "data_version_integrity",
    "necessary_performance_usability", "fifo_recovery_fallback"],
  artifacts: ["explicit_runtime_evidence", "required_delivery", "core_correctness_contracts", "security_privacy_authorization",
    "data_version_integrity", "necessary_performance_usability", "fifo_recovery_fallback"],
};

const LEGACY_ACCEPTANCE_CHECK_NAMES = ["dispatched work", "contracts", "tests", "artifacts", "unauthorized changes", "omissions and regressions"];

const REQUIRED_HIGH_BY_ADDITIONAL: Readonly<Record<string, readonly string[]>> = {
  maintainability: ["explicit_requirements", "safe_maintenance"],
  performance: ["explicit_requirements", "blocking_regression"],
  ui_aesthetics: ["explicit_requirements", "usable_interaction"],
  security: ["explicit_requirements", "security_privacy_authorization", "data_version_integrity"],
  other: ["explicit_requirement"],
};

test("all built-in and enabled additional checks define required high criteria explicitly", () => {
  for (const name of LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES) {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name, 2);
    assert.ok(criteria.length > 0, name);
    assert.equal(new Set(criteria.map(({ id }) => id)).size, criteria.length, name);
    for (const id of REQUIRED_HIGH_BY_BASELINE[name] ?? []) {
      assert.equal(criteria.find((criterion) => criterion.id === id)?.priority, "high", `${name}/${id}`);
    }
  }
  for (const [key, highIds] of Object.entries(REQUIRED_HIGH_BY_ADDITIONAL)) {
    const criteria = getLoopPlusAdditionalAcceptanceCriteria(key, 2);
    assert.ok(criteria.length > 0, key);
    assert.equal(new Set(criteria.map(({ id }) => id)).size, criteria.length, key);
    for (const id of highIds) assert.equal(criteria.find((criterion) => criterion.id === id)?.priority, "high", `${key}/${id}`);
    assert.equal(criteria.some(({ priority }) => priority === "medium" || priority === "low"), true, `${key} keeps optional polish advisory`);
  }
  const prompt = buildLoopPlusAcceptancePriorityPromptLines(
    LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES,
    Object.keys(REQUIRED_HIGH_BY_ADDITIONAL), 2,
  ).join("\n");
  assert.match(prompt, /security_privacy_authorization \[high\]/u);
  assert.match(prompt, /data_version_integrity \[high\]/u);
  assert.match(prompt, /fifo_recovery_fallback \[high\]/u);
  assert.match(prompt, /polish \[medium\]/u);
  assert.match(prompt, /decorative_polish \[low\]/u);
});

test("every high criterion blocks when failed and incomplete or misgraded criteria are rejected", () => {
  for (const name of LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES) {
    const checkCriteria = getLoopPlusDefaultAcceptanceCriteria(name, 2);
    const allPassed = checkCriteria.map((criterion) => ({ ...criterion, passed: true, detail: "范围证据已核对" }));
    assert.equal(deriveLoopPlusAcceptanceItemPassed(allPassed), true, name);
    assert.equal(normalizeLoopPlusAcceptanceCriterionResults(allPassed, checkCriteria)?.length, checkCriteria.length, name);
    for (const criterion of checkCriteria.filter(({ priority }) => priority === "high")) {
      const failed = allPassed.map((row) => row.id === criterion.id ? { ...row, passed: false } : row);
      assert.equal(deriveLoopPlusAcceptanceItemPassed(failed), false, `${name}/${criterion.id}`);
      assert.equal(normalizeLoopPlusAcceptanceCriterionResults(allPassed.filter((row) => row.id !== criterion.id), checkCriteria), null,
        `${name}/${criterion.id} missing`);
      assert.equal(normalizeLoopPlusAcceptanceCriterionResults(allPassed.map((row) => row.id === criterion.id
        ? { ...row, priority: "low" } : row), checkCriteria), null, `${name}/${criterion.id} misgraded`);
    }
  }
});

test("acceptance criteria require exact ids, priorities, unique rows, and evidence", () => {
  assert.deepEqual(normalizeLoopPlusAcceptanceCriterionResults(valid, definitions)?.map(({ id }) => id), definitions.map(({ id }) => id));
  assert.equal(normalizeLoopPlusAcceptanceCriterionResults(valid.slice(1), definitions), null);
  assert.equal(normalizeLoopPlusAcceptanceCriterionResults([valid[0], valid[0], valid[2]], definitions), null);
  assert.equal(normalizeLoopPlusAcceptanceCriterionResults(valid.map((item, index) => index === 0 ? { ...item, id: "unknown" } : item), definitions), null);
  assert.equal(normalizeLoopPlusAcceptanceCriterionResults(valid.map((item, index) => index === 0 ? { ...item, priority: "medium" } : item), definitions), null);
});

test("completion normalization drops malformed criteria instead of silently accepting partial rows", () => {
  const checks = normalizeLoopAcceptanceChecks([{
    name: "tests",
    passed: true,
    criteria: [valid[0], valid[0], valid[2]],
  }]);
  assert.deepEqual(checks, []);
});

test("high criteria control the verdict while failed suggestions remain available", () => {
  const criteria = getLoopPlusAdditionalAcceptanceCriteria("maintainability", 2).map((definition) => ({
    ...definition,
    passed: definition.priority === "high",
    detail: definition.priority === "high" ? "已核对安全维护边界" : "建议统一普通命名",
  }));
  assert.equal(deriveLoopPlusAcceptanceItemPassed(criteria), true);
  assert.equal(criteria.some((criterion) => !criterion.passed && criterion.priority !== "high"), true);
  assert.equal(deriveLoopPlusAcceptanceItemPassed(criteria.map((criterion) => criterion.id === "safe_maintenance"
    ? { ...criterion, passed: false } : criterion)), false);
});

test("V2 parser passes suggestion-only failures and blocks high failures; V1 remains strict-compatible", () => {
  const makeChecks = (failedId?: string) => LEGACY_ACCEPTANCE_CHECK_NAMES
    .map((name) => {
      const criteria = getLoopPlusDefaultAcceptanceCriteria(name, 2).map((definition) => ({
        ...definition,
        passed: definition.id !== failedId,
        detail: `${definition.id} evidence`,
      }));
      return { name, passed: deriveLoopPlusAcceptanceItemPassed(criteria), detail: "criteria reviewed", criteria };
    });
  const suggestionOnlyChecks = makeChecks("extra_coverage");
  const v2Base = { status: "accept", reviewEventId: "event-1", progressPercent: 30,
    reviews: [{ reviewEventId: "event-1", acceptance: "passed", reason: "high priority criteria passed", checks: suggestionOnlyChecks }],
    acceptance: { passed: false, checks: suggestionOnlyChecks } };
  const v2Passed = normalizeLoopPlusDecision(v2Base, { acceptancePolicyVersion: 2 });
  assert.equal(v2Passed?.reviews?.[0]?.acceptance, "passed");
  assert.equal(v2Passed?.acceptance?.passed, true);
  assert.equal(v2Passed?.reviews?.[0]?.checks?.find((check) => check.name === "tests")?.passed, true);
  assert.equal(v2Passed?.reviews?.[0]?.checks?.find((check) => check.name === "tests")?.criteria?.find((criterion) => criterion.id === "extra_coverage")?.passed, false);
  const additionalCriteria = getLoopPlusAdditionalAcceptanceCriteria("maintainability", 2).map((definition) => ({
    ...definition,
    passed: definition.priority === "high",
    detail: definition.priority === "high" ? "高优先级证据通过" : "建议统一普通命名",
  }));
  const feedback = buildLoopPlusAcceptanceFeedbackSection({
    snapshot: { id: "plan-a", name: "维护性复核", checks: ["maintainability"], otherText: "", systemDefault: false },
    reviews: [{ eventId: "event-1", acceptance: "passed", reason: "全部高优先级条件通过",
      checks: v2Passed?.reviews?.[0]?.checks, planResults: [{ key: "maintainability", passed: true,
        reason: "高优先级维护条件通过", criteria: additionalCriteria }] }],
  });
  assert.match(feedback?.body ?? "", /建议（不阻断）/u);
  assert.match(feedback?.body ?? "", /整体验收结果：✅ 通过/u);
  const suggestionRow = feedback?.body.split("\n").find((line) => line.includes("extra_coverage")) ?? "";
  assert.match(suggestionRow, /💡 建议（未通过，不阻断）/u);
  assert.doesNotMatch(suggestionRow, /✅|❌/u);
  const additionalSuggestionRow = feedback?.body.split("\n").find((line) => line.includes("polish")) ?? "";
  assert.match(additionalSuggestionRow, /💡 建议（未通过，不阻断）/u);
  assert.doesNotMatch(additionalSuggestionRow, /✅|❌/u);

  const suggestionOnlyFailedVerdict = { ...v2Base, reviews: [{ ...v2Base.reviews[0], acceptance: "failed", repairGuidance: "旧的模型结论与高优先级证据不一致。", checks: makeChecks("extra_coverage") }] };
  const normalizedSuggestionOnlyFailure = normalizeLoopPlusDecision(suggestionOnlyFailedVerdict, {
    acceptancePolicyVersion: 2,
    frozenReviewEventIds: ["event-1"],
    frozenReviewOutcomes: [{ eventId: "event-1", outcome: "completed" }],
  });
  assert.equal(normalizedSuggestionOnlyFailure?.reviews?.[0]?.acceptance, "passed");
  assert.equal(normalizedSuggestionOnlyFailure?.reviews?.[0]?.repairGuidance, undefined);
  const unconfirmedSuggestionOnlyFailure = normalizeLoopPlusDecision(suggestionOnlyFailedVerdict, {
    acceptancePolicyVersion: 2,
    frozenReviewEventIds: ["event-1"],
    frozenReviewOutcomes: [{ eventId: "event-1", outcome: "unconfirmed" }],
  });
  assert.equal(unconfirmedSuggestionOnlyFailure?.reviews?.[0]?.acceptance, "passed");

  const highFailureChecks = makeChecks("required_delivery");
  const highFailure = { ...v2Base,
    reviews: [{ ...v2Base.reviews[0], acceptance: "passed", repairGuidance: "修复缺少的交付并复验。", checks: highFailureChecks }],
    acceptance: { passed: true, checks: highFailureChecks },
  };
  const normalizedHighFailure = normalizeLoopPlusDecision(highFailure, { acceptancePolicyVersion: 2 });
  assert.equal(normalizedHighFailure?.reviews?.[0]?.acceptance, "failed");
  assert.equal(normalizedHighFailure?.acceptance?.passed, false);
  for (const outcome of ["failed", "stopped"] as const) {
    const failedOutcome = normalizeLoopPlusDecision({ ...v2Base, reviews: [{ ...v2Base.reviews[0], acceptance: "passed",
      repairGuidance: "修复未完成的执行并复验。", checks: makeChecks("extra_coverage") }] }, {
      acceptancePolicyVersion: 2,
      frozenReviewOutcomes: [{ eventId: "event-1", outcome }],
    });
    assert.equal(failedOutcome?.reviews?.[0]?.acceptance, "failed", outcome);
  }
  const incompleteFailure = normalizeLoopPlusDecision(highFailure, { acceptancePolicyVersion: 2,
    frozenReviewOutcomes: [{ eventId: "event-1", outcome: "completed" }] });
  assert.equal(incompleteFailure?.reviews?.[0]?.acceptance, "failed");
  assert.equal(normalizeLoopPlusDecision({ ...v2Base, reviews: [{ ...v2Base.reviews[0], checks: makeChecks().map((check) => ({ ...check, criteria: check.criteria?.slice(1) })) }] }, { acceptancePolicyVersion: 2 }), null);

  const v1 = normalizeLoopPlusDecision({ ...v2Base, reviews: [{ reviewEventId: "event-1", acceptance: "passed", reason: "旧记录证据", checks: [
    ...LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => ({ name, passed: true, detail: "V1 evidence" })),
  ] }] }, { acceptancePolicyVersion: 1 });
  assert.equal(v1?.reviews?.[0]?.checks?.[0]?.criteria, undefined);
});


test("V6 only checks delivery and keeps the previous frozen baselines", () => {
  assert.equal(LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION, 6);
  assert.equal(isLoopPlusAcceptancePolicyVersion(5), true);
  assert.equal(isLoopPlusAcceptancePolicyVersion(6), true);
  assert.equal(isLoopPlusAcceptancePolicyVersion(7), false);
  assert.deepEqual(LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES, ["dispatched work"]);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCheckNames(5), ["dispatched work", "tests"]);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCriteria("tests", 5).map(row => row.id), ["required_verification"]);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCriteria("tests"), []);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCheckNames(), LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCheckNames(4), ["dispatched work", "tests", "artifacts"]);
  assert.deepEqual(LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.flatMap(name => getLoopPlusDefaultAcceptanceCriteria(name))
    .map(row => row.id), ["required_delivery"]);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCriteria("artifacts"), []);
  const baseline = getLoopPlusDefaultAcceptanceCheckNames(4).flatMap(name => getLoopPlusDefaultAcceptanceCriteria(name, 4));
  assert.deepEqual(baseline.map(row => row.id), ["required_delivery", "required_verification", "explicit_runtime_evidence"]);
  assert.equal(new Set(baseline.map(row => row.id)).size, baseline.length);
  assert.deepEqual(LEGACY_ACCEPTANCE_CHECK_NAMES.map(name => getLoopPlusDefaultAcceptanceCriteria(name, 3).length), [1, 2, 1, 1, 2, 2]);
  assert.deepEqual(getLoopPlusDefaultAcceptanceCheckNames(3), LEGACY_ACCEPTANCE_CHECK_NAMES);
  const legacyChecks = LEGACY_ACCEPTANCE_CHECK_NAMES.map(name => ({ name,
    criteria: getLoopPlusDefaultAcceptanceCriteria(name, 3).map(({ id, priority }) => ({
      id, priority, passed: true, detail: `${name} checked`,
    })),
  }));
  assert.ok(readLoopPlusPersonalReview({ reviewEventId: "event-v3", reason: "legacy evidence", acceptance: "passed", checks: legacyChecks }, "event-v3", 3, []));
});


test("compact personal reports derive group evidence once and reject missing, repeated or wrong-version criteria", () => {
  const checks = LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map(name => ({ name,
    criteria: getLoopPlusDefaultAcceptanceCriteria(name).map(({ id, priority }) => ({ id, priority, passed: true, detail: id + " 已核对" })),
  }));
  const report = { reviewEventId: "event", reason: "交付证据已核对", acceptance: "passed", checks };
  const read = (rows: typeof checks) => readLoopPlusPersonalReview({ ...report, checks: rows }, "event", 6, []);
  assert.equal(readLoopPlusPersonalReview(report, "event", 5, []), undefined);
  assert.equal(read(checks)?.checks?.[0].detail, checks[0].criteria[0].detail);
  assert.equal(readLoopPlusPersonalReview(report, "event", 3, []), undefined);
  assert.equal(readLoopPlusPersonalReview(report, "event", 4, []), undefined);
  assert.equal(read(checks.map((row, i) => i ? row : { ...row, criteria: [] })), undefined);
  assert.equal(read(checks.map((row, i) => i ? row : { ...row, criteria: [...row.criteria, ...row.criteria] })), undefined);
  for (const row of checks) {
    for (const criterion of row.criteria) {
      criterion.detail = " ";
      assert.equal(read(checks), undefined, criterion.id);
      criterion.detail = "检查未通过";
      criterion.passed = false;
      assert.equal(read(checks), undefined, criterion.id);
      const failed = readLoopPlusPersonalReview({ ...report, acceptance: "failed", repairGuidance: "修复后复验" }, "event", 6, []);
      assert.equal(failed?.checks?.find(check => check.name === row.name)?.passed, false);
      criterion.passed = true;
    }
  }
});
