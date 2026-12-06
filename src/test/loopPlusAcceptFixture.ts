import { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES, getLoopPlusDefaultAcceptanceCheckNames } from "../loopPlusAcceptancePlan";
import {
  LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  type LoopPlusAcceptancePolicyVersion,
} from "../loopPlusAcceptancePolicy";

type AcceptRecord = Record<string, unknown>;

export function loopPlusAcceptanceChecksFixture(
  overrides: Partial<Record<(typeof LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES)[number], { passed?: boolean; detail?: string }>> = {},
  version: LoopPlusAcceptancePolicyVersion = LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
) {
  return getLoopPlusDefaultAcceptanceCheckNames(version).map((name) => {
    const override = overrides[name as keyof typeof overrides];
    const definitions = getLoopPlusDefaultAcceptanceCriteria(name, version);
    const firstHighCriterionId = definitions.find((criterion) => criterion.priority === "high")?.id;
    const criteria = definitions.map((criterion) => ({
      id: criterion.id,
      priority: criterion.priority,
      passed: criterion.priority === "high" && !(override?.passed === false && criterion.id === firstHighCriterionId),
      detail: override?.detail ?? `已按测试夹具证据完成检查：${criterion.id}`,
    }));
    return {
      name,
      passed: criteria.filter((criterion) => criterion.priority === "high").every((criterion) => criterion.passed),
      detail: override?.detail ?? "已按测试夹具证据完成检查",
      criteria,
    };
  });
}

export function loopPlusReviewVerdictFixture(
  eventId: string,
  acceptance: "passed" | "failed" | "cancelled",
  reason: string,
) {
  if (acceptance === "cancelled") {
    return { eventId, acceptance, acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION, reason };
  }
  const checks = acceptance === "failed"
    ? loopPlusAcceptanceChecksFixture({ "dispatched work": { passed: false, detail: reason } })
    : loopPlusAcceptanceChecksFixture();
  return {
    eventId,
    acceptance,
    acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
    acceptanceEvidenceVersion: 1 as const,
    reason,
    ...(acceptance === "failed" ? { repairGuidance: "修复失败的高优先级检查并运行针对性复验。" } : {}),
    checks,
    expectedAcceptancePlanKeys: [],
    acceptancePlanResults: [],
  };
}

function isRecord(value: unknown): value is AcceptRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function eventIds(value: AcceptRecord): string[] {
  if (Array.isArray(value.reviewEventIds)) {
    return value.reviewEventIds
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (typeof value.reviewEventId === "string" && value.reviewEventId.trim()) {
    return [value.reviewEventId.trim()];
  }
  return [];
}

function failedAcceptanceChecks() {
  return loopPlusAcceptanceChecksFixture({
    "dispatched work": { passed: false, detail: "测试夹具记录了未满足的高优先级派发交付。" },
  });
}

function normalizeFixtureChecks(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((raw) => {
    if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.passed !== "boolean") return raw;
    const definitions = getLoopPlusDefaultAcceptanceCriteria(raw.name);
    if (definitions.length === 0) return raw;
    const existing = Array.isArray(raw.criteria) ? raw.criteria : undefined;
    const hasFailedHigh = existing?.some((item) => isRecord(item) && item.priority === "high" && item.passed === false) ?? false;
    const firstHigh = definitions.find((criterion) => criterion.priority === "high");
    const criteria = existing
      ? raw.passed === false && !hasFailedHigh && firstHigh
        ? existing.map((item) => isRecord(item) && item.id === firstHigh.id ? { ...item, passed: false } : item)
        : existing
      : definitions.map((criterion) => ({
        id: criterion.id,
        priority: criterion.priority,
        passed: criterion.priority === "high" && !(raw.passed === false && criterion.id === firstHigh?.id),
        detail: typeof raw.detail === "string" && raw.detail.trim()
          ? raw.detail
          : `已按测试夹具证据完成检查：${criterion.id}`,
      }));
    return { ...raw, criteria };
  });
}

function normalizeFixturePlanResults(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((raw) => {
    if (!isRecord(raw) || typeof raw.key !== "string" || typeof raw.passed !== "boolean") return raw;
    const definitions = getLoopPlusAdditionalAcceptanceCriteria(raw.key);
    if (definitions.length === 0 || Array.isArray(raw.criteria)) return raw;
    const firstHigh = definitions.find((criterion) => criterion.priority === "high");
    const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason : "已按测试夹具证据完成附加审查";
    return {
      ...raw,
      criteria: definitions.map((criterion) => ({
        id: criterion.id,
        priority: criterion.priority,
        passed: criterion.priority === "high" && !(raw.passed === false && criterion.id === firstHigh?.id),
        detail: `${reason}：${criterion.id}`,
      })),
    };
  });
}

function subtaskId(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.id !== "string") {
    return undefined;
  }
  const id = value.id.trim();
  return id || undefined;
}

function fixtureProgressEstimate(progressPercent: unknown): { delivered: number; implementation: number; verification: number; rework: number } {
  const delivered = typeof progressPercent === "number" && Number.isFinite(progressPercent)
    ? Math.max(0, Math.min(1000, Math.round(progressPercent * 10))) : 0;
  return { delivered, implementation: 1000 - delivered, verification: 0, rework: 0 };
}

export function withLoopPlusAcceptReviews<T>(value: T): T {
  if (!isRecord(value) || value.directCompletion === true) {
    return value;
  }
  if (value.status === "dispatch") {
    const next: AcceptRecord = { ...value };
    if (!Object.prototype.hasOwnProperty.call(next, "progressEstimate")) {
      next.progressEstimate = fixtureProgressEstimate(undefined);
    }
    if (Array.isArray(value.subtasks)) next.subtasks = value.subtasks.map((item) => isRecord(item)
      && !Object.prototype.hasOwnProperty.call(item, "progressWeightPercent")
      ? { ...item, progressWeightPercent: 100 }
      : item);
    return next as T;
  }
  if (value.status !== "accept" && value.status !== "completed") return value;
  const next: AcceptRecord = { ...value };
  if (!Object.prototype.hasOwnProperty.call(next, "progressEstimate")) {
    next.progressEstimate = fixtureProgressEstimate(value.progressPercent);
  }
  if (value.status === "accept" && Array.isArray(value.subtasks)) next.subtasks = value.subtasks.map((item) => isRecord(item)
    && !Object.prototype.hasOwnProperty.call(item, "progressWeightPercent")
    ? { ...item, progressWeightPercent: 100 }
    : item);
  if (value.status === "accept" && !Object.prototype.hasOwnProperty.call(value, "reviews")) {
    const ids = eventIds(value);
    if (ids.length > 0) {
      const subtasks = Array.isArray(value.subtasks) ? value.subtasks : [];
      const linked = subtasks.map(subtaskId).filter((id): id is string => Boolean(id));
      const checks = ids.length === 1 && isRecord(value.acceptance) && Array.isArray(value.acceptance.checks)
        ? value.acceptance.checks : loopPlusAcceptanceChecksFixture();
      const planResults = ids.length === 1 && Array.isArray(value.acceptancePlanResults)
        ? value.acceptancePlanResults : undefined;
      next.reviews = ids.map((reviewEventId, index) => {
        const subtaskIds = index === ids.length - 1 ? linked : [];
        return {
          reviewEventId,
          acceptance: subtaskIds.length > 0 ? "failed" : "passed",
          reason: subtaskIds.length > 0 ? "需要修复失败项" : "实现与证据均符合要求",
          ...(subtaskIds.length > 0 ? { repairGuidance: "修复失败项并运行针对性复验。" } : {}),
          checks: (normalizeFixtureChecks(subtaskIds.length > 0 ? failedAcceptanceChecks() : checks) as typeof checks)
            .map((check) => ({ ...check, ...(ids.length > 1 ? { detail: `${reviewEventId}: ${check.detail}` } : {}) })),
          ...(planResults ? { acceptancePlanResults: (normalizeFixturePlanResults(planResults) as typeof planResults).map((result) => ({ ...result,
            ...(ids.length > 1 ? { reason: `${reviewEventId}: ${result.reason}` } : {}),
          })) } : {}),
        };
      });
      if (linked.length > 0) {
        next.subtasks = subtasks.filter((item) => !linked.includes(subtaskId(item) ?? ""));
      }
    }
  } else if (value.status === "accept" && Array.isArray(next.reviews)) {
    const reviewCount = next.reviews.length;
    const checks = reviewCount === 1 && isRecord(value.acceptance) && Array.isArray(value.acceptance.checks)
      ? value.acceptance.checks : undefined;
    const planResults = reviewCount === 1 && Array.isArray(value.acceptancePlanResults)
      ? value.acceptancePlanResults : undefined;
    next.reviews = next.reviews.map((review) => {
      if (!isRecord(review)) return review;
      const failed = review.acceptance === "failed";
      const { noRepairReason: _noRepairReason, ...rest } = review;
      const eventId = typeof review.reviewEventId === "string" ? review.reviewEventId : "本事件";
      const eventChecks = Array.isArray(review.checks) ? review.checks
        : review.acceptance === "failed" ? failedAcceptanceChecks() : checks ?? loopPlusAcceptanceChecksFixture();
      const eventPlanResults = normalizeFixturePlanResults(review.acceptancePlanResults
        ?? (reviewCount === 1 ? planResults : undefined)) as typeof review.acceptancePlanResults;
      return {
        ...rest,
        reason: typeof review.reason === "string" ? review.reason : "实现与证据均符合要求",
        ...(failed ? { repairGuidance: typeof review.repairGuidance === "string" ? review.repairGuidance : "修复失败项并运行针对性复验。" } : {}),
        ...(review.acceptance === "cancelled" ? {} : {
          checks: (normalizeFixtureChecks(eventChecks) as typeof eventChecks).map((check) => ({ ...check,
            ...(reviewCount > 1 ? { detail: `${eventId}: ${check.detail}` } : {}),
          })),
          ...(Array.isArray(eventPlanResults) ? { acceptancePlanResults: eventPlanResults.map((result) => ({ ...result,
            ...(reviewCount > 1 ? { reason: `${eventId}: ${result.reason}` } : {}),
          })) } : planResults ? { acceptancePlanResults: (normalizeFixturePlanResults(planResults) as typeof planResults).map((result) => ({ ...result,
            ...(reviewCount > 1 ? { reason: `${eventId}: ${result.reason}` } : {}),
          })) } : {}),
        }),
      };
    });
  }
  if (value.status === "completed") {
    if (isRecord(next.acceptance) && Array.isArray(next.acceptance.checks)) {
      next.acceptance = { ...next.acceptance, checks: normalizeFixtureChecks(next.acceptance.checks) };
    }
    next.acceptancePlanResults = normalizeFixturePlanResults(next.acceptancePlanResults);
  }
  if ((value.status === "accept" || eventIds(value).length > 0) && !Object.prototype.hasOwnProperty.call(next, "acceptance")) {
    next.acceptance = {
      passed: true,
      checks: loopPlusAcceptanceChecksFixture(),
    };
  }
  if (value.status === "accept" && Array.isArray(next.reviews) && next.reviews.length > 1) {
    delete next.acceptance;
    delete next.acceptancePlanResults;
  }
  if (value.status === "accept" && Array.isArray(next.reviews)) {
    const hostOwnedRepairIds = new Set(next.reviews.filter((review) => isRecord(review) && review.acceptance === "failed")
      .flatMap((review) => isRecord(review) && Array.isArray(review.subtaskIds) ? review.subtaskIds : []));
    if (hostOwnedRepairIds.size > 0 && Array.isArray(next.subtasks)) {
      next.subtasks = next.subtasks.filter((item) => !hostOwnedRepairIds.has(subtaskId(item)));
    }
    for (const review of next.reviews) {
      if (isRecord(review) && review.acceptance === "failed") {
        delete review.subtaskIds;
        delete review.noRepairReason;
        if (Array.isArray(next.independentSubtaskIds)) {
          next.independentSubtaskIds = next.independentSubtaskIds.filter((id) => !hostOwnedRepairIds.has(id));
        }
      }
    }
  }
  return next as T;
}
