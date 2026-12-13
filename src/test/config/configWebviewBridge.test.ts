import * as assert from "node:assert/strict";
import * as vm from "node:vm";
import { test } from "node:test";
import { createConfigWebviewBridge, type ConfigWebviewBridgePorts } from "../../webview/configWebviewBridge";
import { CONFIG_ACTIONS, type ConfigRequestPayload } from "../../webview/configProtocol";

type Adapter = ReturnType<typeof createConfigWebviewBridge>;
type SentMessage = Parameters<ConfigWebviewBridgePorts["postMessage"]>[0];
const plain = (value: unknown): any => JSON.parse(JSON.stringify(value));
const item = { id: "profile", name: "配置", platform: "claude" as const, content: "{}", createdAt: 1, updatedAt: 2 };

function harness(serialized = false) {
  const messages: SentMessage[] = [];
  let counter = 0;
  const ports: ConfigWebviewBridgePorts = {
    postMessage: (message) => { messages.push(message); },
    createRequestId: () => `request-${++counter}`,
    downloadsDir: "C:\\用户\\Downloads",
    requestFailedMessage: "配置请求失败",
  };
  const create: typeof createConfigWebviewBridge = serialized
    ? vm.runInNewContext(`(${createConfigWebviewBridge.toString()})`)
    : createConfigWebviewBridge;
  const adapter = create(ports);
  const reply = (requestId: string, data: unknown, success = true, error?: string) => {
    adapter.handleResponse({ type: "config:response", requestId, data, success, error });
  };
  return { adapter, messages, reply, ports };
}

function actionCases(api: Adapter["config"]): Array<[() => Promise<unknown>, ConfigRequestPayload]> {
  const copy = { sourcePlatform: "claude" as const, sourceId: "source", targetPlatform: "codex" as const, name: "副本" };
  const order = { codex: ["profile"] };
  const apply = { content: "{}", profileId: "profile" };
  const search = { query: "skill", page: 2 };
  const install = { identifier: "skill", platforms: ["codex", "opencode"] };
  const exported = { fileName: "配置.json", content: "{}" };
  const providers = { platform: "grok" as const, draft: { configContent: "" } };
  const discover = { ...providers, providerId: "provider" };
  const imported = { ...discover, selectedModelIds: ["model"], fields: { model: "model" } };
  return [
    [() => api.getList("claude"), { action: "getList", platform: "claude" }],
    [() => api.getOrder("codex"), { action: "getOrder", platform: "codex" }],
    [() => api.setOrder("codex", order), { action: "setOrder", platform: "codex", order }],
    [() => api.getById("claude", "profile"), { action: "getById", platform: "claude", id: "profile" }],
    [() => api.save(item), { action: "save", config: item }],
    [() => api.copy(copy), { action: "copy", payload: copy }],
    [() => api.delete("claude", "profile"), { action: "delete", platform: "claude", id: "profile" }],
    [() => api.getCurrent("codex"), { action: "getCurrent", platform: "codex" }],
    [() => api.readPiAgentConfig("~/agent"), { action: "readPiAgentConfig", agentDir: "~/agent" }],
    [() => api.apply("codex", apply), { action: "apply", platform: "codex", payload: apply }],
    [() => api.backup("codex"), { action: "backup", platform: "codex" }],
    [() => api.getBackups("codex"), { action: "getBackups", platform: "codex" }],
    [() => api.initDefault("codex"), { action: "initDefault", platform: "codex" }],
    [() => api.getCliSkillsList("codex"), { action: "getCliSkillsList", platform: "codex" }],
    [() => api.openCliSkillsDirectory("codex"), { action: "openCliSkillsDirectory", platform: "codex" }],
    [() => api.deleteCliSkill("codex", "skill"), { action: "deleteCliSkill", platform: "codex", name: "skill" }],
    [() => api.copyCliSkill("codex", "skill", "opencode"), { action: "copyCliSkill", platform: "codex", name: "skill", targetPlatform: "opencode" }],
    [() => api.searchLobehubSkills(search), { action: "searchLobehubSkills", payload: search }],
    [() => api.installLobehubSkill(install), { action: "installLobehubSkill", payload: install }],
    [() => api.installLocalSkillZip(), { action: "pickAndInstallLocalSkillZip" }],
    [() => api.exportConfigs(exported), { action: "exportConfigs", payload: exported }],
    [() => api.getCliEnabled(), { action: "getCliEnabled" }],
    [() => api.getModelImportProviders(providers), { action: "getModelImportProviders", payload: providers }],
    [() => api.discoverImportModels(discover), { action: "discoverImportModels", payload: discover }],
    [() => api.applyModelImport(imported), { action: "applyModelImport", payload: imported }],
  ];
}

for (const serialized of [false, true]) {
  const runtime = serialized ? "serialized browser function" : "native factory";
  test(`${runtime}: all existing methods emit the exact host action and payload`, async () => {
    const { adapter, messages, reply } = harness(serialized);
    const cases = actionCases(adapter.config);
    assert.deepEqual(cases.map(([, expected]) => expected.action), [...CONFIG_ACTIONS]);
    assert.equal(Object.keys(adapter.config).length, CONFIG_ACTIONS.length);
    for (const [call, expected] of cases) {
      const promise = call();
      const message = messages.at(-1)!;
      assert.equal(message.type, "config:request");
      if (message.type !== "config:request") throw new Error("request expected");
      assert.deepEqual(plain(message), { type: "config:request", requestId: message.requestId, ...expected });
      const data = expected.action === "getList" ? [item] : { acknowledged: expected.action };
      reply(message.requestId, data);
      assert.deepEqual(plain(await promise), data);
    }
    assert.equal(new Set(messages.map((message) => message.type === "config:request" && message.requestId)).size, CONFIG_ACTIONS.length);
  });

  test(`${runtime}: concurrent and out-of-order responses are isolated and settle only once`, async () => {
    const { adapter, reply } = harness(serialized);
    const first = adapter.config.getCurrent("claude");
    const second = adapter.config.getCurrent("codex");
    const isolated = harness(serialized);
    const third = isolated.adapter.config.getCurrent("grok");
    for (const ignored of [null, undefined, "text", {}, { type: "config:response", requestId: "unknown" }, { type: "other", requestId: "request-1" }]) {
      adapter.handleResponse(ignored);
    }
    reply("request-2", { content: "second" });
    reply("request-1", { content: "first" });
    reply("request-1", undefined, false, "late failure");
    isolated.reply("request-1", { content: "isolated" });
    assert.deepEqual(plain(await Promise.all([first, second, third])), [{ content: "first" }, { content: "second" }, { content: "isolated" }]);
  });

  test(`${runtime}: host errors and empty-error fallback preserve Promise rejection`, async () => {
    const { adapter, reply } = harness(serialized);
    const failure = adapter.config.backup("codex");
    reply("request-1", undefined, false, "无法备份");
    await assert.rejects(failure, { message: "无法备份" });
    const fallback = adapter.config.backup("codex");
    reply("request-2", undefined, false, "");
    await assert.rejects(fallback, { message: "配置请求失败" });
    const empty = adapter.config.backup("codex");
    reply("request-3", undefined);
    assert.equal(await empty, undefined);
  });
}

test("OpenCode legacy skills retain asymmetric read/write priority without mutating inputs", async () => {
  const { adapter, messages, reply } = harness();
  const current = [{ name: "current", path: "/skills/current", enabled: true }];
  const legacy = [{ name: "legacy", path: "/skills/legacy", enabled: false }];
  for (const method of ["getList", "getById", "initDefault", "copy"] as const) {
    const profile = { ...item, platform: "gemini" as const, openCodeSkills: current, geminiSkills: legacy };
    const promise = method === "getById" ? adapter.config.getById("opencode", "profile")
      : method === "copy" ? adapter.config.copy({ sourcePlatform: "claude", sourceId: "profile", targetPlatform: "opencode" })
      : adapter.config[method]("opencode");
    const message = messages.at(-1)!;
    if (message.type !== "config:request") throw new Error("request expected");
    reply(message.requestId, method === "getList" ? [profile] : profile);
    const response = await promise;
    const mapped = method === "getList" ? (response as unknown[])[0] : response;
    assert.deepEqual(mapped, { ...profile, platform: "opencode", openCodeSkills: current });
    assert.equal(profile.platform, "gemini");
  }
  for (const [skills, expected] of [[undefined, current], [null, current], [[], []], [legacy, legacy]] as const) {
    const profile = { ...item, platform: "opencode" as const, openCodeSkills: current, geminiSkills: skills };
    const snapshot = plain(profile);
    // Null is accepted by the legacy JavaScript API and falls back via ?? exactly as before.
    const saving = adapter.config.save(profile as Parameters<Adapter["config"]["save"]>[0]);
    const message = messages.at(-1)!;
    assert.deepEqual(plain(message), {
      type: "config:request", requestId: "requestId" in message ? message.requestId : "",
      action: "save", config: { ...item, platform: "opencode", openCodeSkills: expected },
    });
    reply((message as { requestId: string }).requestId, true);
    await saving;
    assert.deepEqual(plain(profile), snapshot);
  }
  for (const payload of [{ content: "{}", openCodeSkills: current }, { content: "{}", openCodeSkills: current, geminiSkills: legacy }, { content: "{}", geminiSkills: null }]) {
    const applying = adapter.config.apply("opencode", payload as Parameters<Adapter["config"]["apply"]>[1]);
    const message = messages.at(-1)!;
    const expected = Object.prototype.hasOwnProperty.call(payload, "geminiSkills") ? { content: "{}", openCodeSkills: payload.geminiSkills ?? [] } : payload;
    assert.deepEqual(plain(message), { type: "config:request", requestId: (message as { requestId: string }).requestId, action: "apply", platform: "opencode", payload: expected });
    reply((message as { requestId: string }).requestId, true);
    await applying;
  }
});

test("list and profile response boundaries preserve invalid lists, nulls and legacy-only skills", async () => {
  const { adapter, reply } = harness();
  const invalid = adapter.config.getList("codex");
  reply("request-1", { invalid: true });
  assert.deepEqual(await invalid, []);
  const absent = adapter.config.getById("opencode", "absent");
  reply("request-2", null);
  assert.equal(await absent, null);
  const legacy = adapter.config.getById("opencode", "profile");
  reply("request-3", { ...item, geminiSkills: [] });
  assert.deepEqual(await legacy, { ...item, platform: "opencode", geminiSkills: [], openCodeSkills: [] });
  const empty = adapter.config.initDefault("opencode");
  reply("request-4", item);
  assert.deepEqual(await empty, { ...item, platform: "opencode", openCodeSkills: [] });
});

test("control globals retain downloads, ready and best-effort host actions", async () => {
  const { adapter, ports, messages } = harness();
  assert.equal(adapter.bridge.downloadsDir, "C:\\用户\\Downloads");
  adapter.bridge.ready();
  adapter.bridge.openPath("C:\\用户\\配置.json");
  adapter.bridge.openExternal("https://example.test");
  adapter.bridge.close();
  assert.deepEqual(messages, [
    { type: "config:ready" }, { type: "config:openPath", path: "C:\\用户\\配置.json" },
    { type: "config:openExternal", url: "https://example.test" }, { type: "config:close" },
  ]);
  ports.postMessage = () => { throw new Error("transport failed"); };
  assert.doesNotThrow(() => { adapter.bridge.openPath("path"); adapter.bridge.openExternal("url"); adapter.bridge.close(); });
  assert.throws(() => adapter.bridge.ready(), /transport failed/);
  await assert.rejects(adapter.config.getCurrent("codex"), /transport failed/);
  ports.createRequestId = () => { throw new Error("id failed"); };
  assert.throws(() => adapter.config.getCurrent("codex"), /id failed/);
});

// Compiled by the normal build. Broadening the real request/API types makes these directives fail.
function requestTypeContracts(adapter: Adapter) {
  // @ts-expect-error save requires a config rather than a platform
  adapter.requestConfig({ action: "save", platform: "codex" });
  // @ts-expect-error getById requires an id
  adapter.requestConfig({ action: "getById", platform: "codex" });
  // @ts-expect-error export content is required
  adapter.config.exportConfigs({ fileName: "配置.json" });
  // @ts-expect-error skill copy target must be a string
  adapter.config.copyCliSkill("codex", "skill", 42);
  // @ts-expect-error retired/unknown actions are not part of ConfigRequestPayload
  adapter.requestConfig({ action: "retired" });
}
