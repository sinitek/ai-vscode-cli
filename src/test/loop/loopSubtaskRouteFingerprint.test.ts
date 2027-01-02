import test = require("node:test");
import assert = require("node:assert/strict");

import {
  buildLoopSubtaskRouteFingerprint,
  computeLoopSubtaskRouteFingerprint,
  createLoopSubtaskRouteFingerprint,
} from "../../loopSubtaskRouteFingerprint";

test("生成只依赖白名单能力字段的稳定指纹", () => {
  const route = {
    cli: "  Grok ",
    runnerType: "GROK",
    runnerProtocolVersion: "2",
    providerType: "XAI",
    configId: "team-default",
    model: "grok-3",
    protocol: "Responses",
    compatibilityMode: "strict",
    configRevision: 17,
    apiKey: "sk-do-not-hash-this-value",
    token: "rotated-token",
    endpoint: "https://provider.example.test",
    workspacePath: "/private/workspace",
    unrelated: { nested: true },
  };

  const fingerprint = buildLoopSubtaskRouteFingerprint(route);
  assert.match(fingerprint ?? "", /^loop-route-v1-[0-9a-f]{16}$/);
  assert.equal(fingerprint, buildLoopSubtaskRouteFingerprint({
    ...route,
    configRevision: 18,
    apiKey: "sk-a-different-secret",
    token: "another-token",
    endpoint: "https://other.example.test",
    workspacePath: "/another/workspace",
    unrelated: "changed",
  }));
});

test("能力路由字段变化会生成不同指纹", () => {
  const route = { cli: "grok", configId: "default", model: "grok-3", protocol: "responses" };
  const fingerprint = buildLoopSubtaskRouteFingerprint(route);
  for (const changed of [
    { ...route, cli: "codex" },
    { ...route, configId: "alternate" },
    { ...route, model: "grok-4" },
    { ...route, protocol: "chat-completions" },
  ]) {
    assert.notEqual(buildLoopSubtaskRouteFingerprint(changed), fingerprint);
  }
});

test("别名字段规范化后必须一致，冲突时保守返回无指纹", () => {
  assert.equal(buildLoopSubtaskRouteFingerprint({ cli: "grok", protocol: "responses", apiProtocol: "chat" }), undefined);
  const route = { cli: "grok", protocol: "responses", apiProtocolFamily: "RESPONSES" };
  const fingerprint = buildLoopSubtaskRouteFingerprint(route);
  assert.equal(fingerprint, buildLoopSubtaskRouteFingerprint({ cli: "GROK", apiProtocol: "responses" }));
});

test("缺少稳定能力字段或白名单值不安全时不猜测指纹", () => {
  for (const input of [
    undefined,
    null,
    {},
    { configRevision: 4, apiKey: "secret" },
    { endpoint: "https://provider.example.test" },
    { providerProfile: "Bearer token-value" },
    { model: "sk-1234567890abcdef" },
    { cli: ["grok"] },
  ]) {
    assert.equal(buildLoopSubtaskRouteFingerprint(input), undefined);
  }
});

test("导出别名与主函数保持同一纯函数结果", () => {
  const input = { cli: "codex", model: "gpt-6", protocol: "responses" };
  const expected = buildLoopSubtaskRouteFingerprint(input);
  assert.equal(createLoopSubtaskRouteFingerprint(input), expected);
  assert.equal(computeLoopSubtaskRouteFingerprint(input), expected);
});
