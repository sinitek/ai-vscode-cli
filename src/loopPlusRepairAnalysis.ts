import type { LoopPlusReviewItem, LoopPlusSeenAttempt } from "./loopPlusScheduler";

export type LoopPlusReviewHistory = {
  eventId: string;
  subtaskId: string;
  attemptId: string;
  priorAcceptanceFailures?: number;
  recentFailures?: Array<{ attemptId: string; reason?: string; guidance?: string }>;
};

export type LoopPlusRepairAnalysis = {
  requirementGap: string;
  failedApproach: string;
  verification: string;
};

export const LOOP_PLUS_REPAIR_ANALYSIS_INSTRUCTION = [
  "同一逻辑子任务已有至少四次正式验收失败时，主任务必须亲自对照原始派发、补充要求、该子任务历次个人审查和当前实际产物，核实子任务是否理解错误、前次修复为什么没有解决问题。",
  "本次判 failed 时，repairAnalysis 与 repairGuidance 都必须填写。repairAnalysis.requirementGap（需求理解与证据）写明要求、实际行为的具体差异及可核对证据。",
  "repairAnalysis.failedApproach（此前修复方向与根因）逐项说明之前尝试了什么、为什么未奏效，以及经证据确认的根因；尚不能确认时写明证据缺口和最先区分原因的检查。",
  "repairGuidance（具体修复步骤）按执行顺序给出直接可做的修改方案，尽量定位到实际文件、函数或调用路径，说明要改的行为、需保留的现有行为和边界条件；不得编造未核实的位置。",
  "repairAnalysis.verification（复验方法与预期结果）写出最小可执行命令或操作、输入条件和每项预期结果。分析必须针对当前事件，不得复用其它子任务的失败或证据。",
].join("\n");

export function requiresLoopPlusRepairAnalysis(priorAcceptanceFailures = 0): boolean {
  return priorAcceptanceFailures >= 4;
}

// The current verdict is still open. Three prior failures make this the first possible fourth failure.
export function collectLoopPlusReviewHistory(
  events: readonly LoopPlusReviewItem[], attempts: readonly LoopPlusSeenAttempt[], recentLimit = 3,
): LoopPlusReviewHistory[] {
  return events.map(({ eventId, subtaskId, attemptId }) => {
    let count = 0;
    const recent: NonNullable<LoopPlusReviewHistory["recentFailures"]> = [];
    for (const attempt of attempts) {
      if (attempt.subtaskId !== subtaskId) continue;
      if (attempt.attemptId === attemptId) break;
      if (attempt.disposition !== "reviewed") continue;
      if (attempt.acceptance === "failed") {
        count++;
        recent.push({ attemptId: attempt.attemptId, reason: attempt.acceptanceReason, guidance: attempt.repairGuidance });
        if (recent.length > recentLimit) recent.shift();
      }
    }
    return requiresLoopPlusRepairAnalysis(count)
      ? { eventId, subtaskId, attemptId, priorAcceptanceFailures: count, recentFailures: recent }
      : { eventId, subtaskId, attemptId };
  });
}

/** Store and deliver the same complete guidance through the existing personal report. */
export function formatLoopPlusRepairGuidance(review: { repairGuidance?: string; repairAnalysis?: LoopPlusRepairAnalysis }): string | undefined {
  const analysis = review.repairAnalysis;
  if (!analysis || !review.repairGuidance) return review.repairGuidance;
  return [
    '需求理解与证据：' + analysis.requirementGap,
    '此前修复方向与根因：' + analysis.failedApproach,
    '具体修复步骤：' + review.repairGuidance,
    '复验方法与预期结果：' + analysis.verification,
  ].join("\n");
}

export function validateLoopPlusReviewHistory(value: unknown): LoopPlusReviewHistory[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  const result: LoopPlusReviewHistory[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.eventId !== "string" || !candidate.eventId.trim()
      || typeof candidate.subtaskId !== "string" || !candidate.subtaskId.trim()
      || typeof candidate.attemptId !== "string" || !candidate.attemptId.trim()) return undefined;
    const count = candidate.priorAcceptanceFailures;
    const recent = candidate.recentFailures;
    if (count === undefined) {
      if (recent !== undefined) return undefined;
      result.push({ eventId: candidate.eventId, subtaskId: candidate.subtaskId, attemptId: candidate.attemptId });
      continue;
    }
    if (typeof count !== "number" || !Number.isInteger(count) || !requiresLoopPlusRepairAnalysis(count)
      || !Array.isArray(recent) || recent.length === 0 || recent.length > 3) return undefined;
    const recentFailures: NonNullable<LoopPlusReviewHistory["recentFailures"]> = [];
    for (const failure of recent) {
      if (typeof failure !== "object" || failure === null || Array.isArray(failure)) return undefined;
      const entry = failure as Record<string, unknown>;
      if (typeof entry.attemptId !== "string" || !entry.attemptId.trim()
        || entry.reason !== undefined && typeof entry.reason !== "string"
        || entry.guidance !== undefined && typeof entry.guidance !== "string") return undefined;
      recentFailures.push({ attemptId: entry.attemptId, reason: entry.reason as string | undefined,
        guidance: entry.guidance as string | undefined });
    }
    result.push({ eventId: candidate.eventId, subtaskId: candidate.subtaskId, attemptId: candidate.attemptId,
      priorAcceptanceFailures: count, recentFailures });
  }
  return result;
}
