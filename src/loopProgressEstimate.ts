import { t } from "./i18n";
import { normalizeLoopPlusProgressPercent, normalizeLoopProgressPercent, type LoopMainDecision, type LoopTaskRecord } from "./loopTaskStore";

export type LoopProgressEstimate = { delivered: number; implementation: number; verification: number; rework: number };

export const LOOP_PROGRESS_ESTIMATE_INSTRUCTION = "填写 progressEstimate={delivered,implementation,verification,rework}。针对整个任务，以同一工作量单位分别估计已有证据且仍有效的交付、剩余实施、剩余必需联调验证、预计排障返工，四项互不重复，填非负整数，总量不能为零。按当前证据重新估算全任务，不沿用历史百分比作为下限。新发现的遗漏、依赖、验证工作或返工须计入剩余工作并简要说明依据；没有新事实时保持估算稳定。本批失败、撤销或无新增交付也不妨碍按新证据调整估算。补充需求进入当前提示后纳入总体范围。";

type LoopBatchDelivery = NonNullable<LoopMainDecision["batchDelivery"]>;

export function countLoopProgressRequirements(requirements: readonly string[] = []): number {
  const distinct = new Set(requirements.map(requirement => requirement.trim()));
  distinct.delete("");
  distinct.delete(t("run.hiddenContinuePrompt"));
  return distinct.size;
}

export function classifyLoopBatchDelivery(delivered: number, total: number): LoopBatchDelivery {
  if (delivered === 0) return "none";
  return delivered === total ? "all" : "partial";
}

export function buildLoopBatchProgressPatch(
  task: LoopTaskRecord,
  field: "loopProgressPercent" | "loopPlusProgressPercent",
  estimate: number | undefined,
  seenRequirementCount: number | undefined,
  allowScopeRecalibration = true,
): Partial<LoopTaskRecord> {
  const normalizeProgress = field === "loopPlusProgressPercent"
    ? normalizeLoopPlusProgressPercent
    : normalizeLoopProgressPercent;
  const candidate = normalizeProgress(estimate);
  if (candidate === undefined || candidate === 100) return {};
  const baseline = task.loopProgressRequirementCount;
  const firstBaseline = baseline === undefined && seenRequirementCount !== undefined;
  const scopeChanged = allowScopeRecalibration && baseline !== seenRequirementCount && seenRequirementCount !== undefined;
  const patch: Partial<LoopTaskRecord> = firstBaseline || scopeChanged
    ? { loopProgressRequirementCount: seenRequirementCount } : {};
  const previous = normalizeProgress(task[field]);
  if (candidate !== previous) patch[field] = candidate;
  return patch;
}

export function buildLoopPlusBatchProgressPatch(
  task: LoopTaskRecord,
  estimate: number | undefined,
  seenRequirementCount: number | undefined,
): Partial<LoopTaskRecord> {
  return buildLoopBatchProgressPatch(task, "loopPlusProgressPercent", estimate, seenRequirementCount);
}

export function readLoopDecisionProgress(
  raw: { progressPercent?: unknown; progressEstimate?: unknown; status?: unknown },
  allowFractionalPercent = false,
): number | null | undefined {
  const legacyPercent = allowFractionalPercent
    ? normalizeLoopPlusProgressPercent(raw.progressPercent)
    : typeof raw.progressPercent === "number" && Number.isInteger(raw.progressPercent)
      ? normalizeLoopProgressPercent(raw.progressPercent) : undefined;
  if ("progressPercent" in raw && (legacyPercent === undefined || (legacyPercent === 100 && raw.status !== "completed"))) {
    return null;
  }
  if (!("progressEstimate" in raw)) {
    if (!("progressPercent" in raw)) return undefined;
    return legacyPercent;
  }
  const estimate = raw.progressEstimate;
  if (!estimate || typeof estimate !== "object" || Array.isArray(estimate)) return null;
  const keys = ["delivered", "implementation", "verification", "rework"];
  if (Object.keys(estimate).length !== keys.length || !keys.every((key) => key in estimate)) return null;
  const { delivered, implementation, verification, rework } = estimate as Record<string, unknown>;
  const units = [delivered, implementation, verification, rework];
  if (!units.every((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) return null;
  const total = units.reduce((sum, value) => sum + value, 0);
  if (total === 0 || !Number.isSafeInteger(total)) return null;
  return Math.min(99, Number((BigInt(units[0]) * 100n) / BigInt(total)));
}
