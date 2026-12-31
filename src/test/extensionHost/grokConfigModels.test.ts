import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import { CLI_LIST, type CliName } from "../../cli/types";
import type { PanelState } from "../../webview/types";
import type { ModelSettingsHostDeps } from "../../extensionHost/modelSettings";
import { resolveGrokConfigPath } from "../../shared/userHomePaths";

installVscodeMock();

const configService = require("../../config/configService") as typeof import("../../config/configService");
const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
const modelSelectionStore = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
const { ensureCliModelStore } = modelSelectionStore;

function createHostFixture(overrides: Partial<ModelSettingsHostDeps> = {}) {
  let store = ensureCliModelStore();
  const thinking: ReturnType<ModelSettingsHostDeps["getOpenCodeThinkingState"]> = {
    providerId: null, modelId: null, reasoning: "unknown", options: [], configuredDefaultVariant: null,
    selectedVariant: null, status: "unknown", source: "fallback", disabled: true,
  };
  return createModelSettingsHost({
    getCurrentCli: () => "grok", setCurrentCli: () => undefined,
    getModelStore: () => store, setModelStore: (value) => { store = value; },
    getWorkspaceSettings: () => ({}), setWorkspaceSettings: () => undefined,
    getPromptHistoryStore: () => ({ items: [] }), setPromptHistoryStore: () => undefined,
    getModelSelectionStoreState: () => ({ store, lastReadError: null, lastWriteError: null }),
    getActiveWorkspaceKey: () => "workspace", getConfigHeartbeatSnapshot: () => null,
    getOpenCodeThinkingState: () => thinking, setOpenCodeThinkingState: () => undefined,
    getOpenCodeSmallThinkingState: () => thinking, setOpenCodeSmallThinkingState: () => undefined,
    getOpenCodeModelsState: () => undefined, setOpenCodeModelsState: () => undefined,
    getOpenCodeThinkingContextKey: () => "", setOpenCodeThinkingContextKey: () => undefined,
    getOpenCodeThinkingConfigId: () => null, setOpenCodeThinkingConfigId: () => undefined,
    getOpenCodeThinkingExactModels: () => ({ main: null, subtask: null }), setOpenCodeThinkingExactModels: () => undefined,
    getOpenCodeThinkingRequestId: () => 0, setOpenCodeThinkingRequestId: () => undefined,
    getWorkspacePreferredConfigIdForCli: () => "profile", resolveModelConfigIdForCli: (_cli, state) => state.activeConfigId,
    postPanelState: async () => undefined, resolveWorkspaceCwd: () => undefined,
    getExtensionUri: () => ({}) as ReturnType<ModelSettingsHostDeps["getExtensionUri"]>,
    updateStatusBar: () => undefined, getActiveConversationTab: () => null, getActiveConversationTabId: () => null,
    getConversationTabById: () => null, isTabRunActive: () => false,
    preloadUserMessageForPrompt: (input) => input, resolvePromptRunTarget: () => null,
    runPrompt: async () => undefined, sanitizeConversationTabRecord: () => null, logError: () => undefined,
    ...overrides,
  });
}

test("Grok host refreshes actual config models and resolves normal and role selections per config", async (context) => {
  let content = '[models]\ndefault = "grok"\n[model.grok]\nmodel = "grok-4.7"\n[model."gpt-6.1-sol"]\nmodel = "gpt-6.1-sol"';
  const readConfig = context.mock.method(configService, "readGrokConfigText", async () => content);
  let store = ensureCliModelStore();
  let preferredConfigId: string | null = "profile";
  context.mock.method(modelSelectionStore, "writeModelStore", () => undefined);
  store.optionsByConfigId.profile = ["manual-stale"];
  store.selectedByConfigId.profile = "gpt-6.1-sol";
  store.selectedLoopByConfigId.profile = { main: "gpt-6.1-sol", subtask: "removed" };
  const host = createHostFixture({
    getModelStore: () => store, setModelStore: (value) => { store = value; },
    getModelSelectionStoreState: () => ({ store, lastReadError: null, lastWriteError: null }),
    getWorkspacePreferredConfigIdForCli: () => preferredConfigId,
  });
  const configState = { configs: [], activeConfigId: "profile" };
  host.cacheGrokConfigModels("cached-profile", {
    models: ["cached-model"], labels: { "cached-model": "模型展示名" }, defaultModel: "cached-model", error: null,
  });
  assert.equal(host.getSelectedCliModel("grok", "cached-profile"), "cached-model");
  assert.equal(host.getModelDisplayName("grok", "gpt-6.1-sol"), "gpt-6.1-sol");
  assert.deepEqual(host.getModelOptionsForCli("grok", "cached-profile"), ["cached-model"]);
  await host.refreshGrokConfigModels(configState);
  assert.equal(host.getSelectedCliModel("grok", "profile"), "gpt-6.1-sol");
  assert.equal(host.getSelectedLoopCliModel("grok", "main", "profile"), "gpt-6.1-sol");
  assert.equal(host.getSelectedLoopCliModel("grok", "subtask", "profile"), "grok");
  const state = host.buildModelState({ grok: "profile" });
  assert.deepEqual(state.optionsByCli.grok, ["grok", "gpt-6.1-sol"]);
  assert.deepEqual(state.labelsByCli?.grok, { grok: "grok-4.7", "gpt-6.1-sol": "gpt-6.1-sol" });
  assert.equal(host.getModelDisplayName("grok", "grok"), "grok-4.7");
  assert.equal(host.getModelDisplayName("codex", "gpt-6.1-sol"), "gpt-6.1-sol");
  assert.equal(host.getModelDisplayName("claude", null), null);
  assert.deepEqual(state.managedByCli.grok, []);
  assert.deepEqual(state.loopOptionsByCli?.grok, { main: ["grok", "gpt-6.1-sol"], subtask: ["grok", "gpt-6.1-sol"] });
  host.selectCliLoopModel("grok", "subtask", "gpt-6.1-sol", "profile");
  assert.equal(host.getSelectedLoopCliModel("grok", "subtask", "profile"), "gpt-6.1-sol");
  assert.deepEqual(store.optionsByConfigId.profile, ["manual-stale"]);
  host.selectCliModel("grok", "grok", "profile");
  assert.equal(host.getSelectedCliModel("grok", "profile"), "grok");
  content = '[model.updated]\nmodel = "gpt-6.1-sol"';
  await host.refreshGrokConfigModels(configState);
  assert.equal(host.getSelectedCliModel("grok", "profile"), "updated");
  assert.deepEqual(host.buildModelState({ grok: "profile" }).labelsByCli?.grok, { updated: "gpt-6.1-sol" });
  assert.deepEqual(host.buildModelState({ grok: "other-profile" }).labelsByCli?.grok, {});
  assert.equal(await host.resolveGrokModelForRun("gpt-6.1-sol"), "updated");
  assert.equal(host.getModelDisplayName("grok", "updated"), "gpt-6.1-sol");
  assert.equal(host.getSelectedLoopCliModel("grok", "main", "profile"), "updated");
  assert.equal(host.getSelectedCliModel("grok", "other-profile"), null);
  const nullProfileStoreKey = `grok:${resolveGrokConfigPath()}`;
  const readsBeforeUnscopedRefresh = readConfig.mock.callCount();
  preferredConfigId = null;
  assert.equal(host.getActiveConfigIdForCli("grok"), null);
  await host.refreshGrokConfigModels({ configs: [], activeConfigId: null });
  assert.equal(readConfig.mock.callCount(), readsBeforeUnscopedRefresh + 1);
  assert.deepEqual(host.getModelOptionsForCli("grok", null), ["updated"]);
  assert.equal(host.getSelectedCliModel("grok", null), "updated");
  assert.equal(host.getSelectedLoopCliModel("grok", "main", null), "updated");
  assert.equal(host.getSelectedLoopCliModel("grok", "subtask", null), "updated");
  assert.equal(store.selectedByConfigId[nullProfileStoreKey], undefined);
  assert.equal(await host.resolveGrokModelForRun("updated"), "updated");
  assert.equal(readConfig.mock.callCount(), readsBeforeUnscopedRefresh + 2);
  assert.deepEqual(host.getModelOptionsForCli("grok", null), ["updated"]);
  host.selectCliModel("grok", "updated", null);
  assert.equal(host.getSelectedCliModel("grok", null), "updated");
  host.selectCliLoopModel("grok", "main", "updated", null);
  host.selectCliLoopModel("grok", "subtask", "updated", null);
  assert.equal(host.getSelectedLoopCliModel("grok", "main", null), "updated");
  assert.equal(host.getSelectedLoopCliModel("grok", "subtask", null), "updated");
  assert.notEqual(nullProfileStoreKey, "null");
  assert.equal(store.selectedByConfigId[nullProfileStoreKey], "updated");
  assert.equal(store.selectedByConfigId.null, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(store.selectedByConfigId, "null"), false);
  assert.deepEqual(store.selectedLoopByConfigId[nullProfileStoreKey], { main: "updated", subtask: "updated" });
  assert.equal(store.selectedLoopByConfigId.null, undefined);
  assert.equal(store.selectedByConfigId.profile, "grok");
  assert.deepEqual(store.selectedLoopByConfigId.profile, { main: "gpt-6.1-sol", subtask: "gpt-6.1-sol" });
  preferredConfigId = "profile";
  assert.equal(host.getActiveConfigIdForCli("grok"), "profile");
  content = "[[[";
  await host.refreshGrokConfigModels(configState);
  assert.deepEqual(host.getModelOptionsForCli("grok", "profile"), []);
  assert.deepEqual(host.buildModelState({ grok: "profile" }).labelsByCli?.grok, {});
  assert.equal(host.getSelectedCliModel("grok", "profile"), null);
  await assert.rejects(() => host.resolveGrokModelForRun("updated"), /Grok/);
  content = "";
  await host.refreshGrokConfigModels(configState);
  assert.equal(host.buildModelState({ grok: "profile" }).selectedLoopByCli?.grok?.main, null);
  await assert.rejects(() => host.resolveGrokModelForRun(null), /Grok/);
  assert.equal(readConfig.mock.callCount(), readsBeforeUnscopedRefresh + 6);
});

test("Grok host loads subtask models before a cross-CLI route has been persisted", async (context) => {
  context.mock.method(configService, "readGrokConfigText", async () => (
    '[models]\ndefault = "grok"\n[model.grok]\nmodel = "grok-4.7"'
  ));
  const host = createHostFixture({
    getCurrentCli: () => "codex",
    getWorkspacePreferredConfigIdForCli: (cli) => cli === "grok" ? "grok-profile" : "codex-profile",
  });

  await host.refreshGrokConfigModels({ configs: [], activeConfigId: "codex-profile" });

  assert.deepEqual(host.buildModelState({ grok: "grok-profile" }).loopOptionsByCli?.grok?.subtask, ["grok"]);
});

const configuredClis = ["grok", "kimi-code", "zcode", "dsh"] as const;

test("configured CLI panel projections preserve managed policy, selections, thinking and independent snapshots", async (context) => {
  const store = ensureCliModelStore();
  context.mock.method(configService, "readPiProfileModelConfig", async () => ({
    schemaVersion: 2,
    models: { providers: { fixture: { models: [{ id: "pi-model", name: "Pi 合成模型", reasoning: true }] } } },
  }));
  const host = createHostFixture({
    getModelStore: () => store,
    getWorkspacePreferredConfigIdForCli: (cli) => `${cli}-profile`,
    getWorkspaceSettings: () => ({ thinkingMode: "high" }),
  });
  const sharedModels = ["first", "second"];
  const sharedLabels = { first: "第一个", second: "第二个" };
  const common = { models: sharedModels, labels: sharedLabels, defaultModel: "first", error: null };
  const zcodeContent = JSON.stringify({ schemaVersion: 1, config: {
    defaultModelSelection: { providerId: "provider", modelId: "first" },
    providerConfigRules: { providerRules: [{ providerId: "provider", config: {
      personalModelIds: ["first", "second"], api: { type: "openai-responses", baseUrl: "https://example.invalid" },
    } }] },
    modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
  } });
  context.mock.method(configService, "getCurrentConfig", async (cli: CliName) => ({
    content: cli === "zcode" ? zcodeContent : 'model = "configured"',
  }));
  context.mock.method(configService, "readGrokConfigText", async () => "");
  context.mock.method(configService, "getConfigById", async () => null);
  const configStates = {} as Record<CliName, PanelState["configState"]>;
  for (const cli of CLI_LIST) configStates[cli] = { configs: [], activeConfigId: `${cli}-profile` };
  await host.refreshConfigModels(configStates);
  host.cacheGrokConfigModels("grok-profile", common);
  const kimiThinkingOptionsByModel = { first: ["low", "high"], second: ["medium"] };
  host.cacheKimiCodeConfigModels("kimi-code-profile", {
    ...common, thinkingEffort: null, permissionMode: null,
    thinkingOptionsByModel: kimiThinkingOptionsByModel, defaultThinkingByModel: { first: "high", second: "medium" },
  });
  const reasoningOptions: import("../../cli/dshConfigModels").DshReasoningOption[] = ["low", "high"];
  host.cacheDshConfigModels("dsh-profile", {
    ...common, wireByModelId: {}, reasoningOptionsByModelId: { first: reasoningOptions, second: ["high"] },
  });

  for (const cli of configuredClis) {
    const id = `${cli}-profile`;
    const first = cli === "zcode" ? "provider/first" : "first";
    const second = cli === "zcode" ? "provider/second" : "second";
    store.optionsByConfigId[id] = ["stale-manual"];
    store.selectedByConfigId[id] = second;
    store.selectedLoopByConfigId[id] = { main: first, subtask: second };
    store.loopThinkingByConfigId[id] = { main: { [first]: "low" }, subtask: { [second]: "high" } };
    store.thinkingByCliAndModel[cli] = { [second]: "low" };
  }
  store.optionsByConfigId["codex-profile"] = ["stored", "configured"];
  store.selectedLoopByConfigId["codex-profile"] = { main: "stored", subtask: "configured" };
  store.optionsByConfigId["opencode-profile"] = ["provider/open"];
  store.selectedByConfigId["opencode-profile"] = "provider/open";
  store.openCodeRoleModelsByConfigId["opencode-profile"] = { main: "provider/main", subtask: "provider/small" };
  const state = host.buildModelState();
  const untouched = host.buildModelState();
  assert.deepEqual(state.configuredDefaultByCli, { codex: "configured" });
  assert.deepEqual(state.optionsByCli.codex, ["configured", "stored"]);
  assert.deepEqual(state.loopOptionsByCli?.codex, {
    main: ["configured", "stored"], subtask: ["configured", "stored"],
  });
  assert.deepEqual(state.selectedLoopByCli?.codex, { main: "stored", subtask: "configured" });
  assert.equal(state.selectedByCli.claude, null);
  assert.deepEqual(state.optionsByCli.claude, []);
  assert.equal(state.loopOptionsByCli?.claude, undefined);
  assert.equal(state.selectedByCli.opencode, null);
  assert.deepEqual(state.optionsByCli.opencode, []);
  assert.deepEqual(state.selectedLoopByCli?.opencode, { main: "provider/main", subtask: "provider/small" });
  assert.equal(state.thinkingModeByCli?.opencode, "off");
  assert.deepEqual(state.optionsByCli.pi, ["fixture/pi-model"]);
  assert.deepEqual(state.labelsByCli?.pi, { "fixture/pi-model": "Pi 合成模型" });
  assert.deepEqual(state.loopOptionsByCli?.pi, { main: ["fixture/pi-model"], subtask: ["fixture/pi-model"] });
  assert.deepEqual(state.selectedLoopByCli?.pi, { main: "fixture/pi-model", subtask: "fixture/pi-model" });
  for (const cli of configuredClis) {
    const models = cli === "zcode" ? ["provider/first", "provider/second"] : ["first", "second"];
    const labels = cli === "zcode" ? { "provider/first": "first", "provider/second": "second" } : sharedLabels;
    assert.equal(state.activeConfigIdByCli?.[cli], `${cli}-profile`);
    assert.deepEqual(state.optionsByCli[cli], models, cli);
    assert.deepEqual(state.labelsByCli?.[cli], labels, cli);
    assert.deepEqual(state.managedByCli[cli], cli === "kimi-code" || cli === "zcode" ? models : [], cli);
    assert.equal(state.selectedByCli[cli], models[1], cli);
    assert.deepEqual(state.loopOptionsByCli?.[cli], { main: models, subtask: models }, cli);
    assert.deepEqual(state.selectedLoopByCli?.[cli], { main: models[0], subtask: models[1] }, cli);
    assert.deepEqual(state.selectedLoopThinkingByCli?.[cli],
      cli === "zcode" ? { main: null, subtask: null } : { main: "low", subtask: "high" }, cli);
    assert.equal(state.thinkingModeByCli?.[cli], "low", cli);
    const arrays: string[][] = [state.optionsByCli[cli], state.managedByCli[cli],
      state.loopOptionsByCli![cli]!.main, state.loopOptionsByCli![cli]!.subtask];
    const otherArrays = [untouched.optionsByCli[cli], untouched.managedByCli[cli],
      untouched.loopOptionsByCli![cli]!.main, untouched.loopOptionsByCli![cli]!.subtask];
    assert.equal(new Set([...arrays, ...otherArrays]).size, 8, `${cli} arrays must be independent across fields and builds`);
    assert.notEqual(state.labelsByCli?.[cli], untouched.labelsByCli?.[cli]);
    for (const array of arrays) array.push(`mutated-${cli}`);
    Object.assign(state.labelsByCli![cli]!, { [models[0]]: "修改" });
  }
  assert.deepEqual(sharedModels, ["first", "second"]);
  assert.deepEqual(sharedLabels, { first: "第一个", second: "第二个" });
  assert.deepEqual(host.buildModelState(), untouched);
  assert.deepEqual(state.dshReasoningOptions, ["high"]);
  assert.notEqual(state.dshReasoningOptions, state.dshReasoningOptionsByModel?.second);
  state.dshReasoningOptions!.push("low");
  state.dshReasoningOptionsByModel!.first!.push("max");
  assert.deepEqual(state.dshReasoningOptionsByModel?.second, ["high"]);
  assert.deepEqual(reasoningOptions, ["low", "high"]);
  assert.deepEqual(state.kimiThinkingOptionsByModel, kimiThinkingOptionsByModel);
  assert.deepEqual(state.kimiDefaultThinkingByModel, { first: "high", second: "medium" });
  state.kimiThinkingOptionsByModel!["first"]!.push("xhigh");
  assert.deepEqual(kimiThinkingOptionsByModel.first, ["low", "high"], "Kimi 档位数组拷贝不污染源缓存");
  assert.deepEqual(host.buildModelState(), untouched);
  assert.equal(state.issuesByCli, undefined);
  const nullIds = Object.fromEntries(configuredClis.map((cli) => [cli, null]));
  const unscoped = host.buildModelState(nullIds);
  for (const cli of configuredClis) {
    assert.equal(unscoped.activeConfigIdByCli?.[cli], null);
    assert.deepEqual(unscoped.optionsByCli[cli], []);
    assert.deepEqual(unscoped.labelsByCli?.[cli], {});
    assert.equal(unscoped.selectedByCli[cli], null);
    // Keep each provider's existing handling of stale stored choices.
    store.selectedByConfigId[`${cli}-profile`] = "removed";
    store.selectedLoopByConfigId[`${cli}-profile`] = { main: "removed", subtask: "removed" };
  }
  const fallback = host.buildModelState();
  for (const cli of configuredClis) {
    const selected = cli === "dsh" ? null : cli === "zcode" ? "provider/first" : "first";
    assert.equal(fallback.selectedByCli[cli], selected, cli);
    assert.deepEqual(fallback.selectedLoopByCli?.[cli], { main: selected, subtask: selected }, cli);
    delete store.selectedByConfigId[`${cli}-profile`];
    delete store.selectedLoopByConfigId[`${cli}-profile`];
  }
  const defaults = host.buildModelState();
  for (const cli of configuredClis) {
    const first = cli === "zcode" ? "provider/first" : "first";
    assert.equal(defaults.selectedByCli[cli], first, cli);
    assert.deepEqual(defaults.selectedLoopByCli?.[cli], { main: first, subtask: first }, cli);
  }
  store.loopThinkingByConfigId["dsh-profile"] = { main: { first: "max" } };
  assert.equal(host.buildModelState().selectedLoopThinkingByCli?.dsh?.main, null);
});

test("configured CLI panel projections distinguish missing, empty and failed configs with null IDs", async (context) => {
  let fail = false;
  context.mock.method(configService, "readGrokConfigText", async () => {
    if (fail) throw new Error("fixture read failed");
    return "";
  });
  context.mock.method(configService, "getCurrentConfig", async () => {
    if (fail) throw new Error("fixture read failed");
    return { content: "" };
  });
  const host = createHostFixture({ getWorkspacePreferredConfigIdForCli: () => null });
  const assertEmptyProjection = (failed: boolean, ids: Partial<Record<CliName, string | null>> = {}) => {
    const state = host.buildModelState(ids);
    const arrays: string[][] = [];
    const labels: object[] = [];
    for (const cli of configuredClis) {
      assert.equal(state.activeConfigIdByCli?.[cli], ids[cli] ?? null, cli);
      assert.deepEqual(state.optionsByCli[cli], [], cli);
      assert.deepEqual(state.labelsByCli?.[cli], {}, cli);
      assert.deepEqual(state.managedByCli[cli], [], cli);
      assert.equal(state.selectedByCli[cli], null, cli);
      assert.deepEqual(state.loopOptionsByCli?.[cli], { main: [], subtask: [] }, cli);
      assert.deepEqual(state.selectedLoopByCli?.[cli], { main: null, subtask: null }, cli);
      assert.deepEqual(state.selectedLoopThinkingByCli?.[cli], { main: null, subtask: null }, cli);
      assert.equal(state.issuesByCli?.[cli], failed ? "目标 CLI 配置读取失败，不能派发子任务。" : undefined, cli);
      arrays.push(state.optionsByCli[cli], state.managedByCli[cli],
        state.loopOptionsByCli![cli]!.main, state.loopOptionsByCli![cli]!.subtask);
      labels.push(state.labelsByCli![cli]!);
    }
    assert.equal(new Set(arrays).size, arrays.length);
    assert.equal(new Set(labels).size, labels.length);
    const untouched = host.buildModelState(ids);
    arrays.forEach((array) => array.push("mutation"));
    labels.forEach((label) => Object.assign(label, { mutation: "修改" }));
    assert.deepEqual(host.buildModelState(ids), untouched);
    assert.deepEqual(state.dshReasoningOptions, []);
    assert.deepEqual(state.dshReasoningOptionsByModel, {});
  };
  assertEmptyProjection(false);
  const configState = { configs: [], activeConfigId: null };
  await host.refreshGrokConfigModels(configState);
  await host.refreshKimiCodeConfigModels(configState);
  await host.refreshZcodeConfigModels(configState);
  // An empty DSH document is invalid, so cache the repository's valid empty shape here.
  host.cacheDshConfigModels("empty-profile", {
    models: [], labels: {}, defaultModel: null, error: null, wireByModelId: {}, reasoningOptionsByModelId: {},
  });
  assertEmptyProjection(false);
  assertEmptyProjection(false, { dsh: "empty-profile" });
  fail = true;
  await host.refreshGrokConfigModels(configState);
  await host.refreshKimiCodeConfigModels(configState);
  await host.refreshZcodeConfigModels(configState);
  await host.refreshDshConfigModels(configState);
  assertEmptyProjection(true);
  const unknownIds = Object.fromEntries(configuredClis.map((cli) => [cli, "unknown-profile"]));
  const unknown = host.buildModelState(unknownIds);
  for (const cli of configuredClis) {
    assert.equal(unknown.activeConfigIdByCli?.[cli], "unknown-profile");
    assert.equal(unknown.selectedByCli[cli], null);
    assert.deepEqual(unknown.labelsByCli?.[cli], {});
    assert.equal(unknown.issuesByCli?.[cli], undefined);
  }
});
