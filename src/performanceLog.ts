import { createHash, randomUUID } from "crypto";
import { performance } from "perf_hooks";
import type { CliName } from "./cli/types";
import { writePerformanceLog } from "./logger";

export type PerformanceMode = "vibe" | "loop" | "loop_plus";
type PerformanceRole = "main" | "subtask";
type PerformancePhase = "invocation" | "config-queue" | "runner-dispatch" | "runner" | "main-decision" | "subtask-batch"
  | "main-turn" | "attempt" | "attempt-admission" | "attempt-execution" | "attempt-cleanup";
type PerformanceOutcome = "returned" | "threw" | "denied" | "completed" | "failed" | "stopped";
export type PerformanceSchedulingMode = "classic" | "event_driven";

export type PerformanceCorrelation = {
  schedulingMode?: PerformanceSchedulingMode;
  taskId?: string;
  logicalSubtaskId?: string;
  attemptId?: string;
  round?: number;
  failureCode?: string;
  failureCategory?: "protocol_incompatible" | "configuration" | "permission" | "transient_transport" | "execution" | "cancelled" | "unknown";
  routeFingerprint?: string;
};

export type PerformanceEntry = {
  traceId: string;
  mode: PerformanceMode;
  cli?: CliName;
  role?: PerformanceRole;
  phase: PerformancePhase;
  outcome: PerformanceOutcome;
  durationMs: number;
  schedulingMode?: PerformanceSchedulingMode;
  taskCorrelationId?: string;
  logicalSubtaskId?: string;
  attemptId?: string;
  round?: number;
  failureCode?: string;
  failureCategory?: PerformanceCorrelation["failureCategory"];
  routeFingerprint?: string;
};

export type PerformanceTrace = ReturnType<typeof createPerformanceTrace>;

const correlationKey = (id: string): string => createHash("sha256").update(id).digest("hex").slice(0, 24);

export function createPerformanceTrace(
  mode: PerformanceMode,
  cli?: CliName,
  role?: PerformanceRole,
  correlation?: PerformanceCorrelation,
) {
  const traceId = randomUUID();
  const sharedFields = {
    ...(correlation?.schedulingMode ? { schedulingMode: correlation.schedulingMode } : {}),
    ...(correlation?.taskId ? { taskCorrelationId: correlationKey(correlation.taskId) } : {}),
    ...(correlation?.logicalSubtaskId ? { logicalSubtaskId: correlationKey(correlation.logicalSubtaskId) } : {}),
    ...(correlation?.attemptId ? { attemptId: correlationKey(correlation.attemptId) } : {}),
    ...(Number.isSafeInteger(correlation?.round) && (correlation?.round ?? 0) >= 0 ? { round: correlation!.round } : {}),
    ...(isSafeFailureCode(correlation?.failureCode) ? { failureCode: correlation!.failureCode } : {}),
    ...(isFailureCategory(correlation?.failureCategory) ? { failureCategory: correlation.failureCategory } : {}),
    ...(isSafeRouteFingerprint(correlation?.routeFingerprint) ? { routeFingerprint: correlation!.routeFingerprint } : {}),
  };

  function start(phase: PerformancePhase): (outcome?: PerformanceOutcome, failure?: Pick<PerformanceCorrelation, "failureCode" | "failureCategory" | "routeFingerprint">) => void {
    const startedAt = performance.now();
    let recorded = false;
    return (outcome = "returned", failure) => {
      if (recorded) return;
      recorded = true;
      const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
      try {
        void writePerformanceLog({ traceId, mode, cli, role, phase, outcome, durationMs, ...sharedFields,
          ...(isSafeFailureCode(failure?.failureCode) ? { failureCode: failure.failureCode } : {}),
          ...(isFailureCategory(failure?.failureCategory) ? { failureCategory: failure.failureCategory } : {}),
          ...(isSafeRouteFingerprint(failure?.routeFingerprint) ? { routeFingerprint: failure.routeFingerprint } : {}),
        }).catch(() => undefined);
      } catch {}
    };
  }

  function measure<Result>(phase: PerformancePhase, operation: () => Promise<Result>,
    outcome?: (value: Result) => PerformanceOutcome): Promise<Result> {
    const finish = start(phase);
    try {
      const result = operation();
      void Promise.resolve(result).then((value) => {
        let settledOutcome: PerformanceOutcome = "returned";
        try { settledOutcome = outcome?.(value) ?? "returned"; }
        catch { settledOutcome = "returned"; }
        finish(settledOutcome);
      }, () => finish("threw")).catch(() => undefined);
      return result;
    } catch (error) {
      finish("threw");
      throw error;
    }
  }

  return { start, measure };
}

function isSafeFailureCode(value: unknown): value is string {
  return typeof value === "string" && value.length <= 96 && /^[A-Z][A-Z0-9_]*$/.test(value);
}

function isFailureCategory(value: unknown): value is NonNullable<PerformanceCorrelation["failureCategory"]> {
  return value === "protocol_incompatible" || value === "configuration" || value === "permission"
    || value === "transient_transport" || value === "execution" || value === "cancelled" || value === "unknown";
}

function isSafeRouteFingerprint(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9_.:-]+$/.test(value);
}
