import { createHash } from "crypto";
import {
  classifyLoopPlusInterruption,
  readLoopPlusInterruptionPhase,
  type LoopPlusInterruptionReason,
} from "./loopPlusDiagnostics";
import { resolveLoopAnswerConclusion } from "../loopFinalSummary";
import { normalizeLoopBlockedSummary } from "../loopBlockedSummary";
import {
  isLoopMainAiFailureLimitReached,
  LOOP_MAIN_AI_FAILURE_LIMIT,
  type LoopMainAiFailureState,
} from "../loopMainFailure";
import { ORCHESTRATOR_CLARIFICATION_LIMIT } from "../orchestratorClarification";
import { buildLoopBatchProgressPatch, countLoopProgressRequirements } from "../loopProgressEstimate";
import { getUnresolvedLoopUnstartedNotices } from "../loopOrphanNotice";
import type {
  LoopMainDecision,
  LoopSchedulingMode,
  LoopSubtaskDecision,
  LoopSubtaskRecord,
  LoopTaskRecord,
} from "../loopTaskStore";

export const LOOP_EVENT_DRIVEN_INTERRUPT_SUMMARY = "Loop+ orchestration stopped after an error. The scheduling snapshot was not cleared or downgraded.";

export type LoopMainDecisionTransitionStatus = "completed" | "continue" | "blocked" | "clarify";

export type LoopMainDecisionContext = {
  task: LoopTaskRecord;
  decision: LoopMainDecision;
  progressSnapshot?: ClassicProgressSnapshot;
  deferTerminalStatus?: boolean;
  now: number;
};

export type LoopMainDecisionTransition = {
  status: LoopMainDecisionTransitionStatus;
  patch: Partial<LoopTaskRecord>;
  subtasks?: LoopSubtaskRecord[];
  appendDecisionMessages: boolean;
};

export type LoopStopContext = {
  task: LoopTaskRecord;
  userStopSource?: LoopTaskRecord["userStopSource"];
  now: number;
  finalSummary?: string;
  subtaskSummary?: string;
};

export type LoopStopMemberUpdate = {
  persist: boolean;
  subTasks: LoopSubtaskRecord[];
};

export type LoopStopTransition = {
  idempotent: boolean;
  preserveActivitySnapshot: boolean;
  abortClarification: boolean;
  refreshGroupChat: boolean;
  patch: Partial<LoopTaskRecord>;
  activity: LoopStopMemberUpdate;
};

export type LoopInterruptContext = {
  task: LoopTaskRecord | null;
  status: "error" | "stopped";
  source: "main" | "subtask";
  failureMessage?: string | null;
  now: number;
};

export type LoopInterruptTransition = {
  idempotent: boolean;
  preserveActivitySnapshot: boolean;
  applyMainAiFailureCount: boolean;
  appendNeedsReviewMessage: boolean;
  patch: Partial<LoopTaskRecord>;
};

export type LoopMainDecisionStrategy = (context: LoopMainDecisionContext) => LoopMainDecisionTransition;

export type LoopStopStrategy = (context: LoopStopContext) => LoopStopTransition;

export type LoopInterruptStrategy = (context: LoopInterruptContext) => LoopInterruptTransition;

export type LoopTaskTransitionStrategyRegistry = {
  mainDecision: {
    completed: LoopMainDecisionStrategy;
    clarify: LoopMainDecisionStrategy;
    blocked: LoopMainDecisionStrategy;
    continue: LoopMainDecisionStrategy;
  };
  stop: {
    classic: LoopStopStrategy;
    event_driven: LoopStopStrategy;
  };
  interrupt: {
    classic: LoopInterruptStrategy;
    event_driven: LoopInterruptStrategy;
  };
};

export function buildLoopSubtaskId(title: string): string {
  return `subtask_${createHash("sha1").update(title).digest("hex").slice(0, 10)}`;
}

export function getLoopDecisionSubtasks(decision: LoopMainDecision): LoopSubtaskDecision[] {
  if (Array.isArray(decision.subtasks) && decision.subtasks.length > 0) {
    return decision.subtasks;
  }
  return decision.subtask ? [decision.subtask] : [];
}

export function getActiveLoopSubtaskIds(task: Pick<LoopTaskRecord, "activeSubtaskId" | "activeSubtaskIds">): string[] {
  const ids = Array.isArray(task.activeSubtaskIds) ? task.activeSubtaskIds : [];
  const normalized = ids.filter((id) => typeof id === "string" && id.trim());
  if (task.activeSubtaskId && !normalized.includes(task.activeSubtaskId)) {
    normalized.unshift(task.activeSubtaskId);
  }
  return Array.from(new Set(normalized));
}

export type LoopSubtaskTerminalUpdate = {
  status: "committed" | "stale";
  subTasks: LoopSubtaskRecord[];
  activeSubtaskIds: string[];
  activeSubtaskId: string | null;
  alreadyCommitted: boolean;
};

export type LoopSubtaskActivityUpdate = "release" | "preserve" | "reserve";

/** Settles one classic attempt against the latest parent snapshot without reviving or overwriting a reused ID. */
export function buildLoopSubtaskTerminalUpdate(
  task: LoopTaskRecord,
  subtaskId: string,
  attemptId: string | undefined,
  status: LoopSubtaskRecord["status"],
  update: Partial<Omit<LoopSubtaskRecord, "id" | "status">>,
  activityUpdate?: LoopSubtaskActivityUpdate,
): LoopSubtaskTerminalUpdate {
  const member = task.subTasks.find((item) => item.id === subtaskId);
  const isCurrentAttempt = !attemptId || member?.classicAttemptId === attemptId;
  if (!member || !isCurrentAttempt) {
    const activeSubtaskIds = getActiveLoopSubtaskIds(task);
    return { status: "stale", subTasks: task.subTasks, activeSubtaskIds,
      activeSubtaskId: activeSubtaskIds[0] ?? null, alreadyCommitted: false };
  }

  const alreadyCommitted = member.status === status && status === "completed";
  const subTasks = alreadyCommitted ? task.subTasks : task.subTasks.map((item) => item.id === subtaskId
    ? { ...item, ...update, status }
    : item);
  const currentActiveSubtaskIds = getActiveLoopSubtaskIds(task);
  const activity = activityUpdate ?? (status === "completed" || status === "skipped" ? "release" : "preserve");
  const activeSubtaskIds = activity === "release"
    ? currentActiveSubtaskIds.filter((id) => id !== subtaskId)
    : activity === "reserve" && !currentActiveSubtaskIds.includes(subtaskId)
      ? [...currentActiveSubtaskIds, subtaskId]
      : currentActiveSubtaskIds;
  return { status: "committed", subTasks, activeSubtaskIds,
    activeSubtaskId: activeSubtaskIds[0] ?? null, alreadyCommitted };
}

export function upsertLoopTransitionSubtask(
  task: LoopTaskRecord,
  subtask: LoopSubtaskDecision,
  now: number,
): { record: LoopSubtaskRecord; nextSubtasks: LoopSubtaskRecord[] } {
  const id = subtask.id && subtask.id.trim() ? subtask.id.trim() : buildLoopSubtaskId(subtask.title);
  const nextSubtasks = [...task.subTasks];
  const existingIndex = nextSubtasks.findIndex((item) => item.id === id);
  const record: LoopSubtaskRecord = {
    id,
    title: subtask.title,
    prompt: subtask.prompt,
    progressWeightPercent: subtask.progressWeightPercent,
    continueFromSubtaskId: subtask.continueFromSubtaskId,
    conflictGroup: subtask.conflictGroup,
    writeFiles: subtask.writeFiles,
    status: task.schedulingMode === "event_driven" ? "running" : "pending",
    updatedAt: now,
  };
  if (existingIndex >= 0) {
    const existing = nextSubtasks[existingIndex];
    if (task.schedulingMode === "event_driven") {
      const { skillIds: _skillIds, skillGuidance: _skillGuidance, ...previous } = existing;
      nextSubtasks[existingIndex] = { ...previous, ...record, status: existing.status === "completed" ? "completed" : "running" };
    } else {
      // A stable ID can resume its CLI session, but this dispatch gets a fresh result and report file.
      if (existing.executionSession) record.executionSession = existing.executionSession;
      record.progressWeightPercent = existing.progressWeightPercent ?? subtask.progressWeightPercent;
      if (existing.progressCredited) record.progressCredited = true;
      nextSubtasks[existingIndex] = record;
    }
    return { record: nextSubtasks[existingIndex], nextSubtasks };
  }
  nextSubtasks.push(record);
  return { record, nextSubtasks };
}

export function upsertLoopTransitionSubtasks(
  task: LoopTaskRecord,
  subtasks: readonly LoopSubtaskDecision[],
  now: number,
): { records: LoopSubtaskRecord[]; nextSubtasks: LoopSubtaskRecord[] } {
  let nextSubtasks = [...task.subTasks];
  const records: LoopSubtaskRecord[] = [];
  subtasks.forEach((subtask) => {
    const result = upsertLoopTransitionSubtask({ ...task, subTasks: nextSubtasks }, subtask, now);
    nextSubtasks = result.nextSubtasks;
    records.push(result.record);
  });
  return { records, nextSubtasks };
}

export function loopInterruptFailureLimitPatch(
  failureState: Pick<LoopMainAiFailureState, "mainAiFailureCount" | "mainAiFailureLimitReached">,
  failureMessage?: string | null,
): Partial<LoopTaskRecord> {
  if (!isLoopMainAiFailureLimitReached(failureState)) {
    return {};
  }
  return {
    status: "needs-review",
    finalSummary: [
      `主任务 AI 调用已连续失败 ${failureState.mainAiFailureCount}/${LOOP_MAIN_AI_FAILURE_LIMIT} 次，自动派发已停止。`,
      failureMessage ? `最近一次失败：${failureMessage}` : "",
    ].filter(Boolean).join("\n"),
  };
}

function clearedActiveSubtasks(): Pick<LoopTaskRecord, "activeSubtaskId" | "activeSubtaskIds"> {
  return {
    activeSubtaskId: null,
    activeSubtaskIds: [],
  };
}

function applyCompletedLoopMainDecision(context: LoopMainDecisionContext): LoopMainDecisionTransition {
  const unresolvedNotices = getUnresolvedLoopUnstartedNotices(context.task);
  const hasBlockedMembers = context.task.schedulingMode !== "event_driven"
    && context.task.subTasks.some(item => item.status === "blocked");
  if (hasBlockedMembers || unresolvedNotices.length > 0) {
    const reasons = [
      ...(hasBlockedMembers ? ["经典 Loop 尚有未处置的 blocked 子任务，不能完成。"] : []),
      ...(unresolvedNotices.length
        ? [`未启动子任务 ${unresolvedNotices.map(notice => notice.subtaskId).join("、")} 尚未重新派发或处置，通知仍保留为待办。`]
        : []),
    ];
    return {
      status: "blocked",
      appendDecisionMessages: true,
      patch: {
        status: "needs-review",
        finalSummary: reasons.join(" "),
        updatedAt: context.now,
      },
    };
  }
  return {
    status: "completed",
    appendDecisionMessages: true,
    patch: {
      status: "completed",
      ...clearedActiveSubtasks(),
      answerConclusion: resolveLoopAnswerConclusion(context.task, context.decision),
      finalSummary: context.decision.finalSummary,
      estimatedRemainingRounds: 0,
      completionRoundSummaries: context.decision.roundSummaries ?? context.task.completionRoundSummaries,
      completionRequirementCoverage: context.decision.requirementCoverage ?? context.task.completionRequirementCoverage,
      updatedAt: context.now,
    },
  };
}

function applyClarifyLoopMainDecision(context: LoopMainDecisionContext): LoopMainDecisionTransition {
  const count = context.task.clarificationCount ?? 0;
  if (!context.decision.clarification || count >= ORCHESTRATOR_CLARIFICATION_LIMIT) {
    return {
      status: "blocked",
      appendDecisionMessages: true,
      patch: {
        status: "needs-review",
        ...clearedActiveSubtasks(),
        pendingClarification: undefined,
        finalSummary: context.decision.finalSummary ?? "Main task asked for clarification too many times.",
        updatedAt: context.now,
      },
    };
  }
  return {
    status: "clarify",
    appendDecisionMessages: true,
    patch: {
      status: "running",
      pendingClarification: context.decision.clarification,
      clarificationCount: count + 1,
      ...(context.decision.finalSummary ? { finalSummary: context.decision.finalSummary } : {}),
      ...(typeof context.decision.estimatedRemainingRounds === "number"
        ? { estimatedRemainingRounds: context.decision.estimatedRemainingRounds }
        : {}),
      updatedAt: context.now,
    },
  };
}

function applyBlockedLoopMainDecision(context: LoopMainDecisionContext): LoopMainDecisionTransition {
  const unresolvedNotices = getUnresolvedLoopUnstartedNotices(context.task);
  const summary = normalizeLoopBlockedSummary(context.decision.finalSummary);
  return {
    status: "blocked",
    appendDecisionMessages: true,
    patch: {
      status: "needs-review",
      ...clearedActiveSubtasks(),
      loopExternalPrerequisite: context.decision.blocker?.externalPrerequisite,
      finalSummary: unresolvedNotices.length
        ? `${summary}\n未启动子任务 ${unresolvedNotices.map(notice => notice.subtaskId).join("、")} 仍保留为待办，等待明确依赖或按原 ID 重新派发。`
        : summary,
      ...(typeof context.decision.estimatedRemainingRounds === "number"
        ? { estimatedRemainingRounds: context.decision.estimatedRemainingRounds }
        : {}),
      updatedAt: context.now,
    },
  };
}

function applyContinueLoopMainDecision(context: LoopMainDecisionContext): LoopMainDecisionTransition {
  const decisionSubtasks = getLoopDecisionSubtasks(context.decision);
  if (decisionSubtasks.length === 0) {
    return {
      status: "blocked",
      appendDecisionMessages: false,
      patch: {
        status: "needs-review",
        ...clearedActiveSubtasks(),
        finalSummary: "Main task returned continue without subtasks.",
        updatedAt: context.now,
      },
    };
  }
  const batch = upsertLoopTransitionSubtasks(context.task, decisionSubtasks, context.now);
  if (context.task.schedulingMode !== "event_driven") {
    batch.records = batch.records.map(record => ({ ...record, status: "pending" }));
    const selected = new Set(batch.records.map(item => item.id));
    batch.nextSubtasks = batch.nextSubtasks.map(item => selected.has(item.id) ? { ...item, status: "pending" } : item);
  }
  const persistedActive = getActiveLoopSubtaskIds(context.task).filter((id) => context.task.subTasks.some((item) =>
    item.id === id && (item.status === "running" || item.status === "pending" || item.status === "blocked")));
  const activeSubtaskIds = [...new Set([...persistedActive, ...batch.records.map((item) => item.id)])];
  const selectedIds = new Set(batch.records.map(item => item.id));
  const resolvedNoticeKeys = new Set(getUnresolvedLoopUnstartedNotices(context.task)
    .filter(notice => selectedIds.has(notice.subtaskId))
    .map(notice => notice.key));
  const loopOrphanNotices = resolvedNoticeKeys.size
    ? context.task.loopOrphanNotices?.map(notice => resolvedNoticeKeys.has(notice.key)
      ? { ...notice, disposition: "redispatched" as const }
      : notice)
    : undefined;
  return {
    status: "continue",
    appendDecisionMessages: true,
    subtasks: batch.records,
    patch: {
      status: "running",
      activeSubtaskId: activeSubtaskIds[0] ?? null,
      activeSubtaskIds,
      subTasks: batch.nextSubtasks,
      ...(loopOrphanNotices ? { loopOrphanNotices } : {}),
      ...(typeof context.decision.estimatedRemainingRounds === "number"
        ? { estimatedRemainingRounds: context.decision.estimatedRemainingRounds }
        : {}),
      updatedAt: context.now,
    },
  };
}

function stoppedLoopSubtasks(
  task: LoopTaskRecord,
  now: number,
  subtaskSummary?: string,
): LoopSubtaskRecord[] {
  const activeSubtaskIds = new Set(getActiveLoopSubtaskIds(task));
  return task.subTasks.map((subtask) => {
    const shouldStopSubtask = activeSubtaskIds.has(subtask.id)
      || subtask.status === "running"
      || subtask.status === "pending";
    if (!shouldStopSubtask) {
      return subtask;
    }
    return {
      ...subtask,
      status: "blocked",
      ...(subtask.summary || subtaskSummary ? { summary: subtask.summary || subtaskSummary } : {}),
      updatedAt: now,
    };
  });
}

function stoppedLoopMembers(context: LoopStopContext): LoopStopMemberUpdate {
  return {
    persist: false,
    subTasks: stoppedLoopSubtasks(context.task, context.now, context.subtaskSummary),
  };
}

function idempotentLoopStop(task: LoopTaskRecord, preserveActivitySnapshot: boolean): LoopStopTransition {
  return {
    idempotent: true,
    preserveActivitySnapshot,
    abortClarification: false,
    refreshGroupChat: false,
    patch: {},
    activity: {
      persist: false,
      subTasks: task.subTasks,
    },
  };
}

function applyClassicLoopStop(context: LoopStopContext): LoopStopTransition {
  if (context.task.status === "completed") {
    return idempotentLoopStop(context.task, true);
  }
  const activity = stoppedLoopMembers(context);
  return {
    idempotent: false,
    preserveActivitySnapshot: false,
    abortClarification: true,
    refreshGroupChat: true,
    activity: {
      ...activity,
      persist: true,
    },
    patch: {
      status: "stopped",
      routeCapabilityHold: undefined,
      ...clearedActiveSubtasks(),
      pendingClarification: undefined,
      subTasks: activity.subTasks,
      ...(context.finalSummary ? { finalSummary: context.finalSummary } : {}),
      ...loopPlusInterruptionPatch(context.task, classifyLoopPlusInterruption({ status: "stopped", userStopSource: context.userStopSource })),
      updatedAt: context.now,
    },
  };
}

function applyEventDrivenLoopStop(context: LoopStopContext): LoopStopTransition {
  if (context.task.status === "completed") {
    return idempotentLoopStop(context.task, true);
  }
  return {
    idempotent: false,
    preserveActivitySnapshot: true,
    abortClarification: true,
    refreshGroupChat: true,
    activity: stoppedLoopMembers(context),
    patch: {
      status: "stopped",
      schedulingMode: "event_driven",
      pendingClarification: undefined,
      ...(context.finalSummary ? { finalSummary: context.finalSummary } : {}),
      ...loopPlusInterruptionPatch(context.task, classifyLoopPlusInterruption({ status: "stopped", userStopSource: context.userStopSource })),
      updatedAt: context.now,
    },
  };
}

function loopPlusInterruptionPatch(
  task: LoopTaskRecord | null,
  reason: LoopPlusInterruptionReason,
): Pick<LoopTaskRecord, "loopPlusInterruption"> | Record<string, never> {
  const snapshot = task?.loopPlus;
  const phase = readLoopPlusInterruptionPhase(
    snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      ? (snapshot as { phase?: unknown }).phase
      : undefined,
  );
  return phase ? { loopPlusInterruption: { phase, reason } } : {};
}

function ignoredLoopInterrupt(preserveActivitySnapshot: boolean): LoopInterruptTransition {
  return {
    idempotent: true,
    preserveActivitySnapshot,
    applyMainAiFailureCount: false,
    appendNeedsReviewMessage: false,
    patch: {},
  };
}

function applyClassicLoopInterrupt(context: LoopInterruptContext): LoopInterruptTransition {
  if (context.task && context.task.status !== "running") {
    return ignoredLoopInterrupt(true);
  }
  return {
    idempotent: false,
    preserveActivitySnapshot: false,
    applyMainAiFailureCount: context.source === "main" && context.status === "error",
    appendNeedsReviewMessage: true,
    patch: {
      status: context.status,
      ...clearedActiveSubtasks(),
      pendingClarification: undefined,
      ...loopPlusInterruptionPatch(context.task, classifyLoopPlusInterruption({
        status: context.status,
        backgroundSubtaskFailure: context.source === "subtask" && context.status === "error",
      })),
      updatedAt: context.now,
    },
  };
}

function applyEventDrivenLoopInterrupt(context: LoopInterruptContext): LoopInterruptTransition {
  if (!context.task || context.task.status !== "running") {
    return ignoredLoopInterrupt(true);
  }
  const failureMessage = context.failureMessage?.trim() || "";
  return {
    idempotent: false,
    preserveActivitySnapshot: true,
    applyMainAiFailureCount: false,
    appendNeedsReviewMessage: true,
    patch: {
      status: "error",
      schedulingMode: "event_driven",
      finalSummary: failureMessage || LOOP_EVENT_DRIVEN_INTERRUPT_SUMMARY,
      ...loopPlusInterruptionPatch(context.task, classifyLoopPlusInterruption({
        status: "error",
        backgroundSubtaskFailure: context.source === "subtask",
      })),
      updatedAt: context.now,
    },
  };
}

export const loopTaskTransitionStrategies: LoopTaskTransitionStrategyRegistry = {
  mainDecision: {
    completed: applyCompletedLoopMainDecision,
    clarify: applyClarifyLoopMainDecision,
    blocked: applyBlockedLoopMainDecision,
    continue: applyContinueLoopMainDecision,
  },
  stop: {
    classic: applyClassicLoopStop,
    event_driven: applyEventDrivenLoopStop,
  },
  interrupt: {
    classic: applyClassicLoopInterrupt,
    event_driven: applyEventDrivenLoopInterrupt,
  },
};

function resolveLoopMainDecisionStrategy(status: LoopMainDecision["status"]): LoopMainDecisionStrategy {
  switch (status) {
    case "completed":
      return loopTaskTransitionStrategies.mainDecision.completed;
    case "clarify":
      return loopTaskTransitionStrategies.mainDecision.clarify;
    case "blocked":
      return loopTaskTransitionStrategies.mainDecision.blocked;
    case "waiting":
      return loopTaskTransitionStrategies.mainDecision.blocked;
    case "continue":
      return loopTaskTransitionStrategies.mainDecision.continue;
    default:
      return loopTaskTransitionStrategies.mainDecision.continue;
  }
}

export function nextClassicReportAt(task: LoopTaskRecord, now: number): number {
  // A legacy round or another member may settle in the same millisecond.
  const latestRoundAt = task.rounds.reduce((at, run) => Math.max(at, run.endedAt), task.loopProgressReportAt ?? 0);
  const latest = task.subTasks.reduce((at, item) => Math.max(at, item.progressReportedAt ?? 0), latestRoundAt);
  return Math.max(now, latest + 1);
}

type ClassicProgressReport = { subtaskId?: string; at: number; delivered: boolean };
export type ClassicProgressSnapshot = { reports: ClassicProgressReport[]; through: number; batchOpen: boolean };

export function captureClassicProgress(task: LoopTaskRecord, batchOpen: boolean, before = Infinity): ClassicProgressSnapshot {
  const last = task.loopProgressReportAt ?? -1;
  const members = new Map(task.subTasks.map(item => [item.id, item]));
  const activeIds = new Set(getActiveLoopSubtaskIds(task));
  const reports: ClassicProgressReport[] = [];
  for (const item of members.values()) {
    if (item.progressReportedAt !== undefined && item.progressReportedAt > last && item.progressReportedAt <= before) {
      reports.push({ subtaskId: item.id, at: item.progressReportedAt, delivered: item.status === "completed" });
    }
  }
  // Older records only have execution rounds. Preserve their last-batch baseline on first resume.
  const legacy = task.rounds.filter(run => {
    if (run.role !== "subtask" || run.endedAt <= last || run.endedAt > before) return false;
    const member = run.subtaskId ? members.get(run.subtaskId) : undefined;
    if (member?.progressReportedAt !== undefined) return false;
    return !batchOpen || (member && !activeIds.has(member.id) && (member.status === "completed" || member.status === "skipped"));
  });
  const latestRound = legacy.reduce((round, run) => Math.max(round, run.round), 0);
  let through = reports.reduce((at, report) => Math.max(at, report.at), last);
  for (const run of legacy) {
    through = Math.max(through, run.endedAt);
    if (last < 0 && run.round !== latestRound) continue;
    const skipped = run.subtaskId && members.get(run.subtaskId)?.status === "skipped";
    reports.push({ subtaskId: run.subtaskId, at: run.endedAt, delivered: run.status === "end" && !skipped });
  }
  return { reports, through, batchOpen };
}

export function classicReportProgressPatch(task: LoopTaskRecord, decision: LoopMainDecision, snapshot: ClassicProgressSnapshot): Partial<LoopTaskRecord> {
  const fresh = snapshot.reports.filter(report => report.at > (task.loopProgressReportAt ?? -1));
  return {
    ...buildLoopBatchProgressPatch(task, "loopProgressPercent", decision.progressPercent,
      countLoopProgressRequirements(task.supplementalRequirements), !snapshot.batchOpen),
    ...(fresh.length ? { loopProgressReportAt: snapshot.through } : {}),
  };
}

export function transitionLoopMainDecision(context: LoopMainDecisionContext): LoopMainDecisionTransition {
  const transition = resolveLoopMainDecisionStrategy(context.decision.status)(context);
  if (context.task.schedulingMode === "event_driven" || !transition.appendDecisionMessages) {
    return transition;
  }
  if (context.deferTerminalStatus && (context.decision.status === "completed" || context.decision.status === "blocked")) {
    const snapshot = context.progressSnapshot ?? captureClassicProgress(context.task, false);
    transition.patch.status = "running";
    delete transition.patch.loopExternalPrerequisite;
    Object.assign(transition.patch, classicReportProgressPatch(context.task, context.decision, snapshot));
    if (context.decision.status === "completed") transition.patch.loopProgressPercent = 100;
    return transition;
  }
  if (transition.status === "completed") {
    transition.patch.loopProgressPercent = 100;
  } else {
    const mainTurn = context.task.rounds.find(run => run.role === "main" && run.round === context.task.currentRound);
    const snapshot = context.progressSnapshot ?? captureClassicProgress(context.task, false, mainTurn?.startedAt);
    Object.assign(transition.patch, classicReportProgressPatch(context.task, context.decision, snapshot));
  }
  return transition;
}

export function transitionLoopTaskStop(
  schedulingMode: LoopSchedulingMode | undefined,
  context: LoopStopContext,
): LoopStopTransition {
  if (schedulingMode === "event_driven") {
    return loopTaskTransitionStrategies.stop.event_driven(context);
  }
  return loopTaskTransitionStrategies.stop.classic(context);
}

export function transitionLoopTaskInterrupt(
  schedulingMode: LoopSchedulingMode | undefined,
  context: LoopInterruptContext,
): LoopInterruptTransition {
  if (schedulingMode === "event_driven") {
    return loopTaskTransitionStrategies.interrupt.event_driven(context);
  }
  return loopTaskTransitionStrategies.interrupt.classic(context);
}
