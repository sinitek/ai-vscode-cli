import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { BindingTiming } from "../interactive/codexReviewBindingTrace";
import { receiptValidationReasons, CLONE_REVIEW_EVENT_MAX, CLONE_REVIEW_EVENTS_PER_SESSION, CLONE_REVIEW_SESSION_MAX } from "../loopplusclonereview";

const stages = ["admission", "freeze", "binding", "transport", "start", "receipt", "late", "main", "panel"] as const;
const transportSteps = ["verify-executable", "prepare-scratch", "listen-relay", "launch-process", "initialize", "thread-seed-start", "thread-seed-validate",
  "thread-seed-turn", "thread-seed-history", "thread-fork-binding-check", "thread-fork", "thread-fork-validate",
  "review-turn-start", "review-turn-response"] as const;
export type TransportStep = typeof transportSteps[number];
const reasons = ["eligible", "frozen", "opening", "verified", "reports-read", "expired-before-start", "disabled", "unverified-cli",
  "unverified-route", "missing-snapshot", "material-missing", "binding-expired", "binding-refresh-failed",
  "binding-refreshed", "binding-refresh-timeout", "binding-refresh-cancelled",
  "identity-changed", "stale", "startup-failed", "timeout", "cancelled", "late", "duplicate", "invalid-receipt",
  "output-limit", "failed", "capacity", "invalid-request", "main-tab-busy", "runner-unavailable", "task-inactive",
  "task-read-unavailable", "identity-lock-present", "runner-replaced", "binding-context-missing", "thread-mismatch", "binding-recovery-requested",
  "identity-mismatch", "compaction-finished", "compaction-cancelled", "compaction-timeout", "launch-unverified", "provider-unavailable", "session-unavailable", "route-refresh-failed",
  "missing-readonly-delivery", "active-write-conflict", "reviewer-started", "attempt-not-completed", "batch-changed",
  "recovered-batch", "requires-main-review", "route-changed", "permit-missing", "permit-expired", "completion-unobserved", "unsupported-platform",
  "relay-input-invalid", "provider-request-failed", "provider-network-failed", "provider-bad-request",
  "provider-endpoint-missing", "provider-server-error", "provider-auth-rejected", "provider-rate-limited",
  "provider-response-invalid", "provider-stream-ended", "provider-stream-interrupted", "provider-stream-failed", "provider-incomplete", "provider-model-mismatch", ...transportSteps,
  "activity-active", "activity-inactive", "material-drift", "material-limit", "material-probe-limit", "material-read-failed",
  "material-git-retry", "material-git-unavailable", "material-git-read-failed", "material-path-missing", "material-declaration-invalid", ...receiptValidationReasons, "material-conflict"] as const;

export type ReviewDiagnosticReason = typeof reasons[number];
type Stage = typeof stages[number];
type RecordFields = Readonly<{ batch: string; taskRef?: string; reason: ReviewDiagnosticReason; elapsedMs: number; count: number;
  slot: number; slotItems?: number; bindingTiming?: BindingTiming }>;
export type ReviewDiagnosticSink = (event: `loop-plus-clone-review-${Stage}`, fields: RecordFields) => void | Promise<void>;

export function loopPlusReviewTaskRef(taskId: string): string {
  return createHash("sha256").update(taskId).digest("hex").slice(0, 16);
}

export function loopPlusReviewBatchRef(eventIds: readonly string[]): string | undefined {
  if (eventIds.length === 0) return undefined;
  return createHash("sha256").update(JSON.stringify(eventIds.slice(0, CLONE_REVIEW_EVENT_MAX))).digest("hex").slice(0, 16);
}

export class CloneReviewDiagnostics {
  private readonly batch = randomUUID();
  private readonly started = performance.now();
  private readonly seen = new Set<string>();

  constructor(private readonly sink?: ReviewDiagnosticSink, taskId?: string) {
    this.taskRef = taskId ? loopPlusReviewTaskRef(taskId) : undefined;
  }

  private readonly taskRef?: string;

  record(stage: Stage, reason: ReviewDiagnosticReason, count: number, slot = 0, slotItems?: number, bindingTiming?: BindingTiming): void {
    if (!this.sink || !stages.includes(stage) || !reasons.includes(reason) || !Number.isInteger(count)
      || count < 1 || count > CLONE_REVIEW_EVENT_MAX || !Number.isInteger(slot) || slot < 0 || slot > CLONE_REVIEW_SESSION_MAX
      || (slotItems !== undefined && (!slot || !Number.isInteger(slotItems) || slotItems < 1 || slotItems > CLONE_REVIEW_EVENTS_PER_SESSION))) return;
    const key = `${stage}:${slot}:${reason}`;
    if (!bindingTiming && this.seen.has(key)) return;
    this.seen.add(key);
    const fields = Object.freeze({ batch: this.batch, ...(this.taskRef ? { taskRef: this.taskRef } : {}), reason, count, slot,
      ...(slotItems === undefined ? {} : { slotItems }),
      ...(bindingTiming ? { bindingTiming } : {}),
      elapsedMs: Math.min(2_147_483_647, Math.max(0, Math.round(performance.now() - this.started))) });
    void Promise.resolve().then(() => this.sink?.(`loop-plus-clone-review-${stage}`, fields)).catch(() => undefined);
  }
}
