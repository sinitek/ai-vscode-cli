import { setTimeout as waitForProbeRetry } from "node:timers/promises";
import type { BindingReporter, BindingTiming } from "../interactive/codexReviewBindingTrace";
import { isRetryableCloneReviewProbe, type CloneReviewBindingDiagnosticReason } from "../loopplusclonereview";
import type { CloneReviewDiagnostics, ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";

const REVIEW_PROBE_MAX_RETRIES = 1;
const REVIEW_PROBE_RETRY_INTERVAL_MS = 1_000;

type ReviewProbeOptions = Readonly<{
  reviewerCount: number;
  isSelectionCurrent: () => boolean;
  record: CloneReviewDiagnostics["record"];
  setReason: (reason: ReviewDiagnosticReason) => void;
  waitForRetry?: (ms: number, signal: AbortSignal) => Promise<void>;
}>;

/** Share one retry across all binding probes for the prepared batch. */
export function createLoopPlusReviewProbe({
  reviewerCount, isSelectionCurrent, record, setReason,
  waitForRetry = (ms, signal) => waitForProbeRetry(ms, undefined, { signal }),
}: ReviewProbeOptions) {
  let probeRetries = 0;

  return async function verifyBinding(phase: NonNullable<BindingTiming["phase"]>, signal: AbortSignal,
    check: (report: BindingReporter) => Promise<boolean | void>, reportSlot?: BindingReporter): Promise<boolean> {
    for (;;) {
      if (signal.aborted) return false;
      let cause: CloneReviewBindingDiagnosticReason | undefined;
      const report: BindingReporter = (code, timing, providerDiagnostic) => {
        if (phase === "fork" && !isRetryableCloneReviewProbe(code)) reportSlot?.(code, timing, providerDiagnostic);
        else record("binding", code, reviewerCount, 0, undefined, timing && { ...timing, phase }, providerDiagnostic);
        if (code === "compaction-finished" || code === "binding-refreshed") return;
        // A generic failure may follow the specific cause from the runner.
        if (!cause || (code !== "binding-refresh-failed" && code !== "identity-changed")) cause = code;
      };
      try {
        const result = await check(report);
        if (result === true || (result === undefined && (phase === "start" || phase === "confirm"))) return true;
      } catch {}
      if (!isRetryableCloneReviewProbe(cause) || probeRetries >= REVIEW_PROBE_MAX_RETRIES) {
        if (phase !== "fork") setReason(cause ?? "route-refresh-failed");
        else if (cause && isRetryableCloneReviewProbe(cause)) reportSlot?.(cause);
        return false;
      }
      if (!isSelectionCurrent()) return false;

      // Reserve the batch's retry before yielding to another slot.
      probeRetries++;
      record("binding", "binding-retry-requested", reviewerCount, 0, undefined, undefined, { probeRetry: probeRetries, phase });
      try {
        await waitForRetry(REVIEW_PROBE_RETRY_INTERVAL_MS, signal);
      } catch {
        if (phase !== "fork") setReason("cancelled");
        return false;
      }
      if (!isSelectionCurrent()) return false;
    }
  };
}
