import type { LoopPlusSchedulerPhase } from "./loopPlusScheduler";
import type { LoopExternalPrerequisite } from "./loopBlocker";

export const LOOP_PLUS_INTERRUPTION_PHASES = [
  "idle",
  "waiting",
  "review_ready",
  "reviewing",
  "stopped",
  "completed",
] as const satisfies readonly LoopPlusSchedulerPhase[];

export const LOOP_PLUS_INTERRUPTION_REASONS = [
  "user-stop",
  "runtime-interrupted",
  "execution-error",
  "persistence-failure",
  "background-subtask-failure",
] as const;

export type LoopPlusInterruptionReason = typeof LOOP_PLUS_INTERRUPTION_REASONS[number];

export type LoopPlusInterruptionSource = {
  phase: LoopPlusSchedulerPhase;
  reason: LoopPlusInterruptionReason;
};

const LOOP_PLUS_INTERRUPTION_PHASE_SET = new Set<string>(LOOP_PLUS_INTERRUPTION_PHASES);
const LOOP_PLUS_INTERRUPTION_REASON_SET = new Set<string>(LOOP_PLUS_INTERRUPTION_REASONS);

export function readLoopPlusInterruptionPhase(value: unknown): LoopPlusSchedulerPhase | undefined {
  return typeof value === "string" && LOOP_PLUS_INTERRUPTION_PHASE_SET.has(value)
    ? value as LoopPlusSchedulerPhase
    : undefined;
}

export function readLoopPlusInterruptionSource(value: unknown): LoopPlusInterruptionSource | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as { phase?: unknown; reason?: unknown };
  const phase = readLoopPlusInterruptionPhase(record.phase);
  const reason = typeof record.reason === "string" && LOOP_PLUS_INTERRUPTION_REASON_SET.has(record.reason)
    ? record.reason as LoopPlusInterruptionReason
    : undefined;
  return phase && reason ? { phase, reason } : undefined;
}

export function classifyLoopPlusInterruption(input: {
  status: "error" | "stopped";
  userStopSource?: "ai-panel" | "group-chat";
  persistenceFailure?: boolean;
  backgroundSubtaskFailure?: boolean;
}): LoopPlusInterruptionReason {
  if (input.persistenceFailure) return "persistence-failure";
  if (input.userStopSource) return "user-stop";
  if (input.status === "stopped") return "runtime-interrupted";
  if (input.backgroundSubtaskFailure) return "background-subtask-failure";
  return "execution-error";
}

export const LOOP_PLUS_AUTO_RECOVERY_WINDOW_MS = 60 * 60 * 1000;
export function isRecentLoopPlusInterruption(interruptedAt: number, now: number): boolean {
  return Number.isFinite(interruptedAt) && interruptedAt > 0 && interruptedAt <= now && now - interruptedAt <= LOOP_PLUS_AUTO_RECOVERY_WINDOW_MS;
}

export const LOOP_PLUS_AUTO_RECOVERY_HINT = "十分钟巡检仅在 AI 助手中主任务标签仍打开且中断不超过一小时时自动恢复。";
export const LOOP_PLUS_RUNTIME_INTERRUPTED_SUMMARY = `扩展宿主未检测到主任务调度器。已保留任务进度。${LOOP_PLUS_AUTO_RECOVERY_HINT}`;

export function isLoopPlusWakeEnabled(task: {
  schedulingMode?: string | null;
  status: string;
  userStopSource?: string | null;
  loopPlusBlockerKind?: "admin_required";
  loopExternalPrerequisite?: LoopExternalPrerequisite;
}): boolean {
  return task.schedulingMode === "event_driven" && task.status !== "completed" && !task.userStopSource
    && task.loopPlusBlockerKind !== "admin_required" && !(task.status === "needs-review" && task.loopExternalPrerequisite);
}
