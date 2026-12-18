import { resolveLoopNeedsReviewSummary } from "./loopBlockedSummary";
import type { LoopExternalPrerequisite } from "./loopBlocker";
import type { LoopMainAiFailureState } from "./loopMainFailure";
import { createLoopPlusScheduler } from "./loopPlusScheduler";
import { normalizeLoopSubtaskFailure } from "./loopSubtaskFailure";
import { isLoopPlusWakeEnabled, LOOP_PLUS_AUTO_RECOVERY_HINT, LOOP_PLUS_RUNTIME_INTERRUPTED_SUMMARY } from "./loopPlusInterruptionSource";

export type LoopGroupChatFinalStatusSection = {
  heading: "任务成功完成" | "任务中断";
  body: string;
  terminalStatus: "completed" | "interrupted";
};

export type LoopFinalSummaryAcceptanceCheck = {
  name: string;
  passed: boolean;
  detail?: string;
};

export type LoopFinalSummaryRoundSummary = {
  round: number;
  subtaskId?: string;
  title: string;
  summary: string;
};

export type LoopFinalSummaryTask = {
  id: string;
  schedulingMode?: "classic" | "event_driven";
  sessionId?: string | null;
  finalSummary?: string | null;
  answerConclusion?: string | null;
  completionRoundSummaries?: LoopFinalSummaryRoundSummary[] | null;
  completionRequirementCoverage?: LoopFinalSummaryAcceptanceCheck[] | null;
};

export type LoopFinalSummaryDecision = {
  finalSummary?: string | null;
  answerConclusion?: string | null;
  roundSummaries?: LoopFinalSummaryRoundSummary[] | null;
  requirementCoverage?: LoopFinalSummaryAcceptanceCheck[] | null;
  acceptance?: {
    passed?: boolean | null;
    summary?: string | null;
    checks?: LoopFinalSummaryAcceptanceCheck[] | null;
  } | null;
};

export function buildLoopGroupChatFinalStatusSection(task: {
  id: string;
  status: string;
  schedulingMode?: "classic" | "event_driven";
  currentRound?: number | null;
  updatedAt?: number | null;
  loopPlus?: unknown;
  runtimeInterrupted?: boolean;
  loopPlusBlockerKind?: "admin_required";
  loopExternalPrerequisite?: LoopExternalPrerequisite;
  userStopSource?: string;
  finalSummary?: string | null;
  answerConclusion?: string | null;
  estimatedRemainingRounds?: number | null;
} & LoopMainAiFailureState): LoopGroupChatFinalStatusSection | null {
  const status = String(task.status || "").trim();
  if (status === "completed") {
    const finalSummary = normalizeLoopGroupChatFinalSummary(task.finalSummary, "主任务已完成。");
    const answerConclusion = normalizeLoopGroupChatFinalSummary(task.answerConclusion, finalSummary);
    return {
      heading: "任务成功完成",
      terminalStatus: "completed",
      body: buildLoopGroupChatFinalStatusBody(
        task,
        "任务已成功完成。",
        "### 问题回答结论",
        answerConclusion,
        [{ heading: "### 完成摘要", body: finalSummary }],
      ),
    };
  }
  if (status === "needs-review" || status === "error" || status === "stopped") {
    const runtimeStopped = status === "stopped" && task.runtimeInterrupted && isLoopPlusWakeEnabled(task);
    const summary = status === "needs-review" ? resolveLoopNeedsReviewSummary(task)
      : runtimeStopped ? LOOP_PLUS_RUNTIME_INTERRUPTED_SUMMARY
      : normalizeLoopGroupChatFinalSummary(task.finalSummary, getDefaultLoopInterruptedSummary(status));
    const attempts = status === "error" && task.schedulingMode === "event_driven" && task.loopPlus ? latestLaunchFailures(task.loopPlus) : "";
    return {
      heading: "任务中断",
      terminalStatus: "interrupted",
      body: buildLoopGroupChatFinalStatusBody(
        task,
        task.loopPlusBlockerKind === "admin_required" ? "等待 Loop+ 管理员介入，十分钟巡检不会自动继续。处理完成后请手动继续。"
          : status === "needs-review" && task.loopExternalPrerequisite ? "当前交付受外部前置条件限制。"
          : isLoopPlusWakeEnabled(task) ? `${LOOP_PLUS_AUTO_RECOVERY_HINT}也可手动继续。`
          : status === "needs-review" ? "任务已暂停，整体任务尚未完成。" : "任务已中断，需要人工复核或继续。",
        status === "needs-review" ? "### 暂停说明" : "### 中断说明",
        attempts || summary,
        attempts && task.finalSummary ? [{ heading: "### 上次保存的中断说明", body: summary }] : [],
      ),
    };
  }
  return null;
}

function latestLaunchFailures(raw: unknown): string {
  try {
    const snapshot = createLoopPlusScheduler({ snapshot: raw }).snapshot();
    const latest = new Map(snapshot.seenAttempts.map(attempt => [attempt.subtaskId, attempt]));
    const events = new Map([snapshot.currentReview, ...snapshot.reviewQueue, ...(snapshot.reportQueue ?? [])]
      .filter(event => event !== null).map(event => [event.attemptId, event]));
    const failures = [...latest.values()].filter(attempt => attempt.outcome === "failed" && attempt.disposition !== "closed" && attempt.acceptance !== "cancelled")
      .map(attempt => `- ${attempt.attemptId}：${normalizeLoopSubtaskFailure(events.get(attempt.attemptId)?.detail) ?? "执行失败，等待复核"}`).join("\n");
    if (failures) return failures;
    return snapshot.seenAttempts.some(attempt => attempt.outcome === "failed" && latest.get(attempt.subtaskId)?.attemptId !== attempt.attemptId)
      ? "此前失败的子任务已有后续派发。请按当前派发和验收记录复核。" : "";
  } catch { return ""; }
}

function buildLoopGroupChatFinalStatusBody(
  task: {
    id: string;
    status: string;
    schedulingMode?: "classic" | "event_driven";
    currentRound?: number | null;
    updatedAt?: number | null;
    estimatedRemainingRounds?: number | null;
  },
  headline: string,
  summaryHeading: string,
  summary: string,
  extraSections: Array<{ heading: string; body: string }> = [],
): string {
  const lines = [
    headline,
    `- 状态：${task.status || "unknown"}`,
    `- Loop 任务：${task.id}`,
  ];
  if (task.schedulingMode === "event_driven") {
    lines.push("- 调度模式：Loop+ 事件驱动（不使用经典主任务轮次）");
  } else if (typeof task.currentRound === "number" && Number.isFinite(task.currentRound)) {
    lines.push(`- 当前主任务轮次：${Math.max(0, Math.floor(task.currentRound))}`);
  }
  if (typeof task.estimatedRemainingRounds === "number" && Number.isFinite(task.estimatedRemainingRounds)) {
    lines.push(`- 预计剩余轮次：${Math.max(0, Math.floor(task.estimatedRemainingRounds))} 轮`);
  }
  if (typeof task.updatedAt === "number" && Number.isFinite(task.updatedAt)) {
    lines.push(`- 更新时间：${new Date(task.updatedAt).toISOString()}`);
  }
  lines.push("", summaryHeading, summary);
  extraSections.forEach((section) => {
    const heading = normalizeLoopPlainText(section.heading);
    const body = normalizeLoopPlainText(section.body);
    if (heading && body) {
      lines.push("", heading, body);
    }
  });
  return lines.join("\n");
}

function normalizeLoopGroupChatFinalSummary(value: string | null | undefined, fallback: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || fallback;
}

function normalizeLoopPlainText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

export function resolveLoopAnswerConclusion(
  task: Pick<LoopFinalSummaryTask, "answerConclusion" | "finalSummary">,
  decision?: Pick<LoopFinalSummaryDecision, "answerConclusion" | "finalSummary"> | null,
): string {
  return normalizeLoopPlainText(decision?.answerConclusion)
    || normalizeLoopPlainText(task.answerConclusion)
    || normalizeLoopPlainText(decision?.finalSummary)
    || normalizeLoopPlainText(task.finalSummary)
    || "无";
}

export function buildLoopAnswerConclusionMarkdown(
  task: Pick<LoopFinalSummaryTask, "answerConclusion" | "finalSummary">,
  decision?: Pick<LoopFinalSummaryDecision, "answerConclusion" | "finalSummary"> | null,
): string {
  return [
    "## 问题回答结论",
    "",
    resolveLoopAnswerConclusion(task, decision),
  ].join("\n");
}

function resolveLoopOverallFinalSummary(
  task: Pick<LoopFinalSummaryTask, "finalSummary">,
  decision?: Pick<LoopFinalSummaryDecision, "finalSummary"> | null,
): string {
  return normalizeLoopPlainText(decision?.finalSummary)
    || normalizeLoopPlainText(task.finalSummary)
    || "无";
}

export function buildLoopFinalSummaryMarkdown(
  task: LoopFinalSummaryTask,
  decision?: LoopFinalSummaryDecision | null,
): string {
  const roundSummaries = Array.isArray(decision?.roundSummaries)
    ? decision.roundSummaries.slice().sort((left, right) => left.round - right.round)
    : (Array.isArray(task.completionRoundSummaries)
      ? task.completionRoundSummaries.slice().sort((left, right) => left.round - right.round)
      : []);
  const requirementCoverage = Array.isArray(decision?.requirementCoverage)
    ? decision.requirementCoverage
    : (Array.isArray(task.completionRequirementCoverage) ? task.completionRequirementCoverage : []);
  const acceptanceChecks = Array.isArray(decision?.acceptance?.checks) ? decision.acceptance?.checks ?? [] : [];
  const reportDriven = task.schedulingMode !== "event_driven" && !decision?.acceptance;
  const answerConclusion = resolveLoopAnswerConclusion(task, decision);
  const finalSummary = resolveLoopOverallFinalSummary(task, decision);
  const lines: string[] = [
    "# Loop 任务最终总结",
    "",
    `- 任务 ID：${task.id}`,
    `- 会话 ID：${task.sessionId ?? "unknown"}`,
    `- 生成时间：${new Date().toISOString()}`,
    ...(reportDriven ? ["- 完成依据：子任务汇报（未进行主模型验收）"] : []),
    ...(typeof decision?.acceptance?.passed === "boolean"
      ? [`- 验收状态：${decision.acceptance.passed ? "通过" : "未通过"}`] : []),
    "",
    "## 问题回答结论",
    answerConclusion,
  ];

  if (decision?.acceptance || roundSummaries.length > 0) {
    lines.push("");
    lines.push("## 子任务完成摘要");
    if (roundSummaries.length === 0) {
      lines.push("- 无可用的子任务摘要。");
    } else {
      roundSummaries.forEach((item) => {
        const subtaskSuffix = item.subtaskId ? `（${item.subtaskId}）` : "";
        lines.push(`- 第 ${item.round} 轮 ${item.title}${subtaskSuffix}：${item.summary}`);
      });
    }
  }

  if (decision?.acceptance) {
    lines.push("");
    lines.push("## 验收结果");
    if (decision?.acceptance?.summary) {
      lines.push(decision.acceptance.summary);
    }
    if (acceptanceChecks.length > 0) {
      lines.push("");
      acceptanceChecks.forEach((check) => {
        const detail = check.detail ? `（${check.detail}）` : "";
        lines.push(`- ${check.name}：${check.passed ? "通过" : "未通过"}${detail}`);
      });
    }
  }

  if (decision?.acceptance || requirementCoverage.length > 0) {
    lines.push("");
    lines.push("## 用户需求覆盖");
    if (requirementCoverage.length === 0) {
      lines.push("- 无可用的需求覆盖项。");
    } else {
      requirementCoverage.forEach((item) => {
        const detail = item.detail ? `（${item.detail}）` : "";
        lines.push(`- ${item.name}：${item.passed ? "已覆盖" : "未覆盖"}${detail}`);
      });
    }
  }

  lines.push("");
  lines.push("## 整体任务总结");
  lines.push(finalSummary);
  return `${lines.join("\n")}\n`;
}

function getDefaultLoopInterruptedSummary(status: string): string {
  if (status === "needs-review") {
    return "任务已进入人工复核，自动执行中断。";
  }
  if (status === "error") {
    return "任务执行出错，自动执行中断。";
  }
  if (status === "stopped") {
    return "任务已停止。";
  }
  return "任务已中断。";
}
