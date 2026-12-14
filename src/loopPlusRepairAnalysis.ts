import type { LoopPlusReviewItem, LoopPlusSeenAttempt } from "./loopPlusScheduler";

export type LoopPlusReviewHistory = {
  eventId: string;
  subtaskId: string;
  attemptId: string;
  priorAcceptanceFailures?: number;
  recentFailures?: Array<{ attemptId: string; reason?: string; guidance?: string }>;
};

export type LoopPlusRepairPart = { title: string; prompt: string; verification: string };

export type LoopPlusRecoveredSplitDecision = { repairParts: LoopPlusRepairPart[] } | { cancelReason: string };

export const LOOP_PLUS_COLD_SPLIT_REPAIR_ROUND = 3;

/** The member roster and cold-start routing must agree, including reprompt replacements. */
export function collectLoopPlusRepairRounds(attempts: readonly LoopPlusSeenAttempt[]) {
  const latestAttempts = new Map<string, LoopPlusSeenAttempt>();
  const repairRoundByAttempt = new Map<string, number>();
  const repairRoundsBySubtask = new Map<string, number>();
  for (const attempt of attempts) {
    const previous = latestAttempts.get(attempt.subtaskId);
    const inheritedRound = attempt.replacesAttemptId
      ? repairRoundByAttempt.get(attempt.replacesAttemptId)
      : undefined;
    if (inheritedRound !== undefined) {
      repairRoundByAttempt.set(attempt.attemptId, inheritedRound);
    } else if (!attempt.replacesAttemptId) {
      if (previous?.disposition === "reviewed" && previous.acceptance === "failed" && !previous.noRepairReason && !previous.repairDiscardReason) {
        const repairRound = (repairRoundsBySubtask.get(attempt.subtaskId) ?? 0) + 1;
        repairRoundsBySubtask.set(attempt.subtaskId, repairRound);
        repairRoundByAttempt.set(attempt.attemptId, repairRound);
      }
    }
    latestAttempts.set(attempt.subtaskId, attempt);
  }
  return { repairRoundByAttempt, repairRoundsBySubtask };
}

export const LOOP_PLUS_REPAIR_SPLIT_INSTRUCTION =
  "同一子任务此前已有至少两次正式验收失败，本次须完成详细验收，并在最终仍为 failed 时由主任务在该项 repairParts 中将剩余工作拆成至少两项。每项填写不同的 title、范围明确的 prompt 和可独立执行的 verification（操作及预期结果）。宿主为每项派发新 ID 并分别验收。拆分提交后原任务立即退役，不再派发原 ID。引用原 ID 的后继在全部拆分项通过后继续。";

export function requiresLoopPlusRepairSplit(priorAcceptanceFailures = 0): boolean {
  return priorAcceptanceFailures >= 2;
}

export function collectLoopPlusSplitReviewIds(events: readonly LoopPlusReviewItem[], attempts: readonly LoopPlusSeenAttempt[]): Set<string> {
  const ids = new Set(events.filter(event => event.splitReview).map(event => event.eventId));
  const failed = events.filter(event => event.outcome === "failed" || event.outcome === "stopped");
  for (const history of collectLoopPlusReviewHistory(failed, attempts)) {
    if (requiresLoopPlusRepairSplit(history.priorAcceptanceFailures)) ids.add(history.eventId);
  }
  return ids;
}

/** Recover explicit repair obligations that reached the split threshold under an older host. */
export function collectUnplannedRepairSplits(attempts: readonly LoopPlusSeenAttempt[]): LoopPlusSeenAttempt[] {
  const failures = new Map<string, number>();
  return attempts.filter(attempt => {
    if (attempt.disposition !== "reviewed" || attempt.acceptance !== "failed") return false;
    const prior = failures.get(attempt.subtaskId) ?? 0;
    failures.set(attempt.subtaskId, prior + 1);
    return attempt.repairRequired && !attempt.repairParts && requiresLoopPlusRepairSplit(prior);
  });
}

export function readLoopPlusRepairParts(value: unknown): LoopPlusRepairPart[] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined;
  const parts: LoopPlusRepairPart[] = [];
  const titles = new Set<string>();
  const prompts = new Set<string>();
  for (const row of value) {
    if (!row || typeof row.title !== "string" || typeof row.prompt !== "string" || typeof row.verification !== "string") return undefined;
    const title = row.title.trim();
    const prompt = row.prompt.trim();
    const verification = row.verification.trim();
    if (!title || !prompt || !verification || titles.has(title) || prompts.has(prompt)) return undefined;
    titles.add(title);
    prompts.add(prompt);
    parts.push({ title, prompt, verification });
  }
  return parts;
}

export type LoopPlusRepairAnalysis = {
  requirementGap: string;
  failedApproach: string;
  verification: string;
};

export const LOOP_PLUS_REVIEW_HANDOFF_INSTRUCTION = [
  "从首次验收起，逐项对照本事件的冻结派单（有编号就沿用），缺少编号或自检表本身不判失败。测试总数不能证明具体场景已覆盖。遇到阻断仍核对可查的源码、范围和证据，一次列全已确认的问题，区分实现缺陷、验证缺口和外部阻断。范围外阻断写明影响和复验条件，不要求本子任务越界修复。复验发现真实遗漏仍须指出。",
  "判 failed 时，在个人报告的 repairGuidance 中简述原目标与范围限制、各必要项状态、本轮修复重点、须保留的已通过行为及可复用证据、最小复验方法和预期。只写本事件，不引入新要求，不复制整段派单或历史报告。",
].join("\n");

export const LOOP_PLUS_REPAIR_ANALYSIS_INSTRUCTION = [
  "同一逻辑子任务已有至少一次正式验收失败时，主任务必须亲自对照原始派发、补充要求、该子任务历次个人审查和当前实际产物，核实子任务是否理解错误、前次修复为什么没有解决问题。",
  "本次判 failed 时，repairAnalysis 与 repairGuidance 都必须填写。repairAnalysis.requirementGap（需求理解与证据）写明要求、实际行为的具体差异及可核对证据。",
  "repairAnalysis.failedApproach（此前修复方向与根因）逐项说明之前尝试了什么、为什么未奏效，以及经证据确认的根因；尚不能确认时写明证据缺口和最先区分原因的检查。",
  "repairGuidance（具体修复步骤）按执行顺序给出直接可做的修改方案，尽量定位到实际文件、函数或调用路径，说明要改的行为、需保留的现有行为和边界条件；不得编造未核实的位置。",
  "repairAnalysis.verification（复验方法与预期结果）写出最小可执行命令或操作、输入条件和每项预期结果。分析必须针对当前事件，不得复用其它子任务的失败或证据。",
].join("\n");

export function requiresLoopPlusRepairAnalysis(priorAcceptanceFailures = 0): boolean {
  return priorAcceptanceFailures >= 1;
}

// Only earlier, committed verdicts for this logical subtask count toward either threshold.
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
export function formatLoopPlusRepairGuidance(review: { repairGuidance?: string; repairAnalysis?: LoopPlusRepairAnalysis; repairParts?: LoopPlusRepairPart[] }): string | undefined {
  const analysis = review.repairAnalysis;
  if (!analysis || !review.repairGuidance) return review.repairGuidance;
  return [
    '需求理解与证据：' + analysis.requirementGap,
    '此前修复方向与根因：' + analysis.failedApproach,
    '具体修复步骤：' + review.repairGuidance,
    '复验方法与预期结果：' + analysis.verification,
    ...(review.repairParts ?? []).map(part => `拆分修复「${part.title}」：${part.prompt}；本项复验：${part.verification}`),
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
