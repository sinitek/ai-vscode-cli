import test = require("node:test");
import assert = require("node:assert/strict");

import {
  appendLoopSubtaskFailureEvidence,
  createLoopSubtaskFailure,
  describeLoopSubtaskError,
  normalizeLoopSubtaskFailure,
} from "../../loopSubtaskFailure";

test("maps the stable Grok protocol code to a route-change failure", () => {
  assert.deepEqual(createLoopSubtaskFailure({
    code: "GROK_RESPONSES_STREAM_INCOMPATIBLE",
    message: "response stream rejected",
  }, { routeFingerprint: "route-safe", providerEvent: "response.audio.done" }), {
    code: "GROK_RESPONSES_STREAM_INCOMPATIBLE",
    category: "protocol_incompatible",
    retryDisposition: "route_change_required",
    routeFingerprint: "route-safe",
    providerEvent: "response.audio.done",
    detail: "GROK_RESPONSES_STREAM_INCOMPATIBLE: response stream rejected",
  });
});

test("classifies explicit cancellation codes without guessing from diagnostic text", () => {
  assert.deepEqual(createLoopSubtaskFailure({ code: "ABORT_ERR", message: "request stopped" }), {
    code: "ABORT_ERR",
    category: "cancelled",
    retryDisposition: "never",
    detail: "ABORT_ERR: request stopped",
  });
  assert.equal(createLoopSubtaskFailure({ message: "cancelled by parent" }).category, "unknown");
});

test("classifies known short-lived transport codes as same-route retryable", () => {
  for (const code of ["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"]) {
    assert.deepEqual(
      (({ category, retryDisposition }) => ({ category, retryDisposition }))(createLoopSubtaskFailure({ code, message: "transport interrupted" })),
      { category: "transient_transport", retryDisposition: "same_route_allowed" },
    );
  }
});

test("classifies explicit configuration and permission codes for manual review", () => {
  for (const [code, category] of [
    ["STALE_OPTIONS", "configuration"],
    ["PARENT_CONFIG_UNAVAILABLE", "configuration"],
    ["PERMISSION_UNAVAILABLE", "permission"],
    ["EACCES", "permission"],
  ] as const) {
    const failure = createLoopSubtaskFailure({ code, message: "native rejection" });
    assert.equal(failure.category, category);
    assert.equal(failure.retryDisposition, "manual_review");
  }
});

test("classifies a known execution failure and leaves unknown CLI codes unknown", () => {
  assert.equal(createLoopSubtaskFailure({ code: "CHILD_RELEASE_FAILED", message: "release failed" }).category, "execution");
  const unknown = createLoopSubtaskFailure({ code: "CLI_PRIVATE_ERROR", message: "temporary network failure" });
  assert.equal(unknown.category, "unknown");
  assert.equal(unknown.retryDisposition, "manual_review");
});

test("retains legacy text cleaning, secret redaction, bounds, and evidence formatting", () => {
  const key = "loop-subtask-secret-value";
  const original = process.env.LOOP_TEST_API_TOKEN;
  process.env.LOOP_TEST_API_TOKEN = key;
  try {
    assert.equal(normalizeLoopSubtaskFailure(`Bearer ${key} token=${key}`), "Bearer [redacted] token=[redacted]");
    assert.equal(describeLoopSubtaskError({ code: "UNKNOWN_CODE", message: `failed ${key}` }), "UNKNOWN_CODE: failed [redacted]");
    assert.equal(normalizeLoopSubtaskFailure("  line\n  wrapped  "), "line wrapped");
    assert.equal(normalizeLoopSubtaskFailure("x".repeat(1300))?.length, 1201);
    assert.equal(normalizeLoopSubtaskFailure("  "), undefined);
    assert.equal(appendLoopSubtaskFailureEvidence("summary", ["- subtask：failed"]), "summary\n\n未解决的子任务执行错误（宿主记录）：\n- subtask：failed");
    assert.equal(appendLoopSubtaskFailureEvidence("summary", []), "summary");
  } finally {
    if (original === undefined) delete process.env.LOOP_TEST_API_TOKEN;
    else process.env.LOOP_TEST_API_TOKEN = original;
  }
});
