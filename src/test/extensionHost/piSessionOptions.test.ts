import { strict as assert } from "node:assert";
import { test } from "node:test";
import { applyVibePiSessionSelection, bindPiSessionOptions, hasPiSessionOptions, resolvePiProfileOptions, syncPiSessionOptions } from "../../extensionHost/piSessionOptions";
import type { PiInteractiveRunner, PiState } from "../../interactive/piRunner";
import { projectPiLoopModels } from "../../config/piConfig";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const { createCliModelSelectionStrategies } = require("../../extensionHost/cliModelSelectionStrategies") as typeof import("../../extensionHost/cliModelSelectionStrategies");
const { ensureCliModelStore, getSelectedLoopThinkingModeFromStore, setSelectedLoopThinkingModeInStore } =
  require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");

test("Pi options can be built from a saved profile before any runner exists", () => {
  const profile = {
    schemaVersion: 2 as const,
    models: { providers: { gateway: { apiKey: "fixture-key", models: [
      { id: "team/default", name: "Default Model", reasoning: true, thinkingLevelMap: { low: null } },
      { id: "standard", reasoning: false },
      { id: "unspecified" },
    ] } } },
    settings: { defaultProvider: "gateway", defaultModel: "team/default", defaultThinkingLevel: "high" },
  };
  const defaults = resolvePiProfileOptions(profile, {});
  assert.deepEqual(defaults.models, [
    { value: "gateway/team/default", provider: "gateway", id: "team/default", label: "Default Model" },
    { value: "gateway/standard", provider: "gateway", id: "standard", label: "standard" },
    { value: "gateway/unspecified", provider: "gateway", id: "unspecified", label: "unspecified" },
  ]);
  assert.equal(defaults.currentModel, "gateway/team/default");
  assert.equal(defaults.currentThinking, "high");
  assert.ok(!defaults.thinkingLevels.includes("low"));
  assert.ok(!defaults.thinkingLevels.includes("xhigh"));
  assert.ok(!defaults.thinkingLevels.includes("max"));
  profile.models.providers.gateway.models[0].thinkingLevelMap = { low: null, xhigh: "xhigh", max: "xhigh" } as typeof profile.models.providers.gateway.models[0]["thinkingLevelMap"];
  const extended = resolvePiProfileOptions(profile, { thinking: "max" });
  assert.ok(extended.thinkingLevels.includes("xhigh"));
  assert.ok(extended.thinkingLevels.includes("max"));
  assert.equal(extended.currentThinking, "max");
  const selection = resolvePiProfileOptions(profile, { model: "gateway/standard", thinking: "high" });
  assert.deepEqual(selection.thinkingLevels, ["off"]);
  assert.equal(selection.currentThinking, "off");
  const unspecified = resolvePiProfileOptions(profile, { model: "gateway/unspecified", thinking: "high" });
  assert.deepEqual(unspecified.thinkingLevels, ["off"]);
  assert.equal(unspecified.currentThinking, "off");
  const remembered = resolvePiProfileOptions(profile, {}, () => "ultra");
  assert.equal(remembered.currentThinking, "ultra");
  const unsupportedRemembered = resolvePiProfileOptions(profile, { model: "gateway/standard" }, () => "high");
  assert.equal(unsupportedRemembered.currentThinking, "off");
  assert.equal(resolvePiProfileOptions(profile, { model: "missing", thinking: "minimal" }).currentThinking, "minimal");
});

test("Pi Loop uses the profile catalog and keeps model and thinking selections isolated by role and profile", () => {
  const catalog = projectPiLoopModels({
    schemaVersion: 2,
    models: { providers: { gateway: { models: [
      { id: "Plain" },
      { id: "Team/Reason", name: "Reason", reasoning: true, thinkingLevelMap: { xhigh: "xhigh", max: "xhigh" } },
    ] } } },
    settings: { defaultProvider: "gateway", defaultModel: "Team/Reason" },
  });
  const strategy = createCliModelSelectionStrategies({
    getGrokConfigModels: () => undefined,
    resolveDefaultGrokStoreKey: () => "grok",
    getPiLoopModels: (id) => id === "pi-profile" ? catalog : undefined,
  }).pi;
  const reason = "gateway/Team/Reason";
  const plain = "gateway/Plain";
  let store = ensureCliModelStore(undefined);
  assert.deepEqual(strategy.getModelOptions(store, "pi-profile"), [plain, reason]);
  assert.equal(strategy.getModelDisplayName(reason, "pi-profile"), "Reason");
  assert.deepEqual(catalog.thinkingOptionsByModel[reason], ["low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.deepEqual(catalog.thinkingOptionsByModel[plain], []);
  assert.equal(strategy.getSelectedLoopModel(store, "main", "pi-profile"), reason);
  store = strategy.selectLoopModel(store, "subtask", plain, "pi-profile");
  assert.equal(strategy.getSelectedLoopModel(store, "subtask", "pi-profile"), plain);
  assert.equal(strategy.getSelectedLoopModel(store, "main", "pi-profile"), reason);
  assert.equal(strategy.getSelectedLoopModel(store, "subtask", "another-profile"), null);
  assert.equal(strategy.selectLoopModel(store, "main", "gateway/unknown", "pi-profile"), store);
  store = setSelectedLoopThinkingModeInStore(store, "pi", "main", reason, "ultra", "pi-profile");
  assert.equal(getSelectedLoopThinkingModeFromStore(store, "pi", "main", reason, "pi-profile"), "ultra");
  assert.equal(getSelectedLoopThinkingModeFromStore(store, "pi", "subtask", reason, "pi-profile"), null);
});

function fixture() {
  const binding = { tabId: "tab", sessionId: "session", configId: "profile" };
  const model = { provider: "provider", id: "team/model", name: "Team Model" };
  let effectiveLevel = "off";
  let current = true;
  const calls: string[] = [];
  const messages: Record<string, unknown>[] = [];
  const remembered: Array<[string, string]> = [];
  const runner = {
    status: { kind: "ready" },
    async getState() {
      calls.push("state");
      return { model, thinkingLevel: effectiveLevel };
    },
    async getAvailableModels() { return [model]; },
    async setModel(choice: typeof model) { calls.push("model"); assert.equal(choice, model); },
    async setThinkingLevel(level: string) { calls.push(level); effectiveLevel = level; },
  } as unknown as PiInteractiveRunner;
  bindPiSessionOptions(runner, binding.configId);
  const sync = (change?: { model: string } | { level: string }) =>
    syncPiSessionOptions(runner, binding, () => current, (message) => messages.push(message), change,
      (modelRef, level) => remembered.push([modelRef, level]));
  return { binding, runner, sync, messages, calls, remembered, stale: () => { current = false; } };
}

test("Pi session serializes mutations and publishes native values before the next turn reads options", async () => {
  const { binding, runner, sync, messages, calls, remembered } = fixture();
  assert.equal(hasPiSessionOptions(runner, binding.configId), true);
  assert.equal(hasPiSessionOptions(runner, null), false);
  await Promise.all([sync({ model: "provider/team/model" }), sync({ level: "low" }), sync()]);
  assert.deepEqual(calls, ["model", "state", "low", "state", "state", "state"]);
  assert.deepEqual(remembered, [["provider/team/model", "low"]]);
  assert.deepEqual(messages.map((value) => value.currentThinking), ["off", "low", "low"]);
  assert.deepEqual(messages.at(-1), {
    type: "piSessionOptions", ...binding,
    models: [{ value: "provider/team/model", provider: "provider", id: "team/model", label: "Team Model" }],
    currentModel: "provider/team/model", thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"], currentThinking: "low",
  });
});

test("Pi session rejects unannounced values and skips mutations after a binding change", async () => {
  const { sync, calls, messages, stale } = fixture();
  await assert.rejects(sync({ model: "team/model" }), /未公告所选模型/);
  await assert.rejects(sync({ level: "unsupported" }), /未公告所选思考力度/);
  assert.deepEqual(calls, ["state", "state"]);
  assert.deepEqual(messages.map((value) => value.currentThinking), ["off", "off"]);
  const pending = sync({ level: "low" });
  stale();
  await assert.rejects(pending, /会话已变化/);
  assert.deepEqual(calls, ["state", "state"]);
});

test("Pi Vibe selection applies only advertised values to the same native session", async () => {
  const model = { provider: "provider", id: "team/model", name: "Team Model" };
  const calls: string[] = [];
  let thinkingLevel = "off";
  const runner = {
    async getAvailableModels() { return [model]; },
    async getAvailableThinkingLevels() { return ["off", "low", "max"]; },
    async getState() { return { sessionId: "native-session", model, thinkingLevel }; },
    async setModel(value: typeof model) { calls.push(`model:${value.id}`); },
    async setThinkingLevel(value: string) { calls.push(`thinking:${value}`); thinkingLevel = value; },
  } as unknown as PiInteractiveRunner;
  let current = true;
  const state = { sessionId: "native-session", model, thinkingLevel, isStreaming: false, isCompacting: false,
    steeringMode: "all", followUpMode: "all", autoCompactionEnabled: true, messageCount: 0, pendingMessageCount: 0 } as PiState;
  await applyVibePiSessionSelection(runner, state,
    "provider/team/model", "max", () => current);
  assert.deepEqual(calls, ["thinking:max"]);
  await assert.rejects(applyVibePiSessionSelection(runner, { ...state, thinkingLevel },
    "provider/missing", "low", () => current), { code: "INVALID_OPTION" });
  assert.deepEqual(calls, ["thinking:max"]);
  current = false;
  await assert.rejects(applyVibePiSessionSelection(runner, { ...state, thinkingLevel },
    "provider/team/model", "low", () => current), { code: "STALE_OPTIONS" });
  assert.deepEqual(calls, ["thinking:max"]);
});
