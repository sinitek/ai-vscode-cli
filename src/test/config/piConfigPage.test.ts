import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import test = require("node:test");
import * as vm from "node:vm";
import { parsePiNativeDocument, validatePiNativeDocument } from "../../config/piNativeDocument";
import { parsePiConfigContent, projectPiLoopModels, resolvePiProfileOptions } from "../../config/piConfig";

const uiPath = path.join(process.cwd(), "media", "config", "assets", "config-app-ui.js");
const apiPath = path.join(process.cwd(), "media", "config", "assets", "config-app-api.js");
const cssPath = path.join(process.cwd(), "media", "config", "assets", "index-Dl7d6WMN.css");
const packagePath = path.join(process.cwd(), "package.json");

function readUi(): string {
  return fs.readFileSync(uiPath, "utf8");
}

function loadPiPageUtils() {
  const source = readUi();
  const start = source.indexOf("const PI_UI_DOCUMENT_FILES =");
  const end = source.indexOf("function PiConfigEditor", start);
  assert.ok(start >= 0 && end > start);
  const sandbox: Record<string, unknown> = { URL };
  vm.runInNewContext(`const validatePiNativeDocument = (${validatePiNativeDocument.toString()});\n` + source.slice(start, end) + `
    globalThis.pi = { read: piUiReadProfile, parse: piUiParseDocument,
      setField: piUiSetField, replaceRef: piUiReplaceModelRef, models: piUiModelRefs };
  `, sandbox);
  return (sandbox as { pi: {
    read: (config: { configContent?: string; isDraft?: boolean }) => Record<string, any>;
    parse: (section: string, source: string) => Record<string, any>;
    setField: (record: Record<string, unknown>, key: string, value: unknown) => Record<string, any>;
    replaceRef: (profile: Record<string, unknown>, provider: string, model?: string, nextProvider?: string, nextModel?: string) => Record<string, any>;
    models: (profile: Record<string, unknown>) => unknown[];
  } }).pi;
}

function elementChildren(value: unknown, seen = new Set<object>()): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => elementChildren(item, seen));
  if (!value || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  const props = (value as { props?: Record<string, unknown> }).props;
  return props ? [value, ...Object.values(props).flatMap((item) => elementChildren(item, seen))] : [];
}

function renderPiConfigListHarness(source: string) {
  type Profile = { id: string; name: string; platform: string; isDraft?: boolean; content?: string; configContent?: string };
  const profiles: Profile[] = [];
  const calls: Array<{ kind: string; args: unknown[] }> = [];
  const hookValues: unknown[] = [];
  let hookIndex = 0;
  const jsx = (type: unknown, props: Record<string, unknown> = {}, key?: unknown) => ({ type, props, key });
  const genericComponent = () => undefined;
  const react = {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
      const index = hookIndex++;
      if (!(index in hookValues)) hookValues[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [hookValues[index] as T, (next) => {
        hookValues[index] = typeof next === "function" ? (next as (current: T) => T)(hookValues[index] as T) : next;
      }];
    },
    useMemo<T>(factory: () => T): T { hookIndex++; return factory(); },
    useRef<T>(initial: T): { current: T } {
      const index = hookIndex++;
      if (!(index in hookValues)) hookValues[index] = { current: initial };
      return hookValues[index] as { current: T };
    },
    useEffect(): void { hookIndex++; },
  };
  const store = {
    configs: profiles,
    activeConfigIds: {} as Record<string, string>,
    selectedConfigId: null as string | null,
    selectedConfigPlatform: null as string | null,
    setSelectedConfig(id: string | null, platform: string | null): void {
      store.selectedConfigId = id;
      store.selectedConfigPlatform = platform;
      calls.push({ kind: "select", args: [id, platform] });
    },
    addBlankConfig(name: string, platform: string): Profile {
      const profile = { id: `pi-${profiles.length + 1}`, name, platform, isDraft: true, configContent: '{"schemaVersion":1}' };
      profiles.push(profile);
      calls.push({ kind: "create", args: [profile] });
      return profile;
    },
    setActiveConfig(platform: string, id: string): void {
      store.activeConfigIds[platform] = id;
      calls.push({ kind: "active", args: [platform, id] });
    },
    updateConfig(id: string, payload: Partial<Profile>): void {
      const profile = profiles.find((item) => item.id === id);
      assert.ok(profile);
      Object.assign(profile, payload);
      calls.push({ kind: "save", args: [id, payload] });
    },
  };
  const context = {
    c: react,
    be: { jsx, jsxs: jsx },
    useConfigStore: Object.assign(() => store, { getState: () => store }),
    CliVisibilityControl: genericComponent,
    Bs: Object.assign(genericComponent, { Item: genericComponent }),
    aa: genericComponent,
    $s: genericComponent,
    xn: genericComponent,
    xr: genericComponent,
    oO: genericComponent,
    zH: genericComponent,
    FH: genericComponent,
    AH: genericComponent,
    window: {
      sinitekCliEnabledByName: { claude: false, codex: false, opencode: false, grok: false, dsh: false, "kimi-code": false, zcode: false, pi: true },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    navigator: { clipboard: { writeText: async (value: string) => { calls.push({ kind: "clipboard", args: [value] }); } } },
    document: {},
    configPlatformLabel: (platform: string) => platform === "pi" ? "Pi" : platform,
    CliExampleImportModal: genericComponent,
    cliInstallCommand: () => "npm install pi",
    isConfigPlatformEnabled: (platform: string, enabled: Record<string, boolean>) => enabled[platform] !== false,
    addConfig: async (config: Profile) => config,
    addBlankConfig: store.addBlankConfig,
    setActiveConfig: store.setActiveConfig,
    backupConfigItem: async () => undefined,
    applyConfigItem: async (platform: string, payload: Record<string, unknown>) => calls.push({ kind: "apply", args: [platform, payload] }),
    Kt: { success: () => undefined, error: () => undefined, warning: () => undefined },
    showConfigConfirmation: () => undefined,
    installLocalSkillsFromZip: async () => undefined,
  };
  const start = source.indexOf("const ConfigListPanel =");
  const end = source.indexOf("const CLI_GLOBAL_SKILL_TARGETS =", start);
  assert.ok(start >= 0 && end > start, "找不到实际 Pi 配置列表组件");
  const componentSource = source.slice(start, end);
  const runCommands = source.slice(source.indexOf("const DEFAULT_RUN_COMMANDS"), source.indexOf("function cliInstallCommand"));
  vm.runInNewContext(`${runCommands}\n${componentSource}\nglobalThis.__ConfigListPanel = ConfigListPanel;`, context);
  const panel = (context as unknown as { __ConfigListPanel: (props?: Record<string, unknown>) => unknown }).__ConfigListPanel;
  const render = () => {
    hookIndex = 0;
    const tree = panel();
    const listElements = elementChildren(tree).filter((item) => {
      const props = (item as { props?: { dataSource?: unknown; renderItem?: unknown } }).props;
      return Array.isArray(props?.dataSource) && typeof props.renderItem === "function" &&
        (props.dataSource as Profile[]).every((profile) => profile.platform === "pi");
    }) as Array<{ props: { dataSource: Profile[]; renderItem: (profile: Profile) => unknown } }>;
    const rows = listElements.flatMap((list) => list.props.dataSource.map(list.props.renderItem));
    return [tree, ...rows];
  };
  return { calls, profiles, store, render };
}

function createPiEditorHarness(configContent: string) {
  const source = readUi();
  const start = source.indexOf("const PI_UI_DOCUMENT_FILES =");
  const end = source.indexOf("const ConfigEditorPanel =", start);
  const newReasoningModelStart = source.indexOf("const piUiNewReasoningModel = ");
  const newReasoningModelEnd = source.indexOf("function createPiExampleProfile", newReasoningModelStart);
  assert.ok(start >= 0 && end > start, "找不到 Pi 实际配置编辑器");
  assert.ok(newReasoningModelStart >= 0 && newReasoningModelEnd > newReasoningModelStart, "找不到 Pi 新模型默认能力助手");
  const makeHooks = () => {
    const values: unknown[] = [];
    let index = 0;
    return {
      runtime: {
        useState<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
          const slot = index++;
          if (!(slot in values)) values[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
          return [values[slot] as T, (next) => {
            values[slot] = typeof next === "function" ? (next as (current: T) => T)(values[slot] as T) : next;
          }];
        },
        useMemo<T>(factory: () => T): T { index++; return factory(); },
        useRef<T>(initial: T): { current: T } {
          const slot = index++;
          if (!(slot in values)) values[slot] = { current: initial };
          return values[slot] as { current: T };
        },
        useEffect(): void { index++; },
        useLayoutEffect(): void { index++; },
      },
      reset(): void { index = 0; },
    };
  };
  const editorHooks = makeHooks();
  const confirmations: Array<Record<string, any>> = [];
  const saves: Array<{ id: string; payload: Record<string, any> }> = [];
  const jsx = (type: unknown, props: Record<string, any> = {}, key?: unknown) => ({ type, props, key });
  const generic = () => undefined;
  const sourceEditor = () => undefined;
  const context: Record<string, any> = {
    c: editorHooks.runtime,
    be: { jsx, jsxs: jsx },
    aa: generic, xn: generic, zi: generic, xr: generic,
    ConfigSourceEditor: sourceEditor,
    validatePiNativeDocument,
    PI_UI_DEFAULT_API: "openai-responses",
    PI_UI_APIS: ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"],
    window: { setTimeout: () => 1, clearTimeout: () => undefined, requestAnimationFrame: (callback: () => void) => callback() },
    document: { body: {} },
    fetchPiAgentConfig: async () => ({}),
    Kt: { success: () => undefined, error: () => undefined },
    renderField: (label: string, value: unknown, onChange: unknown, placeholder: string, options: Record<string, any> = {}) =>
      jsx("Field", { label, value, onChange, placeholder, ...options }),
    renderSelect: (label: string, value: unknown, onChange: unknown, options: unknown, settings: Record<string, any> = {}) =>
      jsx("Select", { label, value, onChange, options, settings }),
    renderSection: (title: string, description: string, children: unknown) => jsx("Section", { title, description, children }),
    renderCardTitle: (title: string, tabs: unknown, attributes: Record<string, any> = {}) => jsx("EditorTitle", { title, tabs, ...attributes }),
    showConfigConfirmation: (options: Record<string, any>) => confirmations.push(options),
  };
  vm.runInNewContext([
    "const validatePiNativeDocument = (" + validatePiNativeDocument.toString() + ");",
    source.slice(newReasoningModelStart, newReasoningModelEnd),
    source.slice(start, end),
    "globalThis.__editor = PiConfigEditor;",
  ].join("\n"), context);
  const props = {
    config: { id: "pi-profile", name: "Pi Visual", platform: "pi", configContent },
    loading: false,
    save: async (id: string, payload: Record<string, any>) => { saves.push({ id, payload }); },
    skillsButton: null,
    renderField: context.renderField,
    renderSelect: context.renderSelect,
    renderSection: context.renderSection,
    renderCardTitle: context.renderCardTitle,
    DeleteIcon: generic,
    confirmDelete: context.showConfigConfirmation,
  };
  const render = () => {
    editorHooks.reset();
    return context.__editor(props);
  };
  return { render, context, props, confirmations, saves, editorRuntime: editorHooks.runtime, createHooks: makeHooks };
}

function findElement(tree: unknown, predicate: (props: Record<string, any>, type: unknown) => boolean): { type: unknown; props: Record<string, any> } | undefined {
  return elementChildren(tree).map((item) => item as { type?: unknown; props?: Record<string, any> })
    .find((item) => Boolean(item.props && predicate(item.props, item.type))) as { type: unknown; props: Record<string, any> } | undefined;
}

function openPiVisualEditor(page: ReturnType<typeof createPiEditorHarness>) {
  const modes = findElement(page.render(), (props) => props["data-testid"] === "pi-editor-mode");
  const visualTab = modes?.props.tabs.find((tab: { value: string }) => tab.value === "visual");
  assert.ok(visualTab);
  visualTab.onClick();
  return page.render();
}

test("Pi 可视化隐藏档位映射表单但保留已配置的原生映射", async () => {
  const page = createPiEditorHarness(JSON.stringify({
    schemaVersion: 2,
    settings: { defaultProvider: "gateway", defaultModel: "reasoning" },
    models: { providers: { gateway: { models: [
      { id: "reasoning", reasoning: true, thinkingLevelMap: { minimal: null, max: "xhigh" } },
      { id: "plain", reasoning: false },
    ] } } },
  }));
  const tree = openPiVisualEditor(page);
  assert.equal(findElement(tree, (props) => /思考档位/.test(String(props.label || ""))), undefined);
  await findElement(tree, (props) => props.children === "保存")?.props.onClick();
  const saved = parsePiConfigContent(page.saves[0].payload.content);
  const gateway = (saved.models?.providers as Record<string, { models?: Array<{ thinkingLevelMap?: unknown }> }> | undefined)?.gateway;
  assert.deepEqual(gateway?.models?.[0].thinkingLevelMap, { minimal: null, max: "xhigh" });


  assert.deepEqual(resolvePiProfileOptions(saved, {}).thinkingLevels, ["off", "low", "medium", "high", "max"]);
  assert.deepEqual(projectPiLoopModels(saved).thinkingOptionsByModel, {
    "gateway/reasoning": ["low", "medium", "high", "max", "ultra"],
    "gateway/plain": [],
  });
});

test("Pi 默认打开 models.json 源码，且可在两个 JSON 文件中放弃无效编辑", () => {
  const page = createPiEditorHarness(JSON.stringify({ schemaVersion: 2, models: { providers: {} }, settings: {} }));
  const initial = page.render();
  assert.equal(findElement(initial, (props) => props["data-testid"] === "pi-editor-mode")?.props["data-mode"], "source");
  assert.ok(findElement(initial, (props) => props["aria-label"] === "models.json 源码"));
  assert.equal(findElement(initial, (props) => props["aria-label"] === "settings.json 源码"), undefined);

  for (const filename of ["models.json", "settings.json"]) {
    const tab = findElement(page.render(), (props) => props.children === filename);
    assert.ok(tab);
    tab.props.onClick();
    const tree = page.render();
    assert.equal(findElement(tree, (props) => props.children === "恢复继承"), undefined, filename);
    const editor = findElement(tree, (props) => props["aria-label"] === `${filename} 源码`);
    assert.ok(editor);
    editor.props.onChange({ target: { value: "{" } });
    const withError = page.render();
    assert.equal(findElement(withError, (props) => props.children === "保存")?.props.disabled, true);
    const discard = findElement(withError, (props) => props.children === "放弃无效源码");
    assert.ok(discard);
    discard.props.onClick();
    const restored = page.render();
    assert.equal(findElement(restored, (props) => props["aria-label"] === `${filename} 源码`)?.props.value, editor.props.value);
    assert.equal(findElement(restored, (props) => props.children === "保存")?.props.disabled, false);
  }
});

test("Pi newly added models enable native reasoning without inheriting provider-specific effort maps", () => {
  const source = readUi();
  const start = source.indexOf("const piUiNewReasoningModel = ");
  const end = source.indexOf("function createPiExampleProfile", start);
  assert.ok(start >= 0 && end > start);
  const sandbox: Record<string, unknown> = {};
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.__addModel = piUiNewReasoningModel;`, sandbox);
  const added = (sandbox.__addModel as (model: Record<string, unknown>) => Record<string, unknown>)({
    id: "new-model",
    reasoning: false,
    thinkingLevelMap: { max: "ultra" },
  });
  assert.equal(added.reasoning, true);
  assert.equal(added.thinkingLevelMap, undefined);
  const capabilities = projectPiLoopModels({
    schemaVersion: 2,
    models: { providers: { gateway: { models: [added] } } },
  });
  assert.deepEqual(capabilities.thinkingOptionsByModel["gateway/new-model"], ["low", "medium", "high"]);
});

test("Pi API 下拉候选移除 Codex Responses，保存时保留旧模型的 API", async () => {
  const legacyApi = "openai-codex-responses";
  const page = createPiEditorHarness(JSON.stringify({
    schemaVersion: 2,
    settings: {},
    models: { providers: { gateway: {
      baseUrl: "https://pi.example/v1", apiKey: "$PI_KEY",
      models: [{ id: "legacy", api: legacyApi }, { id: "standard", api: "openai-responses" }],
    } } },
  }));

  const tree = openPiVisualEditor(page);
  const modelApi = findElement(tree, (props) => props.label === "API");
  assert.ok(modelApi);
  assert.equal(modelApi.props.value, legacyApi);
  const modelApiOptions = modelApi.props.options as Array<{ value: string; label: string }>;
  assert.ok(modelApiOptions.some(({ value }) => value === "openai-responses"));
  assert.ok(!modelApiOptions.some(({ value }) => value === legacyApi));
  assert.equal(modelApi.props.settings.strict, true, "旧值不应被共用下拉组件补回候选项");
  assert.equal(modelApi.props.settings.allowCustomValue, false, "关闭下拉时不应清空旧值");

  const sharedKey = findElement(tree, (props) => props.label === "API Key");
  assert.ok(sharedKey);
  sharedKey.props.onChange("$PI_NEW_KEY");
  const save = findElement(page.render(), (props) => props.children === "保存");
  assert.ok(save);
  await save.props.onClick();
  assert.equal(JSON.parse(page.saves[0].payload.content).models.providers.gateway.models[0].api, legacyApi);
});

test("Pi 可视化使用共享 provider 凭据、模型 URL 覆盖及 Grok 双栏交互", async () => {
  const config = {
    schemaVersion: 2,
    agentDir: "~/.pi/agent",
    settings: { defaultProvider: "gateway", defaultModel: "old", defaultThinkingLevel: "high" },
    models: { providers: { gateway: {
      baseUrl: "https://pi.example/v1", api: "openai-codex-responses", apiKey: "$PI_KEY",
      models: [
        { id: "old", name: "旧模型", api: "openai-completions", baseUrl: "https://model.pi.example/v1",
          contextWindow: 32000, maxTokens: 8192, reasoning: true, hidden: { keep: true } },
        { id: "fallback", name: "备用模型", hidden: { keep: true } },
      ],
    } } },
    mcp: { mcpServers: { existing: { command: "existing-mcp" } } },
  };
  const page = createPiEditorHarness(JSON.stringify(config));
  let tree = openPiVisualEditor(page);
  const root = findElement(tree, (props) => typeof props.className === "string" && props.className.includes("pi-config-editor"));
  assert.ok(root);
  assert.match(root.props.className, /config-editor-grok/);
  const workspace = findElement(tree, (props) => props.className === "grok-model-workspace");
  assert.equal(workspace?.props.children[0].props.className, "grok-model-sidebar");
  assert.equal(workspace?.props.children[1].props.className, "grok-model-detail");
  assert.equal(findElement(tree, (props) => props.className === "grok-model-sidebar")?.props["aria-label"], "模型管理");
  assert.equal(findElement(tree, (props) => props.title === "Pi Agent"), undefined);
  assert.equal(findElement(tree, (props) => props.title === "供应商配置"), undefined);
  assert.equal(findElement(tree, (props) => props.label === "供应商名称"), undefined);
  const common = findElement(tree, (props) => props["data-testid"] === "pi-common-parameters");
  assert.ok(common);
  assert.ok(findElement(common, (props) => props.label === "Agent 目录（PI_CODING_AGENT_DIR）"));
  assert.equal(findElement(common, (props) => props.label === "API Key")?.props.value, "$PI_KEY");
  assert.equal(findElement(common, (props) => props.label === "Base URL")?.props.value, "https://pi.example/v1");
  assert.equal(findElement(common, (props) => props.label === "API"), undefined);
  assert.equal(findElement(tree, (props) => props.label === "API")?.props.value, "openai-completions");
  assert.equal(findElement(tree, (props) => props.label === "模型 API Key"), undefined,
    "同一 provider 的模型共享 API Key");
  assert.equal(findElement(tree, (props) => props.label === "Base URL 覆盖")?.props.value, "https://model.pi.example/v1");
  assert.equal(findElement(tree, (props) => props.label === "默认模型"), undefined);
  assert.equal(findElement(tree, (props) => props.label === "默认思考档位"), undefined);
  assert.equal(findElement(tree, (props) => props.label === "模型名称"), undefined);
  assert.equal(findElement(tree, (props) => props.children === "gateway / old"), undefined);
  assert.ok(findElement(tree, (props) => props.children === "old"));
  assert.equal(findElement(tree, (props) => props.children === "设为默认模型"), undefined);

  const sharedKey = findElement(common, (props) => props.label === "API Key");
  const sharedUrl = findElement(common, (props) => props.label === "Base URL");
  const modelUrl = findElement(tree, (props) => props.label === "Base URL 覆盖");
  const modelApi = findElement(tree, (props) => props.label === "API");
  assert.ok(sharedKey && sharedUrl && modelUrl && modelApi);
  (sharedKey.props.onChange as (value: string) => void)("shared-updated-key");
  tree = page.render();
  const updatedModelApi = findElement(tree, (props) => props.label === "API");
  assert.ok(updatedModelApi);
  (updatedModelApi.props.onChange as (value: string) => void)("openai-codex-responses");
  tree = page.render();
  assert.equal(findElement(tree, (props) => props["data-testid"] === "pi-codex-api-key-note")?.props.children,
    "openai-codex-responses 要求凭据是包含 chatgpt_account_id 的 ChatGPT/Codex OAuth JWT。普通 API Key 请改选 openai-responses。");
  const codexApi = findElement(tree, (props) => props.label === "API");
  assert.ok(codexApi);
  (codexApi.props.onChange as (value: string) => void)("anthropic-messages");
  tree = page.render();
  assert.equal(findElement(tree, (props) => props["data-testid"] === "pi-codex-api-key-note"), undefined,
    "其它模型 API 不显示 Codex OAuth 凭据说明");
  const anthropicApi = findElement(tree, (props) => props.label === "API");
  assert.equal(anthropicApi?.props.value, "anthropic-messages");
  (anthropicApi?.props.onChange as (value: string) => void)("");
  tree = page.render();
  assert.ok(findElement(tree, (props) => props["data-testid"] === "pi-codex-api-key-note"),
    "API 类型留空并继承 Codex Responses 时仍显示凭据说明");
  const inheritedCodexApi = findElement(tree, (props) => props.label === "API");
  assert.ok(inheritedCodexApi);
  (inheritedCodexApi.props.onChange as (value: string) => void)("anthropic-messages");
  tree = page.render();
  const updatedModelUrl = findElement(tree, (props) => props.label === "Base URL 覆盖");
  assert.ok(updatedModelUrl);
  (updatedModelUrl.props.onChange as (value: string) => void)("https://model-override.example/v1");
  tree = page.render();
  assert.equal(findElement(tree, (props) => props.label === "Base URL 覆盖")?.props.value, "https://model-override.example/v1");

  let editorTitle = findElement(tree, (props) => props["data-testid"] === "pi-editor-mode");
  assert.equal(editorTitle?.props["data-mode"], "visual");
  assert.deepEqual(Array.from(editorTitle?.props.tabs, (tab: { value: string }) => tab.value), ["visual", "source"]);
  assert.equal(findElement(tree, (props) => props.label === "旧档案启动模型"), undefined);
  editorTitle?.props.tabs[1].onClick();
  tree = page.render();
  assert.equal(findElement(tree, (props) => props["data-testid"] === "pi-editor-mode")?.props["data-mode"], "source");
  assert.ok(findElement(tree, (props) => props.label === "Agent 目录（PI_CODING_AGENT_DIR）"));
  assert.ok(findElement(tree, (props) => props["aria-label"] === "models.json 源码"));
  findElement(tree, (props) => props.children === "settings.json")?.props.onClick();
  tree = page.render();
  const settingsSource = findElement(tree, (props) => props["aria-label"] === "settings.json 源码");
  assert.ok(settingsSource);
  assert.equal(findElement(tree, (props) => props.children === "mcp.json"), undefined);
  settingsSource.props.onChange({ target: { value: JSON.stringify({ ...config.settings, quietStartup: true }) } });
  tree = page.render();
  findElement(tree, (props) => props["data-testid"] === "pi-editor-mode")?.props.tabs[0].onClick();

  tree = page.render();
  findElement(tree, (props) => props.children === "新增")?.props.onClick();
  tree = page.render();
  const modalElement = findElement(tree, (_props, type) => typeof type === "function" && (type as Function).name === "PiProviderModelAddModal");
  assert.ok(modalElement);
  const modalHooks = page.createHooks();
  page.context.c = modalHooks.runtime;
  const renderModal = () => { modalHooks.reset(); return (modalElement.type as (props: Record<string, any>) => unknown)(modalElement.props); };
  let modal = renderModal();
  assert.equal(findElement(modal, (props) => props.label === "供应商"), undefined);
  assert.equal(findElement(modal, (props) => props.label === "API Key"), undefined);
  let modelInput = findElement(modal, (props) => props.placeholder === "例如 gpt-6.1-sol");
  assert.ok(modelInput);
  assert.match(JSON.stringify(modal), /old.*参数作为起点/);
  (modelInput.props.onChange as (event: unknown) => void)({ target: { value: "copied-model" } });
  modal = renderModal();
  (modal as { props: Record<string, any> }).props.onOk();
  page.context.c = page.editorRuntime;

  tree = page.render();
  assert.ok(findElement(tree, (props) => props.children === "copied-model"));
  findElement(tree, (props) => props.children === "新增")?.props.onClick();
  tree = page.render();
  const duplicateModalElement = findElement(tree, (_props, type) => typeof type === "function" && (type as Function).name === "PiProviderModelAddModal");
  assert.ok(duplicateModalElement);
  const retryHooks = page.createHooks();
  page.context.c = retryHooks.runtime;
  const renderRetryModal = () => { retryHooks.reset(); return (duplicateModalElement.type as (props: Record<string, any>) => unknown)(duplicateModalElement.props); };
  let retryModal = renderRetryModal();
  const retryInput = findElement(retryModal, (props) => props.placeholder === "例如 gpt-6.1-sol");
  assert.ok(retryInput);
  (retryInput.props.onChange as (event: unknown) => void)({ target: { value: "copied-model" } });
  retryModal = renderRetryModal();
  (retryModal as { props: Record<string, any> }).props.onOk();
  retryModal = renderRetryModal();
  assert.ok(findElement(retryModal, (props) => props.role === "alert" && props.children === "模型 ID 无效或重复。"));
  assert.equal((duplicateModalElement.props as Record<string, any>).open, true);
  const correctedInput = findElement(retryModal, (props) => props.placeholder === "例如 gpt-6.1-sol");
  (correctedInput?.props.onChange as (event: unknown) => void)({ target: { value: "new-model" } });
  retryModal = renderRetryModal();
  (retryModal as { props: Record<string, any> }).props.onOk();
  page.context.c = page.editorRuntime;

  tree = page.render();
  assert.ok(findElement(tree, (props) => props.children === "new-model"));
  const deleteModel = findElement(tree, (props) => props["aria-label"] === "删除模型 old");
  assert.ok(deleteModel);
  deleteModel.props.onClick({ stopPropagation: () => undefined });
  assert.equal(page.confirmations.length, 1);
  assert.equal(page.confirmations[0].title, "删除模型配置");
  page.confirmations[0].onOk();
  tree = page.render();
  assert.equal(findElement(tree, (props) => props.label === "Base URL 覆盖")?.props.placeholder,
    "留空时使用公共 Base URL");
  assert.equal(findElement(tree, (props) => props.label === "默认思考档位"), undefined);
  assert.equal(findElement(tree, (props) => props.label === "模型名称"), undefined);
  const save = findElement(page.render(), (props) => props.children === "保存");
  assert.ok(save);
  await save.props.onClick();
  const saved = JSON.parse(page.saves[0].payload.content);
  assert.equal(saved.settings.defaultThinkingLevel, "high");
  assert.equal(saved.settings.defaultModel, "fallback");
  assert.equal(saved.settings.quietStartup, true);
  assert.deepEqual(saved.mcp, config.mcp);
  assert.deepEqual(saved.models.providers.gateway.models[0].hidden, { keep: true });
  const copiedModel = saved.models.providers.gateway.models.find((entry: { id: string }) => entry.id === "copied-model");
  assert.equal(copiedModel.contextWindow, 32000);
  assert.equal(copiedModel.baseUrl, "https://model-override.example/v1");
  assert.deepEqual(copiedModel.hidden, { keep: true });
  assert.equal(saved.models.providers.gateway.baseUrl, config.models.providers.gateway.baseUrl);
  assert.equal(saved.models.providers.gateway.api, config.models.providers.gateway.api);
  assert.equal(saved.models.providers.gateway.apiKey, "shared-updated-key");
  const newModel = saved.models.providers.gateway.models.find((entry: { id: string }) => entry.id === "new-model");
  assert.equal(newModel.baseUrl, "https://model-override.example/v1");
  assert.equal(newModel.contextWindow, 32000);
  assert.equal(newModel.apiKey, undefined);
  assert.equal(newModel.name, undefined);
  assert.equal(copiedModel.api, "anthropic-messages");
  assert.equal(saved.models.providers.gateway.models.find((entry: { id: string }) => entry.id === "fallback").api, undefined);
});

test("actual Pi profile list creates, selects, reloads, and activates profiles independently", async () => {
  const pi = loadPiPageUtils();
  const page = renderPiConfigListHarness(readUi());
  const find = (tree: unknown, predicate: (props: Record<string, unknown>) => boolean) =>
    elementChildren(tree).find((item) => {
      const props = (item as { props?: Record<string, unknown> }).props;
      return Boolean(props && predicate(props));
    }) as { props: Record<string, unknown> } | undefined;
  const addProfile = () => {
    const addButton = find(page.render(), (props) => props.children === "添加");
    assert.ok(addButton, "Pi 配置分组显示添加入口");
    (addButton.props.onClick as () => void)();
    const quickAdd = find(page.render(), (props) => props.platform === "pi" &&
      typeof props.onImport === "function" && typeof props.onSkip === "function");
    assert.ok(quickAdd, "点击添加打开与其他 CLI 相同的快捷配置弹窗");
    (quickAdd.props.onSkip as (values: { name: string }) => void)({ name: `Pi 空白草稿 ${page.profiles.length + 1}` });
    return page.profiles[page.profiles.length - 1];
  };

  const runButton = find(page.render(), (props) => props.children === "执行");
  assert.ok(runButton);
  assert.equal(runButton.props.disabled, false);
  await (runButton.props.onClick as () => Promise<void>)();
  assert.deepEqual(page.calls.find((call) => call.kind === "clipboard")?.args, ["pi"]);

  const profiles = [addProfile(), addProfile()];
  assert.equal(profiles.length, 2);
  assert.deepEqual(page.calls.filter((call) => call.kind === "create").map((call) => (call.args[0] as { platform: string }).platform), ["pi", "pi"]);
  assert.ok(profiles.every((profile) => profile.isDraft));

  const selectProfile = (profile: { id: string; name: string }) => {
    const row = find(page.render(), (props) =>
      typeof props.className === "string" && props.className.includes("config-list-item") &&
      elementChildren(props.children).some((child) => {
        const label = (child as { props?: { children?: unknown } }).props?.children;
        return typeof label === "string" && label.startsWith(profile.name);
      }),
    );
    assert.ok(row, `列表展示 ${profile.name}`);
    const nameButton = find(row, (props) => props.className === "config-name" && props.type === "button");
    assert.ok(nameButton, `键盘可访问 ${profile.name} 的编辑入口`);
    (nameButton.props.onClick as (event: { stopPropagation(): void }) => void)({ stopPropagation: () => undefined });
    assert.deepEqual([page.store.selectedConfigId, page.store.selectedConfigPlatform], [profile.id, "pi"]);
  };
  for (const [index, profile] of profiles.entries()) {
    selectProfile(profile);
    const content = JSON.stringify({ ...pi.read(profile), agentDir: index === 0 ? "~/agents/a" : "~/agents/b",
      models: { providers: index === 0 ? { openai: {} } : { anthropic: {} } } });
    page.store.updateConfig(profile.id, { content, configContent: content, isDraft: false });
  }
  for (const profile of [...profiles].reverse()) {
    selectProfile(profile);
    const applied = pi.read(profile);
    assert.equal(applied.agentDir, profile.id === profiles[0].id ? "~/agents/a" : "~/agents/b");
  }

  for (const profile of page.profiles) {
    selectProfile(profile);
    const row = find(page.render(), (props) => typeof props.className === "string" && props.className.includes("config-list-item") &&
      elementChildren(props.children).some((child) => (child as { props?: { children?: unknown } }).props?.children === profile.name));
    const radio = find(row, (props) => props["aria-label"] === "激活");
    assert.ok(radio, `${profile.name} 提供独立激活控件`);
    await (radio.props.onClick as (event: { stopPropagation(): void }) => Promise<void>)({ stopPropagation: () => undefined });
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const applications = page.calls.filter((call) => call.kind === "apply");
  assert.deepEqual(applications.map((call) => (call.args[1] as { profileId: string }).profileId), ["pi-1", "pi-2"]);
  assert.deepEqual(Object.fromEntries(applications.map((call, index) => {
    const payload = call.args[1] as { profileId: string; content: string };
    const applied = pi.read({ configContent: payload.content });
    assert.equal(applied.agentDir, index === 0 ? "~/agents/a" : "~/agents/b");
    assert.equal(applied.sessionDir, undefined);
    return [payload.profileId, Object.keys(applied.models.providers)[0]];
  })), { "pi-1": "openai", "pi-2": "anthropic" });
  assert.deepEqual(page.store.activeConfigIds, { pi: "pi-2" });
});

test("Pi page maps native model references to the corresponding provider and preserves hidden config", () => {
  const pi = loadPiPageUtils();
  const profile = pi.read({ configContent: '{"schemaVersion":1,"sessionDir":"legacy"}' });
  assert.equal(profile.sessionDir, undefined);
  profile.models = pi.parse("models", '{"providers":{"openai":{"models":[{"id":"gpt-5.1","reasoning":true},{"id":"gpt-5.2"}]},"anthropic":{"models":[{"id":"claude-sonnet-4-5"}]}}}');
  profile.settings = { defaultProvider: "openai", defaultModel: "gpt-5.1", theme: "dark" };
  assert.equal(pi.models(profile).length, 3);
  const edited = pi.replaceRef(profile, "openai", "gpt-5.1", "openai", "gpt-5.1-routed");
  assert.equal(edited.settings.defaultModel, "gpt-5.1-routed");
  assert.equal(edited.settings.theme, "dark");
  const removed = pi.replaceRef(edited, "openai", "gpt-5.1-routed");
  assert.equal(removed.settings.defaultProvider, undefined);
  assert.equal(removed.models.providers.openai.models[0].reasoning, true);
});

test("Pi native source rejects invalid values without mutating other valid state", () => {
  const pi = loadPiPageUtils();
  const valid = pi.parse("mcp", '{"autoEnableCodemode":false,"mcpServers":{"docs":{"url":"https://example.test/mcp","headers":{"X-Key":"${DOCS_KEY}"}}}}');
  for (const value of ['{"mcpServers":', '{"mcpServers":{"docs":{"type":"sse","url":"https://example.test"}}}',
    '{"mcpServers":{"docs":{"command":"node","args":1}}}', '{"mcpServers":{"docs":{"command":"node","enabled":"false"}}}']) {
    assert.throws(() => pi.parse("mcp", value));
    assert.throws(() => parsePiNativeDocument("mcp", value));
  }
  assert.equal(valid.autoEnableCodemode, false);
  assert.equal(valid.mcpServers.docs.headers["X-Key"], "${DOCS_KEY}");
  assert.equal(pi.setField(valid, "autoEnableCodemode", true).mcpServers, valid.mcpServers);
});

test("Pi settings source accepts official thinking levels and rejects unsupported values", () => {
  const pi = loadPiPageUtils();
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    assert.equal(pi.parse("settings", JSON.stringify({ defaultThinkingLevel: level })).defaultThinkingLevel, level);
  }
  assert.throws(() => pi.parse("settings", '{"defaultThinkingLevel":"unsupported"}'), /defaultThinkingLevel/);
});

test("Pi editor stacks its title and actions on narrow viewports", () => {
  const css = fs.readFileSync(cssPath, "utf8");
  assert.match(css, /@media \(max-width: 480px\)[\s\S]*?\.pi-config-editor > \.ant-card > \.ant-card-head \.ant-card-head-wrapper\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.pi-config-editor > \.ant-card > \.ant-card-head \.ant-card-head-title\s*\{[^}]*white-space:\s*normal/);
  assert.match(css, /\.pi-config-editor \.config-editor-fixed-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

test("page test is registered without replacing the Pi command setting", () => {
  const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  const api = fs.readFileSync(apiPath, "utf8");
  assert.match(packageJson.scripts["test:page"], /dist\/test\/config\/piConfigPage\.test\.js/);
  assert.equal(packageJson.contributes.configuration.properties["sinitek-cli-tools.commands.pi"].type, "string");
  assert.match(api, /const CONFIG_MANAGER_PLATFORMS = \[[^\]]*"pi"\]/);
});
