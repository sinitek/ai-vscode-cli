import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import test = require("node:test");
import * as vm from "node:vm";

const uiPath = path.join(process.cwd(), "media", "config", "assets", "config-app-ui.js");

function loadUiSource(): string {
  // Normalize checkout line endings for structural source extraction only.
  return fs.readFileSync(uiPath, "utf8").replace(/\r\n/g, "\n");
}

function loadVisualUtils(sandbox: Record<string, any> = {}): any {
  const source = loadUiSource();
  const startMarker = "// OPENCODE_VISUAL_EDITOR_UTILS_START";
  const endMarker = "// OPENCODE_VISUAL_EDITOR_UTILS_END";
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  assert.notEqual(start, -1, "visual utility start marker should exist");
  assert.notEqual(end, -1, "visual utility end marker should exist");
  const jsoncParserSource = source.slice(
    source.indexOf("function parseConfigJsonText("),
    source.indexOf("const GROK_VISUAL_FIELD_IDS"),
  );
  vm.runInNewContext(
    `${jsoncParserSource}\n${source.slice(start, end)}\n;globalThis.__utils = OpenCodeConfigVisualEditorUtils; globalThis.__parseConfigJsonText = parseConfigJsonText;`,
    sandbox,
  );
  return { ...sandbox.__utils, parseConfigJsonText: sandbox.__parseConfigJsonText };
}

function extractOpenCodeExample(): string {
  const source = loadUiSource();
  const marker = 'opencode: {\n      settings: `';
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, "OpenCode example marker should exist");
  const contentStart = start + marker.length;
  const contentEnd = source.indexOf("`,\n", contentStart);
  assert.notEqual(contentEnd, -1, "OpenCode example should terminate");
  return source.slice(contentStart, contentEnd);
}

test("visual parser loads current myAPI example and roles", () => {
  const utils = loadVisualUtils();
  const parsed = utils.parseContent(extractOpenCodeExample());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.providers.length, 1);
  const provider = parsed.state.providers[0];
  assert.equal(provider.id, "myAPI");
  assert.equal(provider.npm, "@ai-sdk/openai-compatible");
  assert.deepEqual(
    Array.from(provider.models, (model: any) => [model.id, model.name, model.source.reasoning, model.context]),
    [
      ["main-chat-model", "Main Chat Model", true, "128000"],
      ["small-task-model", "Small Task Model", true, "32768"],
    ],
  );
  assert.equal(provider.models[0].efforts, undefined);
  assert.equal(parsed.state.primaryModel, "myAPI/main-chat-model");
  assert.equal(parsed.state.smallModel, "myAPI/small-task-model");
});

test("visual editor exposes official provider npm suggestions without thinking effort controls", () => {
  const utils = loadVisualUtils();
  assert.deepEqual(
    Array.from(utils.providerNpmOptions, (option: any) => option.value),
    [
      "@ai-sdk/amazon-bedrock",
      "@ai-sdk/amazon-bedrock/mantle",
      "@ai-sdk/anthropic",
      "@ai-sdk/azure",
      "@ai-sdk/google",
      "@ai-sdk/google-vertex",
      "@ai-sdk/google-vertex/anthropic",
      "@ai-sdk/openai",
      "@ai-sdk/openai-compatible",
      "@openrouter/ai-sdk-provider",
      "@ai-sdk/xai",
      "@ai-sdk/mistral",
      "@ai-sdk/groq",
      "@ai-sdk/deepinfra",
      "@ai-sdk/cerebras",
      "@ai-sdk/cohere",
      "@ai-sdk/gateway",
      "@ai-sdk/togetherai",
      "@ai-sdk/perplexity",
      "@ai-sdk/vercel",
      "@ai-sdk/alibaba",
      "gitlab-ai-provider",
      "@ai-sdk/github-copilot",
      "venice-ai-sdk-provider",
    ],
  );
  assert.equal(utils.effortSuggestions, undefined);
  assert.equal(utils.readEfforts, undefined);
  assert.equal(utils.applyEfforts, undefined);

  const source = loadUiSource();
  const npmStart = source.indexOf('renderOpenCodeSelect(\n                              "npm"');
  const npmEnd = source.indexOf('renderOpenCodeField("Base URL"', npmStart);
  assert.notEqual(npmStart, -1, "OpenCode npm field should use the shared Select renderer");
  assert.notEqual(npmEnd, -1, "OpenCode npm field should be followed by the base URL field");
  const npmSource = source.slice(npmStart, npmEnd);
  assert.match(npmSource, /openCodeVisualNpmSuggestions\(openCodeVisualState\)/);
  assert.match(npmSource, /allowCustomValue: !0/);
  assert.match(source, /renderConfigSelect = \([\s\S]*?be\.jsx\(\$l/);
  assert.match(source, /renderClaudeSelect = \([\s\S]*?return renderConfigSelect\(W, H, k, T, U\)/);
  assert.match(source, /renderOpenCodeSelect = \([\s\S]*?return renderConfigSelect\(W, H, k, T, U\)/);
  assert.match(source, /renderCodexSelect = \([\s\S]*?return renderConfigSelect\(W, H, k, T, U\)/);
  const openCodeToolStart = source.indexOf("renderOpenCodeSelect =");
  const openCodeToolEnd = source.indexOf("selectedCodexProvider =", openCodeToolStart);
  assert.notEqual(openCodeToolStart, -1, "OpenCode select helper should exist");
  assert.ok(openCodeToolEnd > openCodeToolStart, "OpenCode visual tools should end before Codex state");
  const openCodeTools = source.slice(openCodeToolStart, openCodeToolEnd);
  assert.doesNotMatch(openCodeTools, /renderOpenCodeCombobox|be\.jsx\("datalist"|be\.jsx\("select"/);
  const zcodeVisualStart = source.indexOf("// ZCODE_VISUAL_EDITOR_UTILS_START");
  const zcodeVisualEnd = source.indexOf("// ZCODE_VISUAL_EDITOR_UTILS_END");
  assert.ok(zcodeVisualStart >= 0 && zcodeVisualEnd > zcodeVisualStart, "ZCode visual editor should stay in its own fragment");
  assert.match(
    source.slice(zcodeVisualStart, zcodeVisualEnd),
    /renderSelect\([\s\S]*?"协议"/,
    "ZCode protocol select uses the shared configuration control outside the OpenCode assertion",
  );
  assert.doesNotMatch(source, /renderOpenCodeMultiSelect/);
  assert.doesNotMatch(source, /opencode-effort-multiselect/);
  assert.doesNotMatch(openCodeTools, /思考力度/);
  assert.doesNotMatch(source, /source: "opencode-efforts"/);
  assert.doesNotMatch(source, /OPEN_CODE_REASONING_EFFORT_OPTIONS/);
  assert.match(source, /Google \(@ai-sdk\/google\)/);
});

test("provider and model operations add edit delete and preserve selection", () => {
  const utils = loadVisualUtils();
  let state = utils.createState({});
  state = utils.addProvider(state);
  assert.equal(state.providers[0].npm, "@ai-sdk/openai-compatible");
  const providerId = state.providers[0].id;
  state = utils.updateProvider(state, providerId, {
    name: "Gateway",
    npm: "@ai-sdk/openai",
    baseURL: "{env:BASE_URL}",
    apiKey: "{env:API_KEY}",
  });
  state = utils.addModel(state, providerId);
  const addedModel = state.providers[0].models[0];
  const modelId = addedModel.id;
  assert.equal(addedModel.source.reasoning, true);
  state = utils.updateModel(state, providerId, modelId, {
    name: "Gateway Model",
  });
  assert.equal(state.providers[0].name, "Gateway");
  assert.equal(state.providers[0].models[0].name, "Gateway Model");
  state = utils.deleteModel(state, providerId, modelId);
  assert.equal(state.providers[0].models.length, 0);
  state = utils.deleteProvider(state, providerId);
  assert.equal(state.providers.length, 0);
});

test("provider and model id renames synchronize exact role references", () => {
  const utils = loadVisualUtils();
  let state = utils.createState({
    model: "old/main",
    small_model: "old/small",
    provider: {
      old: { models: { main: { name: "Main" }, small: { name: "Small" } } },
    },
  });
  state = utils.updateProvider(state, "old", { id: "renamed" });
  assert.equal(state.primaryModel, "renamed/main");
  assert.equal(state.smallModel, "renamed/small");
  state = utils.updateModel(state, "renamed", "main", { id: "primary" });
  assert.equal(state.primaryModel, "renamed/primary");
  assert.equal(state.smallModel, "renamed/small");
});

test("visual save preserves legacy reasoning options and variants without editing them", () => {
  const utils = loadVisualUtils();
  const source = {
    provider: {
      custom: {
        models: {
          alpha: {
            name: "Alpha",
            options: { reasoningEffort: "legacy", temperature: 0.2 },
            variants: {
              low: { reasoningEffort: "low" },
              providerOnly: { reasoningEffort: "provider-custom", temperature: 0.8 },
              special: { labels: ["keep"] },
            },
          },
        },
      },
    },
  };
  let state = utils.parseContent(JSON.stringify(source)).state;
  state = utils.updateModel(state, "custom", "alpha", { name: "Renamed Alpha" });
  const serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  const model = serialized.config.provider.custom.models.alpha;
  assert.equal(model.name, "Renamed Alpha");
  assert.equal(model.options.reasoningEffort, "legacy");
  assert.equal(model.options.temperature, 0.2);
  assert.equal(model.variants.low.reasoningEffort, "low");
  assert.equal(model.variants.providerOnly.reasoningEffort, "provider-custom");
  assert.equal(model.variants.providerOnly.temperature, 0.8);
  assert.deepEqual(JSON.parse(JSON.stringify(model.variants.special.labels)), ["keep"]);
});

test("OpenCode visual model context size round-trips through limit.context", () => {
  const utils = loadVisualUtils();
  let state = utils.createState({
    provider: {
      custom: {
        models: {
          alpha: {
            limit: { context: 128000, output: 4096 },
            options: { temperature: 0.2 },
          },
        },
      },
    },
  });

  assert.equal(state.providers[0].models[0].context, "128000");
  state = utils.updateModel(state, "custom", "alpha", { context: "256000" });
  let serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.provider.custom.models.alpha.limit.context, 256000);
  assert.equal(serialized.config.provider.custom.models.alpha.limit.output, 4096);

  state = utils.updateModel(state, "custom", "alpha", { context: "" });
  serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.equal(
    Object.prototype.hasOwnProperty.call(serialized.config.provider.custom.models.alpha.limit, "context"),
    false,
  );
  assert.equal(serialized.config.provider.custom.models.alpha.limit.output, 4096);
});

test("OpenCode visual editor rejects invalid context sizes while preserving non-numeric source values", () => {
  const utils = loadVisualUtils();
  const parsed = utils.createState({
    provider: {
      custom: {
        models: {
          alpha: { limit: { context: "provider-default", output: 1024 } },
        },
      },
    },
  });
  assert.match(parsed.providers[0].models[0].context, /^__sinitek_opencode_compatibility__:/);
  let serialized = utils.serializeState(parsed);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.provider.custom.models.alpha.limit.context, "provider-default");

  const invalid = utils.updateModel(parsed, "custom", "alpha", { context: "not-a-number" });
  serialized = utils.serializeState(invalid);
  assert.equal(serialized.ok, false);
  assert.match(serialized.error, /上下文大小/);

  const malformedLimit = utils.createState({
    provider: { custom: { models: { beta: { limit: "legacy-limit" } } } },
  });
  serialized = utils.serializeState(malformedLimit);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.provider.custom.models.beta.limit, "legacy-limit");
});

test("serialization preserves unknown top provider and model fields", () => {
  const utils = loadVisualUtils();
  const original = {
    $schema: "https://opencode.ai/config.json",
    permission: { edit: "ask" },
    mcp: { local: { enabled: false } },
    provider: {
      custom: {
        name: "Custom",
        npm: "@ai-sdk/openai-compatible",
        customProviderField: { keep: true },
        options: { baseURL: "old", timeout: 5000 },
        models: {
          alpha: {
            name: "Alpha",
            reasoning: true,
            customModelField: "keep",
            options: { reasoningEffort: "medium", temperature: 0.7 },
          },
        },
      },
    },
    model: "custom/alpha",
  };
  let state = utils.createState(original);
  state = utils.updateProvider(state, "custom", { baseURL: "new" });
  state = utils.updateModel(state, "custom", "alpha", { name: "Renamed Alpha" });
  const serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(serialized.config.permission)), original.permission);
  assert.deepEqual(JSON.parse(JSON.stringify(serialized.config.mcp)), original.mcp);
  const provider = serialized.config.provider.custom;
  assert.deepEqual(JSON.parse(JSON.stringify(provider.customProviderField)), { keep: true });
  assert.equal(provider.options.timeout, 5000);
  assert.equal(provider.options.baseURL, "new");
  assert.equal(provider.models.alpha.customModelField, "keep");
  assert.equal(provider.models.alpha.options.temperature, 0.7);
  assert.equal(provider.models.alpha.name, "Renamed Alpha");
  assert.equal(provider.models.alpha.options.reasoningEffort, "medium");
});

test("OpenCode visual state manages stable top-level fields with inherit and legacy preservation", () => {
  const utils = loadVisualUtils();
  let state = utils.createState({
    share: "auto",
    autoupdate: "notify",
    logLevel: "WARN",
    snapshot: false,
  });
  assert.equal(state.share, "auto");
  assert.equal(state.autoupdate, "notify");
  assert.equal(state.logLevel, "WARN");
  assert.equal(state.snapshot, "false");

  state.share = "disabled";
  state.autoupdate = "true";
  state.logLevel = "DEBUG";
  state.snapshot = "true";
  let serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.share, "disabled");
  assert.equal(serialized.config.autoupdate, true);
  assert.equal(serialized.config.logLevel, "DEBUG");
  assert.equal(serialized.config.snapshot, true);

  state.share = "";
  state.autoupdate = "";
  state.logLevel = "";
  state.snapshot = "";
  serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.share, undefined);
  assert.equal(serialized.config.autoupdate, undefined);
  assert.equal(serialized.config.logLevel, undefined);
  assert.equal(serialized.config.snapshot, undefined);

  let legacyState = utils.createState({
    share: "future-share-mode",
    autoupdate: "future-update-mode",
    logLevel: "TRACE",
    snapshot: { providerSpecific: true },
  });
  legacyState.logLevel = "TRACE";
  const legacy = utils.serializeState(legacyState);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.config.share, "future-share-mode");
  assert.equal(legacy.config.autoupdate, "future-update-mode");
  assert.equal(legacy.config.logLevel, "TRACE");
  assert.deepEqual(JSON.parse(JSON.stringify(legacy.config.snapshot)), { providerSpecific: true });
});

test("OpenCode npm Select retains undeclared model refs and arbitrary npm packages", () => {
  const utils = loadVisualUtils();
  let state = utils.createState({
    model: "builtin/primary",
    small_model: "vendor/legacy-small",
    provider: {
      custom: {
        npm: "@company/opencode-adapter",
        models: { declared: { name: "Declared" } },
      },
    },
  });
  assert.deepEqual(Array.from(utils.modelSuggestions(state)), [
    "custom/declared",
    "builtin/primary",
    "vendor/legacy-small",
  ]);
  assert.ok(Array.from(utils.npmSuggestions(state)).includes("@company/opencode-adapter"));

  state.providers[0].npm = "@company/private-adapter";
  const serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.model, "builtin/primary");
  assert.equal(serialized.config.small_model, "vendor/legacy-small");
  assert.equal(serialized.config.provider.custom.npm, "@company/private-adapter");
});

test("OpenCode leaves provider-specific reasoning variants unchanged until users edit efforts", () => {
  const utils = loadVisualUtils();
  const source = {
    provider: {
      custom: {
        models: {
          model: {
            options: { reasoningEffort: "none", temperature: 0.2 },
            variants: {
              providerSpecific: { reasoningEffort: "custom-effort", temperature: 0.8 },
              special: { labels: ["keep"] },
            },
          },
        },
      },
    },
  };
  const state = utils.createState(source);
  const serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(serialized.config.provider.custom.models.model.options)),
    source.provider.custom.models.model.options,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(serialized.config.provider.custom.models.model.variants)),
    source.provider.custom.models.model.variants,
  );
});

test("undeclared model roles remain valid visual configuration references", () => {
  const utils = loadVisualUtils();
  const state = utils.createState({
    model: "builtin/main",
    small_model: "other/small",
    provider: {},
  });
  const serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.model, "builtin/main");
  assert.equal(serialized.config.small_model, "other/small");
});

test("slash-containing OpenCode model IDs round-trip with both role references", () => {
  const utils = loadVisualUtils();
  const input = {
    provider: {
      openai: {
        name: "OpenAI compatible",
        options: { baseURL: "https://api.example.test/v1", apiKey: "keep-secret" },
        models: {
          "vendor/model-name": { name: "Vendor Model", reasoning: true, options: { temperature: 0.3 } },
        },
      },
      other: { models: { keep: { name: "Keep" } } },
    },
    model: "openai/vendor/model-name",
    small_model: "openai/vendor/model-name",
    unrelated: { keep: true },
  };
  const parsed = utils.parseContent(JSON.stringify(input));
  assert.equal(parsed.ok, true);
  assert.deepEqual(Array.from(parsed.state.providers[0].models, (model: any) => model.id), ["vendor/model-name"]);
  const serialized = utils.serializeState(parsed.state);
  assert.equal(serialized.ok, true);
  assert.equal(serialized.config.model, "openai/vendor/model-name");
  assert.equal(serialized.config.small_model, "openai/vendor/model-name");
  assert.deepEqual(JSON.parse(JSON.stringify(serialized.config.provider.openai.models["vendor/model-name"])), input.provider.openai.models["vendor/model-name"]);
  assert.deepEqual(JSON.parse(JSON.stringify(serialized.config.provider.other)), input.provider.other);
  assert.deepEqual(JSON.parse(JSON.stringify(serialized.config.unrelated)), input.unrelated);
});

test("OpenCode visual parser accepts JSONC while preserving the original text for source mode", () => {
  const utils = loadVisualUtils();
  const jsonc = `{
    // provider comment must survive source-mode import
    "provider": {"openai": {"models": {"vendor/model-name": {},},},},
    "model": "openai/vendor/model-name",
  }`;
  const parsed = utils.parseContent(jsonc);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.primaryModel, "openai/vendor/model-name");
  assert.deepEqual(
    JSON.parse(JSON.stringify(utils.parseConfigJsonText(jsonc, true))),
    JSON.parse(JSON.stringify(parsed.state.source)),
  );
});

test("invalid JSON cannot become an empty visual save", () => {
  const utils = loadVisualUtils();
  const parsed = utils.parseContent('{"provider":');
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /JSON 无法加载到可视化编辑器/);
  const serialized = utils.serializeState(parsed.state);
  assert.equal(serialized.ok, false);
  assert.match(serialized.error, /切换到 JSON 模式修复/);
});

test("JSON and visual state round-trip while the coordinated save flow never separately reactivates a profile", async () => {
  const utils = loadVisualUtils();
  const parsed = utils.parseContent(extractOpenCodeExample());
  assert.equal(parsed.ok, true);
  let state = utils.updateModel(parsed.state, "myAPI", "main-chat-model", {
    name: "Renamed Main",
  });
  state = utils.setRole(state, "myAPI", "main-chat-model", "small", true);
  const serialized = utils.serializeState(state);
  assert.equal(serialized.ok, true);
  const reparsed = utils.parseContent(serialized.content);
  assert.equal(reparsed.ok, true);
  assert.equal(reparsed.state.providers[0].models[0].name, "Renamed Main");
  assert.equal(reparsed.state.providers[0].models[0].efforts, undefined);
  assert.equal(reparsed.state.smallModel, "myAPI/main-chat-model");

  const calls: string[] = [];
  await utils.runSaveFlow({
    content: serialized.content,
    saveConfig: async (content: string) => calls.push(`save:${JSON.parse(content).model}`),
    applyActiveConfig: async (content: string) => calls.push(`apply:${JSON.parse(content).model}`),
  });
  assert.deepEqual(calls, ["save:myAPI/main-chat-model"]);
  assert.match(loadUiSource(), /saveOpenCodeSettingsCard[\s\S]*openCodeVisualRunSaveFlow/);
});

test("visual editor keeps sensitive input and narrow layouts usable", () => {
  const source = loadUiSource();
  assert.match(
    source,
    /renderOpenCodeField\("API Key",[\s\S]*?\{ type: "password" \}\)/,
    "API Key should remain a password input",
  );
  assert.match(
    source,
    /renderOpenCodeVisualEditor[\s\S]*?flexWrap: "wrap"[\s\S]*?flex: "1 1 420px"/,
    "provider and editor columns should wrap at narrow widths",
  );
  assert.match(source, /const CONFIG_PROVIDER_CARD_ORIGINAL_WIDTH_PX = 220;/);
  assert.match(source, /const CONFIG_PROVIDER_CARD_WIDTH_SCALE = 0\.6;/);
  const openCodeStart = source.indexOf("renderOpenCodeVisualEditor = () =>");
  const openCodeEnd = source.indexOf("selectedCodexProvider =", openCodeStart);
  assert.notEqual(openCodeStart, -1, "OpenCode visual editor should exist");
  assert.notEqual(openCodeEnd, -1, "OpenCode visual editor should terminate before Codex state");
  const openCodeVisualSource = source.slice(openCodeStart, openCodeEnd);
  const claudeSelectStart = source.indexOf("renderClaudeSelect =");
  const openCodeFieldStart = source.indexOf("renderOpenCodeField =", claudeSelectStart);
  const claudeSelectSource = source.slice(claudeSelectStart, openCodeFieldStart);
  const openCodeBranchStart = source.indexOf('className: "config-editor-shell config-editor-opencode"');
  const codexBranchStart = source.indexOf('className: "config-editor-shell config-editor-codex"');
  assert.notEqual(openCodeBranchStart, -1, "OpenCode editor branch should exist");
  assert.notEqual(codexBranchStart, -1, "Codex editor branch should exist");
  const openCodeBranch = source.slice(openCodeBranchStart, codexBranchStart);
  assert.equal(
    (openCodeVisualSource.match(/width: `\$\{CONFIG_PROVIDER_CARD_WIDTH_PX\}px`,\s+minWidth: `\$\{CONFIG_PROVIDER_CARD_MIN_WIDTH_PX\}px`,/g) || []).length,
    2,
    "OpenCode provider and model list cards should use the 60% shared width constants",
  );
  assert.match(
    openCodeBranch,
    /title: renderConfigEditorCardTitle\(`编辑配置: \$\{O\.name\}`,[\s\S]*?switchOpenCodeEditorMode\("visual"\)[\s\S]*?switchOpenCodeEditorMode\("json"\)[\s\S]*?className: "config-editor-fixed-actions"[\s\S]*?className: "config-editor-fixed-action-row"[\s\S]*?children: "保存"/,
    "OpenCode mode tabs should stay under the card title before primary actions",
  );
  assert.match(
    openCodeBranch,
    /config\.json[\s\S]*?children: "查看范例"/,
    "OpenCode example entry should remain beside the config filename",
  );
  assert.match(source, /renderConfigFieldLabel =/);
  assert.match(source, /children: "\?"/);
  assert.doesNotMatch(openCodeVisualSource, /思考力度/);
  assert.match(source, /上下文大小 limit\.context/);
  assert.match(openCodeVisualSource, /provider\.models\.<id>\.limit\.context/);
  assert.match(
    source,
    /renderConfigSelect = \([\s\S]*?U\.fullWidth \? \{ width: "100%", gridColumn: "1 \/ -1" \} : \{\}/,
  );
  assert.match(openCodeVisualSource, /renderOpenCodeSelect\([\s\S]*?openCodeVisualState\.primaryModel[\s\S]*?k\.map\(\(L\) => \(\{ value: L, label: L \}\)\)/);
  assert.doesNotMatch(openCodeVisualSource, /fullWidth: !0/, "主模型与其他参数统一为半宽字段");
  assert.doesNotMatch(claudeSelectSource, /U\.fullWidth/);
  assert.doesNotMatch(openCodeVisualSource, /renderOpenCodeCombobox\([\s\S]*?openCodeVisualState\.primaryModel/);
  assert.doesNotMatch(openCodeVisualSource, /openCodeVisualState\.smallModel/);
  assert.match(source, /smallModel:/);
  assert.match(source, /small_model/);
  assert.match(source, /openCodeVisualModelSuggestions\(openCodeVisualState\)/);
  assert.doesNotMatch(openCodeVisualSource, /role: "primary"/);
  assert.doesNotMatch(openCodeVisualSource, /role: "small"/);
  assert.match(
    source,
    /display: "flex",\s+gap: "6px",\s+flexWrap: "wrap",\s+flex: 1,\s+minHeight: 260/,
    "model list and model form should wrap at narrow widths",
  );
  assert.doesNotMatch(
    openCodeVisualSource,
    /width: "220px",\s+minWidth: "190px"/,
    "OpenCode model list should no longer use the original full-width card sizing",
  );
  assert.match(
    openCodeVisualSource,
    /Provider 配置[\s\S]*?className: "config-visual-form-grid"/,
    "OpenCode Provider 参数应复用统一的双栏栅格",
  );
  assert.match(source, /flex: "1 1 360px"/, "model form should keep a flexible narrow-width basis");
  const visualRenderStart = source.indexOf("renderOpenCodeField =");
  const visualRenderEnd = source.indexOf("// dsh profile editor", visualRenderStart);
  assert.notEqual(visualRenderStart, -1, "visual render start should exist");
  assert.notEqual(visualRenderEnd, -1, "visual render end should exist");
  assert.doesNotMatch(
    source.slice(visualRenderStart, visualRenderEnd),
    /#[0-9a-f]{3,8}|rgba?\(|hsla?\(/i,
    "visual editor should use theme variables instead of hardcoded colors",
  );
  assert.match(
    source.slice(visualRenderStart, visualRenderEnd),
    /border: "1px solid var\(--border-color\)"[\s\S]*?padding: "6px"/,
    "OpenCode visual card density should remain the style baseline",
  );
  assert.match(
    source.slice(visualRenderStart, visualRenderEnd),
    /renderOpenCodeField[\s\S]*?color: "var\(--text-color-secondary\)"[\s\S]*?fontSize: "12px"/,
    "OpenCode field labels should keep compact secondary styling",
  );
});

type EditorNode = { type: unknown; props: Record<string, any> };

function editorNodes(value: unknown): EditorNode[] {
  if (Array.isArray(value)) return value.flatMap(editorNodes);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as EditorNode;
  return [node, ...editorNodes(node.props.children)];
}

function createOpenCodeListHarness() {
  const source = loadUiSource();
  const start = source.indexOf("selectedOpenCodeProvider =");
  const end = source.indexOf("selectedCodexProvider =", start);
  assert.ok(start >= 0 && end > start);
  const confirmations: Record<string, any>[] = [];
  const jsx = (type: unknown, props: Record<string, any>): EditorNode => ({ type, props });
  const sandbox: Record<string, any> = {
    be: { jsx, jsxs: jsx },
    xn: "Button",
    AH: "DeleteIcon",
    showConfigConfirmation: (options: Record<string, any>) => confirmations.push(options),
    claudeText: (chinese: string) => chinese,
    renderConfigSelect: () => null,
    renderConfigFieldLabel: () => null,
    stripConfigHelpOption: (options: unknown) => options,
    zi: "Input",
    CONFIG_PROVIDER_CARD_WIDTH_PX: 132,
    CONFIG_PROVIDER_CARD_MIN_WIDTH_PX: 114,
    setOpenCodeVisualState: (update: (state: unknown) => unknown) => {
      sandbox.openCodeVisualState = update(sandbox.openCodeVisualState);
    },
  };
  const utils = loadVisualUtils(sandbox);
  sandbox.openCodeVisualState = utils.createState({
    model: "first/main",
    custom: { keep: true },
    provider: {
      first: {
        name: "First",
        models: { main: { name: "Main" }, other: { name: "Other" } },
      },
      second: { name: "Second", models: { main: { name: "Second Main" } } },
    },
  });
  const render = () => vm.runInNewContext(
    `(() => { const ${source.slice(start, end).replace(/,\s*$/, ";")} return renderOpenCodeVisualEditor(); })()`,
    sandbox,
  ) as EditorNode;
  const find = (property: string, value: unknown) => {
    const node = editorNodes(render()).find((candidate) => candidate.props[property] === value);
    assert.ok(node, `Missing ${property}=${value}`);
    return node;
  };
  const clickDelete = (property: string, id: string) => {
    const button = find(property, id);
    assert.equal(button.props.icon.type, "DeleteIcon");
    assert.ok(button.props["aria-label"]);
    let stopped = false;
    button.props.onClick({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true, "row delete must not trigger selection");
    return confirmations[confirmations.length - 1];
  };
  return { state: sandbox, utils, render, find, clickDelete };
}

test("OpenCode provider row deletes its target after confirmation and preserves the current selection", () => {
  const harness = createOpenCodeListHarness();
  const original = JSON.stringify(harness.state.openCodeVisualState);
  const confirmation = harness.clickDelete("data-opencode-delete-provider-id", "second");
  assert.equal(confirmation.title, "删除 Provider");
  assert.match(confirmation.content, /Second 及其全部模型/);
  assert.equal(JSON.stringify(harness.state.openCodeVisualState), original, "opening or cancelling must not delete");
  confirmation.onOk();
  const state = harness.state.openCodeVisualState;
  assert.deepEqual(Array.from(state.providers, (provider: any) => provider.id), ["first"]);
  assert.equal(state.selectedProviderId, "first");
  assert.equal(state.selectedModelId, "main");
  const saved = harness.utils.serializeState(state);
  assert.equal(saved.ok, true);
  assert.equal(saved.config.provider.second, undefined);
  assert.equal(saved.config.provider.first.models.other.name, "Other");
  assert.equal(saved.config.custom.keep, true);
});

test("OpenCode model row deletes an unselected target and keeps other provider models", () => {
  const harness = createOpenCodeListHarness();
  const original = JSON.stringify(harness.state.openCodeVisualState);
  const confirmation = harness.clickDelete("data-opencode-delete-model-id", "other");
  assert.equal(confirmation.title, "删除模型");
  assert.match(confirmation.content, /Other/);
  assert.equal(JSON.stringify(harness.state.openCodeVisualState), original);
  confirmation.onOk();
  const state = harness.state.openCodeVisualState;
  assert.equal(state.selectedProviderId, "first");
  assert.equal(state.selectedModelId, "main");
  assert.deepEqual(Array.from(state.providers[0].models, (model: any) => model.id), ["main"]);
  assert.equal(state.providers[1].models[0].name, "Second Main");
  const saved = harness.utils.serializeState(state);
  assert.equal(saved.ok, true);
  assert.equal(saved.config.provider.first.models.other, undefined);
});

test("OpenCode row deletion retains selected-item fallback, empty states, and existing detail actions", () => {
  const harness = createOpenCodeListHarness();
  harness.clickDelete("data-opencode-delete-model-id", "main").onOk();
  assert.equal(harness.state.openCodeVisualState.selectedModelId, "other");
  harness.find("children", "删除模型").props.onClick({ type: "click" });
  harness.clickDelete("data-opencode-delete-model-id", "other").onOk();
  assert.equal(harness.state.openCodeVisualState.selectedModelId, "");
  harness.find("children", "暂无模型，请新增");
  harness.find("children", "删除 Provider").props.onClick({ type: "click" });
  harness.clickDelete("data-opencode-delete-provider-id", "first").onOk();
  assert.equal(harness.state.openCodeVisualState.selectedProviderId, "second");
  assert.equal(harness.state.openCodeVisualState.selectedModelId, "main");
  harness.clickDelete("data-opencode-delete-provider-id", "second").onOk();
  assert.equal(harness.state.openCodeVisualState.selectedProviderId, "");
  harness.find("children", "暂无 Provider，请新增");
});
