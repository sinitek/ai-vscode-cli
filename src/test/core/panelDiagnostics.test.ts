import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  isHiddenRetryEligibleAttempt,
  isHiddenRetryEligibleErrorInfo,
  isLoopTaskPromptResumeCandidate,
  isLoopTaskResumable,
  isNonRetryableBillingErrorInfo,
} = require("../../panelDiagnostics") as typeof import("../../panelDiagnostics");

test("does not retry deterministic Grok Responses stream incompatibility", () => {
  assert.equal(isHiddenRetryEligibleErrorInfo({
    code: "GROK_RESPONSES_STREAM_INCOMPATIBLE", message: "Responses stream incompatible",
  }), false);
  assert.equal(isHiddenRetryEligibleErrorInfo({ message: "Internal error" }), true);
});

test("does not replay Pi prompts when native admission or busy state is uncertain", () => {
  assert.equal(isHiddenRetryEligibleErrorInfo({ name: "PiPromptAdmissionTimeoutError", message: "Pi RPC prompt timed out." }), false);
  assert.equal(isHiddenRetryEligibleErrorInfo({ name: "PiRunnerBusyError", message: "Agent is already processing." }), false);
});

test("rejects HTTP 402 and exhausted billing errors from hidden retry", () => {
  const terminalErrors = [
    { message: "unexpected status 402 Payment Required" },
    { message: "llm proxy error: model pool requires 1 points, remaining 0" },
    { message: "insufficient credits for this request" },
    { message: "provider balance exhausted" },
    { code: "PAYMENT_REQUIRED", message: "provider rejected request" },
  ];

  for (const info of terminalErrors) {
    assert.equal(isNonRetryableBillingErrorInfo(info), true);
    assert.equal(isHiddenRetryEligibleErrorInfo(info), false);
  }
});

test("keeps temporary provider and network errors eligible for hidden retry", () => {
  const retryableErrors = [
    { message: "HTTP 429 Too Many Requests, retry later" },
    { code: "ECONNRESET", message: "socket hang up" },
    { message: "remaining 0 requests in the current concurrency slot" },
    { message: "model pool requires 1 points, remaining 0.5" },
  ];

  for (const info of retryableErrors) {
    assert.equal(isNonRetryableBillingErrorInfo(info), false);
    assert.equal(isHiddenRetryEligibleErrorInfo(info), true);
  }
});

test("preserves existing non-retryable abort and executable-not-found guards", () => {
  assert.equal(isHiddenRetryEligibleErrorInfo({ name: "AbortError", message: "aborted" }), false);
  assert.equal(isHiddenRetryEligibleErrorInfo({ code: "ENOENT", message: "spawn codex ENOENT" }), false);
});

test("does not retry terminal Kimi model-not-found errors", () => {
  const message = 'Model "kimi-k3.1-pro" is not supported by any configured account in this group';
  assert.equal(isHiddenRetryEligibleErrorInfo({ code: "model_not_found", message }), false);
  assert.equal(isHiddenRetryEligibleErrorInfo({
    message: JSON.stringify({ error: { message, type: "model_not_found" } }),
  }), false);
});

test("rejects a billing failure reported through a nonzero CLI exit", () => {
  assert.equal(isHiddenRetryEligibleAttempt(
    { type: "exit", code: 1 },
    "unexpected status 402 Payment Required: requires 1 points, remaining 0",
  ), false);
  assert.equal(isHiddenRetryEligibleAttempt(
    { type: "exit", code: 1 },
    "temporary upstream disconnect",
  ), true);
});

test("keeps interrupted Loop task states resumable from the main tab", () => {
  const baseTask = { id: "task-1", status: "needs-review", mainAiFailureLimitReached: false } as Parameters<typeof isLoopTaskResumable>[0];

  assert.equal(isLoopTaskResumable({ ...baseTask, status: "needs-review" }), true);
  assert.equal(isLoopTaskResumable({ ...baseTask, status: "error" }), true);
  assert.equal(isLoopTaskResumable({ ...baseTask, status: "stopped" }), true);
  assert.equal(isLoopTaskResumable({ ...baseTask, status: "running" }), true);
  assert.equal(isLoopTaskResumable({ ...baseTask, status: "completed" }), false);
  assert.equal(isLoopTaskResumable({ ...baseTask, status: "error", mainAiFailureLimitReached: true }), false);
  assert.equal(isLoopTaskResumable({ ...baseTask, schedulingMode: "event_driven", status: "error", mainAiFailureLimitReached: true }), true);
});

test("does not resume a completed Loop+ task just because classic completion bubbles are missing", () => {
  const baseTask = {
    status: "completed",
    schedulingMode: "event_driven",
    mainAiFailureLimitReached: false,
  } as const;

  assert.equal(isLoopTaskPromptResumeCandidate(baseTask, { hasCompleteCompletionMessages: false }), false);
  assert.equal(isLoopTaskPromptResumeCandidate(baseTask, { hasCompleteCompletionMessages: true }), false);
  assert.equal(isLoopTaskPromptResumeCandidate({ ...baseTask, schedulingMode: "event_driven", mainAiFailureLimitReached: true }, { hasCompleteCompletionMessages: false }), true);
  assert.equal(isLoopTaskPromptResumeCandidate(
    { ...baseTask, status: "needs-review" },
    { hasCompleteCompletionMessages: false },
  ), true);
  assert.equal(isLoopTaskPromptResumeCandidate(
    { ...baseTask, status: "stopped", mainAiFailureLimitReached: true },
    { hasCompleteCompletionMessages: false },
  ), false);
  assert.equal(isLoopTaskPromptResumeCandidate(
    { status: "completed", schedulingMode: "classic", mainAiFailureLimitReached: false },
    { hasCompleteCompletionMessages: false },
  ), true);
  assert.equal(isLoopTaskPromptResumeCandidate(
    { status: "completed", mainAiFailureLimitReached: false },
    { hasCompleteCompletionMessages: true },
  ), false);
});
