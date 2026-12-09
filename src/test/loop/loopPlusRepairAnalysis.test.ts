import test = require("node:test");
import assert = require("node:assert/strict");
import {
  collectLoopPlusReviewHistory,
  requiresLoopPlusRepairAnalysis,
  requiresLoopPlusRepairSplit,
} from "../../loopPlusRepairAnalysis";
import { parseLoopPlusDecisionWithFeedback } from "../../loopPlusDecision";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION } from "../../loopPlusAcceptancePolicy";
import type { LoopPlusReviewItem, LoopPlusSeenAttempt } from "../../loopPlusScheduler";
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";

function failedAttempt(subtaskId: string, attemptId: string): LoopPlusSeenAttempt {
  return {
    subtaskId, attemptId, disposition: "reviewed", outcome: "completed", acceptance: "failed",
    acceptanceReason: `${attemptId} 的失败原因`, repairGuidance: `${attemptId} 的修复方向`,
  };
}

function currentReview(subtaskId: string, attemptId: string): LoopPlusReviewItem {
  return { eventId: `event-${attemptId}`, subtaskId, attemptId, outcome: "completed", detail: "本轮待验收" };
}

test("repeated failure history counts committed failures for the same subtask only", () => {
  assert.equal(requiresLoopPlusRepairAnalysis(0), false);
  assert.equal(requiresLoopPlusRepairAnalysis(1), true);
  const attempts = [
    failedAttempt("same", "first"),
    failedAttempt("other", "unrelated"),
    failedAttempt("same", "second"),
    failedAttempt("same", "third"),
    failedAttempt("same", "fourth"),
    { ...failedAttempt("same", "current"), disposition: "finished" as const },
  ];
  const [history] = collectLoopPlusReviewHistory([currentReview("same", "current")], attempts);
  assert.equal(history.priorAcceptanceFailures, 4);
  assert.deepEqual(history.recentFailures?.map(item => item.attemptId), ["second", "third", "fourth"]);

  const belowThreshold = collectLoopPlusReviewHistory(
    [currentReview("same", "next")],
    [attempts[1], { ...failedAttempt("same", "next"), disposition: "finished" }],
  );
  assert.equal(belowThreshold[0].priorAcceptanceFailures, undefined);
  assert.equal(belowThreshold[0].attemptId, "next");
});

test("a second failed acceptance requires and delivers specific repair analysis", () => {
  const eventId = "event-second";
  const history = [{
    eventId, subtaskId: "same", attemptId: "second",
    priorAcceptanceFailures: 1,
    recentFailures: [{ attemptId: "first", reason: "遗漏了空结果分支", guidance: "增加返回值空值判断" }],
  }];
  const base = {
    status: "accept",
    reviewEventId: eventId,
    reviews: [{
      reviewEventId: eventId,
      acceptance: "failed",
      reason: "空结果仍触发异常",
      repairGuidance: "先检查空结果分支并增加对应处理，再运行空结果回归用例。",
      checks: loopPlusAcceptanceChecksFixture({ "dispatched work": { passed: false, detail: "空结果仍触发异常" } }),
    }],
  };
  const options = {
    requireAcceptanceFeedback: true,
    acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
    frozenReviewEventIds: [eventId],
    frozenReviewSubtasks: [{ eventId, subtaskId: "same" }],
    frozenReviewHistory: history,
  };
  const firstFailure = parseLoopPlusDecisionWithFeedback(JSON.stringify(base), { ...options, frozenReviewHistory: [] });
  assert.equal(firstFailure.decision?.reviews?.[0]?.acceptance, "failed");
  const passed = parseLoopPlusDecisionWithFeedback(JSON.stringify({
    ...base, reviews: [{ reviewEventId: eventId, acceptance: "passed", reason: "空结果已验证", checks: loopPlusAcceptanceChecksFixture() }],
  }), options);
  assert.equal(passed.decision?.reviews?.[0]?.acceptance, "passed");

  const missing = parseLoopPlusDecisionWithFeedback(JSON.stringify(base), options);
  assert.equal(missing.decision, null);
  assert.match(missing.rejectionReason ?? "", /至少一次正式验收失败/u);

  const detailed = parseLoopPlusDecisionWithFeedback(JSON.stringify({
    ...base,
    reviews: [{
      ...base.reviews[0],
      repairAnalysis: {
        requirementGap: "需求要求空结果返回空数组；实际在 map 调用处抛出 TypeError，最近回归已复现。",
        failedApproach: "上轮只加了入口判空，内部转换仍接收 null；核对调用链可确认转换函数缺少空值归一化。",
        verification: "运行 npm test -- empty-result；空数组输入应返回 []，非空输入结果保持不变。",
      },
    }],
  }), options);
  assert.equal(detailed.decision?.reviews?.[0]?.acceptance, "failed");
  assert.match(detailed.decision?.reviews?.[0]?.repairGuidance ?? "", /需求理解与证据/u);
  assert.match(detailed.decision?.reviews?.[0]?.repairGuidance ?? "", /此前修复方向与根因/u);
  assert.match(detailed.decision?.reviews?.[0]?.repairGuidance ?? "", /复验方法与预期结果/u);
});

test("the third acceptance still reviews the delivery and splits only a failed verdict", () => {
  assert.equal(requiresLoopPlusRepairSplit(0), false);
  assert.equal(requiresLoopPlusRepairSplit(1), false);
  assert.equal(requiresLoopPlusRepairSplit(2), true);
  assert.equal(requiresLoopPlusRepairSplit(4), true);
  const eventId = "event-third";
  const options = {
    requireAcceptanceFeedback: true,
    acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
    frozenReviewEventIds: [eventId],
    frozenReviewSubtasks: [{ eventId, subtaskId: "same" }],
    frozenReviewHistory: [{ eventId, subtaskId: "same", attemptId: "third", priorAcceptanceFailures: 2 }],
  };
  const row = {
    reviewEventId: eventId,
    acceptance: "failed",
    reason: "空输入与输出顺序仍不符合要求",
    repairGuidance: "分别修复输入归一化与输出顺序，再独立复验。",
    checks: loopPlusAcceptanceChecksFixture({ "dispatched work": { passed: false, detail: "输入与输出契约检查失败" } }),
  };
  const repairAnalysis = {
    requirementGap: "空输入抛错，非空结果倒序，契约用例均已复现。",
    failedApproach: "此前仅在调用方判空，共享转换函数仍缺少归一化并错误排序。",
    verification: "运行输入输出契约用例，null 应返回 []，[2,1] 应返回 [2,1]。",
  };
  const repairParts = [
    { title: "空输入处理", prompt: "在共享入口归一化空输入", verification: "输入 null 返回 []" },
    { title: "输出顺序", prompt: "保留有效输入的原始顺序", verification: "输入 [2,1] 返回 [2,1]" },
  ];
  const parse = (review: object, priorAcceptanceFailures = 2) => parseLoopPlusDecisionWithFeedback(JSON.stringify({
    status: "accept", reviewEventId: eventId, reviews: [review],
  }), { ...options, frozenReviewHistory: [{ ...options.frozenReviewHistory[0], priorAcceptanceFailures }] });

  assert.equal(parse({ ...row, repairParts }).decision, null, "third failure still requires detailed analysis");
  assert.equal(parse({ ...row, repairAnalysis }).decision, null, "third failure must include a split in the same verdict");
  assert.equal(parse({ ...row, repairAnalysis, repairParts: repairParts.slice(0, 1) }).decision, null);
  assert.deepEqual(parse({ ...row, repairAnalysis, repairParts }).decision?.reviews?.[0]?.repairParts, repairParts);
  for (const priorFailures of [0, 1]) {
    assert.equal(parse({ ...row, repairAnalysis, repairParts }, priorFailures).decision, null);
    assert.equal(parse({ ...row, repairAnalysis }, priorFailures).decision?.reviews?.[0]?.acceptance, "failed");
  }
  assert.equal(parse({ reviewEventId: eventId, acceptance: "passed", reason: "输入输出契约均已通过", checks: loopPlusAcceptanceChecksFixture() })
    .decision?.reviews?.[0]?.acceptance, "passed");
});
