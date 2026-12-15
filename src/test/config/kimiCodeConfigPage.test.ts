import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import test = require("node:test");
import * as vm from "node:vm";

const uiPath = path.join(process.cwd(), "media", "config", "assets", "config-app-ui.js");
const storePath = path.join(process.cwd(), "media", "config", "assets", "config-app-store.js");
const apiPath = path.join(process.cwd(), "media", "config", "assets", "config-app-api.js");

function read(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

type EditorNode = { type: unknown; props: Record<string, any> };

function editorNodes(value: unknown): EditorNode[] {
  if (Array.isArray(value)) return value.flatMap(editorNodes);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as EditorNode;
  return [node, ...editorNodes(node.props.children)];
}

function loadKimiVisualUtils(sandbox: Record<string, unknown> = {}) {
  const source = read(uiPath);
  const parserStart = source.indexOf("function fk(");
  const parserEnd = source.indexOf("const CLI_GLOBAL_SKILL_TARGETS =");
  const kimiStart = source.indexOf("const KIMI_CODE_VISUAL_FIELD_IDS");
  const kimiEnd = source.indexOf("const ps = {");
  assert.ok(parserStart >= 0 && parserEnd > parserStart, "找不到 TOML 解析器");
  assert.ok(kimiStart > parserEnd && kimiEnd > kimiStart, "找不到 Kimi Code 可视化工具块");
  vm.runInNewContext(
    `${source.slice(parserStart, parserEnd)}\n${source.slice(kimiStart, kimiEnd)}\nglobalThis.__kimi = KimiCodeConfigVisualEditorUtils;`,
    sandbox,
  );
  return (sandbox as { __kimi: any }).__kimi;
}

test("配置中心完整脚本可编译，保存分支的局部声明不能阻断页面加载", () => {
  assert.doesNotThrow(() => new vm.Script(read(uiPath), { filename: uiPath }));
});

test("配置中心所有分组的范例和默认提示不包含 subcoco", () => {
  assert.doesNotMatch(read(uiPath), /subcoco/i);
});

test("配置中心把 kimi-code 注册为一个完整平台（平台列表、标签、命令、Skills 目标）", () => {
  const api = read(apiPath);
  assert.match(api, /const CONFIG_MANAGER_PLATFORMS = \[[^\]]*"kimi-code"[^\]]*\]/);

  const store = read(storePath);
  assert.match(store, /\[[^\]]*"kimi-code"/, "配置排序/回落列表要包含 kimi-code");
  assert.match(store, /"kimi-code": "KimiCode"/, "平台同步使用 KimiCode 标签");

  const ui = read(uiPath);
  assert.match(ui, /DEFAULT_RUN_COMMANDS[\s\S]{0,400}?"kimi-code": "kimi"/, "启动命令不能带 --auto（与 -p 互斥）");
  assert.match(ui, /function cliInstallCommand\(platform\)[\s\S]{0,300}window\.sinitekCliInstallCommands/);
  assert.doesNotMatch(ui, /DEFAULT_INSTALL_COMMANDS/);
  assert.match(ui, /platform === "kimi-code"[\s\S]{0,40}?"KimiCode"/);
  assert.match(ui, /kimiCodeConfigs = c\.useMemo/, "侧边栏要有 Kimi Code 配置分组");
  assert.match(ui, /isConfigPlatformEnabled\("kimi-code", cliEnabledByName\)/);
  assert.match(ui, /"kimi-code-config": \{ title: "KimiCode config\.toml"/, "查看范例要能打开 kimi-code");
});

test("安装命令与官方文档一致，且不把 -p 与 --auto/--yolo 混用", () => {
  const ui = read(uiPath);
  const runCommands = ui.slice(
    ui.indexOf("const DEFAULT_RUN_COMMANDS"),
    ui.indexOf("function cliInstallCommand"),
  );
  assert.match(runCommands, /"kimi-code": "kimi"/);
  assert.doesNotMatch(runCommands, /"kimi-code": "kimi --auto"/);
  assert.doesNotMatch(runCommands, /"kimi-code": "kimi --yolo"/);

  assert.match(ui, /T = cliInstallCommand\(k\)/);
  assert.match(ui, /onClick: \(\) => R\(T, "安装命令"\)/);
  // 配置页复制的命令来自一键安装，不在页面里再写一份
  const installer = fs.readFileSync(path.join(process.cwd(), "src", "cli", "installer.ts"), "utf8");
  assert.match(installer, /"kimi-code": "npm install -g @moonshot-ai\/kimi-code@latest"/);
});

test("Kimi Code 默认使用 TOML 源码模式，一键导入会写入当前草稿", () => {
  const ui = read(uiPath);
  assert.match(ui, /\[kimiCodeEditorMode, setKimiCodeEditorMode\] = c\.useState\("toml"\)/);
  assert.doesNotMatch(ui, /setKimiCodeEditorMode\("visual"\)/);
  assert.match(
    ui,
    /case "kimi-code-config":\s*if \(!syncKimiCodeVisualContent\(imported\.content, "toml", !0\)\) return;/,
    "范例必须进入 Kimi TOML 草稿，导入失败不能继续提示成功",
  );
});

test("Kimi Code 可视化编辑器可以解析、往返序列化并保留未展示字段", () => {
  const kimi = loadKimiVisualUtils();
  const example = kimi.createExampleText() as string;
  assert.match(example, /default_permission_mode = "auto"/);
  assert.match(example, /api_key = "your_apikey"/);
  assert.doesNotMatch(example, /subcoco/i);
  assert.match(example, /\[providers\.default\]/);
  assert.match(example, /provider = "default"/);
  assert.match(example, /capabilities = \[\s*"thinking"\s*\]/);
  assert.match(example, /support_efforts = \[[\s\S]*?"low"[\s\S]*?"max"[\s\S]*?\]/);
  assert.doesNotMatch(example, /loop_control|display_name|default_effort|\[thinking\]/);

  const parsed = kimi.parseContent(example);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.fieldError, "");
  assert.equal(parsed.state.selectedModelId, "kimi-k3.1-pro");
  assert.equal(parsed.state.defaultPermissionMode, "auto");
  assert.equal("thinkingEnabled" in parsed.state, false);
  assert.equal("thinkingEffort" in parsed.state, false);
  assert.equal("capabilities" in parsed.state, false);
  assert.equal("supportEfforts" in parsed.state, false);
  assert.equal(parsed.state.baseUrl, "http://127.0.0.1:33391/v1");
  assert.equal(parsed.state.providerType, "openai");
  assert.equal(parsed.state.providerId, "default");
  assert.equal(parsed.state.apiKey, "your_apikey");
  assert.equal(parsed.state.apiKeyEnv, "");
  assert.equal(parsed.state.modelBaseUrl, "");
  assert.equal(parsed.state.modelApiKey, "");

  const serialized = kimi.serializeState(parsed.state);
  assert.equal(serialized.ok, true);
  const reparsed = kimi.parseContent(serialized.content);
  assert.equal(reparsed.state.fieldError, "");

  const withoutDeclarations = serialized.content
    .replace(/capabilities = \[[^\]]*\]\s*/, "")
    .replace(/support_efforts = \[[^\]]*\]\s*/, "");
  const completed = kimi.completeText(withoutDeclarations);
  assert.equal(completed.ok, true);
  const completedState = kimi.parseContent(completed.content).state;
  assert.deepEqual(Array.from(completedState.source.models["kimi-k3.1-pro"].capabilities), ["thinking"]);
  assert.deepEqual(Array.from(completedState.source.models["kimi-k3.1-pro"].support_efforts), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(kimi.completeText(completed.content), completed, "重复保存必须幂等");

  const explicitEmpty = example
    .replace(/capabilities = \[\s*"thinking"\s*\]/, "capabilities = []")
    .replace(/support_efforts = \[[\s\S]*?\]/, "support_efforts = []");
  const keptEmpty = kimi.completeText(explicitEmpty);
  assert.equal(keptEmpty.ok, true);
  assert.match(keptEmpty.content, /capabilities = \[\s*\]/, "显式空能力声明保留");
  assert.match(keptEmpty.content, /support_efforts = \[\s*\]/, "显式空档位声明保留");

  // 官方 schema：[[permission.rules]] 需要 decision + pattern
  const kept = kimi.parseContent(`${serialized.content}
[[permission.rules]]
decision = "allow"
pattern = "Read(*)"
`);
  assert.equal(kept.ok, true);
  const keptSerialized = kimi.serializeState(kept.state);
  assert.match(keptSerialized.content, /\[\[permission\.rules\]\]/, "未展示的数组表要保留");
});

test("Kimi Code 可视化编辑器拒绝非法取值并给出中文提示", () => {
  const kimi = loadKimiVisualUtils();
  const state = kimi.createState(kimi.createExampleText());

  const badMode = kimi.updateState(state, { defaultPermissionMode: "never" });
  assert.match(badMode.fieldError, /default_permission_mode 无效/);
  assert.equal(kimi.serializeState(badMode).ok, false);

  const invalidThinking = kimi.createState(`${kimi.createExampleText()}\n[thinking]\neffort = "off"\n`);
  assert.match(invalidThinking.fieldError, /thinking\.effort 无效/);

  const invalidSupportEfforts = kimi.createState(
    kimi.createExampleText().replace(/support_efforts = \[[\s\S]*?\]/, 'support_efforts = ["ultra"]'),
  );
  assert.match(invalidSupportEfforts.fieldError, /support_efforts 含无效档位/);

  const invalidCapability = kimi.createState(
    kimi.createExampleText().replace(/capabilities = \[\s*"thinking"\s*\]/, 'capabilities = ["telepathy"]'),
  );
  assert.match(invalidCapability.fieldError, /capabilities 含未知能力/);
  assert.equal(kimi.serializeState(invalidCapability).ok, false);

  const badReserved = kimi.updateState(state, { reservedContextSize: "abc" });
  assert.match(badReserved.fieldError, /reserved_context_size 必须是非负整数/);

  const badModelUrlText = kimi.createExampleText().replace(
    /^model = "kimi-k3.1-pro"$/m,
    'model = "kimi-k3.1-pro"' + String.fromCharCode(10) + "base_url = 42",
  );
  const badModelUrl = kimi.createState(badModelUrlText);
  assert.match(badModelUrl.fieldError, /models\.kimi-k3\.1-pro\.base_url 必须是字符串/);

  const conflictingCredentialsText = [
    kimi.createExampleText(),
    '[models."kimi-k3.1-pro".oauth]',
    'storage = "file"',
    'key = "test"',
  ].join(String.fromCharCode(10)) + String.fromCharCode(10);
  const conflictingCredentials = kimi.createState(conflictingCredentialsText.replace(
    /^model = "kimi-k3.1-pro"$/m,
    'model = "kimi-k3.1-pro"' + String.fromCharCode(10) + 'api_key = "sk-model"',
  ));
  assert.match(conflictingCredentials.fieldError, /api_key 不能与 oauth 同时配置/);

  const badToml = kimi.parseContent("[models\n");
  assert.equal(badToml.ok, false);

  const empty = kimi.parseContent("   ");
  assert.equal(empty.ok, false);
  assert.match(empty.error, /空文本/);
});

test("Kimi Code 可视化编辑器修改 provider 字段会真正写回 TOML", () => {
  const kimi = loadKimiVisualUtils();
  const state = kimi.createState(kimi.createExampleText());

  const baseUrl = kimi.updateState(state, { baseUrl: "http://127.0.0.1:9999/v1" });
  assert.equal(baseUrl.baseUrl, "http://127.0.0.1:9999/v1");
  assert.match(kimi.serializeState(baseUrl).content, /base_url = "http:\/\/127\.0\.0\.1:9999\/v1"/);

  const providerType = kimi.updateState(state, { providerType: "openai_responses" });
  assert.match(kimi.serializeState(providerType).content, /type = "openai_responses"/);

  // 写明文密钥后必须移除环境变量名，避免两份互相矛盾的凭据来源
  const withKey = kimi.updateState(state, { apiKey: "sk-visual" });
  const withKeyText = kimi.serializeState(withKey).content;
  assert.match(withKeyText, /api_key = "sk-visual"/);
  assert.doesNotMatch(withKeyText, /api_key_env/);
  assert.equal(withKey.apiKey, "sk-visual");
  assert.equal(withKey.apiKeyEnv, "");

  // 清空明文密钥后不留下空 api_key
  const cleared = kimi.updateState(withKey, { apiKey: "" });
  assert.doesNotMatch(kimi.serializeState(cleared).content, /api_key =/);

  // 明文密钥与环境变量名互斥：后写的那个生效，另一个必须被删除
  const envWins = kimi.updateState(withKey, { apiKeyEnv: "MY_KIMI_KEY" });
  const envWinsText = kimi.serializeState(envWins).content;
  assert.match(envWinsText, /api_key_env = "MY_KIMI_KEY"/);
  assert.doesNotMatch(envWinsText, /api_key = "sk-visual"/);
  const keyWins = kimi.updateState(envWins, { apiKey: "sk-second" });
  const keyWinsText = kimi.serializeState(keyWins).content;
  assert.match(keyWinsText, /api_key = "sk-second"/);
  assert.doesNotMatch(keyWinsText, /api_key_env/);

  const example = kimi.createExampleText() as string;
  const withNativeFields = kimi.createState(`${example
    .replace(/capabilities = \[\s*"thinking"\s*\]/, "capabilities = []")
    .replace(/support_efforts = \[[\s\S]*?\]/, "support_efforts = []")
    .replace(/(max_context_size = \d+\n)/, '$1default_effort = "high"\n')}\n[thinking]\nenabled = false\neffort = "high"\n`);
  const preserve = kimi.updateState(withNativeFields, { maxContextSize: "262144" });
  const preserveText = kimi.serializeState(preserve).content;
  assert.match(preserveText, /capabilities = \[\s*\]/, "保存时不得改写显式空能力声明");
  assert.match(preserveText, /support_efforts = \[\s*\]/, "保存时不得改写显式空档位声明");
  assert.match(preserveText, /default_effort = "high"/, "保存时保留原生模型默认档位");
  assert.match(preserveText, /enabled = false\s+effort = "high"/, "保存时保留原生思考开关与档位");
  assert.equal("thinkingEffort" in preserve, false, "思考档位不进入可视化状态");
  assert.equal("supportEfforts" in preserve, false, "支持档位不进入可视化状态");

  // 只改模型字段时 provider 必须原样保留
  const modelOnly = kimi.updateState(state, { displayName: "改名", maxContextSize: "8000" });
  const modelOnlyText = kimi.serializeState(modelOnly).content;
  assert.match(modelOnlyText, /display_name = "改名"/);
  assert.match(modelOnlyText, /max_context_size = 8000/);
  assert.match(modelOnlyText, /api_key = "your_apikey"/);
});

test("Kimi Code 可视化编辑器写入模型级 URL 和 API Key 覆盖并支持清空继承", () => {
  const kimi = loadKimiVisualUtils();
  const initial = kimi.createState(kimi.createExampleText());

  const overridden = kimi.updateState(initial, {
    modelBaseUrl: "https://model.example.test/v1",
    modelApiKey: "sk-model-only",
  });
  assert.equal(overridden.modelBaseUrl, "https://model.example.test/v1");
  assert.equal(overridden.modelApiKey, "sk-model-only");

  const serialized = kimi.serializeState(overridden);
  assert.equal(serialized.ok, true);
  assert.match(serialized.content, /base_url = "https:\/\/model\.example\.test\/v1"/);
  assert.match(serialized.content, /api_key = "sk-model-only"/);
  assert.match(serialized.content, /api_key = "your_apikey"/, "模型覆盖不改写公共 Provider 凭据");

  const reparsed = kimi.parseContent(serialized.content);
  const model = reparsed.state.source.models["kimi-k3.1-pro"];
  const provider = reparsed.state.source.providers.default;
  assert.equal(model.base_url, "https://model.example.test/v1");
  assert.equal(model.api_key, "sk-model-only");
  assert.equal(provider.base_url, "http://127.0.0.1:33391/v1");
  assert.equal(provider.api_key, "your_apikey");

  const changedProvider = kimi.updateState(reparsed.state, {
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "sk-provider-next",
  });
  const changedProviderSource = kimi.parseContent(kimi.serializeState(changedProvider).content).state.source;
  assert.equal(changedProviderSource.models["kimi-k3.1-pro"].base_url, "https://model.example.test/v1");
  assert.equal(changedProviderSource.models["kimi-k3.1-pro"].api_key, "sk-model-only");
  assert.equal(changedProviderSource.providers.default.base_url, "http://127.0.0.1:9999/v1");
  assert.equal(changedProviderSource.providers.default.api_key, "sk-provider-next");

  const inherited = kimi.updateState(changedProvider, { modelBaseUrl: "", modelApiKey: "" });
  const inheritedText = kimi.serializeState(inherited).content;
  const inheritedSource = kimi.parseContent(inheritedText).state.source;
  assert.equal("base_url" in inheritedSource.models["kimi-k3.1-pro"], false);
  assert.equal("api_key" in inheritedSource.models["kimi-k3.1-pro"], false);
  assert.equal(inheritedSource.providers.default.base_url, "http://127.0.0.1:9999/v1");
  assert.equal(inheritedSource.providers.default.api_key, "sk-provider-next");

  const envBacked = kimi.createState(
    kimi.createExampleText().replace(/api_key = "your_apikey"/, 'api_key_env = "KIMI_CODE_API_KEY"'),
  );
  const envModelOverride = kimi.updateState(envBacked, { modelApiKey: "sk-model-over-env" });
  const envOverrideText = kimi.serializeState(envModelOverride).content;
  assert.match(envOverrideText, /api_key_env = "KIMI_CODE_API_KEY"/);
  assert.match(envOverrideText, /api_key = "sk-model-over-env"/);
  const envOverrideSource = kimi.parseContent(envOverrideText).state.source;
  assert.equal(envOverrideSource.providers.default.api_key, undefined);
  assert.equal(envOverrideSource.providers.default.api_key_env, "KIMI_CODE_API_KEY");
  const envInherited = kimi.updateState(envModelOverride, { modelApiKey: "" });
  const envInheritedSource = kimi.parseContent(kimi.serializeState(envInherited).content).state.source;
  assert.equal(envInheritedSource.models["kimi-k3.1-pro"].api_key, undefined);
  assert.equal(envInheritedSource.providers.default.api_key_env, "KIMI_CODE_API_KEY");

  const multiProvider = kimi.createState(`${kimi.createExampleText()}
[providers.secondary]
type = "anthropic"
base_url = "https://secondary.example.test"
api_key = "sk-secondary"

[models.secondary-model]
provider = "secondary"
model = "claude-sonnet"
max_context_size = 200000
`);
  const updatedSecondary = kimi.updateState(multiProvider, {
    selectedModelId: "secondary-model",
    baseUrl: "https://secondary-next.example.test",
  });
  const secondarySource = kimi.parseContent(kimi.serializeState(updatedSecondary).content).state.source;
  assert.equal(secondarySource.providers.default.base_url, "http://127.0.0.1:33391/v1");
  assert.equal(secondarySource.providers.secondary.base_url, "https://secondary-next.example.test");
  assert.equal(secondarySource.providers.secondary.api_key, "sk-secondary");
  assert.equal(secondarySource.models["kimi-k3.1-pro"].base_url, undefined);
});

test("Kimi Code 可视化编辑器新增/删除模型时保持别名与真实模型 ID 分离", () => {
  const kimi = loadKimiVisualUtils();
  const state = kimi.createState(kimi.createExampleText());

  const added = kimi.addModel(state, "kimi-k3.1-max");
  assert.equal(added.ok, true);
  assert.equal(added.state.selectedModelId, "kimi-k3.1-max");
  assert.equal(added.state.wireModel, "kimi-k3.1-max");
  assert.equal(added.state.providerId, "default", "新模型复制当前模型的 provider");

  const duplicate = kimi.addModel(added.state, "kimi-k3.1-max");
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error, "duplicate-id");

  const addedText = kimi.serializeState(added.state).content;
  assert.match(addedText, /capabilities = \[\s*"thinking"\s*\]/, "新增模型复制原生 thinking 声明");
  assert.match(addedText, /support_efforts = \[[\s\S]*?"max"[\s\S]*?\]/, "新增模型复制原生档位声明");
  const addedRoundTrip = kimi.parseContent(addedText);
  assert.equal("capabilities" in addedRoundTrip.state, false, "原生能力声明不进入可视化状态");

  const removedDefault = kimi.deleteModel(state, "kimi-k3.1-pro");
  assert.equal(removedDefault.defaultModel, "");
  assert.equal(removedDefault.selectedModelId, "");

  const readded = kimi.addModel(removedDefault, "kimi-k3.1-max");
  assert.equal(readded.ok, true);
  assert.equal(readded.state.providerId, "default", "无模型可复制时使用通用 provider");

  const keepOne = kimi.deleteModel(added.state, "kimi-k3.1-pro");
  assert.equal(keepOne.defaultModel, "kimi-k3.1-max");
  assert.equal(keepOne.selectedModelId, "kimi-k3.1-max");
});

test("Kimi Code 可视化渲染函数暴露稳定字段与删除确认", () => {
  const source = read(uiPath);
  const start = source.indexOf("renderKimiCodeVisualEditor =");
  const end = source.indexOf("renderCodexVisualEditor =", start);
  assert.ok(start >= 0 && end > start, "找不到 renderKimiCodeVisualEditor");

  const confirmations: Record<string, any>[] = [];
  const jsx = (type: unknown, props: Record<string, any>): EditorNode => ({ type, props });
  const sandbox: Record<string, any> = {
    be: { jsx, jsxs: jsx },
    xn: "Button",
    AH: "DeleteIcon",
    xr: "modal",
    showConfigConfirmation: (options: Record<string, any>) => confirmations.push(options),
    renderCodexField: (label: string, value: string, onChange: unknown, placeholder: string, options: Record<string, unknown> = {}) =>
      jsx("Field", { label, value, onChange, placeholder, ...options }),
    renderCodexSelect: (label: string, value: string, onChange: unknown, options: unknown[]) =>
      jsx("Select", { label, value, onChange, options }),
    renderCodexSection: (title: string, description: string, children: unknown) =>
      jsx("Section", { title, description, children }),
    kimiCodeVisualError: "",
    kimiCodeAddModelOpen: false,
    kimiCodeNewModelAlias: "",
    kimiCodeModelActionError: "",
    kimiCodeNewModelInputRef: { current: { focus: () => { sandbox.focusCount += 1; } } },
    focusCount: 0,
    setKimiCodeAddModelOpen: (value: boolean) => { sandbox.kimiCodeAddModelOpen = value; },
    setKimiCodeNewModelAlias: (value: string) => { sandbox.kimiCodeNewModelAlias = value; },
    setKimiCodeModelActionError: (value: string) => { sandbox.kimiCodeModelActionError = value; },
    setKimiCodeVisualState: (value: unknown) => {
      sandbox.kimiCodeVisualState = typeof value === "function" ? value(sandbox.kimiCodeVisualState) : value;
    },
  };
  const kimi = loadKimiVisualUtils(sandbox);
  sandbox.kimiCodeVisualState = kimi.createState(kimi.createExampleText());
  vm.runInContext(
    `const ${source.slice(start, end).replace(/,\s*$/, ";")}\nglobalThis.__render = renderKimiCodeVisualEditor;`,
    sandbox,
  );
  const render = () => sandbox.__render() as EditorNode;
  const find = (property: string, value: unknown) => {
    const node = editorNodes(render()).find((candidate) => candidate.props[property] === value);
    assert.ok(node, `Missing ${property}=${value}`);
    return node;
  };

  const root = render();
  assert.equal(find("label", "Provider 名称").props.placeholder, "default");
  const sections = root.props.children as EditorNode[];
  assert.equal(sections[0].props["data-testid"], "kimi-code-common-parameters");
  assert.equal(sections[1].props["data-testid"], "kimi-code-model-workspace");
  const workspaceColumns = sections[1].props.children as EditorNode[];
  assert.equal(workspaceColumns[0].props["data-testid"], "kimi-code-model-list");
  assert.equal(workspaceColumns[1].props["data-testid"], "kimi-code-model-parameters");
  assert.equal(editorNodes(root).some((node) => node.props.className === "kimi-code-provider-hint"), false);
  assert.equal(editorNodes(root).some((node) => node.props.children === "Providers"), false);
  const commonLabels = editorNodes(sections[0]).map((node) => node.props.label).filter(Boolean);
  assert.deepEqual(commonLabels, [
    "\u9ed8\u8ba4\u6a21\u578b",
    "\u514d\u5ba1\u6279\u6a21\u5f0f",
    "\u63a5\u53e3\u534f\u8bae",
    "\u516c\u5171\u63a5\u53e3\u5730\u5740",
    "\u516c\u5171 API Key",
    "API Key \u73af\u5883\u53d8\u91cf\u540d",
  ]);
  assert.equal(find("label", "\u6a21\u578b\u63a5\u53e3\u5730\u5740").props.placeholder, "留空使用 Provider 公共接口地址");
  assert.equal(find("label", "\u6a21\u578b API Key").props.type, "password");
  const parameterSections = editorNodes(workspaceColumns[1]).filter((node) => node.type === "Section");
  assert.equal(parameterSections[0].props.title, "kimi-k3.1-pro");
  assert.equal(parameterSections[1].props.title, "\u6a21\u578b\u8fde\u63a5\u8986\u76d6");
  const fieldIds = String(root.props["data-kimi-code-fields"] ?? "");
  for (const id of [
    "default_model",
    "default_permission_mode",
    "model.model",
    "model.max_context_size",
    "model.base_url",
    "model.api_key",
    "provider.api_key",
    "provider.base_url",
  ]) {
    assert.match(fieldIds, new RegExp(id.replace(".", "\\.")), `缺少字段 ${id}`);
  }
  for (const id of ["thinking.enabled", "thinking.effort", "loop_control.reserved_context_size", "model.display_name", "model.default_effort", "model.capabilities", "model.support_efforts"]) {
    assert.doesNotMatch(fieldIds, new RegExp(id.replace(".", "\\.")), `不应展示高级字段 ${id}`);
  }
  const labels = editorNodes(root).map((node) => node.props.label).filter(Boolean);
  for (const label of ["思考开关", "思考档位", "压缩预留上下文", "显示名称", "默认思考档", "能力声明", "可用思考档位"]) {
    assert.equal(labels.includes(label), false, `不应渲染 ${label}`);
  }

  const addButton = find("data-testid", "kimi-code-add-model");
  assert.equal(addButton.props.disabled, false);
  addButton.props.onClick();
  assert.equal(sandbox.kimiCodeAddModelOpen, true);
  const dialog = find("rootClassName", "grok-add-model-modal");
  dialog.props.afterOpenChange(true);
  assert.equal(sandbox.focusCount, 1);

  find("data-kimi-code-delete-model-id", "kimi-k3.1-pro").props.onClick({
    stopPropagation: () => undefined,
  });
  assert.equal(confirmations.length, 1);
  assert.match(String(confirmations[0].content), /kimi-k3\.1-pro/);
  confirmations[0].onOk();
  assert.equal(sandbox.kimiCodeVisualState.selectedModelId, "");

  const fallback = render();
  assert.ok(editorNodes(fallback).length > 0);
});
