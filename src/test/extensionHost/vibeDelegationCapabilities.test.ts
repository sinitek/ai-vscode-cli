import test = require("node:test");
import assert = require("node:assert/strict");
import { CLI_LIST, type CliName } from "../../cli/types";
import { createVibeDelegationCapabilities, createVibeSelection, projectVibeDelegationNativeOptions, toVibeResolvedRun } from "../../extensionHost/vibeDelegationCapabilities";
import type { ModelSettingsHostDeps, VibeDelegationTargetIdentity, VibeDelegationTargetRestriction } from "../../extensionHost/modelSettings";
import type { VibeCliCapability } from "../../vibeDelegationTypes";
import { publishVibeDelegationNativeOptions } from "../../extensionHost/vibeDelegationNativeOptions";
import { projectVibeThinkingSelection } from "../../webview/viewContentScript/cliModelStrategies";
import { installVscodeMock } from "../vscodeMock";

function setup() {
  const model = createVibeSelection(["m1", "m2"], "m1", { m1: "Model One" }, "m1");
  let sessionRevision = "s1";
  let selectedModel = "m1";
  const service = createVibeDelegationCapabilities({
    async readTarget(cli) {
      const capability: VibeCliCapability = {
        cli, displayName: cli, enabled: true, installed: true, active: true, availability: "ready",
      };
      return { workspaceKey: "workspace", configId: "profile", profileRevision: "p1", capability };
    },
    async readOptions(_target, input) {
      const options = createVibeSelection(["low", "high"], input.model === "m2" ? "high" : "low");
      return {
        source: "profile" as const,
        model: { ...model, selected: input.model ?? selectedModel },
        thinkingMode: options,
        sessionRevision,
      };
    },
  });
  return {
    service,
    changeModel(value: string) { selectedModel = value; },
    changeSession() { sessionRevision = "s2"; },
  };
}

test("Vibe capability directory preserves every registered CLI", async () => {
  const { service } = setup();
  assert.deepEqual((await service.listClis()).map((item) => item.cli), [...CLI_LIST]);
});

function setupModelSettingsHost(
  context: test.TestContext,
  readVibeDelegationTargetRestriction?: ModelSettingsHostDeps["readVibeDelegationTargetRestriction"],
) {
  installVscodeMock();
  const config = require("../../config/configService") as typeof import("../../config/configService");
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const commands = require("../../cli/commandResolution") as typeof import("../../cli/commandResolution");
  const settings = require("../../toolSettings") as typeof import("../../toolSettings");
  const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
  const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
  context.mock.method(config, "readSharedConfigSelection", async (cli: CliName, initialize?: unknown) => {
    assert.equal(initialize, undefined);
    if (cli === "zcode") throw new Error("Unreadable shared state");
    return { configId: cli === "codex" ? null : cli + "-profile", revision: "r1", profileDigest: null, ready: true };
  });
  context.mock.method(config, "getConfigById", async (cli: CliName, id: string) => {
    if (cli === "dsh") return null;
    const content = cli === "opencode" ? JSON.stringify({ model: "fixture/main", provider: {
      fixture: { models: { main: { name: "测试主模型" } } },
    } }) : "";
    return { id, name: id, platform: cli, content, configContent: content };
  });
  context.mock.method(config, "readPiProfileModelConfig", async () => ({ schemaVersion: 2 }));
  context.mock.method(cliConfig, "getCliCommand", (cli: CliName) => cli);
  context.mock.method(commands, "resolveCliCommand", (command: string) =>
    command === "claude" ? null : { command: `fixture-bin/${command}` });
  context.mock.method(settings, "readToolSettings", () => ({ cliEnabledByName: { grok: false } }));
  const unexpected = () => assert.fail("Capabilities must not run prompts or persist preferences");
  context.mock.method(config, "applyConfig", unexpected);
  const store = ensureCliModelStore();
  const thinking: ReturnType<ModelSettingsHostDeps["getOpenCodeThinkingState"]> = {
    providerId: null, modelId: null, reasoning: "unknown", options: [], configuredDefaultVariant: null,
    selectedVariant: null, status: "unknown", source: "fallback", disabled: true,
  };
  const host = createModelSettingsHost({
    getCurrentCli: () => "codex", setCurrentCli: unexpected,
    getModelStore: () => store, setModelStore: unexpected,
    getWorkspaceSettings: () => ({ thinkingMode: "high" }), setWorkspaceSettings: unexpected,
    getPromptHistoryStore: () => ({ items: [] }), setPromptHistoryStore: unexpected,
    getModelSelectionStoreState: () => ({ store, lastReadError: null, lastWriteError: null }),
    getActiveWorkspaceKey: () => "discovery-workspace", getConfigHeartbeatSnapshot: () => null,
    readVibeDelegationTargetRestriction,
    getOpenCodeThinkingState: () => thinking, setOpenCodeThinkingState: unexpected,
    getOpenCodeSmallThinkingState: () => thinking, setOpenCodeSmallThinkingState: unexpected,
    getOpenCodeModelsState: () => undefined, setOpenCodeModelsState: unexpected,
    getOpenCodeThinkingContextKey: () => "", setOpenCodeThinkingContextKey: unexpected,
    getOpenCodeThinkingConfigId: () => null, setOpenCodeThinkingConfigId: unexpected,
    getOpenCodeThinkingExactModels: () => ({ main: null, subtask: null }), setOpenCodeThinkingExactModels: unexpected,
    getOpenCodeThinkingRequestId: () => 0, setOpenCodeThinkingRequestId: unexpected,
    getWorkspacePreferredConfigIdForCli: () => null, resolveModelConfigIdForCli: unexpected,
    postPanelState: unexpected, resolveWorkspaceCwd: () => undefined,
    getExtensionUri: unexpected, updateStatusBar: unexpected,
    getActiveConversationTab: () => null, getActiveConversationTabId: () => null,
    getConversationTabById: () => null, isTabRunActive: () => false,
    preloadUserMessageForPrompt: unexpected, resolvePromptRunTarget: () => null,
    runPrompt: unexpected, sanitizeConversationTabRecord: () => null, logError: unexpected,
  });
  return host.createVibeDelegationCapabilityService();
}

test("the model settings host reports known capability blocks and preserves pending targets", async (context) => {
  const service = await setupModelSettingsHost(context);
  const rows = await service.listClis();
  assert.deepEqual(rows.map(({ cli }) => cli), [...CLI_LIST]);
  const missing = {
    codex: { active: false, reason: /无已确认的激活配置/ },
    claude: { active: true, reason: /未找到.*CLI 命令/ },
    grok: { active: true, reason: /停用/ },
    dsh: { active: false, reason: /激活档案不存在/ },
    zcode: { active: false, reason: /无法读取.*激活配置状态/ },
  } as const;
  for (const row of rows) {
    const { cli } = row;
    const options = await service.getOptions({ cli });
    assert.equal(options.availability, row.availability, cli);
    assert.equal(options.reason, row.reason, cli);
    if (cli === "opencode" || cli === "kimi-code") {
      assert.equal(row.active, true, cli);
      assert.equal(row.availability, "pending_verification", cli);
      assert.match(row.reason ?? "", /权限.*核验/);
    } else if (cli === "pi") {
      assert.equal(row.active, true, cli);
      assert.equal(row.availability, "pending_verification", cli);
      assert.match(row.reason ?? "", /权限需按本轮工作区和授权范围核验/);
      const result = await service.validateRun({ cli, revision: options.revision });
      assert.equal(result.ok, true, cli);
      if (result.ok) {
        assert.equal(result.requiresSessionVerification, true, cli);
        assert.equal(typeof result.profileRevision, "string", cli);
        assert.equal(toVibeResolvedRun(result, null).profileRevision, result.profileRevision, cli);
      }
    } else {
      assert.equal(row.active, missing[cli].active, cli);
      assert.equal(row.availability, "unavailable", cli);
      assert.match(row.reason ?? "", missing[cli].reason);
      const result = await service.validateRun({ cli, revision: options.revision });
      assert.equal(!result.ok && result.code, "TARGET_UNAVAILABLE", cli);
    }
  }
  assert.equal(rows.find(({ cli }) => cli === "claude")?.installed, false);
  assert.equal(rows.find(({ cli }) => cli === "grok")?.enabled, false);
  const options = await service.getOptions({ cli: "opencode", model: "fixture/main" });
  assert.deepEqual(options.model.options, [{ value: "fixture/main", label: "测试主模型", enabled: true }]);
  assert.equal(options.thinkingMode.editable, true);
  const validation = await service.validateRun({ cli: "opencode", model: "fixture/main", revision: options.revision });
  assert.ok(validation.ok);
  assert.equal(validation.requiresSessionVerification, false);
  assert.equal(validation.options.availability, "pending_verification");
});

test("model settings applies only a current restriction covering every Vibe grant", async (context) => {
  const target: VibeDelegationTargetIdentity = {
    cli: "opencode", workspaceKey: "discovery-workspace", configuredCommand: "opencode",
    resolvedCommand: "fixture-bin/opencode", configId: "opencode-profile", profileRevision: "r1",
  };
  const reason = "当前工作区的目标档案没有可强制执行的委派路径。";
  let restriction: VibeDelegationTargetRestriction | undefined;
  let sourceFailed = false;
  const readRestriction = context.mock.fn((input: VibeDelegationTargetIdentity) => {
    if (sourceFailed) throw new Error("Restriction source unavailable");
    // The composition root has facts for OpenCode only. Partial support is returned as unknown.
    return input.cli === "opencode" ? restriction : undefined;
  });
  const service = await setupModelSettingsHost(context, readRestriction);
  const input = { cli: "opencode", model: "fixture/main" } as const;
  const pending = await service.getOptions(input);
  assert.deepEqual(readRestriction.mock.calls[0].arguments, [target]);
  assert.equal(pending.availability, "pending_verification");
  assert.equal((await service.validateRun({ ...input, revision: pending.revision })).ok, true);

  restriction = { target, scope: "all-grants", reason };
  readRestriction.mock.resetCalls();
  const rows = await service.listClis();
  assert.deepEqual(rows.map(({ cli }) => cli), [...CLI_LIST]);
  assert.deepEqual(readRestriction.mock.calls.map(({ arguments: [entry] }) => entry.cli).sort(), ["kimi-code", "opencode", "pi"]);
  assert.deepEqual(rows.find(({ cli }) => cli === input.cli), {
    cli: input.cli, displayName: pending.displayName, active: true, enabled: true, installed: true,
    availability: "unavailable", reason,
  });
  assert.equal(rows.find(({ cli }) => cli === "pi")?.availability, "pending_verification");
  assert.match(rows.find(({ cli }) => cli === "claude")?.reason ?? "", /未找到.*CLI 命令/);

  const blocked = await service.getOptions(input);
  assert.equal(blocked.availability, "unavailable");
  assert.equal(blocked.reason, reason);
  assert.deepEqual(blocked.model, pending.model);
  assert.deepEqual(blocked.thinkingMode, pending.thinkingMode);
  assert.notEqual(blocked.revision, pending.revision);
  const stale = await service.validateRun({ ...input, revision: pending.revision });
  assert.equal(!stale.ok && stale.code, "STALE_OPTIONS");
  const denied = await service.validateRun({ ...input, revision: blocked.revision });
  assert.equal(!denied.ok && denied.code, "TARGET_UNAVAILABLE");
  assert.equal(!denied.ok && denied.reason, reason);

  const mismatches: Partial<VibeDelegationTargetIdentity>[] = [
    { cli: "pi" }, { workspaceKey: "different-workspace" }, { configuredCommand: "different-command" },
    { resolvedCommand: "different-bin/opencode" }, { configId: "different-profile" }, { profileRevision: "old-revision" },
  ];
  for (const mismatch of mismatches) {
    restriction = { target: { ...target, ...mismatch }, scope: "all-grants", reason };
    assert.deepEqual(await service.getOptions(input), pending, JSON.stringify(mismatch));
  }
  restriction = { target, scope: "all-grants", reason: " " };
  assert.deepEqual(await service.getOptions(input), pending);
  restriction = { target, scope: "all-grants", reason };
  sourceFailed = true;
  assert.deepEqual(await service.getOptions(input), pending);
  const staleBlocked = await service.validateRun({ ...input, revision: blocked.revision });
  assert.equal(!staleBlocked.ok && staleBlocked.code, "STALE_OPTIONS");
});

test("option projection retains labels and rejects stale revisions", async () => {
  const { service, changeSession } = setup();
  const options = await service.getOptions({ cli: "codex" });
  assert.equal(options.model.options[0].label, "Model One");
  changeSession();
  const result = await service.validateRun({ cli: "codex", revision: options.revision });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "STALE_OPTIONS");
});

test("model changes refresh thinking options and explicit valid modes override defaults", async () => {
  const { service } = setup();
  const options = await service.getOptions({ cli: "codex", model: "m2" });
  assert.equal(options.thinkingMode.selected, "high");
  const result = await service.validateRun({ cli: "codex", revision: options.revision, model: "m2", thinkingMode: "low" });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.thinkingMode, "low");
});

test("invalid models cannot be executed", async () => {
  const { service } = setup();
  const invalid = await service.getOptions({ cli: "codex", model: "missing" });
  const invalidResult = await service.validateRun({ cli: "codex", revision: invalid.revision, model: "missing" });
  assert.equal(invalidResult.ok, false);
  if (!invalidResult.ok) assert.equal(invalidResult.code, "INVALID_OPTION");
});

test("model selection helper preserves explicit empty default options", () => {
  const selection = createVibeSelection([""], "", { "": "默认" }, "");
  assert.equal(selection.selected, "");
  assert.equal(selection.options[0].enabled, true);
  assert.equal(selection.options[0].label, "默认");
});

test("ordinary Vibe thinking projection follows CLI normalization and the selected DSH model", () => {
  const codex = projectVibeThinkingSelection("codex", "off");
  assert.deepEqual(codex.options.map((option) => option.value), ["low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.equal(codex.selected, "low");

  const dsh = projectVibeThinkingSelection("dsh", "medium", ["low", "medium"]);
  assert.deepEqual(dsh.options.map((option) => option.value), ["low", "medium"]);
  assert.equal(dsh.selected, "medium");
});

test("run validation returns the resolved workspace and profile identity", async () => {
  const { service } = setup();
  const options = await service.getOptions({ cli: "codex" });
  assert.equal(options.active, true);
  assert.equal(options.availability, "ready");
  const result = await service.validateRun({ cli: "codex", revision: options.revision });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.workspaceKey, "workspace");
    assert.equal(result.configId, "profile");
    assert.equal(result.requiresSessionVerification, false);
  }
  assert.equal(CLI_LIST.includes(options.cli as CliName), true);
});

test("native capability projection distinguishes unknown and explicitly empty session thinking options", () => {
  const capability: VibeCliCapability = {
    cli: "zcode", displayName: "ZCode", enabled: true, installed: true, active: true, availability: "pending_verification",
  };
  const target = { workspaceKey: "workspace", configId: "profile", profileRevision: "profile-revision", capability };
  const profile = { models: ["provider/model"], labels: { "provider/model": "Model" }, selected: "provider/model", defaultModel: "provider/model" };
  const unknown = projectVibeDelegationNativeOptions(target, { cli: "zcode" }, profile);
  assert.equal(unknown.availability, "pending_verification");
  assert.equal(unknown.thinkingMode.status, "unknown");
  assert.equal(unknown.thinkingMode.selected, null);
  assert.equal(unknown.thinkingMode.editable, false);
  assert.deepEqual(unknown.thinkingMode.options.map((option) => option.value), ["off", "low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.ok(unknown.thinkingMode.options.every((option) => !option.enabled));
  const turn = {
    profile: { cli: "zcode" as const, workspaceKey: "workspace", configId: "profile", profileRevision: "profile-revision" },
    isCurrent: () => true,
    readSelection: async () => ({ ready: true, configId: "profile", revision: "profile-revision" }),
  };
  const runner = {};
  publishVibeDelegationNativeOptions(turn, { tabId: "z", sessionId: "native-z", freshSession: true }, runner, () => true, () => ({
    model: "provider/model", modelOptions: [{ value: "provider/model", label: "Model" }],
    thinkingMode: null, thinkingLevels: [], thinkingStatus: "ready",
  }));
  const empty = projectVibeDelegationNativeOptions(target, { cli: "zcode" }, profile);
  assert.equal(empty.availability, undefined);
  assert.equal(empty.thinkingMode.status, "ready");
  assert.deepEqual(empty.thinkingMode.options, []);
});

test("native thinking support is reported separately from an invalid selection", async () => {
  const profile = { cli: "kimi-code" as const, workspaceKey: "kimi-unsupported", configId: "profile", profileRevision: "p1" };
  const target = {
    ...profile,
    capability: {
      cli: profile.cli, displayName: "Kimi Code", enabled: true, installed: true, active: true,
      availability: "pending_verification" as const,
    },
  };
  const turn = {
    profile,
    isCurrent: () => true,
    readSelection: async () => ({ ready: true, configId: profile.configId, revision: profile.profileRevision }),
  };
  publishVibeDelegationNativeOptions(turn, { tabId: "kimi-unsupported", sessionId: "unsupported-session", freshSession: true }, {}, () => true, () => ({
    model: "model", modelOptions: [{ value: "model", label: "Model" }],
    thinkingMode: null, thinkingLevels: [], thinkingStatus: "unsupported",
  }));
  const service = createVibeDelegationCapabilities({
    async readTarget() { return target; },
    async readOptions(owner, input) {
      return projectVibeDelegationNativeOptions(owner, { ...input, cli: "kimi-code" }, {
        models: ["model"], labels: {}, selected: "model", defaultModel: "model", thinkingPreference: () => "high",
      });
    },
  });
  const options = await service.getOptions({ cli: "kimi-code" });
  assert.equal(options.thinkingMode.status, "unsupported");
  assert.equal(options.thinkingMode.reason, "当前原生模型不支持设置思考力度。");

  const inherited = await service.validateRun({ cli: "kimi-code", revision: options.revision });
  assert.ok(inherited.ok);
  if (inherited.ok) assert.equal(inherited.thinkingMode, null);

  const unsupported = await service.validateRun({ cli: "kimi-code", revision: options.revision, thinkingMode: "high" });
  assert.equal(!unsupported.ok && unsupported.code, "UNSUPPORTED_CAPABILITY");
  if (!unsupported.ok && unsupported.code === "UNSUPPORTED_CAPABILITY") {
    assert.equal(unsupported.capability, "thinkingMode");
    assert.equal(unsupported.reason, options.thinkingMode.reason);
  }
  const stale = await service.validateRun({ cli: "kimi-code", revision: "old-revision", thinkingMode: "high" });
  assert.equal(!stale.ok && stale.code, "STALE_OPTIONS");
});

test("Pi native model labels and advertised max level retain ultra as a native mapping", () => {
  const turn = {
    profile: { cli: "pi" as const, workspaceKey: "workspace", configId: "profile", profileRevision: "profile-revision" },
    isCurrent: () => true,
    readSelection: async () => ({ ready: true, configId: "profile", revision: "profile-revision" }),
  };
  const runner = {};
  publishVibeDelegationNativeOptions(turn, { tabId: "pi", sessionId: "native-pi", freshSession: true }, runner, () => true, () => ({
    model: "provider/model", modelOptions: [{ value: "provider/model", label: "Native model" }],
    thinkingMode: "max", thinkingLevels: ["off", "minimal", "low", "max"], thinkingStatus: "ready",
  }));
  const projected = projectVibeDelegationNativeOptions({
    workspaceKey: "workspace", configId: "profile", profileRevision: "profile-revision",
    capability: { cli: "pi", displayName: "Pi", enabled: true, installed: true, active: true, availability: "pending_verification" },
  }, { cli: "pi" }, { models: [], labels: {}, selected: null, defaultModel: null });
  assert.equal(projected.model.options[0].label, "Native model");
  assert.deepEqual(projected.thinkingMode.options.filter((option) => option.enabled).map((option) => option.value), ["low", "max", "ultra"]);
  assert.equal(projected.thinkingMode.selected, "max");
  assert.equal(projected.availability, undefined);
  assert.equal(projected.reason, undefined);
});

test("Pi uses the active profile while native session options are unknown and can validate a read-only candidate", async () => {
  const target = {
    workspaceKey: "pi-workspace", configId: "pi-profile", profileRevision: "pi-revision",
    capability: {
      cli: "pi" as const, displayName: "Pi", enabled: true, installed: true, active: true,
      availability: "pending_verification" as const, reason: "Pi 只读边界将在独立会话启动后核验。",
    },
  };
  const service = createVibeDelegationCapabilities({
    async readTarget() { return target; },
    async readOptions(owner, input) {
      return projectVibeDelegationNativeOptions(owner, { ...input, cli: "pi" }, {
        models: ["provider/profile-model"], labels: { "provider/profile-model": "Profile model" },
        selected: "provider/profile-model", defaultModel: "provider/profile-model",
      });
    },
  });

  const options = await service.getOptions({ cli: "pi" });
  assert.equal(options.source, "profile");
  assert.equal(options.model.selected, "provider/profile-model");
  assert.equal(options.availability, "pending_verification");
  assert.equal(options.reason, target.capability.reason);
  assert.equal(options.thinkingMode.status, "unknown");
  assert.ok(options.thinkingMode.options.every(option => !option.enabled));

  const validation = await service.validateRun({ cli: "pi", revision: options.revision });
  assert.ok(validation.ok);
  if (validation.ok) {
    assert.equal(validation.model, "provider/profile-model");
    assert.equal(validation.thinkingMode, null);
    assert.equal(validation.requiresSessionVerification, true);
  }
});

test("Kimi shows the ordinary fallback as pending and accepts only advertised effort", async () => {
  const profile = { models: ["first", "second", "__manage__"], labels: {}, selected: "first", defaultModel: "first", thinkingPreference: () => "medium" };
  const nativeProfile = { cli: "kimi-code" as const, workspaceKey: "kimi-workspace", configId: "kimi-profile", profileRevision: "p1" };
  const capability: VibeCliCapability = {
    cli: "kimi-code", displayName: "Kimi Code", enabled: true, installed: true, active: true,
    availability: "pending_verification", reason: "委派执行权限需核验。",
  };
  const target = { ...nativeProfile, capability };
  const service = createVibeDelegationCapabilities({
    async readTarget() { return target; },
    async readOptions(owner, input) { return projectVibeDelegationNativeOptions(owner, { ...input, cli: "kimi-code" }, profile); },
  });
  const pending = await service.getOptions({ cli: "kimi-code" });
  assert.equal(pending.thinkingMode.selected, null);
  assert.equal(pending.thinkingMode.options.length, 5);
  assert.ok(pending.thinkingMode.options.every((option) => !option.enabled));
  assert.equal((await service.validateRun({ cli: "kimi-code", revision: pending.revision, thinkingMode: "medium" })).ok, false);
  const omitted = await service.validateRun({ cli: "kimi-code", revision: pending.revision });
  assert.ok(omitted.ok);
  assert.equal(omitted.thinkingMode, null);
  assert.equal(omitted.requiresSessionVerification, true);

  let live = true;
  const turn = { profile: nativeProfile, isCurrent: () => live, readSelection: async () => ({ ready: true, configId: target.configId, revision: target.profileRevision }) };
  const runner = {};
  const session = { tabId: "kimi-host-tab", sessionId: "kimi-host-session", freshSession: true };
  const read = () => ({ model: "first", modelOptions: [], thinkingMode: "high", thinkingLevels: ["high"], thinkingStatus: "ready" as const });
  publishVibeDelegationNativeOptions(turn, session, runner, () => true, read);
  const confirmed = await service.getOptions({ cli: "kimi-code" });
  const changeModel = await service.getOptions({ cli: "kimi-code", model: "second" });
  assert.equal(changeModel.thinkingMode.status, "unknown");
  assert.equal(confirmed.source, "session");
  assert.equal(confirmed.availability, "pending_verification");
  assert.equal(confirmed.reason, capability.reason);
  const ready = await service.validateRun({ cli: "kimi-code", revision: confirmed.revision, thinkingMode: "high" });
  assert.ok(ready.ok && ready.requiresSessionVerification);
  assert.equal(ready.thinkingMode, "high");
  capability.availability = "unavailable";
  capability.reason = "当前目标没有可核验的执行边界。";
  const blocked = await service.getOptions({ cli: "kimi-code" });
  assert.equal(blocked.availability, "unavailable");
  assert.equal(blocked.reason, capability.reason);
  assert.notEqual(blocked.revision, confirmed.revision);
  assert.deepEqual(blocked.model, confirmed.model);
  assert.deepEqual(blocked.thinkingMode, confirmed.thinkingMode);
  const denied = await service.validateRun({ cli: "kimi-code", revision: blocked.revision, thinkingMode: "high" });
  assert.equal(!denied.ok && denied.code, "TARGET_UNAVAILABLE");
  assert.equal(!denied.ok && denied.reason, capability.reason);
  capability.availability = "pending_verification";
  capability.reason = confirmed.reason;
  assert.equal((await service.getOptions({ cli: "kimi-code", model: "__manage__" })).error, "INVALID_OPTION");
  live = false;
  publishVibeDelegationNativeOptions(turn, session, runner, () => true, read);
  const stale = await service.validateRun({ cli: "kimi-code", revision: confirmed.revision });
  assert.equal(!stale.ok && stale.code, "STALE_OPTIONS");
});

test("Kimi distinguishes a confirmed empty effort list from an unannounced preference", () => {
  const profile = { cli: "kimi-code" as const, workspaceKey: "kimi-empty", configId: "profile", profileRevision: "p1" };
  const target = { ...profile, capability: {
    cli: profile.cli, displayName: "KimiCode", enabled: true, installed: true, active: true,
    availability: "pending_verification" as const,
  } };
  const turn = { profile, isCurrent: () => true, readSelection: async () => ({ ready: true, configId: "profile", revision: "p1" }) };
  publishVibeDelegationNativeOptions(turn, { tabId: "kimi-empty", sessionId: "session", freshSession: true }, {}, () => true, () => ({
    model: "model", modelOptions: [], thinkingMode: "high", thinkingLevels: [], thinkingStatus: "ready",
  }));
  const result = projectVibeDelegationNativeOptions(target, { cli: profile.cli }, {
    models: ["model"], labels: {}, selected: "model", defaultModel: "model", thinkingPreference: () => "high",
  });
  assert.equal(result.thinkingMode.status, "ready");
  assert.equal(result.thinkingMode.selected, null);
  assert.deepEqual(result.thinkingMode.options, []);
});

test("Kimi and ZCode use the current native model when a matching session snapshot exists", () => {
  for (const cli of ["kimi-code", "zcode"] as const) {
    const profile = { cli, workspaceKey: `${cli}-workspace`, configId: `${cli}-profile`, profileRevision: "p1" };
    const target = { ...profile, capability: {
      cli, displayName: cli, enabled: true, installed: true, active: true, availability: "pending_verification" as const,
    } };
    const turn = { profile, isCurrent: () => true, readSelection: async () => ({ ready: true, configId: profile.configId, revision: "p1" }) };
    const runner = {};
    publishVibeDelegationNativeOptions(turn, { tabId: `${cli}-tab`, sessionId: `${cli}-session`, freshSession: true }, runner, () => true, () => ({
      model: "provider/native-current", modelOptions: [{ value: "provider/native-current", label: "Native current" }],
      thinkingMode: "high", thinkingLevels: ["off", "high"], thinkingStatus: "ready",
    }));
    const projected = projectVibeDelegationNativeOptions(target, { cli }, {
      models: ["provider/profile-default"], labels: { "provider/profile-default": "Profile default" },
      selected: "provider/profile-default", defaultModel: "provider/profile-default",
    });
    assert.equal(projected.model.selected, "provider/native-current");
    assert.equal(projected.source, "session");
    assert.equal(projected.thinkingMode.selected, "high");
  }
});
