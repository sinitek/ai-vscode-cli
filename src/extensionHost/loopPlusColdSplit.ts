import { collectJsonObjectCandidates } from "../shared/jsonObjectText";
import { parseJsonObjectText } from "../shared/jsonObject";
import { collectLoopPlusRepairRounds, LOOP_PLUS_COLD_SPLIT_REPAIR_ROUND, collectLoopPlusReviewHistory, readLoopPlusRepairParts, type LoopPlusRecoveredSplitDecision } from "../loopPlusRepairAnalysis";
import type { LoopPlusReviewItem, LoopPlusSchedulerSnapshot } from "../loopPlusScheduler";
import type { LoopTaskRecord } from "../loopTaskStore";

export function collectColdSplitRounds(snapshot: LoopPlusSchedulerSnapshot): Map<string, number> {
  const coldSplitRounds = new Map<string, number>();
  const backlog = snapshot.currentReview ? [snapshot.currentReview, ...snapshot.reviewQueue] : snapshot.reviewQueue;
  if (backlog.length) {
    const { repairRoundByAttempt } = collectLoopPlusRepairRounds(snapshot.seenAttempts);
    for (const event of backlog) {
      const round = repairRoundByAttempt.get(event.attemptId) ?? 0;
      if (round >= LOOP_PLUS_COLD_SPLIT_REPAIR_ROUND) coldSplitRounds.set(event.eventId, round);
    }
  }
  return coldSplitRounds;
}

export function buildColdSplitPrompt(event: LoopPlusReviewItem, repairRound: number, task: LoopTaskRecord,
  snapshot: LoopPlusSchedulerSnapshot, correcting: boolean): string {
  const subtask = task.subTasks.find(row => row.id === event.subtaskId);
  const [history] = collectLoopPlusReviewHistory([event], snapshot.seenAttempts);
  return [
    snapshot.seenAttempts.some(item => item.attemptId === event.attemptId && item.repairRequired)
      ? `子任务「${subtask?.title ?? event.subtaskId}」已正式验收失败 ${repairRound} 次，等待拆分。保留既有验收结论。`
      : `冷启动恢复：子任务「${subtask?.title ?? event.subtaskId}」处于待验收 x${repairRound}，本轮优先拆分。`,
    "请结合原需求、补充要求、交付内容和此前返修记录，把剩余工作拆成至少两个可分别执行和验收的小项。宿主负责派发并逐项验收。原任务 ID 在拆分时退役并保留为依赖入口，全部拆分项通过后继续其后继。",
    JSON.stringify({ rootPrompt: task.rootPrompt, supplementalRequirements: task.supplementalRequirements,
      pendingMessages: snapshot.userMessageQueue, subtaskPrompt: subtask?.prompt, communicationFile: subtask?.communicationFile,
      acceptancePlan: task.loopPlusAcceptancePlan, event, recentFailures: history.recentFailures }),
    '仅回复一份 JSON，包含 eventId 和 repairParts 数组。每项填写不同的 title、具体的 prompt、带操作和预期结果的 verification。',
    '如果需求已撤销，回复包含同一 eventId、acceptance 值 "cancelled" 和非空 reason 的 JSON。',
    `本轮 eventId 为 ${JSON.stringify(event.eventId)}。`,
    ...(correcting ? ["上次回复未通过校验，请核对事件 ID、字段和独立小项数量，重新提交。"] : []),
  ].join("\n");
}

export function readColdSplitDecision(content: string | null, eventId: string): LoopPlusRecoveredSplitDecision | undefined {
  const candidates = collectJsonObjectCandidates(content ?? "");
  if (candidates.length !== 1 || !candidates[0].closed) return undefined;
  try {
    const reply = parseJsonObjectText(candidates[0].text, { mode: "strict" });
    if (reply.eventId !== eventId) return undefined;
    if (reply.acceptance === "cancelled" && Object.keys(reply).length === 3 && typeof reply.reason === "string" && reply.reason.trim()) {
      return { cancelReason: reply.reason.trim() };
    }
    const repairParts = readLoopPlusRepairParts(reply.repairParts);
    if (Object.keys(reply).length === 2 && repairParts) return { repairParts };
  } catch {
    // Invalid model output leaves the recovered event available for correction.
  }
  return undefined;
}
