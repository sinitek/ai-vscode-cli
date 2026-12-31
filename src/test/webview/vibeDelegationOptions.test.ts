import * as assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getCliDisplayName } from "../../cli/installer";
import { CLI_LIST, type CliName } from "../../cli/types";
import { findGrokReasoningOption, resolveGrokReasoningEffort } from "../../interactive/grokAppServerProtocol";
import type {
  VibeCliCapability, VibeDelegationNativeCli, VibeDelegationOptions, VibeDelegationOptionsInput, VibeDelegationSelection,
} from "../../vibeDelegationTypes";
import type { VibeToolCall } from "../../vibeDelegationProtocol";
import type { VibeFailure } from "../../vibeDelegationRuntime";
import type { ModelSettingsHostDeps } from "../../extensionHost/modelSettings";
import { createVibeDelegationHost } from "../../extensionHost/vibeDelegationHost";
import { isThinkingMode } from "../../promptRunState";
import type { PanelState } from "../../webview/types";
import { createDshExampleProfileText } from "../../cli/dshConfigModels";
import { createKimiCodeDefaultConfigText } from "../../config/kimiCodeConfig";
import { createZcodeExampleText } from "../../config/zcodeConfig";
import { installVscodeMock } from "../vscodeMock";
import { buildWebviewStaticHtml, neutralizeInlineScriptEndTags } from "../../webview/viewContentHtml";
import { buildWebviewRuntimeScript } from "../../webview/viewContentScript";
import { buildWebviewCliModelStrategyRuntimeSource } from "../../webview/viewContentScript/cliModelStrategies";
import { WEBVIEW_STYLES } from "../../webview/viewContentStyles";
import { getWebviewStrings } from "../../webview/viewContentStrings";
import { FINAL_ANSWER_TEXT_MARKER } from "../../finalAnswerProtocol";
import {
  LOOP_PLUS_DECISION_SUBTASK_LIMIT,
  LOOP_PLUS_DECISION_SUBTASK_MAX,
  LOOP_PLUS_DECISION_SUBTASK_MIN,
} from "../../loopPlusDecision";
import {
  projectVibeModelSelection,
  projectVibeOpenCodeModelSelection,
  projectVibePiModelSelection,
  projectVibeThinkingSelection,
} from "../../webview/viewContentScript/cliModelStrategies";

const models = ["vendor/first", "vendor/second"];
const labels = { [models[0]]: "模型甲", [models[1]]: "模型乙" };
const openCodeModels = models.map((ref) => ({ ref, label: labels[ref] + " (" + ref + ")" }));
const piModels = models.map((value) => ({ value, label: labels[value] }));

test("Vibe projections retain fixed models, explicit defaults and native choices", () => {
  const codex = projectVibeModelSelection("codex", ["", "__manage__", ...models], labels, "");
  assert.deepEqual(codex.options.map(({ value }) => value), ["", ...models]);
  assert.equal(codex.selected, "");
  assert.equal(codex.defaultValue, "");
  const claude = projectVibeModelSelection("claude", models, labels, models[0], models[0]);
  assert.equal(claude.editable, false);
  assert.deepEqual(claude.options, [{ value: models[0], label: "模型甲", enabled: false }]);
  for (const cli of ["kimi-code", "zcode", "pi"] as const) {
    const unannounced = projectVibeThinkingSelection(cli, "high");
    assert.equal(unannounced.status, "unknown");
    assert.equal(unannounced.editable, false);
    assert.equal(unannounced.selected, null);
    assert.ok(unannounced.options.length > 0);
    assert.ok(unannounced.options.every(({ enabled, reason }) => !enabled && reason));
    const empty = projectVibeThinkingSelection(cli, "high", []);
    assert.equal(empty.status, "ready");
    assert.deepEqual(empty.options, []);
  }
  assert.equal(projectVibeThinkingSelection("codex", " off ").selected, "low");
  assert.equal(projectVibeThinkingSelection("codex", "ultra").selected, "ultra");
  const pi = projectVibeThinkingSelection("pi", "minimal", ["minimal", "max"]);
  assert.equal(pi.selected, null);
  assert.deepEqual(pi.options.filter(({ enabled }) => enabled).map(({ value }) => value), ["max", "ultra"]);
  assert.ok(pi.options.filter(({ enabled }) => !enabled).every(({ reason }) => reason));
});

const playwrightModule = process.env.PLAYWRIGHT_MODULE;

async function createHostOptionsFixture(context: TestContext) {
  installVscodeMock();
  const config = require("../../config/configService") as typeof import("../../config/configService");
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const commands = require("../../cli/commandResolution") as typeof import("../../cli/commandResolution");
  const settings = require("../../toolSettings") as typeof import("../../toolSettings");
  const storeModule = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
  const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
  const { publishVibeDelegationNativeOptions } = require("../../extensionHost/vibeDelegationNativeOptions") as
    typeof import("../../extensionHost/vibeDelegationNativeOptions");
  const alternateProfiles = new Set<CliName>();
  const profileId = (cli: CliName, alternate: boolean) => "vibe-options-" + cli + (alternate ? "-alternate" : "");
  const id = (cli: CliName) => profileId(cli, alternateProfiles.has(cli));
  const workspaceKey = "vibe-options-webview";
  const sessionByCli = new Map<CliName, string>();
  const restrictionReason = "测试工作区的 OpenCode 档案没有可强制执行的委派权限边界。";
  let restrictOpenCode = false;
  const selection = (cli: CliName) => ({
    configId: id(cli), revision: id(cli) + "-revision", profileDigest: null, ready: true,
  });
  const dshProfile = JSON.parse(createDshExampleProfileText());
  const dshFirst: string = dshProfile.acpModel;
  const dshNext = "fixture/dsh-second";
  const grokReasoningEfforts = [{ value: "high", label: "High" }, { value: "xhigh", label: "Extra High" }];
  dshProfile.models.push({
    ...dshProfile.models[0], id: dshNext, name: "DSH 次模型",
    reasoningEfforts: { ...dshProfile.models[0].reasoningEfforts },
  });
  const contents: Record<CliName, string> = {
    codex: 'model = "fixture-codex"',
    claude: '{"model":"fixture-claude"}',
    opencode: JSON.stringify({ model: models[0], small_model: models[1], provider: {
      vendor: { models: { first: { name: "模型甲" }, second: { name: "模型乙" } } },
    } }),
    grok: [
      '[models]', 'default = "plain"', '[model.plain]', 'model = "fixture-plain"',
      '[model.grok]', 'model = "fixture-grok"',
      'reasoning_efforts = [' + grokReasoningEfforts.map(({ value, label }) =>
        `{ value = "${value}", label = "${label}" }`).join(", ") + ']',
    ].join("\n"),
    dsh: JSON.stringify(dshProfile),
    "kimi-code": createKimiCodeDefaultConfigText({ model: "fixture-kimi" }),
    zcode: createZcodeExampleText(),
    pi: "",
  };
  function profile(cli: CliName, configId = id(cli)) {
    return { id: configId, name: cli, platform: cli, content: contents[cli], configContent: contents[cli], createdAt: 1, updatedAt: 1 };
  }
  context.mock.method(config, "readSharedConfigSelection", async (cli: CliName, initialize?: unknown) => {
    assert.equal(initialize, undefined, "query must not initialize a shared selection");
    return selection(cli);
  });
  context.mock.method(config, "getConfigById", async (cli: CliName, configId: string) =>
    [profileId(cli, false), profileId(cli, true)].includes(configId) ? profile(cli, configId) : null);
  context.mock.method(config, "getCurrentConfig", async (cli: CliName) => profile(cli));
  context.mock.method(config, "readGrokConfigText", async () => contents.grok);
  context.mock.method(config, "readPiProfileModelConfig", async () => ({
    schemaVersion: 2, models: { providers: { vendor: { models: [{ id: "first", name: "模型甲", reasoning: true }] } } },
  }));
  context.mock.method(cliConfig, "getCliCommand", (cli: CliName) => cli);
  context.mock.method(commands, "resolveCliCommand", (command: string) => ({
    command: "fixture-bin/" + command, resolvedFrom: "config",
  }));
  context.mock.method(settings, "readToolSettings", () => ({}));
  const writeModelStore = context.mock.method(storeModule, "writeModelStore", () => undefined);
  const applyConfig = context.mock.method(config, "applyConfig", async () => {
    throw new Error("A capability query must not apply configuration");
  });
  const workspaceSettings = { thinkingMode: "high" as const };
  const setWorkspaceSettings = context.mock.fn(() => undefined);
  let store = storeModule.ensureCliModelStore();
  store.optionsByConfigId[id("codex")] = ["fixture-managed"];
  store.selectedByConfigId[id("grok")] = "grok";
  store.thinkingByCliAndModel.codex = { "fixture-codex": "off" };
  store.thinkingByCliAndModel.dsh = { [dshFirst]: "high", [dshNext]: "medium" };
  store.thinkingByCliAndModel.grok = { grok: "xhigh" };
  let cli: CliName = "codex";
  const initialOpenCode: ReturnType<ModelSettingsHostDeps["getOpenCodeThinkingState"]> = {
    providerId: null, modelId: null, reasoning: "unknown", options: [], configuredDefaultVariant: null,
    selectedVariant: null, status: "unknown", source: "fallback", disabled: true,
  };
  let openCodeThinking = initialOpenCode;
  let openCodeSmallThinking = initialOpenCode;
  let openCodeModelsState: PanelState["openCodeModels"];
  const host = createModelSettingsHost({
    getCurrentCli: () => cli, setCurrentCli: (value) => { cli = value; },
    getModelStore: () => store, setModelStore: (value) => { store = value; },
    getWorkspaceSettings: () => workspaceSettings, setWorkspaceSettings,
    getPromptHistoryStore: () => ({ items: [] }), setPromptHistoryStore: () => undefined,
    getModelSelectionStoreState: () => ({ store, lastReadError: null, lastWriteError: null }),
    getActiveWorkspaceKey: () => workspaceKey, getConfigHeartbeatSnapshot: () => null,
    readVibeDelegationTargetRestriction: (target) => restrictOpenCode && target.cli === "opencode"
      ? { target, scope: "all-grants", reason: restrictionReason } : undefined,
    getOpenCodeThinkingState: () => openCodeThinking, setOpenCodeThinkingState: (value) => { openCodeThinking = value; },
    getOpenCodeSmallThinkingState: () => openCodeSmallThinking, setOpenCodeSmallThinkingState: (value) => { openCodeSmallThinking = value; },
    getOpenCodeModelsState: () => openCodeModelsState, setOpenCodeModelsState: (value) => { openCodeModelsState = value; },
    getOpenCodeThinkingContextKey: () => "", setOpenCodeThinkingContextKey: () => undefined,
    getOpenCodeThinkingConfigId: () => null, setOpenCodeThinkingConfigId: () => undefined,
    getOpenCodeThinkingExactModels: () => ({ main: null, subtask: null }), setOpenCodeThinkingExactModels: () => undefined,
    getOpenCodeThinkingRequestId: () => 0, setOpenCodeThinkingRequestId: () => undefined,
    getWorkspacePreferredConfigIdForCli: id, resolveModelConfigIdForCli: (_cli, state) => state.activeConfigId,
    postPanelState: async () => undefined, resolveWorkspaceCwd: () => undefined,
    getExtensionUri: () => ({}) as ReturnType<ModelSettingsHostDeps["getExtensionUri"]>,
    updateStatusBar: () => undefined, getActiveConversationTab: () => null, getActiveConversationTabId: () => null,
    getConversationTabById: () => null, isTabRunActive: () => false,
    preloadUserMessageForPrompt: (input) => input, resolvePromptRunTarget: () => null,
    runPrompt: async () => { assert.fail("The options query must not run a prompt"); },
    sanitizeConversationTabRecord: () => null, logError: () => undefined,
  });
  const currentConfigState = (name: CliName) => ({
    activeConfigId: id(name), configs: [{ id: id(name), name, platform: name }],
  });
  const configStates = Object.fromEntries(CLI_LIST.map((name) =>
    [name, currentConfigState(name)])) as Record<CliName, PanelState["configState"]>;
  (await host.prepareConfigModels(configStates, workspaceKey))();
  host.setSelectedLoopThinkingMode("dsh", "main", dshFirst, "low", id("dsh"));
  assert.equal(host.getEffectiveThinkingMode("dsh", dshFirst), "high");
  writeModelStore.mock.resetCalls();
  const service = await host.createVibeDelegationCapabilityService();

  async function exchange(calls: VibeToolCall[], authorize = false) {
    const childProcess = require("node:child_process") as typeof import("node:child_process");
    const net = require("node:net") as typeof import("node:net");
    const forbidden = context.mock.fn(() => assert.fail("Options dispatch must not start a child or send model requests"));
    const permissionChecks = context.mock.fn(() => undefined);
    const parent = { cli: "codex" as const, sessionId: "options-parent-session", configId: id("codex"), identity: {} };
    const tabId = "options-parent";
    const prompt = "查询目标的模型和思考力度。";
    const writesBefore = writeModelStore.mock.callCount();
    const applicationsBefore = applyConfig.mock.callCount();
    const workspaceWritesBefore = setWorkspaceSettings.mock.callCount();
    const storeBefore = structuredClone(store);
    const workspaceBefore = structuredClone(workspaceSettings);
    let runs = 0;
    let validations = 0;
    let receipts: Array<{ callId: string; tool: VibeToolCall["tool"]; result?: unknown; error?: VibeFailure }> | undefined;
    const delegationHost = createVibeDelegationHost({
      getTarget: (targetTabId) => targetTabId === tabId ? parent : undefined,
      getWorkspaceKey: () => workspaceKey,
      readConfigRevision: async (targetCli, configId) => configId === id(targetCli) ? selection(targetCli).revision : undefined,
      listClis: service.listClis,
      getOptions: service.getOptions,
      validate: async (request) => {
        validations++;
        assert.ok(authorize, "query must not validate execution");
        const result = await service.validateRun(request);
        if (!result.ok) return { ok: false, error: { code: result.code, message: result.reason, options: result.options } };
        const { workspaceKey, configId, model, thinkingMode, requiresSessionVerification } = result;
        assert.ok(thinkingMode === null || isThinkingMode(thinkingMode));
        return { ok: true, value: { workspaceKey, configId, model, thinkingMode, requiresSessionVerification } };
      },
      checkPermission: permissionChecks,
      prepareChild: forbidden,
      stopChild: forbidden,
      openTab: forbidden,
      runPrompt: async (input, options) => {
        runs++;
        assert.equal(options.targetTabId, tabId);
        assert.equal(options.performanceMode, "vibe");
        const challenge = /\[vibe_tool_calls:([^\]]+)\]/.exec(input.modelPrompt)?.[1];
        assert.ok(challenge);
        if (input.vibeContinuation) {
          assert.equal(runs, 2);
          assert.deepEqual(input.vibeContinuation, { sessionId: parent.sessionId, configId: parent.configId });
          receipts = JSON.parse(input.modelPrompt.split("\n\n")[1]);
          input.onVibeFinal?.({ status: "end", sessionId: parent.sessionId, content: "查询完成。" });
        } else {
          assert.equal(runs, 1);
          const content = `[vibe_tool_calls:${challenge}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]`;
          assert.equal(input.isVibeFinalFrame?.(content), true);
          assert.equal(input.onVibeFinal?.({ status: "end", sessionId: parent.sessionId, content }), true);
        }
      },
      send: (message) => assert.deepEqual(message.tasks, [], "query/rejection must not register a task"),
    });
    const childPrototype = childProcess.ChildProcess.prototype as typeof childProcess.ChildProcess.prototype
      & { spawn(options: unknown): unknown };
    const mocks = [
      context.mock.method(childPrototype, "spawn", forbidden),
      context.mock.method(childProcess, "execSync", forbidden),
      context.mock.method(childProcess, "execFileSync", forbidden),
      context.mock.method(childProcess, "spawnSync", forbidden),
      context.mock.method(net.Socket.prototype, "connect", forbidden),
      context.mock.method(globalThis, "fetch", forbidden),
    ];
    try {
      await delegationHost.runUserPrompt({
        displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "options-parent-message",
      }, { targetTabId: tabId, performanceMode: "vibe" }, {
        expectedTabId: tabId, originalPrompt: prompt, isAppend: false,
        ...(authorize ? { grant: { targets: "auto", maxCalls: CLI_LIST.length, permission: "read", scope: prompt } } : {}),
      });
    } finally {
      mocks.forEach((mock) => mock.mock.restore());
      delegationHost.revokeAll();
    }
    assert.equal(runs, 2, "one synthetic parent response and one continuation");
    assert.ok(receipts);
    assert.deepEqual(receipts.map(({ callId, tool }) => [callId, tool]), calls.map(({ callId, tool }) => [callId, tool]));
    assert.equal(forbidden.mock.callCount(), 0, "CLI processes, model requests and child actions");
    assert.equal(validations, calls.filter(({ tool }) => tool === "vibe_run").length);
    assert.equal(permissionChecks.mock.callCount(), 0, "query and validation rejection must stop before runtime permissions");
    assert.equal(writeModelStore.mock.callCount(), writesBefore);
    assert.equal(applyConfig.mock.callCount(), applicationsBefore);
    assert.equal(setWorkspaceSettings.mock.callCount(), workspaceWritesBefore);
    assert.deepEqual(store, storeBefore);
    assert.deepEqual(workspaceSettings, workspaceBefore);
    return receipts;
  }

  async function queryOptions(input: VibeDelegationOptionsInput): Promise<VibeDelegationOptions> {
    const [receipt] = await exchange([{ callId: "options", tool: "vibe_get_options", input }]);
    assert.equal(receipt.error, undefined);
    const result = receipt.result as VibeDelegationOptions;
    assert.equal(result.cli, input.cli);
    assert.match(result.revision, /^[a-f0-9]{64}$/);
    return result;
  }

  return {
    service, exchange, queryOptions, writeModelStore, applyConfig, dshFirst, dshNext, grokReasoningEfforts,
    restrictOpenCode() { restrictOpenCode = true; return restrictionReason; },
    async switchProfiles() {
      for (const cli of CLI_LIST) {
        alternateProfiles.add(cli);
        configStates[cli] = currentConfigState(cli);
      }
      (await host.prepareConfigModels(configStates, workspaceKey))();
    },
    selectModel: (activeCli: CliName, model: string) => host.selectCliModel(activeCli, model, id(activeCli)),
    async showCodexDefault() {
      contents.codex = "";
      (await host.prepareConfigModels(configStates, workspaceKey))();
    },
    async panel(activeCli: CliName, sessionId: string = "session") {
      cli = activeCli;
      sessionByCli.set(cli, sessionId);
      const configState = configStates[cli];
      if (cli === "opencode") await host.refreshOpenCodeThinkingState(configState);
      const modelState = host.buildModelState();
      return {
        currentCli: cli, modelState, configState, interactiveMode: "coding",
        interactive: { supported: true, enabled: true },
        sessionState: { currentSessionId: sessionId, sessions: [] },
        conversationTabs: { activeTabId: cli, tabs: [{ id: cli, cli, sessionId }] },
        thinkingMode: host.getEffectiveThinkingMode(cli, modelState.selectedByCli[cli]),
        openCodeThinking, openCodeModels: openCodeModelsState,
      };
    },
    publish(cli: VibeDelegationNativeCli, model: string, modelOptions: readonly { value: string; label: string }[],
      thinkingLevels: string[], thinkingMode: string | null) {
      const targetCli = cli;
      const selectedProfile = selection(cli);
      const binding = { tabId: cli, sessionId: sessionByCli.get(cli) ?? "session" };
      publishVibeDelegationNativeOptions({
        profile: { cli, workspaceKey, configId: selectedProfile.configId, profileRevision: selectedProfile.revision },
        isCurrent: () => sessionByCli.get(targetCli) === binding.sessionId, readSelection: async () => selectedProfile,
      }, { ...binding, freshSession: true }, {}, () => sessionByCli.get(targetCli) === binding.sessionId, () => ({
        model, modelOptions, thinkingLevels, thinkingMode, thinkingStatus: "ready",
      }));
      return cli === "pi" ? {
        type: "piSessionOptions", ...binding, configId: selectedProfile.configId,
        models: modelOptions, currentModel: model, thinkingLevels, currentThinking: thinkingMode,
      } : {
        type: cli === "zcode" ? "zcodeThinkingOptions" : "kimiThinkingOptions",
        ...binding, options: thinkingLevels, currentValue: thinkingMode,
      };
    },
  };
}

test("generated Vibe Webview compares ordinary controls with serialized Vibe tool receipts", {
  skip: !playwrightModule && "set PLAYWRIGHT_MODULE to run the generated Webview in Chromium",
}, async (context) => {
  const { chromium } = require(playwrightModule!);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.addInitScript(`
      window.hostMessages = [];
      window.acquireVsCodeApi = () => ({
        getState: () => undefined, setState: () => {},
        postMessage: (message) => window.hostMessages.push(message),
      });
    `);
    await page.goto("about:blank");
    const i18n = getWebviewStrings();
    const staticHtml = buildWebviewStaticHtml({
      cspSource: "'self'",
      nonce: "vibe-options-test",
      i18n,
      cliOptions: CLI_LIST.map((cli) => `<option value="${cli}">${getCliDisplayName(cli)}</option>`).join(""),
      markedScript: "",
      webviewStyles: WEBVIEW_STYLES,
    });
    const runtime = buildWebviewRuntimeScript({
      i18n,
      cliList: CLI_LIST,
      loopPlusDecisionSubtaskMaxDefault: LOOP_PLUS_DECISION_SUBTASK_MAX,
      loopPlusDecisionSubtaskMaxMin: LOOP_PLUS_DECISION_SUBTASK_MIN,
      loopPlusDecisionSubtaskMaxLimit: LOOP_PLUS_DECISION_SUBTASK_LIMIT,
      finalAnswerTextMarker: FINAL_ANSWER_TEXT_MARKER,
    });
    assert.ok(runtime.includes(buildWebviewCliModelStrategyRuntimeSource()));
    await page.setContent(`${staticHtml}${neutralizeInlineScriptEndTags(runtime)}</script></body></html>`);
    await page.locator("#currentCli").waitFor();
    await page.waitForFunction("window.hostMessages.some(message => message.type === 'requestState')");

    async function deliver(data: object) {
      await page.evaluate(`window.dispatchEvent(new MessageEvent("message", { data: ${JSON.stringify(data)} }));`);
    }

    async function show(cli: CliName, selected = models[0]) {
      await deliver({
        type: "state",
        payload: {
          currentCli: cli,
          sessionState: { currentSessionId: "session", sessions: [] },
          conversationTabs: { activeTabId: cli, tabs: [{ id: cli, cli, sessionId: "session" }] },
          configState: { activeConfigId: "profile", configs: [{ id: "profile", name: "测试档案" }] },
          interactive: { supported: true, enabled: true },
          interactiveMode: "coding",
          thinkingMode: "high",
          modelState: {
            optionsByCli: { [cli]: models },
            selectedByCli: { [cli]: selected },
            labelsByCli: { [cli]: labels },
            configuredDefaultByCli: cli === "codex" && selected ? { codex: models[0] } : {},
            dshReasoningOptions: ["high", "low"],
            dshReasoningOptionsByModel: { [models[0]]: ["high", "low"], [models[1]]: ["low"] },
          },
          openCodeModels: { models: openCodeModels, selectedPrimaryRef: selected },
          openCodeThinking: { selectedVariant: "high" },
        },
      });
    }

    async function readSelect(id: string) {
      const select = page.locator("#" + id);
      return {
        value: await select.inputValue(),
        selected: await select.evaluate((element: { selectedIndex: number; value: string }) =>
          element.selectedIndex < 0 ? null : element.value) as string | null,
        disabled: await select.isDisabled(),
        options: await select.locator("option").evaluateAll((options: Array<{
          value: string; textContent: string | null; disabled: boolean; title: string;
        }>) => options.map((option) => ({
          value: option.value, label: option.textContent, enabled: !option.disabled,
          ...(option.title ? { reason: option.title } : {}),
        }))) as VibeDelegationSelection["options"],
      };
    }

    async function checkSelection(id: string, expected: VibeDelegationSelection, extraValues: string[] = []) {
      const actual = await readSelect(id);
      assert.deepEqual(actual.options.slice(expected.options.length).map(({ value }: { value: string }) => value), extraValues, id);
      assert.deepEqual(actual.options.slice(0, expected.options.length), expected.options, id);
      assert.equal(actual.value, expected.options.some(({ value, enabled }) => enabled && value === expected.selected)
        ? expected.selected : "", id);
    }

    assert.deepEqual((await readSelect("currentCli")).options.map(({ value, label }: { value: string; label: string }) =>
      [value, label]), CLI_LIST.map((cli) => [cli, getCliDisplayName(cli)]));

    const fixture = await createHostOptionsFixture(context);
    const [listReceipt] = await fixture.exchange([{ callId: "list", tool: "vibe_list_clis", input: {} }]);
    assert.equal(listReceipt.error, undefined);
    const directory = listReceipt.result as VibeCliCapability[];
    assert.deepEqual(directory.map(({ cli, displayName }) => [cli, displayName]),
      (await readSelect("currentCli")).options.map(({ value, label }) => [value, label]));
    assert.ok(directory.every(({ active, enabled, installed, availability }) =>
      active && enabled && installed && availability === "pending_verification"));
    async function checkKimiPanelThinking(values: string[], selected: string, disabled: boolean) {
      const actual = await readSelect("thinkingMode");
      assert.deepEqual(actual.options.map((option: { value: string }) => option.value), values);
      if (values.length === 1 && values[0] === "") {
        assert.equal(await page.locator("#thinkingMode option").textContent(), "跟随模型配置");
      }
      assert.equal(actual.value, selected);
      assert.equal(actual.disabled, disabled);
    }

    async function compareControl(label: string, id: string, query: VibeDelegationSelection) {
      const { options, selected, disabled } = await readSelect(id);
      // The empty model entry represents inheritance or a placeholder. It is not a model ID.
      const displayedOptions = options.filter(({ value }) => value !== "__manage__"
        && (value !== "" || query.options.some((option) => option.value === "")));
      assert.deepEqual(displayedOptions, query.options, label);
      assert.equal(selected, query.selected === "" ? "" : query.selected, label);
      assert.equal(disabled, !query.editable, label);
      if (query.status === "unknown") assert.equal(await page.locator("#" + id).getAttribute("title"), query.reason, label);
    }
    for (const cli of CLI_LIST) {
      let panel = await fixture.panel(cli);
      await deliver({ type: "state", payload: panel });
      const pending = await fixture.queryOptions({ cli });
      assert.equal(pending.availability, "pending_verification", cli);
      assert.equal(pending.reason, directory.find((row) => row.cli === cli)?.reason, cli);
      const effortId = cli === "opencode" ? "openCodePrimaryThinkingMode" : "thinkingMode";
      if (cli === "kimi-code" || cli === "zcode" || cli === "pi") {
        assert.equal(pending.thinkingMode.status, "unknown", cli);
        assert.equal(pending.availability, "pending_verification", cli);
        if (cli === "kimi-code") {
          // 对话面板在未建立 ACP 会话前直接展示档案 support_efforts；Vibe 工具侧仍要求原生会话核验。
          await checkKimiPanelThinking(["low", "medium", "high", "xhigh", "max"], "high", false);
        } else {
          assert.equal((await readSelect(effortId)).disabled, true,
            cli + " " + JSON.stringify(await readSelect(effortId)));
          await compareControl(cli + " pending thinking", effortId, pending.thinkingMode);
        }
        assert.equal(pending.thinkingMode.selected, null, cli);
        assert.ok(pending.thinkingMode.options.every(({ enabled }) => !enabled), cli);
        const denied = await fixture.service.validateRun({ cli, revision: pending.revision, thinkingMode: "high" });
        assert.equal(!denied.ok && denied.code, "INVALID_OPTION", cli);
        const inherited = await fixture.service.validateRun({ cli, revision: pending.revision });
        assert.ok(inherited.ok && inherited.requiresSessionVerification);
        assert.equal(inherited.thinkingMode, null, cli);
        const model = cli === "pi" ? models[0] : panel.modelState.selectedByCli[cli];
        assert.ok(model, cli);
        const profileModels = cli === "pi" ? [piModels[0]] : panel.modelState.optionsByCli[cli].map((value) => ({
          value, label: panel.modelState.labelsByCli?.[cli]?.[value] ?? value,
        }));
        if (cli === "pi") {
          assert.deepEqual(pending.model.options, [{ ...piModels[0], enabled: true }]);
          assert.equal(pending.model.selected, models[0]);
          const waiting = await readSelect("modelSelect");
          assert.equal(waiting.disabled, true);
          assert.match(waiting.options[0]?.label ?? "", /正在读取 Pi 模型/);
          assert.equal(await page.locator("#vibeDelegationToggle, #vibeDelegationForm").count(), 0);
        }
        await deliver(fixture.publish(cli, model, profileModels,
          cli === "kimi-code" ? ["off", "on"] : ["low", "max"], cli === "kimi-code" ? "off" : "max"));
        if (cli === "pi") {
          const nativeOptions = await fixture.service.getOptions({ cli });
          assert.notEqual(nativeOptions.revision, pending.revision);
          assert.deepEqual(nativeOptions.model.options.map(({ value }) => value), [model]);
          assert.equal(nativeOptions.thinkingMode.status, "ready");
          const refreshedOptions = await fixture.service.getOptions({ cli, model });
          assert.equal(refreshedOptions.revision, nativeOptions.revision);
          const explicitValidation = await fixture.service.validateRun({
            cli: "pi", revision: refreshedOptions.revision,
            model, thinkingMode: "ultra",
          });
          assert.ok(explicitValidation.ok && explicitValidation.requiresSessionVerification);
          assert.equal(explicitValidation.model, model);
          assert.equal(explicitValidation.thinkingMode, "ultra");
          assert.equal(explicitValidation.options.availability, "pending_verification");
          await deliver(fixture.publish(cli, model, profileModels, ["low"], "low"));
          const staleGrant = await fixture.service.validateRun({
            cli: "pi", revision: refreshedOptions.revision, model,
          });
          assert.equal(staleGrant.ok, false);
          assert.ok(!staleGrant.ok && staleGrant.code === "STALE_OPTIONS");
          await deliver(fixture.publish(cli, model, profileModels, ["low", "max"], "max"));
          assert.deepEqual(errors, []);
        }
      }
      const result = await fixture.queryOptions({ cli });
      if (cli === "claude") {
        assert.equal(await page.locator("#modelSelect").isVisible(), false);
        assert.equal(result.model.editable, false);
        assert.match(result.model.reason ?? "", /跟随目标 CLI 的配置/);
        assert.deepEqual(result.model.options, []);
        assert.equal(result.model.selected, null);
        const override = await fixture.queryOptions({ cli, model: "fixture-claude" });
        assert.equal(override.error, "INVALID_OPTION");
      } else {
        await compareControl(cli + " model", cli === "opencode" ? "openCodePrimaryModelSelect" : "modelSelect", result.model);
      }
      if (cli === "kimi-code") {
        await checkKimiPanelThinking([""], "", true);
      } else {
        await compareControl(cli + " thinking", effortId, result.thinkingMode);
      }
      if (cli === "codex") {
        assert.equal(result.thinkingMode.selected, "low");
        assert.ok(result.thinkingMode.options.some(({ value, enabled }) => value === "ultra" && enabled));
        assert.ok(!result.thinkingMode.options.some(({ value, enabled }) => value === "off" && enabled));
      } else if (cli === "grok") {
        assert.equal(result.model.defaultValue, "plain");
        assert.equal(result.model.selected, "grok");
        assert.equal(result.thinkingMode.selected, "xhigh");
        assert.deepEqual(result.thinkingMode.options.filter(({ enabled }) => enabled).map(({ value }) => value),
          ["off", "low", "medium", "high", "xhigh", "max", "ultra"]);
        const run = { cli, model: "grok", revision: result.revision };
        const inherited = await fixture.service.validateRun(run);
        const explicit = await fixture.service.validateRun({ ...run, thinkingMode: "xhigh" });
        assert.ok(inherited.ok && explicit.ok);
        for (const selection of [inherited, explicit]) {
          assert.equal(selection.configId, panel.configState.activeConfigId);
          assert.equal(selection.model, "grok");
          assert.equal(selection.thinkingMode, "xhigh");
        }
        const rejected = await fixture.service.validateRun({ ...run, thinkingMode: "on" });
        assert.equal(!rejected.ok && rejected.code, "INVALID_OPTION");

        const advertised = findGrokReasoningOption({
          configOptions: [{ id: "reasoning_effort", options: fixture.grokReasoningEfforts }],
        });
        assert.deepEqual(advertised?.allowed, ["high", "xhigh"]);
        assert.equal(resolveGrokReasoningEffort(explicit.thinkingMode, advertised), "xhigh");
        assert.equal(resolveGrokReasoningEffort("ultra", advertised), null);
      } else if (cli === "dsh") {
        assert.equal(panel.modelState.selectedByCli.dsh, fixture.dshFirst);
        assert.equal(result.thinkingMode.selected, "high");
      } else if (cli === "kimi-code") {
        assert.equal(result.thinkingMode.status, "ready");
        assert.deepEqual(result.thinkingMode.options, []);
        assert.equal(result.thinkingMode.selected, null);
        assert.equal((await readSelect(effortId)).disabled, true);
        for (const thinkingMode of ["off", "on"]) {
          const rejected = await fixture.service.validateRun({ cli, revision: result.revision, thinkingMode });
          assert.equal(!rejected.ok && rejected.code, "INVALID_OPTION");
        }
        const model = panel.modelState.selectedByCli[cli]!;
        await deliver(fixture.publish(cli, model, [], ["off", "high", "max"], "max"));
        const effort = await fixture.queryOptions({ cli });
        await compareControl("Kimi advertised effort", effortId, effort.thinkingMode);
        const accepted = await fixture.service.validateRun({ cli, revision: effort.revision, thinkingMode: "high" });
        assert.ok(accepted.ok);
        assert.equal(accepted.thinkingMode, "high");
      } else if (cli === "pi") {
        assert.equal(result.thinkingMode.selected, "max");
        const mapped = await fixture.service.validateRun({ cli, revision: result.revision, thinkingMode: "ultra" });
        assert.ok(mapped.ok && mapped.requiresSessionVerification);
        assert.equal(mapped.thinkingMode, "ultra");
        await deliver(fixture.publish(cli, models[1], piModels, ["low", "max"], "low"));
        const native = await fixture.queryOptions({ cli });
        assert.equal(native.source, "session");
        await compareControl("Pi native model IDs", "modelSelect", native.model);
        await compareControl("Pi native selected effort", effortId, native.thinkingMode);
      } else if (cli === "zcode") {
        const model = panel.modelState.selectedByCli.zcode!;
        await deliver(fixture.publish(cli, model, [], [], null));
        const empty = await fixture.queryOptions({ cli });
        assert.equal(empty.thinkingMode.status, "ready");
        assert.equal((await readSelect(effortId)).disabled, true);
        await compareControl("ZCode advertised empty", effortId, empty.thinkingMode);
        panel = await fixture.panel(cli, "new-session");
        await deliver({ type: "state", payload: panel });
        const changedSession = await fixture.queryOptions({ cli });
        assert.equal(changedSession.thinkingMode.status, "unknown");
        await compareControl("ZCode changed session", effortId, changedSession.thinkingMode);
        const [staleSession] = await fixture.exchange([{
          callId: "stale-session", tool: "vibe_run",
          input: { cli, revision: empty.revision, prompt: "只读核对当前选项。" },
        }], true);
        assert.equal(staleSession.error?.code, "STALE_OPTIONS");
      }
    }
    assert.equal(fixture.writeModelStore.mock.callCount(), 0);
    assert.equal(fixture.applyConfig.mock.callCount(), 0);

    await fixture.showCodexDefault();
    await deliver({ type: "state", payload: await fixture.panel("codex") });
    const defaults = await fixture.queryOptions({ cli: "codex" });
    await compareControl("Codex inherited default", "modelSelect", defaults.model);
    assert.deepEqual((await readSelect("modelSelect")).options[0], { value: "", label: "默认", enabled: true });
    assert.equal(defaults.model.defaultValue, "");
    assert.equal(defaults.model.selected, "");
    const inherit = await fixture.service.validateRun({ cli: "codex", revision: defaults.revision });
    assert.ok(inherit.ok);
    assert.equal(inherit.model, null);
    const blank = await fixture.service.getOptions({ cli: "codex", model: "" });
    assert.equal(blank.error, "INVALID_OPTION");
    const blankRun = await fixture.service.validateRun({ cli: "codex", model: "", revision: blank.revision });
    assert.equal(!blankRun.ok && blankRun.code, "INVALID_OPTION");
    const codexOverride = await fixture.queryOptions({ cli: "codex", model: "fixture-managed" });
    assert.equal(codexOverride.model.selected, "fixture-managed");
    const explicitCodex = await fixture.service.validateRun({
      cli: "codex", model: "fixture-managed", thinkingMode: "ultra", revision: codexOverride.revision,
    });
    assert.ok(explicitCodex.ok);
    assert.equal(explicitCodex.model, "fixture-managed");
    assert.equal(explicitCodex.thinkingMode, "ultra");

    await deliver({ type: "state", payload: await fixture.panel("dsh") });
    const originalDsh = await fixture.queryOptions({ cli: "dsh" });
    await page.evaluate("window.hostMessages.length = 0");
    await page.locator("#modelSelect").focus();
    await page.locator("#modelSelect").selectOption(fixture.dshNext);
    assert.equal((await readSelect("thinkingMode")).value, "high");
    assert.equal(await page.evaluate("window.hostMessages.some(message => message.type === 'updateSetting' && message.key === 'thinkingMode')"), false);
    const alternate = await fixture.queryOptions({ cli: "dsh", model: fixture.dshNext });
    assert.equal(alternate.thinkingMode.selected, "medium");
    const [staleModel] = await fixture.exchange([{
      callId: "stale-model", tool: "vibe_run",
      input: { cli: "dsh", model: fixture.dshNext, revision: originalDsh.revision, prompt: "只读核对当前选项。" },
    }], true);
    assert.equal(staleModel.error?.code, "STALE_OPTIONS");
    fixture.selectModel("dsh", fixture.dshNext);
    await deliver({ type: "state", payload: await fixture.panel("dsh") });
    await compareControl("DSH model change", "thinkingMode", alternate.thinkingMode);
    assert.equal((await readSelect("thinkingMode")).value, "medium");
    assert.equal(await page.evaluate("document.activeElement === document.getElementById('modelSelect')"), true);
    await page.locator("#modelSelect").blur();

    // Keep both sets of model data readable; the old revision must fail even if its model still exists.
    const prior = await fixture.exchange(CLI_LIST.map((cli) => ({
      callId: cli, tool: "vibe_get_options", input: { cli },
    })));
    await fixture.switchProfiles();
    const rejected = await fixture.exchange(prior.map(({ callId, result }) => {
      const { cli, revision } = result as VibeDelegationOptions;
      return { callId, tool: "vibe_run", input: { cli, revision, prompt: "只读核对当前选项。" } };
    }), true);
    const refreshed = await fixture.exchange(CLI_LIST.map((cli) => ({
      callId: cli, tool: "vibe_get_options", input: { cli },
    })));
    for (const [index, cli] of CLI_LIST.entries()) {
      assert.equal(rejected[index].error?.code, "STALE_OPTIONS", cli);
      assert.equal(rejected[index].result, undefined, cli);
      assert.deepEqual(rejected[index].error?.options, refreshed[index].result, cli);
      assert.notEqual((refreshed[index].result as VibeDelegationOptions).revision,
        (prior[index].result as VibeDelegationOptions).revision, cli);
    }

    const pendingOpenCode = await fixture.queryOptions({ cli: "opencode" });
    const blockedReason = fixture.restrictOpenCode();
    const blocked = await fixture.queryOptions({ cli: "opencode" });
    assert.equal(blocked.availability, "unavailable");
    assert.equal(blocked.reason, blockedReason);
    assert.deepEqual(blocked.model, pendingOpenCode.model);
    assert.deepEqual(blocked.thinkingMode, pendingOpenCode.thinkingMode);
    await deliver({ type: "state", payload: await fixture.panel("opencode") });
    await compareControl("OpenCode ordinary model under delegation restriction", "openCodePrimaryModelSelect", blocked.model);
    await compareControl("OpenCode ordinary effort under delegation restriction", "openCodePrimaryThinkingMode", blocked.thinkingMode);
    const [blockedRun] = await fixture.exchange([{
      callId: "blocked", tool: "vibe_run", input: { cli: "opencode", revision: blocked.revision, prompt: "只读核对当前选项。" },
    }], true);
    assert.deepEqual(blockedRun.error, { code: "TARGET_UNAVAILABLE", message: blockedReason, options: blocked });

    for (const cli of CLI_LIST) {
      await show(cli);
      if (cli === "opencode") {
        await checkSelection("openCodePrimaryModelSelect", projectVibeOpenCodeModelSelection(openCodeModels, models[0]));
        await checkSelection("openCodePrimaryThinkingMode", projectVibeThinkingSelection(cli, "high"));
        assert.equal(await page.locator("#openCodeSmallModelSelect").isVisible(), false);
        continue;
      }
      let advertised: string[] | undefined;
      let thinking = "high";
      if (cli === "pi") {
        advertised = ["low", "max"];
        thinking = "max";
        await deliver({
          type: "piSessionOptions", tabId: cli, sessionId: "session", configId: "profile",
          models: piModels, thinkingLevels: advertised, currentModel: models[0], currentThinking: thinking,
        });
        await checkSelection("modelSelect", projectVibePiModelSelection(piModels, models[0]));
      } else if (cli === "claude") {
        assert.equal(await page.locator("#modelSelect").isVisible(), false);
      } else {
        await checkSelection("modelSelect", projectVibeModelSelection(cli, models, labels, models[0],
          cli === "codex" ? models[0] : undefined), cli === "codex" || cli === "kimi-code" ? ["__manage__"] : []);
        if (cli === "dsh") advertised = ["high", "low"];
      }
      if (cli === "kimi-code") {
        // show() 的 modelState 未带 support_efforts，面板显示跟随模型配置占位。
        await checkKimiPanelThinking([""], "", true);
      } else {
        await checkSelection("thinkingMode", projectVibeThinkingSelection(cli, thinking, advertised));
      }
    }

    await show("codex", "");
    await checkSelection("modelSelect", projectVibeModelSelection("codex", models, labels, ""), ["__manage__"]);
    await page.locator("#modelSelect").selectOption("__manage__");
    assert.equal((await readSelect("modelSelect")).value, "");
    assert.equal(await page.evaluate("window.hostMessages.some(message => message.type === 'selectCliModel' && message.model === '__manage__')"), false);
    await page.keyboard.press("Escape");

    await show("dsh");
    await page.locator("#modelSelect").focus();
    await page.locator("#modelSelect").selectOption(models[1]);
    assert.equal(await page.locator("#modelSelect").evaluate((select: { ownerDocument: { activeElement: unknown } }) =>
      select.ownerDocument.activeElement === select), true);
    await checkSelection("thinkingMode", projectVibeThinkingSelection("dsh", "high", ["low"]));
    assert.equal((await readSelect("thinkingMode")).disabled, false);
    assert.equal((await readSelect("thinkingMode")).value, "low");
    assert.equal(await page.evaluate("window.hostMessages.some(message => message.type === 'updateSetting' && message.key === 'thinkingMode' && message.value === 'low')"), false);
    assert.equal(await page.evaluate("window.hostMessages.some(message => message.type === 'selectCliModel' && message.cli === 'dsh' && message.model === 'vendor/second')"), true);

    await show("zcode");
    await deliver({ type: "zcodeThinkingOptions", tabId: "zcode", options: [], currentValue: null });
    await checkSelection("thinkingMode", projectVibeThinkingSelection("zcode", "high", []));
    assert.equal((await readSelect("thinkingMode")).disabled, true);
    await show("kimi-code");
    await deliver({ type: "kimiThinkingOptions", tabId: "kimi-code", options: ["off"], currentValue: "off" });
    await checkKimiPanelThinking([""], "", true);
    assert.equal((await readSelect("thinkingMode")).disabled, true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
