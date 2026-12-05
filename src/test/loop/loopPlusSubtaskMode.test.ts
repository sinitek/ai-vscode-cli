import test = require("node:test");
import assert = require("node:assert/strict");
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { installVscodeMock } from "../vscodeMock";
import { CLI_LIST } from "../../cli/types";

installVscodeMock();

import { buildLoopPlusMainModelPrompt, buildLoopPlusSubtaskModelPrompt } from "../../extensionHost/loopPlusPromptBuilders";
import { resolveCurrentLoopModelPair } from "../../continueModelChoice";
import {
  readLoopSubtaskModeField,
  resolveStoredLoopSubtaskMode,
} from "../../loopPlusSubtaskMode";
import { normalizeLoopTaskModelRouting, normalizeLoopTaskRecord } from "../../loopTaskStore";
import {
  createEmptyModelSelectionStoreState,
  deleteCliModelFromStore,
  ensureCliModelStore,
  getLoopRoleExplicitModelFromStore,
  getSelectedCliModelFromStore,
  getSelectedLoopCliModelFromStore,
  getSelectedLoopFrontendCliFromStore,
  getSelectedLoopFrontendModelFromStore,
  getSelectedLoopFrontendThinkingFromStore,
  getSelectedLoopFullstackCliFromStore,
  getSelectedLoopFullstackThinkingFromStore,
  getSelectedLoopSubtaskCliFromStore,
  loadModelStore,
  loopFullstackRoleNeedsSeed,
  markLoopFullstackRoleSeededInStore,
  renameCliModelInStore,
  selectCliLoopModelInStore,
  selectCliModelInStore,
  selectLoopFrontendCliInStore,
  selectLoopFrontendModelInStore,
  selectLoopFullstackCliInStore,
  selectLoopSubtaskCliInStore,
  selectLoopSubtaskModeInStore,
  setLoopRoleExplicitModelInStore,
  setSelectedLoopFrontendThinkingInStore,
  setSelectedLoopFullstackThinkingInStore,
  writeModelStore,
} from "../../modelSelectionStore";
import { isThinkingMode } from "../../promptRunState";
import { resolveLoopPlusRoleExecution } from "../../subtaskCliRoute";

const roleCliCases = [
  { role: "subtask", field: "selectedLoopSubtaskCliByConfigId", get: getSelectedLoopSubtaskCliFromStore, set: selectLoopSubtaskCliInStore },
  { role: "frontend", field: "selectedLoopFrontendCliByConfigId", get: getSelectedLoopFrontendCliFromStore, set: selectLoopFrontendCliInStore },
  { role: "fullstack", field: "selectedLoopFullstackCliByConfigId", get: getSelectedLoopFullstackCliFromStore, set: selectLoopFullstackCliInStore },
] as const;

for (const { role, field, get, set } of roleCliCases) {
  test(`${role} CLI Facade updates only its role and exact profile key without mutating input`, () => {
    const input = ensureCliModelStore({
      selectedLoopSubtaskCliByConfigId: { profile: "codex", other: "grok" },
      selectedLoopFrontendCliByConfigId: { profile: "claude", other: "opencode" },
      selectedLoopFullstackCliByConfigId: { profile: "dsh", other: "kimi-code" },
      selectedLoopFrontendThinkingByConfigId: { profile: { Model: "low" } },
      selectedLoopFullstackThinkingByConfigId: { profile: { Model: "high" } },
      loopRoleExplicitModelByConfigId: { profile: { frontend: "", fullstack: "Model" } },
      loopFullstackRoleSeededByConfigId: { other: true },
    });
    const before = JSON.parse(JSON.stringify(input));
    for (const cli of CLI_LIST) {
      const updated = set(input, "profile", cli);
      assert.notEqual(updated, input);
      assert.deepEqual(updated, { ...before, [field]: { profile: cli, other: before[field].other } });
      assert.equal(get(updated, "profile"), cli);
      assert.deepEqual(ensureCliModelStore(JSON.parse(JSON.stringify(updated))), updated);
    }
    const spaced = set(input, " profile ", "grok");
    assert.deepEqual(spaced, { ...before, [field]: { ...before[field], " profile ": "grok" } });
    assert.equal(get(spaced, " profile "), "grok");
    assert.equal(get(spaced, "PROFILE"), null);
    const cleared = set(input, "profile", null);
    assert.deepEqual(cleared, { ...before, [field]: { other: before[field].other } });
    assert.equal(get(cleared, "profile"), null);
    assert.deepEqual(set(cleared, "missing", null), cleared);
    assert.deepEqual(input, before);
  });

  test(`${role} CLI Facade normalizes legacy data and tolerates missing fields or profiles`, () => {
    const raw = {
      [field]: { profile: " GROK ", invalid: "not-a-cli", "": "codex" },
      lobsterThinkingByConfigId: { profile: { main: { Legacy: "high" } } },
    };
    const input = raw as unknown as import("../../modelSelectionStore").CliModelStore;
    const before = JSON.parse(JSON.stringify(raw));
    assert.equal(get(input, "profile"), "grok");
    assert.equal(get(input, "invalid"), null);
    for (const configId of [null, undefined, ""]) {
      assert.equal(get(input, configId), null);
      for (const cli of ["codex", null] as const) {
        const updated = set(input, configId, cli);
        assert.deepEqual(updated[field], { profile: "grok" });
        assert.deepEqual(updated.loopThinkingByConfigId, { profile: { main: { Legacy: "high" } } });
      }
    }
    for (const missing of [undefined, {} as import("../../modelSelectionStore").CliModelStore]) {
      assert.equal(get(missing, "profile"), null);
      assert.deepEqual(set(missing, "profile", "codex"), { ...ensureCliModelStore(), [field]: { profile: "codex" } });
      assert.deepEqual(set(missing, "profile", null), ensureCliModelStore());
    }
    const cleared = set(input, "profile", null);
    assert.deepEqual(cleared[field], {});
    assert.deepEqual(raw, before);
  });
}

const baseTask = {
  id: "task-1",
  cli: "codex",
  workspaceKey: "workspace",
  taskStoreFile: "loop-tasks.json",
  rootPrompt: "ship the change",
  status: "running",
  createdAt: 1,
  updatedAt: 1,
  maxRounds: 3,
  currentRound: 0,
  communicationDir: "/tmp/communications",
  mainCommunicationFile: "/tmp/communications/main.md",
  subTasks: [],
  rounds: [],
  completionRoundSummaries: [],
  completionRequirementCoverage: [],
};

test("mode field rejects unknown values and migration keeps legacy routes", () => {
  assert.equal(readLoopSubtaskModeField(undefined), undefined);
  assert.equal(readLoopSubtaskModeField(""), undefined);
  assert.equal(readLoopSubtaskModeField("fullstack"), "fullstack");
  assert.equal(readLoopSubtaskModeField(1), null);
  assert.equal(readLoopSubtaskModeField("both"), null);
  assert.equal(resolveStoredLoopSubtaskMode({}), "fullstack");
  assert.equal(resolveStoredLoopSubtaskMode({
    frontendRoute: { cli: "codex", model: "ui-model" },
  }), "split");
  assert.equal(resolveStoredLoopSubtaskMode({
    loopSubtaskMode: "fullstack",
    frontendRoute: { cli: "codex", model: "ui-model" },
  }), "fullstack");
  assert.equal(resolveStoredLoopSubtaskMode({ loopSubtaskMode: "nope" }), null);

  const legacy = normalizeLoopTaskRecord({
    ...baseTask,
    modelRouting: { main: { model: "main-model" }, subtask: { model: "atomic-model", configId: "codex-a" } },
  });
  assert.equal(legacy?.loopSubtaskMode, undefined);
  assert.equal(legacy?.loopSubtaskModeInvalid, undefined);
  const invalid = normalizeLoopTaskRecord({ ...baseTask, loopSubtaskMode: "nope" });
  assert.equal(invalid?.loopSubtaskMode, undefined);
  assert.equal(invalid?.loopSubtaskModeInvalid, true);
  const explicit = normalizeLoopTaskRecord({ ...baseTask, loopSubtaskMode: "split" });
  assert.equal(explicit?.loopSubtaskMode, "split");
});

test("fullstack coding uses the fullstack CLI config model and thinking, including frontend tasks", () => {
  const execution = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "fullstack",
    taskType: "frontend",
    writeFiles: ["src/webview/panel.ts"],
    mainRoute: { model: "main-model", configId: "main-profile" },
    backendRoute: { cli: "codex", configId: "backend-profile", model: "backend-model" },
    frontendRoute: { cli: "grok", configId: "frontend-profile", model: "frontend-model" },
    fullstackRoute: { cli: "dsh", configId: "fullstack-profile", model: "fullstack-model" },
    originProfile: {
      configId: "main-profile",
      mainThinkingMode: "high",
      subtaskThinkingMode: "low",
      subtaskFrontendThinkingMode: "medium",
      subtaskFullstackThinkingMode: "xhigh",
    },
  });
  assert.equal(execution.mode, "fullstack");
  assert.equal(execution.role, "frontend");
  assert.equal(execution.cli, "dsh");
  assert.equal(execution.configId, "fullstack-profile");
  assert.equal(execution.model, "fullstack-model");
  assert.equal(execution.thinkingMode, "xhigh");
  assert.equal(execution.unavailableReason, undefined);

  const backend = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "fullstack",
    taskType: "backend",
    fullstackRoute: { cli: "dsh", configId: "fullstack-profile", model: "fullstack-model" },
    originProfile: { configId: "main-profile", subtaskFullstackThinkingMode: "xhigh" },
  });
  assert.equal(backend.cli, "dsh");
  assert.equal(backend.model, "fullstack-model");
  assert.equal(backend.configId, "fullstack-profile");
  assert.equal(backend.thinkingMode, "xhigh");

  const untyped = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "fullstack",
    fullstackRoute: { cli: "codex", configId: "fullstack-profile", model: "fullstack-model" },
    originProfile: { configId: "main-profile", subtaskFullstackThinkingMode: "max" },
  });
  assert.equal(untyped.role, "backend");
  assert.equal(untyped.model, "fullstack-model");
  assert.equal(untyped.configId, "fullstack-profile");
  assert.equal(untyped.thinkingMode, "max");
});

test("split routes frontend and backend separately and general always uses the main profile", () => {
  const shared = {
    mainCli: "codex" as const,
    loopSubtaskMode: "split" as const,
    mainRoute: { model: "main-model", configId: "main-profile" },
    backendRoute: { cli: "codex" as const, configId: "backend-profile", model: "backend-model" },
    frontendRoute: { cli: "grok" as const, configId: "frontend-profile", model: "frontend-model" },
    fullstackRoute: { cli: "dsh" as const, configId: "fullstack-profile", model: "fullstack-model" },
    originProfile: {
      configId: "main-profile",
      mainThinkingMode: "high" as const,
      subtaskThinkingMode: "low" as const,
      subtaskFrontendThinkingMode: "medium" as const,
      subtaskFullstackThinkingMode: "xhigh" as const,
    },
  };
  const frontend = resolveLoopPlusRoleExecution({ ...shared, taskType: "frontend" });
  assert.equal(frontend.cli, "grok");
  assert.equal(frontend.configId, "frontend-profile");
  assert.equal(frontend.model, "frontend-model");
  assert.equal(frontend.thinkingMode, "medium");
  const backend = resolveLoopPlusRoleExecution({ ...shared, taskType: "backend" });
  assert.equal(backend.cli, "codex");
  assert.equal(backend.configId, "backend-profile");
  assert.equal(backend.model, "backend-model");
  assert.equal(backend.thinkingMode, "low");
  const general = resolveLoopPlusRoleExecution({ ...shared, taskType: "general" });
  assert.equal(general.cli, "codex");
  assert.equal(general.configId, "main-profile");
  assert.equal(general.model, "main-model");
  assert.equal(general.thinkingMode, "high");
  assert.notEqual(general.model, "backend-model");
  const conflict = resolveLoopPlusRoleExecution({
    ...shared,
    taskType: "general",
    codingDelivery: true,
  });
  assert.match(conflict.unavailableReason || "", /分析任务不能携带编码交付/);
  const missingFrontend = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "split",
    taskType: "frontend",
    backendRoute: shared.backendRoute,
    originProfile: shared.originProfile,
  });
  assert.match(missingFrontend.unavailableReason || "", /子-前端配置不可用/);
  assert.notEqual(missingFrontend.model, "backend-model");
});

test("split restores same-CLI frontend snapshots without a CLI field and keeps their model and profile", () => {
  for (const mainCli of CLI_LIST) {
    for (const frontendRoute of [
      { model: "frontend-model" },
      { configId: "frontend-profile", model: "frontend-model" },
      { configId: "frontend-profile" },
    ]) {
      const execution = resolveLoopPlusRoleExecution({
        mainCli,
        loopSubtaskMode: "split",
        taskType: "frontend",
        frontendRoute,
        mainRoute: { model: "main-model" },
        backendRoute: { model: "backend-model", configId: "backend-profile" },
        originProfile: { configId: "main-profile", subtaskFrontendThinkingMode: "high" },
      });
      assert.equal(execution.unavailableReason, undefined, mainCli);
      assert.equal(execution.cli, mainCli);
      assert.equal(execution.crossCli, false);
      assert.equal(execution.role, "frontend");
      assert.equal(execution.model, frontendRoute.model);
      assert.equal(execution.configId, frontendRoute.configId ?? "main-profile");
      assert.equal(execution.thinkingMode, "high");
    }
  }
});

test("split restores same-CLI frontend prompt identity without falling back to other role models", () => {
  const execution = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "split",
    taskType: "frontend",
    prompt: {
      loopSubtaskFrontendModel: "frontend-model",
      loopSubtaskFrontendConfigId: "frontend-profile",
      loopSubtaskFrontendThinkingMode: "low",
      loopMainModel: "main-model",
      loopSubtaskModel: "backend-model",
    },
  });
  assert.equal(execution.unavailableReason, undefined);
  assert.equal(execution.cli, "codex");
  assert.equal(execution.model, "frontend-model");
  assert.equal(execution.configId, "frontend-profile");
  assert.equal(execution.thinkingMode, "low");
});

test("split rejects missing frontend identity, invalid CLI and cross-CLI profiles instead of guessing", () => {
  for (const scenario of [
    {},
    { frontendRoute: { model: "  " } },
    { frontendRoute: { fallback: "unrecorded" } },
    { prompt: { loopSubtaskFrontendThinkingMode: "high" } },
    { prompt: { loopSubtaskFrontendCli: "unknown", loopSubtaskFrontendModel: "frontend-model" } },
    { frontendRoute: { model: "frontend-model", fallback: "invalid-subtask-cli" } },
    { frontendRoute: { cli: "grok" as const, model: "frontend-model" } },
  ]) {
    const execution = resolveLoopPlusRoleExecution({
      mainCli: "codex",
      loopSubtaskMode: "split",
      taskType: "frontend",
      originProfile: { configId: "main-profile", subtaskFrontendThinkingMode: "high" },
      mainRoute: { model: "main-model" },
      backendRoute: { model: "backend-model", configId: "backend-profile" },
      ...scenario,
    });
    assert.ok(execution.unavailableReason);
    assert.equal(execution.model, undefined);
    assert.equal(execution.configId, null);
  }
  const missingProfile = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "split",
    taskType: "frontend",
    frontendRoute: { model: "frontend-model" },
  });
  assert.match(missingProfile.unavailableReason ?? "", /子-前端配置不可用/);
});

test("legacy tasks without a mode keep the atomic subtask route and saved frontend routes stay split", () => {
  const legacy = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    taskType: "frontend",
    backendRoute: { cli: "codex", configId: "atomic-profile", model: "atomic-model" },
    originProfile: { configId: "atomic-profile", subtaskThinkingMode: "low", mainThinkingMode: "high" },
    mainRoute: { model: "main-model" },
  });
  assert.equal(legacy.mode, "fullstack");
  assert.equal(legacy.legacyAtomic, true);
  assert.equal(legacy.cli, "codex");
  assert.equal(legacy.configId, "atomic-profile");
  assert.equal(legacy.model, "atomic-model");
  assert.equal(legacy.thinkingMode, "low");

  const migrated = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    frontendRoute: { cli: "grok", configId: "ui-profile", model: "ui-model" },
    backendRoute: { cli: "codex", configId: "api-profile", model: "api-model" },
    taskType: "frontend",
    originProfile: { configId: "main-profile", subtaskFrontendThinkingMode: "high" },
  });
  assert.equal(migrated.mode, "split");
  assert.equal(migrated.cli, "grok");
  assert.equal(migrated.model, "ui-model");
  assert.equal(migrated.configId, "ui-profile");
});

test("failed subtask configuration does not fall back to the main model and same-CLI profiles stay isolated", () => {
  const missing = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "fullstack",
    taskType: "backend",
    mainRoute: { model: "main-model", configId: "main-profile" },
    backendRoute: { model: "backend-model", configId: "backend-profile" },
    originProfile: { configId: "main-profile", mainThinkingMode: "high" },
  });
  assert.match(missing.unavailableReason || "", /子-全栈配置不可用/);
  assert.equal(missing.model, undefined);

  const otherProfile = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "fullstack",
    taskType: "backend",
    mainRoute: { model: "main-model", configId: "profile-a" },
    fullstackRoute: { cli: "codex", configId: "profile-b", model: "fullstack-on-b" },
    originProfile: { configId: "profile-a", mainThinkingMode: "high", subtaskFullstackThinkingMode: "max" },
    prompt: { loopSubtaskModel: "leaked-main", loopMainModel: "main-model" },
  });
  assert.equal(otherProfile.cli, "codex");
  assert.equal(otherProfile.configId, "profile-b");
  assert.equal(otherProfile.model, "fullstack-on-b");
  assert.equal(otherProfile.thinkingMode, "max");
  assert.notEqual(otherProfile.model, "leaked-main");

  const crossCli = resolveLoopPlusRoleExecution({
    mainCli: "codex",
    loopSubtaskMode: "split",
    taskType: "backend",
    backendRoute: { cli: "grok", model: "grok-backend" },
    mainRoute: { model: "main-model", configId: "codex-profile" },
    originProfile: { configId: "codex-profile" },
  });
  assert.equal(crossCli.crossCli, true);
  assert.equal(crossCli.configId, null);
  assert.match(crossCli.unavailableReason || "", /没有可用配置/);
  assert.notEqual(crossCli.model, "main-model");
});

test("role settings survive mode toggles and seed only once", () => {
  let store = ensureCliModelStore({
    selectedLoopByConfigId: { "profile-a": { subtask: "atomic-model" } },
    selectedLoopSubtaskCliByConfigId: { "profile-a": "codex" },
  } as never);
  assert.equal(loopFullstackRoleNeedsSeed(store, "profile-a"), true);
  store = selectLoopFullstackCliInStore(store, "profile-a", "dsh");
  store = setLoopRoleExplicitModelInStore(store, "dsh-profile", "fullstack", "fullstack-model");
  store = setLoopRoleExplicitModelInStore(store, "grok-profile", "frontend", "frontend-model");
  store = selectLoopSubtaskModeInStore(store, "profile-a", "split");
  store = selectLoopSubtaskModeInStore(store, "profile-a", "fullstack");
  assert.equal(store.selectedLoopFullstackCliByConfigId["profile-a"], "dsh");
  assert.equal(store.loopRoleExplicitModelByConfigId["dsh-profile"]?.fullstack, "fullstack-model");
  assert.equal(store.loopRoleExplicitModelByConfigId["grok-profile"]?.frontend, "frontend-model");
  assert.equal(store.selectedLoopByConfigId["profile-a"]?.subtask, "atomic-model");
  store = setLoopRoleExplicitModelInStore(store, "dsh-profile", "fullstack", "");
  assert.equal(store.loopRoleExplicitModelByConfigId["dsh-profile"]?.fullstack, "");
  assert.equal(loopFullstackRoleNeedsSeed(markLoopFullstackRoleSeededInStore(store, "profile-a"), "profile-a"), false);
  const roundTrip = ensureCliModelStore(JSON.parse(JSON.stringify(store)));
  assert.equal(roundTrip.selectedLoopSubtaskModeByConfigId["profile-a"], "fullstack");
  assert.equal(roundTrip.loopRoleExplicitModelByConfigId["grok-profile"]?.frontend, "frontend-model");
  assert.equal(normalizeLoopTaskModelRouting({
    main: { model: "main" },
    subtask: { model: "backend" },
    subtaskFrontend: { model: "frontend" },
    subtaskFullstack: { cli: "not-a-cli", model: "stolen" },
  })?.subtaskFullstack?.fallback, "invalid-subtask-cli");
});

function createManagedLoopPlusModels() {
  let store = selectCliModelInStore(ensureCliModelStore(), "codex", "Fallback", "profile");
  store = selectCliModelInStore(store, "codex", "Local-Model", "profile");
  store = selectCliLoopModelInStore(store, "codex", "subtask", "Fallback", "profile");
  store = markLoopFullstackRoleSeededInStore(store, "profile");
  for (const configId of ["profile", "other-profile"]) {
    store = setLoopRoleExplicitModelInStore(store, configId, "frontend", "local-model");
    store = setLoopRoleExplicitModelInStore(store, configId, "fullstack", "LOCAL-MODEL");
    store = setSelectedLoopFrontendThinkingInStore(store, configId, "Local-Model", "low");
    store = setSelectedLoopFullstackThinkingInStore(store, configId, "Local-Model", "medium");
    store = setSelectedLoopFrontendThinkingInStore(store, configId, "local-model", "high");
    store = setSelectedLoopFullstackThinkingInStore(store, configId, "LOCAL-MODEL", "xhigh");
  }
  return store;
}

test("renaming a managed model persists both Loop+ role selections and thinking modes", (t) => {
  const store = createManagedLoopPlusModels();
  const renamed = renameCliModelInStore(store, "codex", "LOCAL-model", "Renamed", "profile");
  assert.equal(renamed.renamedModel, "Renamed");

  const tempRoot = resolve(".tmp");
  mkdirSync(tempRoot, { recursive: true });
  const directory = mkdtempSync(join(tempRoot, "loop-plus-models-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options: import("../../modelSelectionStore").ModelSelectionStoreOptions = {
    modelStoreFile: join(directory, "models.json"),
    defaultModelStoreKey: "__default__",
    isThinkingMode,
    normalizeThinkingModeForCli: (_cli, mode) => mode,
  };
  const writer = createEmptyModelSelectionStoreState();
  writeModelStore(writer, renamed.store, options);
  assert.equal(writer.lastWriteError, null);
  const reader = createEmptyModelSelectionStoreState();
  const reloaded = loadModelStore(reader, options);
  assert.equal(reader.lastReadError, null);
  const pair = resolveCurrentLoopModelPair({
    cli: "codex",
    configId: "profile",
    getSelectedCliModel: (cli, configId) => getSelectedCliModelFromStore(reloaded, cli, configId ?? null),
    getSelectedLoopCliModel: (cli, role, configId) => getSelectedLoopCliModelFromStore(reloaded, cli, role, configId ?? null),
    getSelectedLoopFrontendCli: (configId) => getSelectedLoopFrontendCliFromStore(reloaded, configId),
    getSelectedLoopFullstackCli: (configId) => getSelectedLoopFullstackCliFromStore(reloaded, configId),
    getLoopRoleExplicitModel: (configId, role) => getLoopRoleExplicitModelFromStore(reloaded, configId, role),
  });
  assert.equal(pair.frontend, "Renamed");
  assert.equal(pair.fullstack, "Renamed");
  assert.equal(pair.subtask, "Fallback");
  assert.equal(getSelectedLoopFrontendModelFromStore(reloaded, "profile"), "Renamed");
  assert.equal(getSelectedLoopFrontendThinkingFromStore(reloaded, "profile", pair.frontend), "high");
  assert.equal(getSelectedLoopFullstackThinkingFromStore(reloaded, "profile", pair.fullstack), "xhigh");
  assert.equal(getSelectedLoopFrontendThinkingFromStore(reloaded, "profile", "local-model"), null);
  assert.equal(getSelectedLoopFullstackThinkingFromStore(reloaded, "profile", "LOCAL-MODEL"), null);
  assert.equal(getSelectedLoopFrontendThinkingFromStore(reloaded, "profile", "Local-Model"), null);
  assert.equal(getSelectedLoopFullstackThinkingFromStore(reloaded, "profile", "Local-Model"), null);
  assert.deepEqual(reloaded.loopRoleExplicitModelByConfigId["other-profile"], store.loopRoleExplicitModelByConfigId["other-profile"]);
  assert.equal(getSelectedLoopFrontendThinkingFromStore(reloaded, "other-profile", "local-model"), "high");
  assert.equal(getSelectedLoopFullstackThinkingFromStore(reloaded, "other-profile", "LOCAL-MODEL"), "xhigh");
  assert.equal(loopFullstackRoleNeedsSeed(reloaded, "profile"), false);
});

test("deleting a managed model clears both Loop+ role references and their per-model thinking", () => {
  let store = createManagedLoopPlusModels();
  store = setSelectedLoopFrontendThinkingInStore(store, "profile", null, "low");
  store = setSelectedLoopFullstackThinkingInStore(store, "profile", "Fallback", "medium");
  const updated = deleteCliModelFromStore(store, "codex", "local-MODEL", "profile");

  for (const role of ["frontend", "fullstack"] as const) {
    assert.deepEqual(getLoopRoleExplicitModelFromStore(updated, "profile", role), { configured: false, model: "" });
    assert.deepEqual(getLoopRoleExplicitModelFromStore(updated, "other-profile", role), getLoopRoleExplicitModelFromStore(store, "other-profile", role));
  }
  assert.equal(getSelectedLoopFrontendModelFromStore(updated, "profile"), null);
  assert.equal(getSelectedLoopFrontendThinkingFromStore(updated, "profile", "local-model"), null);
  assert.equal(getSelectedLoopFrontendThinkingFromStore(updated, "profile", null), "low");
  assert.equal(getSelectedLoopFullstackThinkingFromStore(updated, "profile", "LOCAL-MODEL"), null);
  assert.equal(getSelectedLoopFullstackThinkingFromStore(updated, "profile", "Fallback"), "medium");
  assert.equal(getSelectedLoopCliModelFromStore(updated, "codex", "subtask", "profile"), "Fallback");
  assert.equal(loopFullstackRoleNeedsSeed(updated, "profile"), false);
});

test("older frontend selections follow managed model changes and keep explicit CLI defaults distinct", () => {
  let store = selectCliModelInStore(ensureCliModelStore(), "codex", "Old-Model", "legacy");
  store = selectLoopFrontendModelInStore(store, "legacy", "old-model");
  store = setSelectedLoopFrontendThinkingInStore(store, "legacy", "Old-Model", "medium");
  store = setLoopRoleExplicitModelInStore(store, "legacy", "fullstack", "");
  store = setSelectedLoopFullstackThinkingInStore(store, "legacy", null, "high");

  const renamed = renameCliModelInStore(store, "codex", "OLD-MODEL", "New-Model", "legacy").store;
  assert.equal(getSelectedLoopFrontendModelFromStore(renamed, "legacy"), "New-Model");
  assert.equal(getSelectedLoopFrontendThinkingFromStore(renamed, "legacy", "New-Model"), "medium");
  const deleted = deleteCliModelFromStore(renamed, "codex", "new-model", "legacy");
  assert.equal(getSelectedLoopFrontendModelFromStore(deleted, "legacy"), null);
  assert.equal(getSelectedLoopFrontendThinkingFromStore(deleted, "legacy", "New-Model"), null);
  for (const result of [renamed, deleted]) {
    assert.deepEqual(getLoopRoleExplicitModelFromStore(result, "legacy", "frontend"), { configured: false, model: "" });
    assert.deepEqual(getLoopRoleExplicitModelFromStore(result, "legacy", "fullstack"), { configured: true, model: "" });
    assert.equal(getSelectedLoopFullstackThinkingFromStore(result, "legacy", null), "high");
  }
});

test("prompts state the active mode and the launch binding uses that route", () => {
  const subtaskPrompt = buildLoopPlusSubtaskModelPrompt({
    subtask: { title: "ui", prompt: "implement the panel" },
    communicationFile: "attempt.md",
    executionRole: "frontend",
    loopSubtaskMode: "fullstack",
  });
  assert.match(subtaskPrompt, /fullstack sub-model/);
  const { resolveLoopPlusPromptRoleBinding } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
  const binding = resolveLoopPlusPromptRoleBinding({
    role: "subtask",
    executionRole: "frontend",
    task: {
      cli: "codex",
      loopSubtaskMode: "fullstack",
      modelRouting: {
        main: { model: "main-model" },
        subtask: { model: "backend-model", configId: "backend-profile" },
        subtaskFrontend: { cli: "grok", model: "frontend-model", configId: "frontend-profile" },
        subtaskFullstack: { cli: "dsh", model: "fullstack-model", configId: "fullstack-profile" },
      },
      originProfile: {
        configId: "main-profile",
        mainThinkingMode: "high",
        subtaskFullstackThinkingMode: "xhigh",
      },
    },
    live: null,
  });
  assert.equal(binding.model, "fullstack-model");
  assert.equal(binding.loopSubtaskCli, "dsh");
  assert.equal(binding.loopSubtaskConfigId, "fullstack-profile");
  assert.equal(binding.loopSubtaskThinkingMode, "xhigh");
  const generalBinding = resolveLoopPlusPromptRoleBinding({
    role: "subtask",
    executionRole: "general",
    task: {
      cli: "codex",
      loopSubtaskMode: "split",
      modelRouting: {
        main: { model: "main-model" },
        subtask: { model: "backend-model" },
      },
      originProfile: { configId: "main-profile", mainThinkingMode: "high" },
    },
    live: { loopSubtaskModel: "backend-model", loopSubtaskThinkingMode: "low" },
  });
  assert.equal(generalBinding.model, "main-model");
  assert.equal(generalBinding.loopSubtaskCli, undefined);
  assert.equal(generalBinding.loopMainThinkingMode, "high");
});
