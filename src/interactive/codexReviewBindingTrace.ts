import { performance } from "node:perf_hooks";
import type { CloneReviewBindingDiagnosticReason } from "../loopplusclonereview";
import type { ProviderResponseDiagnostic } from "../loopPlusReviewProviderReasons";

export const CODEX_REVIEW_BINDING_TIMEOUT_MS = 30_000;
type Step = "compaction" | "queue" | "probe" | "task-identity" | "task-read" | "tab-context" | "config-path" | "config/read" | "account/read"
  | "config-source" | "getAuthStatus" | "config/value/write" | "provider-identity" | "executable-hash";
export type BindingTiming = ReturnType<CodexReviewBindingTrace["snapshot"]> & { phase?: "admission" | "start" | "fork" | "confirm" };
export type BindingReporter<R extends string = CloneReviewBindingDiagnosticReason> =
  (reason: R, timing?: BindingTiming, providerDiagnostic?: ProviderResponseDiagnostic) => void;

/** Per refresh. RPCs can overlap and the task identity guard can run many times. */
export class CodexReviewBindingTrace {
  private readonly started = performance.now();
  private readonly steps = new Map<Step, { calls: number; durationMs: number }>();
  private readonly active = new Map<Step, number>();
  private pendingAtAbort?: Step[];
  private failureStep?: Step;

  start(step: Step) {
    const start = performance.now();
    const measurement = this.steps.get(step) ?? { calls: 0, durationMs: 0 };
    this.steps.set(step, measurement);
    measurement.calls++;
    this.active.set(step, start);
    return () => {
      measurement.durationMs += performance.now() - start;
      this.active.delete(step);
    };
  }

  measureSync<T>(step: Step, read: () => T): T {
    const end = this.start(step);
    try { return read(); }
    catch (error) { this.reject(step); throw error; }
    finally { end(); }
  }

  async measure<T>(step: Step, read: () => Promise<T>): Promise<T> {
    const end = this.start(step);
    try { return await read(); }
    catch (error) { this.reject(step); throw error; }
    finally { end(); }
  }

  reject(step: Step): undefined {
    this.failureStep ??= step;
    return undefined;
  }

  interrupted(): void {
    this.pendingAtAbort ??= [...this.active.keys()];
  }

  snapshot() {
    const now = performance.now();
    return { durationMs: Math.round(now - this.started), probeBudgetMs: CODEX_REVIEW_BINDING_TIMEOUT_MS,
      ...(this.failureStep ? { failureStep: this.failureStep } : {}),
      ...(this.pendingAtAbort ? { pendingAtAbort: this.pendingAtAbort } : {}),
      steps: Object.fromEntries([...this.steps].map(([step, { calls, durationMs }]) => [
        step, { calls, durationMs: Math.round(durationMs + now - (this.active.get(step) ?? now)) },
      ])) };
  }
}
