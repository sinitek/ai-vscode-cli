import type { TaskRunStatus } from "../promptRunState";

/** Live terminal state. Abort and throw were both observed. */
export type LoopPlusKnownAttemptOutcomeInput = {
  aborted: boolean;
  thrown: boolean;
  runStatus: TaskRunStatus | null;
  hasFinalResponse: boolean;
};

export type LoopPlusLostAttemptReadback = {
  outcome: "completed" | "failed" | "stopped";
  detail: string | null;
};

/**
 * Lost readback. Abort and throw are unknown.
 * An end with no final text stays unconfirmed, not failed.
 * `receipt` is already the single matching completion receipt; duplicates stay null.
 * `lostReadback` is set only when that readback was already resolved. Null means the
 * read happened and did not find a terminal state. Omit it to judge the run fields.
 */
export type LoopPlusLostAttemptOutcomeInput = {
  terminationKnown: false;
  receipt?: { detail: string | null } | null;
  lostReadback?: LoopPlusLostAttemptReadback | null;
  runStatus?: TaskRunStatus | null;
  hasFinalResponse?: boolean;
  finalResponse?: string | null;
  failureDetail?: string | null;
};

export type LoopPlusAttemptOutcomeDetail = {
  outcome: "completed" | "failed" | "stopped" | "unconfirmed";
  detail: string | null;
};

export function resolveLoopPlusAttemptOutcome(
  input: LoopPlusKnownAttemptOutcomeInput,
): "completed" | "failed" | "stopped";
export function resolveLoopPlusAttemptOutcome(
  input: LoopPlusLostAttemptOutcomeInput,
): LoopPlusAttemptOutcomeDetail;
export function resolveLoopPlusAttemptOutcome(
  input: LoopPlusKnownAttemptOutcomeInput | LoopPlusLostAttemptOutcomeInput,
): "completed" | "failed" | "stopped" | LoopPlusAttemptOutcomeDetail {
  if (isLostAttemptOutcomeInput(input)) return resolveLostLoopPlusAttemptOutcome(input);
  return resolveKnownLoopPlusAttemptOutcome(input);
}

function isLostAttemptOutcomeInput(
  input: LoopPlusKnownAttemptOutcomeInput | LoopPlusLostAttemptOutcomeInput,
): input is LoopPlusLostAttemptOutcomeInput {
  return "terminationKnown" in input && input.terminationKnown === false;
}

function resolveKnownLoopPlusAttemptOutcome(
  input: LoopPlusKnownAttemptOutcomeInput,
): "completed" | "failed" | "stopped" {
  if (input.aborted || input.runStatus === "stopped") return "stopped";
  if (input.thrown || input.runStatus === "error" || input.runStatus !== "end" || !input.hasFinalResponse) {
    return "failed";
  }
  return "completed";
}

function resolveLostLoopPlusAttemptOutcome(input: LoopPlusLostAttemptOutcomeInput): LoopPlusAttemptOutcomeDetail {
  // A unique completion receipt outranks whatever the lost readback saw.
  if (input.receipt) return { outcome: "completed", detail: input.receipt.detail };
  if ("lostReadback" in input) {
    return input.lostReadback
      ? { outcome: input.lostReadback.outcome, detail: input.lostReadback.detail }
      : { outcome: "unconfirmed", detail: null };
  }
  if (input.runStatus === "stopped") return { outcome: "stopped", detail: "stopped" };
  if (input.runStatus === "end" && input.hasFinalResponse) {
    return { outcome: "completed", detail: input.finalResponse ?? null };
  }
  if (input.failureDetail) return { outcome: "failed", detail: input.failureDetail };
  return { outcome: "unconfirmed", detail: null };
}
