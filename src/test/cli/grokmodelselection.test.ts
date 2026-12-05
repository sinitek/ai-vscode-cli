import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import type { CliName, ThinkingMode } from "../../cli/types";
import type { PanelMessageHandlerDeps } from "../../sessionMessageHandlers";
import type { PanelMessage } from "../../webview/types";

installVscodeMock();

const { supportsCliManagedModelSelection } = require("../../cli/modelArgs") as typeof import("../../cli/modelArgs");
const { isThinkingMode } = require("../../promptRunState") as typeof import("../../promptRunState");
const {
  buildModelState,
  deleteCliModelFromStore,
  ensureCliModelStore,
  getCliModelLoopRoleFlagsFromStore,
  getManagedModelOptionsForCliFromStore,
  getModelOptionsForCliFromStore,
  getOpenCodeRoleModelFromStore,
  getSelectedCliModelFromStore,
  getSelectedLoopCliModelFromStore,
  getSelectedLoopFrontendThinkingFromStore,
  getSelectedLoopFullstackThinkingFromStore,
  getSelectedLoopThinkingModeFromStore,
  moveCliModelInStore,
  renameCliModelInStore,
  selectCliLoopModelInStore,
  selectCliModelInStore,
  setCliModelLoopRoleInStore,
  setOpenCodeRoleModelInStore,
  setSelectedLoopFrontendThinkingInStore,
  setSelectedLoopFullstackThinkingInStore,
  setSelectedLoopThinkingModeInStore,
} = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
const {
  handleSendPromptMessage,
  handleUpdateSettingMessage,
} = require("../../sessionMessageActions") as typeof import("../../sessionMessageActions");
const { createPromptRunModelsHost } = require("../../extensionHost/promptRunModels") as typeof import("../../extensionHost/promptRunModels");

function normalizeThinkingModeForCli(cli: CliName, mode: ThinkingMode): ThinkingMode {
  if (cli === "grok") {
    return mode;
  }
  if (cli === "codex" && mode === "off") {
    return "low";
  }
  return mode;
}

const independentThinkingCases = [
  { role: "frontend", field: "selectedLoopFrontendThinkingByConfigId", get: getSelectedLoopFrontendThinkingFromStore, set: setSelectedLoopFrontendThinkingInStore },
  { role: "fullstack", field: "selectedLoopFullstackThinkingByConfigId", get: getSelectedLoopFullstackThinkingFromStore, set: setSelectedLoopFullstackThinkingInStore },
] as const;

for (const { role, field, get, set } of independentThinkingCases) {
  test(`${role} thinking Facade keeps exact model keys, adjacent buckets and input intact`, () => {
    const input = ensureCliModelStore({
      selectedLoopFrontendThinkingByConfigId: { profile: { Model: "low", model: "high" }, other: { Model: "medium" } },
      selectedLoopFullstackThinkingByConfigId: { profile: { Model: "on", model: "off" }, other: { Model: "max" } },
      loopThinkingByConfigId: { profile: { main: { Model: "high" }, subtask: { Model: "low" } } },
      selectedLoopSubtaskCliByConfigId: { profile: "codex" },
      selectedLoopFrontendCliByConfigId: { profile: "grok" },
      selectedLoopFullstackCliByConfigId: { profile: "dsh" },
      loopRoleExplicitModelByConfigId: { profile: { frontend: "", fullstack: "Model" } },
      loopFullstackRoleSeededByConfigId: { profile: true },
    });
    const before = JSON.parse(JSON.stringify(input));
    for (const mode of ["off", "on", "low", "medium", "high", "xhigh", "ultra", "max"] as const) {
      const updated = set(input, "profile", " Model ", mode);
      assert.notEqual(updated, input);
      assert.deepEqual(updated, {
        ...before,
        [field]: { ...before[field], profile: { ...before[field].profile, Model: mode } },
      });
      assert.equal(get(updated, "profile", " Model "), mode);
      assert.equal(get(updated, "profile", "model"), before[field].profile.model);
      assert.equal(get(updated, "profile", "MODEL"), null);
      assert.equal(get(updated, "PROFILE", "Model"), null);
      assert.deepEqual(ensureCliModelStore(JSON.parse(JSON.stringify(updated))), updated);
    }
    for (const model of [null, undefined, "", "  ", "__default__"]) {
      const updated = set(input, "profile", model, "off");
      assert.deepEqual(updated, {
        ...before,
        [field]: { ...before[field], profile: { ...before[field].profile, __default__: "off" } },
      });
      assert.equal(get(updated, "profile", model), "off");
    }
    const spaced = set(input, " profile ", "Model", "high");
    assert.equal(get(spaced, " profile ", "Model"), "high");
    assert.deepEqual(spaced, { ...before, [field]: { ...before[field], " profile ": { Model: "high" } } });
    assert.deepEqual(input, before);
  });

  test(`${role} thinking Facade clears invalid modes and removes only the last model's config bucket`, () => {
    const input = ensureCliModelStore({
      selectedLoopFrontendThinkingByConfigId: { profile: { Model: "low", model: "high" }, other: { Model: "medium" } },
      selectedLoopFullstackThinkingByConfigId: { profile: { Model: "on", model: "off" }, other: { Model: "max" } },
    });
    const before = JSON.parse(JSON.stringify(input));
    for (const mode of [null, "", "HIGH", "invalid", 42, false, undefined]) {
      const cleared = set(input, "profile", " Model ", mode as ThinkingMode | null);
      assert.deepEqual(cleared, {
        ...before,
        [field]: { ...before[field], profile: { model: before[field].profile.model } },
      });
      assert.equal(get(cleared, "profile", "Model"), null);
      const empty = set(cleared, "profile", "model", null);
      assert.deepEqual(empty, { ...before, [field]: { other: before[field].other } });
      assert.equal(Object.prototype.hasOwnProperty.call(empty[field], "profile"), false);
      assert.deepEqual(set(empty, "missing", "Model", null), empty);
    }
    const withDefault = set(input, "profile", null, "high");
    assert.deepEqual(set(withDefault, "profile", " ", null), input);
    assert.deepEqual(input, before);
  });

  test(`${role} thinking Facade normalizes legacy data and handles missing fields or profiles`, () => {
    const raw = {
      [field]: { profile: { " Model ": "high", __default__: "off", bad: "HIGH", " ": "low" }, empty: {}, invalid: null },
      lobsterThinkingByConfigId: { profile: { subtask: { Legacy: "low" } } },
    };
    const input = raw as unknown as import("../../modelSelectionStore").CliModelStore;
    const before = JSON.parse(JSON.stringify(raw));
    assert.equal(get(input, "profile", "Model"), "high");
    assert.equal(get(input, "profile", null), "off");
    assert.equal(get(input, "profile", "bad"), null);
    assert.equal(get(input, "invalid", "Model"), null);
    for (const configId of [null, undefined, ""]) {
      assert.equal(get(input, configId, null), null);
      for (const mode of ["low", null] as const) {
        const updated = set(input, configId, "Model", mode);
        assert.deepEqual(updated[field], { profile: { Model: "high", __default__: "off" } });
        assert.deepEqual(updated.loopThinkingByConfigId, { profile: { subtask: { Legacy: "low" } } });
      }
    }
    for (const missing of [undefined, {} as import("../../modelSelectionStore").CliModelStore]) {
      assert.equal(get(missing, "profile", null), null);
      assert.deepEqual(set(missing, "profile", null, "on"), {
        ...ensureCliModelStore(), [field]: { profile: { __default__: "on" } },
      });
      assert.deepEqual(set(missing, "profile", null, null), ensureCliModelStore());
    }
    assert.deepEqual(raw, before);
  });
}

test("stores Grok loop role models per config and keeps Codex, OpenCode, and Claude contracts", () => {
  assert.equal(supportsCliManagedModelSelection("grok"), true);
  assert.equal(supportsCliManagedModelSelection("claude"), false);
  let store = ensureCliModelStore();
  store = selectCliModelInStore(store, "grok", "  grok-4  ", "grok-config");
  store = selectCliModelInStore(store, "grok", "grok-ultra", "grok-config");
  assert.equal(getSelectedCliModelFromStore(store, "grok", "grok-config"), "grok-ultra");
  assert.deepEqual(getModelOptionsForCliFromStore(store, "grok", "grok-config"), ["grok-4", "grok-ultra"]);
  assert.deepEqual(getManagedModelOptionsForCliFromStore(store, "grok", "grok-config"), ["grok-4", "grok-ultra"]);
  assert.equal(store.selectedByConfigId["grok-config"], "grok-ultra");
  assert.deepEqual(getCliModelLoopRoleFlagsFromStore(store, "grok", "grok-4", "grok-config"), {
    main: true,
    subtask: true,
  });

  store = selectCliModelInStore(store, "codex", "gpt-5", "codex-config");
  store = selectCliLoopModelInStore(store, "codex", "main", "gpt-5", "codex-config");
  store = selectCliLoopModelInStore(store, "codex", "subtask", "gpt-5", "codex-config");
  store = setSelectedLoopThinkingModeInStore(store, "codex", "main", "gpt-5", "low", "codex-config");
  const codexLoopSelection = store.selectedLoopByConfigId["codex-config"];

  store = selectCliLoopModelInStore(store, "grok", "main", "grok-4", "grok-config");
  store = selectCliLoopModelInStore(store, "grok", "subtask", "grok-ultra", "grok-config");
  assert.deepEqual(store.selectedLoopByConfigId["codex-config"], codexLoopSelection);
  assert.equal(getSelectedLoopCliModelFromStore(store, "grok", "main", "grok-config"), "grok-4");
  assert.equal(getSelectedLoopCliModelFromStore(store, "grok", "subtask", "grok-config"), "grok-ultra");
  assert.equal(getSelectedLoopCliModelFromStore(store, "codex", "main", "codex-config"), "gpt-5");
  assert.equal(store.selectedLoopByConfigId["grok-config"]?.main, "grok-4");
  assert.equal(store.selectedLoopByConfigId["codex-config"]?.main, "gpt-5");

  const mainOnly = setCliModelLoopRoleInStore(store, "grok", "grok-4", "subtask", false, "grok-config");
  assert.equal(mainOnly.updated, true);
  store = mainOnly.store;
  assert.deepEqual(getCliModelLoopRoleFlagsFromStore(store, "grok", "grok-4", "grok-config"), {
    main: true,
    subtask: false,
  });
  const rejected = setCliModelLoopRoleInStore(store, "grok", "grok-4", "main", false, "grok-config");
  assert.equal(rejected.updated, false);
  assert.deepEqual(getCliModelLoopRoleFlagsFromStore(rejected.store, "grok", "grok-4", "grok-config"), {
    main: true,
    subtask: false,
  });
  store = rejected.store;
  assert.equal(getSelectedLoopCliModelFromStore(store, "grok", "subtask", "grok-config"), "grok-ultra");

  store = setSelectedLoopThinkingModeInStore(store, "grok", "main", "grok-4", "off", "grok-config");
  store = setSelectedLoopThinkingModeInStore(store, "grok", "subtask", "grok-ultra", "high", "grok-config");
  assert.equal(getSelectedLoopThinkingModeFromStore(store, "grok", "main", "grok-4", "grok-config"), "off");
  assert.equal(getSelectedLoopThinkingModeFromStore(store, "grok", "subtask", "grok-ultra", "grok-config"), "high");

  const renamed = renameCliModelInStore(store, "grok", "grok-4", "grok-4.7", "grok-config");
  assert.equal(renamed.renamedModel, "grok-4.7");
  store = renamed.store;
  assert.deepEqual(store.loopRolesByConfigId["grok-config"]?.["grok-4.7"], { main: true, subtask: false });
  assert.equal(store.loopRolesByConfigId["grok-config"]?.["grok-4"], undefined);
  assert.equal(store.selectedLoopByConfigId["grok-config"]?.main, "grok-4.7");
  assert.equal(store.selectedLoopByConfigId["grok-config"]?.subtask, "grok-ultra");
  assert.equal(store.loopThinkingByConfigId["grok-config"]?.main?.["grok-4.7"], "off");
  assert.equal(store.loopThinkingByConfigId["grok-config"]?.main?.["grok-4"], undefined);
  assert.equal(store.loopThinkingByConfigId["grok-config"]?.subtask?.["grok-ultra"], "high");
  assert.deepEqual(store.selectedLoopByConfigId["codex-config"], codexLoopSelection);
  assert.equal(store.loopThinkingByConfigId["codex-config"]?.main?.["gpt-5"], "low");

  const moved = moveCliModelInStore(store, "grok", "grok-ultra", "up", "grok-config");
  assert.equal(moved.movedModel, "grok-ultra");
  store = moved.store;
  assert.deepEqual(getModelOptionsForCliFromStore(store, "grok", "grok-config"), ["grok-ultra", "grok-4.7"]);

  const beforeDeleteState = buildModelState(store, () => null, {
    grok: "grok-config",
    codex: "codex-config",
    opencode: "oc-config",
    claude: "claude-config",
  });
  assert.deepEqual(beforeDeleteState.loopOptionsByCli?.grok, {
    main: ["grok-ultra", "grok-4.7"],
    subtask: ["grok-ultra"],
  });
  assert.deepEqual(beforeDeleteState.selectedLoopByCli?.grok, {
    main: "grok-4.7",
    subtask: "grok-ultra",
  });
  assert.deepEqual(beforeDeleteState.selectedLoopThinkingByCli?.grok, {
    main: "off",
    subtask: "high",
  });
  assert.equal(beforeDeleteState.selectedLoopByCli?.codex?.main, "gpt-5");
  assert.equal(beforeDeleteState.selectedLoopThinkingByCli?.codex?.main, "low");

  store = deleteCliModelFromStore(store, "grok", "grok-4.7", "grok-config");
  assert.deepEqual(getManagedModelOptionsForCliFromStore(store, "grok", "grok-config"), ["grok-ultra"]);
  assert.equal(store.loopRolesByConfigId["grok-config"]?.["grok-4.7"], undefined);
  assert.equal(store.selectedLoopByConfigId["grok-config"]?.main, undefined);
  assert.equal(store.selectedLoopByConfigId["grok-config"]?.subtask, "grok-ultra");
  assert.equal(store.loopThinkingByConfigId["grok-config"]?.main, undefined);
  assert.equal(store.loopThinkingByConfigId["grok-config"]?.subtask?.["grok-ultra"], "high");
  assert.equal(store.selectedLoopByConfigId["codex-config"]?.main, "gpt-5");

  store = setOpenCodeRoleModelInStore(store, "oc-config", "main", "provider/main-model");
  store = setOpenCodeRoleModelInStore(store, "oc-config", "subtask", "provider/small-model");
  assert.equal(getOpenCodeRoleModelFromStore(store, "oc-config", "main"), "provider/main-model");
  assert.equal(getSelectedLoopCliModelFromStore(store, "opencode", "subtask", "oc-config"), "provider/small-model");
  assert.equal(store.selectedLoopByConfigId["oc-config"], undefined);

  const claudeStore = selectCliModelInStore(store, "claude", "claude-sonnet", "claude-config");
  assert.equal(getSelectedCliModelFromStore(claudeStore, "claude", "claude-config"), null);
  const claudeLoop = selectCliLoopModelInStore(claudeStore, "claude", "main", "claude-sonnet", "claude-config");
  assert.equal(getSelectedLoopCliModelFromStore(claudeLoop, "claude", "main", "claude-config"), null);
  assert.equal(setCliModelLoopRoleInStore(claudeLoop, "claude", "claude-sonnet", "main", true, "claude-config").updated, false);
  assert.equal(claudeLoop.selectedLoopByConfigId["claude-config"], undefined);

  const state = buildModelState(store, () => null, {
    grok: "grok-config",
    codex: "codex-config",
    opencode: "oc-config",
    claude: "claude-config",
  });
  assert.equal(state.selectedByCli.grok, "grok-ultra");
  assert.deepEqual(state.optionsByCli.grok, ["grok-ultra"]);
  assert.deepEqual(state.managedByCli.grok, ["grok-ultra"]);
  assert.deepEqual(state.loopOptionsByCli?.grok, {
    main: ["grok-ultra"],
    subtask: ["grok-ultra"],
  });
  assert.deepEqual(state.selectedLoopByCli?.grok, {
    main: "grok-ultra",
    subtask: "grok-ultra",
  });
  assert.equal(state.selectedLoopThinkingByCli?.grok?.subtask, "high");
  assert.equal(state.selectedLoopByCli?.codex?.main, "gpt-5");
  assert.equal(state.selectedLoopByCli?.opencode?.main, "provider/main-model");
  assert.equal(state.selectedLoopByCli?.opencode?.subtask, "provider/small-model");
  assert.equal(state.loopOptionsByCli?.opencode, undefined);
  assert.equal(state.selectedLoopByCli?.claude, undefined);
  assert.equal(state.loopOptionsByCli?.claude, undefined);
});

test("same-name and case-only model renames keep role settings and reject conflicts without side effects", () => {
  const profile = "grok-config";
  let store = ensureCliModelStore({ thinkingByCliAndModel: { grok: { "Grok-Model": "medium", Taken: "low" } } });
  store = selectCliModelInStore(store, "grok", "Taken", profile);
  store = selectCliModelInStore(store, "grok", "Grok-Model", profile);
  store = selectCliLoopModelInStore(store, "grok", "main", "Grok-Model", profile);
  store = setCliModelLoopRoleInStore(store, "grok", "Grok-Model", "subtask", false, profile).store;
  store = setSelectedLoopThinkingModeInStore(store, "grok", "main", "Grok-Model", "off", profile);
  store = setSelectedLoopFrontendThinkingInStore(store, profile, "Grok-Model", "low");
  store = setSelectedLoopFullstackThinkingInStore(store, profile, "Grok-Model", "high");
  store = selectCliModelInStore(store, "grok", "Grok-Model", "other-grok-config");
  store = selectCliModelInStore(store, "grok", "Taken", "other-grok-config");

  const snapshot = structuredClone(store);
  const conflict = renameCliModelInStore(store, "grok", "grok-model", "taken", profile);
  assert.equal(conflict.renamedModel, null);
  assert.deepEqual(conflict.store, snapshot);
  assert.deepEqual(store, snapshot);

  for (const nextName of ["Grok-Model", "GROK-MODEL"]) {
    const renamed = renameCliModelInStore(store, "grok", "grok-model", nextName, profile);
    assert.equal(renamed.renamedModel, nextName);
    assert.equal(getSelectedCliModelFromStore(renamed.store, "grok", profile), nextName);
    assert.equal(getSelectedLoopCliModelFromStore(renamed.store, "grok", "main", profile), nextName);
    assert.deepEqual(getCliModelLoopRoleFlagsFromStore(renamed.store, "grok", nextName, profile), { main: true, subtask: false });
    assert.equal(getSelectedLoopThinkingModeFromStore(renamed.store, "grok", "main", nextName, profile), "off");
    assert.equal(getSelectedLoopFrontendThinkingFromStore(renamed.store, profile, nextName), "low");
    assert.equal(getSelectedLoopFullstackThinkingFromStore(renamed.store, profile, nextName), "high");
    assert.equal(renamed.store.thinkingByCliAndModel.grok?.[nextName], "medium");
    store = renamed.store;
  }
  const deleted = deleteCliModelFromStore(store, "grok", "grok-model", profile);
  assert.deepEqual(deleted.thinkingByCliAndModel, store.thinkingByCliAndModel);
  assert.equal(deleted.thinkingByCliAndModel.grok?.["Grok-Model"], "medium");
  assert.deepEqual(getManagedModelOptionsForCliFromStore(deleted, "grok", "other-grok-config"), ["Grok-Model", "Taken"]);

  const renamedToShared = renameCliModelInStore(deleted, "grok", "taken", "Grok-Model", profile);
  assert.equal(renamedToShared.renamedModel, "Grok-Model");
  assert.deepEqual(renamedToShared.store.thinkingByCliAndModel, deleted.thinkingByCliAndModel);
  assert.equal(getSelectedCliModelFromStore(renamedToShared.store, "grok", "other-grok-config"), "Taken");
});

function createPromptDeps(cli: CliName) {
  const calls: {
    runLoop: Array<Record<string, unknown>>;
    runPrompt: Array<Record<string, unknown>>;
    thinking: unknown[][];
  } = {
    runLoop: [],
    runPrompt: [],
    thinking: [],
  };
  const deps = {
    getCurrentCli: () => cli,
    getWorkspaceSettings: () => ({}),
    saveWorkspaceSettings: () => undefined,
    isCliName: (value: string) => value === "codex" || value === "claude" || value === "opencode" || value === "grok" || value === "gemini",
    getActiveConversationTab: () => ({ id: "tab-1", cli, sessionId: null }),
    getActiveConversationTabId: () => "tab-1",
    getConversationTabById: () => null,
    resolveLoopSubtaskConversationContext: () => null,
    isInteractiveMode: (value: unknown) => value === "coding" || value === "loop" || value === "loop_plus",
    normalizeVisibleInteractiveMode: (mode: "coding" | "loop" | "loop_plus") => mode,
    setWorkspaceInteractiveModeForCli: () => undefined,
    buildPromptWithAutoContext: (prompt: string) => ({ modelPrompt: prompt, contextTags: [] as string[] }),
    maybeInjectLongTermMemoryForPrompt: (_displayPrompt: string, modelPrompt: string) => modelPrompt,
    resolveCodexImagePathsForPrompt: async () => [],
    waitForConfigApply: async () => true,
    getActiveConfigIdForCli: () => `${cli}-config`,
    getSelectedCliModel: () => `${cli}-selected`,
    getSelectedLoopCliModel: (_targetCli: CliName, role: "main" | "subtask") => role === "main" ? `${cli}-main` : `${cli}-sub`,
    getSelectedLoopThinkingMode: () => "off" as const,
    isThinkingMode,
    normalizeThinkingModeForCli,
    setSelectedLoopThinkingMode: (...args: unknown[]) => {
      calls.thinking.push(args);
    },
    loadModelStore: () => undefined,
    resolveLoopResumeTaskFromPrompt: () => null,
    isLoopResumePrompt: () => false,
    recordPromptHistory: () => undefined,
    postPanelState: async () => undefined,
    resolvePromptRunTarget: () => ({ tabId: "tab-1", cli, sessionId: null }),
    preloadUserMessageForPrompt: (input: Record<string, unknown>) => input,
    runLoopPrompt: async (input: Record<string, unknown>) => {
      calls.runLoop.push(input);
    },
    runPrompt: async (input: Record<string, unknown>) => {
      calls.runPrompt.push(input);
    },
    maybeWakeLoopMainAfterSubtaskContinuation: async () => undefined,
    getLatestLoopRoundRunRecord: () => null,
  };
  return { deps: deps as unknown as PanelMessageHandlerDeps, calls };
}

test("Grok Loop and Loop+ prompts carry role models and keep off thinking", async () => {
  for (const interactiveMode of ["loop", "loop_plus"] as const) {
    const { deps, calls } = createPromptDeps("grok");
    await handleSendPromptMessage({
      type: "sendPrompt",
      prompt: "run grok",
      interactiveMode,
    } as Extract<PanelMessage, { type: "sendPrompt" }>, deps);
    assert.equal(calls.runLoop.length, 1);
    assert.equal(calls.runPrompt.length, 0);
    assert.equal(calls.runLoop[0]?.loopMainModel, "grok-main");
    assert.equal(calls.runLoop[0]?.loopSubtaskModel, "grok-sub");
    assert.equal(calls.runLoop[0]?.model, "grok-main");
    assert.equal(calls.runLoop[0]?.loopMainThinkingMode, "off");
    assert.equal(calls.runLoop[0]?.loopSubtaskThinkingMode, "off");
  }

  const coding = createPromptDeps("grok");
  await handleSendPromptMessage({
    type: "sendPrompt",
    prompt: "code",
    interactiveMode: "coding",
    model: "grok-selected",
  } as Extract<PanelMessage, { type: "sendPrompt" }>, coding.deps);
  assert.equal(coding.calls.runPrompt[0]?.model, "grok-selected");
  assert.equal(coding.calls.runPrompt[0]?.loopMainModel, undefined);
  assert.equal(coding.calls.runPrompt[0]?.loopSubtaskModel, undefined);

  const claude = createPromptDeps("claude");
  await handleSendPromptMessage({
    type: "sendPrompt",
    prompt: "loop claude",
    interactiveMode: "loop",
  } as Extract<PanelMessage, { type: "sendPrompt" }>, claude.deps);
  assert.equal(claude.calls.runLoop[0]?.loopMainModel, undefined);
  assert.equal(claude.calls.runLoop[0]?.loopSubtaskModel, undefined);

  const openCode = createPromptDeps("opencode");
  await handleSendPromptMessage({
    type: "sendPrompt",
    prompt: "loop opencode",
    interactiveMode: "loop",
    loopMainThinkingMode: "high",
  } as Extract<PanelMessage, { type: "sendPrompt" }>, openCode.deps);
  assert.equal(openCode.calls.runLoop[0]?.loopMainModel, "opencode-main");
  assert.equal(openCode.calls.runLoop[0]?.loopSubtaskModel, "opencode-sub");
  assert.equal(openCode.calls.runLoop[0]?.loopMainThinkingMode, undefined);

  const grokThinking = createPromptDeps("grok");
  await handleUpdateSettingMessage({
    type: "updateSetting",
    key: "selectedLoopThinkingMode.grok.main",
    value: "off",
  }, grokThinking.deps);
  assert.deepEqual(grokThinking.calls.thinking[0], ["grok", "main", "grok-main", "off", "grok-config"]);

  const codexThinking = createPromptDeps("codex");
  await handleUpdateSettingMessage({
    type: "updateSetting",
    key: "selectedLoopThinkingMode.codex.subtask",
    value: "off",
  }, codexThinking.deps);
  assert.deepEqual(codexThinking.calls.thinking[0], ["codex", "subtask", "codex-sub", "low", "codex-config"]);

  const host = createPromptRunModelsHost({
    getActiveConfigIdForCli: (cli) => `${cli}-config`,
    getSelectedCliModel: (cli) => cli === "claude" ? "claude-sonnet" : `${cli}-selected`,
    getSelectedLoopCliModel: (_cli, role) => role === "main" ? "stored-main" : "stored-sub",
    getSelectedLoopThinkingMode: () => "off",
    normalizeThinkingModeForCli,
    getEffectiveThinkingMode: () => "high",
    isThinkingMode,
    resolveOpenCodeRoleModelsForConfig: () => ({ main: "opencode-main", subtask: "opencode-sub", fallback: {} }),
  });
  assert.equal(host.resolvePromptRunThinkingModeForRole({
    displayPrompt: "p",
    modelPrompt: "p",
    contextTags: [],
    loopMainThinkingMode: "off",
  }, "grok", "main", "stored-main"), "off");
  assert.equal(host.resolvePromptRunThinkingModeForRole({
    displayPrompt: "p",
    modelPrompt: "p",
    contextTags: [],
  }, "grok", "subtask", "stored-sub"), "off");
  assert.equal(host.resolvePromptRunThinkingModeForRole({
    displayPrompt: "p",
    modelPrompt: "p",
    contextTags: [],
    loopSubtaskThinkingMode: "off",
  }, "codex", "subtask", "stored-sub"), "low");
});
