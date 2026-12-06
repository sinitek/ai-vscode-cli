import { t } from "./i18n";
import { normalizeLoopPlusProgressPercent, normalizeLoopProgressPercent, type LoopMainDecision, type LoopTaskRecord } from "./loopTaskStore";

export type LoopProgressEstimate = { delivered: number; implementation: number; verification: number; rework: number };

export const LOOP_PROGRESS_ESTIMATE_INSTRUCTION = "填写 progressEstimate={delivered,implementation,verification,rework}。针对整个任务，以同一工作量单位分别估计已有证据且仍有效的交付、剩余实施、剩余必需联调验证、预计排障返工，四项互不重复，填非负整数，总量不能为零。按实际难度估量，不数任务，不把上次百分比拆成点数。本批失败或撤销的工作只影响剩余量。全批无新增有效交付时进度持平，混合批次只凭有效交付前进。相同需求范围内保留已确认进度，追加需求后可在全批交付通过时重新定标一次。";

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
  delivery: LoopBatchDelivery,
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
  const expandedScope = allowScopeRecalibration && delivery === "all" && baseline !== undefined
    && seenRequirementCount !== undefined && seenRequirementCount > baseline;
  const patch: Partial<LoopTaskRecord> = firstBaseline || expandedScope
    ? { loopProgressRequirementCount: seenRequirementCount } : {};
  const previous = Math.min(normalizeProgress(task[field]) ?? 0, 99);
  if (delivery !== "none" && (candidate > previous || expandedScope)) patch[field] = candidate;
  return patch;
}

export function buildLoopPlusBatchProgressPatch(
  task: LoopTaskRecord,
  estimate: number | undefined,
  delivery: LoopBatchDelivery,
  seenRequirementCount: number | undefined,
  newlyAcceptedWeightPercent: number,
): Partial<LoopTaskRecord> {
  const patch = buildLoopBatchProgressPatch(task, "loopPlusProgressPercent", estimate, delivery, seenRequirementCount);
  if (delivery === "none") return patch;
  return { ...patch, ...buildLoopWeightedProgressPatch(task, "loopPlusProgressPercent", newlyAcceptedWeightPercent,
    patch.loopPlusProgressPercent ?? 0) };
}

export function buildLoopWeightedProgressPatch(
  task: LoopTaskRecord,
  field: "loopProgressPercent" | "loopPlusProgressPercent",
  weightPercent: number,
  minimumProgress = 0,
): Partial<LoopTaskRecord> {
  if (!Number.isFinite(weightPercent) || weightPercent <= 0 || task.status === "completed") return {};
  const previous = Math.min(normalizeLoopPlusProgressPercent(task[field]) ?? 0, 99);
  const weighted = Math.min(99, Math.round((previous + weightPercent) * 10) / 10);
  const progress = Math.max(previous, Math.min(99, minimumProgress), weighted);
  return progress > previous ? { [field]: progress } : {};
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
