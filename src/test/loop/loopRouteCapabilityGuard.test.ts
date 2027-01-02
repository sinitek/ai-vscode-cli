import test = require("node:test");
import assert = require("node:assert/strict");

import {
  checkLoopRouteCapability,
  recordLoopRouteCapabilityFailure,
  type LoopRouteCapabilityBlock,
} from "../../loopRouteCapabilityGuard";
import type { LoopSubtaskFailure } from "../../loopSubtaskFailure";
import { buildLoopSubtaskRouteFingerprint } from "../../loopSubtaskRouteFingerprint";

const failure: LoopSubtaskFailure = {
  code: "GROK_RESPONSES_STREAM_INCOMPATIBLE",
  category: "protocol_incompatible",
  retryDisposition: "route_change_required",
  routeFingerprint: "route-a",
};

test("重复登记只增加命中次数并保留首次 attempt 和其他历史键", () => {
  const first = recordLoopRouteCapabilityFailure(undefined, failure, "attempt-1");
  const otherFailure = { ...failure, routeFingerprint: "route-b" };
  const history = recordLoopRouteCapabilityFailure(first, otherFailure, "attempt-2");
  history.forEach(Object.freeze);
  Object.freeze(history);

  const updated = recordLoopRouteCapabilityFailure(history, failure, "attempt-3");

  assert.deepEqual(updated, [
    { code: failure.code, routeFingerprint: "route-a", sourceAttemptId: "attempt-1", hitCount: 2 },
    { code: failure.code, routeFingerprint: "route-b", sourceAttemptId: "attempt-2", hitCount: 1 },
  ]);
  assert.equal(history[0].hitCount, 1);
});

test("仅同时匹配错误码和指纹时才返回可序列化的阻断原因", () => {
  const history = recordLoopRouteCapabilityFailure(undefined, failure, "attempt-1");
  const restored: LoopRouteCapabilityBlock[] = JSON.parse(JSON.stringify(history));
  const candidate = { code: failure.code, routeFingerprint: failure.routeFingerprint };

  assert.deepEqual(checkLoopRouteCapability(restored, candidate), {
    allowed: false,
    reason: "route_capability_blocked",
    code: failure.code,
    routeFingerprint: failure.routeFingerprint,
    sourceAttemptId: "attempt-1",
  });
  assert.deepEqual(checkLoopRouteCapability(restored, { ...candidate, routeFingerprint: "route-b" }), { allowed: true });
  assert.deepEqual(checkLoopRouteCapability(restored, { ...candidate, code: "OTHER_CODE" }), { allowed: true });
  assert.deepEqual(checkLoopRouteCapability(restored, { routeFingerprint: candidate.routeFingerprint }), { allowed: true });
  assert.deepEqual(checkLoopRouteCapability(undefined, candidate), { allowed: true });
  assert.deepEqual(restored, history);

  const secondFailure = { ...failure, code: "OTHER_CODE" };
  const twoCodes = recordLoopRouteCapabilityFailure(restored, secondFailure, "attempt-2");
  assert.deepEqual(twoCodes, [
    ...history,
    { code: "OTHER_CODE", routeFingerprint: "route-a", sourceAttemptId: "attempt-2", hitCount: 1 },
  ]);
});

test("未知错误、瞬时失败和其他重试策略不登记阻断键", () => {
  const history = recordLoopRouteCapabilityFailure(undefined, failure, "attempt-1");
  const ignored: Array<LoopSubtaskFailure | undefined> = [
    undefined,
    { ...failure, code: "UNKNOWN", category: "unknown", retryDisposition: "manual_review" },
    { ...failure, code: "UNKNOWN", category: "unknown" },
    { ...failure, code: "ETIMEDOUT", category: "transient_transport", retryDisposition: "same_route_allowed" },
    { ...failure, code: "ETIMEDOUT", category: "transient_transport" },
    { ...failure, retryDisposition: "same_route_allowed" },
    { ...failure, retryDisposition: "manual_review" },
    { ...failure, retryDisposition: "never" },
  ];

  for (const ignoredFailure of ignored) {
    assert.equal(recordLoopRouteCapabilityFailure(history, ignoredFailure, "attempt-2"), history);
  }
  assert.deepEqual(recordLoopRouteCapabilityFailure(undefined, undefined, "legacy-attempt"), []);
});

test("缺失、空或纯空白指纹不能登记或阻断候选", () => {
  const history = recordLoopRouteCapabilityFailure(undefined, failure, "attempt-1");
  for (const routeFingerprint of [undefined, "", "  "]) {
    assert.equal(recordLoopRouteCapabilityFailure(history, { ...failure, routeFingerprint }, "attempt-2"), history);
    assert.deepEqual(checkLoopRouteCapability(history, { code: failure.code, routeFingerprint }), { allowed: true });
  }
});

test("模型、有效 profile、API 协议族或兼容模式变化后可派发，恢复原指纹时仍阻断", () => {
  const route = {
    cli: "grok",
    providerProfileId: "default",
    model: "grok-3",
    apiProtocolFamily: "responses",
    compatibilityMode: "strict",
  };
  const routeFingerprint = buildLoopSubtaskRouteFingerprint(route);
  assert.ok(routeFingerprint);
  const history = recordLoopRouteCapabilityFailure(undefined, { ...failure, routeFingerprint }, "attempt-1");

  for (const changed of [
    { ...route, model: "grok-4" },
    { ...route, providerProfileId: "alternate" },
    { ...route, apiProtocolFamily: "chat-completions" },
    { ...route, compatibilityMode: "compatible" },
  ]) {
    const changedFingerprint = buildLoopSubtaskRouteFingerprint(changed);
    assert.ok(changedFingerprint);
    assert.notEqual(changedFingerprint, routeFingerprint);
    assert.deepEqual(checkLoopRouteCapability(history, { code: failure.code, routeFingerprint: changedFingerprint }), { allowed: true });
  }

  const unchanged = buildLoopSubtaskRouteFingerprint({ ...route, configRevision: 2, apiKey: "rotated-fixture" });
  assert.equal(unchanged, routeFingerprint);
  assert.equal(checkLoopRouteCapability(history, { code: failure.code, routeFingerprint: unchanged }).allowed, false);
  assert.deepEqual(history, [{ code: failure.code, routeFingerprint, sourceAttemptId: "attempt-1", hitCount: 1 }]);
});
