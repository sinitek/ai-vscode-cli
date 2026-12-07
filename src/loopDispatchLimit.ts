export const LOOP_PLUS_DECISION_SUBTASK_MAX = 6;
export const LOOP_PLUS_DECISION_SUBTASK_MIN = 1;
export const LOOP_PLUS_DECISION_SUBTASK_LIMIT = 20;
export const LOOP_TASK_DISPATCH_LIMIT_MAX = 30;

/** Task overrides are strict integers; global settings retain their existing 1–20 normalization. */
export function normalizeLoopTaskDispatchLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= LOOP_TASK_DISPATCH_LIMIT_MAX ? value : undefined;
}

export function resolveEffectiveLoopTaskDispatchLimit(taskValue: unknown, globalValue: unknown): number {
  return normalizeLoopTaskDispatchLimit(taskValue) ?? resolveLoopPlusDecisionSubtaskMax(globalValue);
}

/** Runtime callers can pass an already resolved task limit of 21–30. */
export function resolveLoopRuntimeDecisionSubtaskMax(value?: unknown): number {
  return normalizeLoopTaskDispatchLimit(value) ?? resolveLoopPlusDecisionSubtaskMax(value);
}

export function resolveLoopPlusDecisionSubtaskMax(value?: unknown): number {
  const numeric = typeof value === "number"
    ? value
    : (typeof value === "string" && value.trim() ? Number(value) : Number.NaN);
  if (!Number.isFinite(numeric)) {
    return LOOP_PLUS_DECISION_SUBTASK_MAX;
  }
  return Math.min(
    Math.max(Math.floor(numeric), LOOP_PLUS_DECISION_SUBTASK_MIN),
    LOOP_PLUS_DECISION_SUBTASK_LIMIT,
  );
}
