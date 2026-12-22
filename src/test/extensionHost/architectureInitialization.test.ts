import assert = require("node:assert/strict");
import test = require("node:test");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { installVscodeMock } from "../vscodeMock";
import type { ModelSettingsHostDeps } from "../../extensionHost/modelSettings";

installVscodeMock();
const vscode = require("vscode") as typeof import("vscode");
const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
const { t } = require("../../i18n") as typeof import("../../i18n");
const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");

function createWorkspace(context: test.TestContext, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek 架构-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents, "utf8");
  }
  return root;
}

function createHost(overrides: Partial<ModelSettingsHostDeps> = {}) {
  return createModelSettingsHost({
    getCurrentCli: () => "codex",
    getModelStore: () => ensureCliModelStore(),
    getWorkspaceSettings: () => ({}),
    getPromptHistoryStore: () => ({ items: [] }),
    getActiveWorkspaceKey: () => "architecture-test",
    getOpenCodeThinkingState: () => undefined,
    getOpenCodeSmallThinkingState: () => undefined,
    getOpenCodeModelsState: () => undefined,
    getOpenCodeThinkingContextKey: () => "",
    getOpenCodeThinkingConfigId: () => null,
    getOpenCodeThinkingExactModels: () => ({ main: null, subtask: null }),
    getOpenCodeThinkingRequestId: () => 0,
    ...overrides,
  } as ModelSettingsHostDeps);
}

const promptFor = (root: string) => createHost().buildArchitectureInitializationModelPrompt(root);

test("uses VS Code extension manifest and declares only existing verification scripts", (context) => {
  const root = createWorkspace(context, {
    "package.json": JSON.stringify({ engines: { vscode: "^1.85.0" }, scripts: { build: "tsc" } }),
    "tsconfig.json": "{}",
    "README.md": "# 项目说明",
    "scripts/tool.py": "# 单独的工具脚本不改变项目类型",
  });
  const prompt = promptFor(root);
  assert.match(prompt, /项目类型线索：TypeScript \/ VS Code 插件/u);
  assert.match(prompt, /engines\.vscode/u);
  assert.match(prompt, /项目文档入口：.*README\.md/u);
  assert.match(prompt, /npm run build/u);
  assert.doesNotMatch(prompt, /npm run test|项目类型线索：多语言项目/u);
  assert.ok(prompt.endsWith(`工作区：${root}`));
});

test("ordinary TypeScript projects use the declared package manager and script", (context) => {
  const root = createWorkspace(context, {
    "package.json": JSON.stringify({
      packageManager: "pnpm@10.0.0",
      devDependencies: { "@types/vscode": "1.85.0" },
      scripts: { test: "node --test" },
    }),
    "tsconfig.json": "{}",
  });
  const prompt = promptFor(root);
  assert.match(prompt, /项目类型线索：TypeScript\n/u);
  assert.match(prompt, /pnpm run test/u);
  assert.doesNotMatch(prompt, /VS Code 插件|npm run build/u);
});

test("bare Python configuration does not imply a test runner or a build command", (context) => {
  const root = createWorkspace(context, { "pyproject.toml": "[project]\nname = 'sample'\nversion = '0.1.0'\n" });
  const prompt = promptFor(root);
  assert.match(prompt, /项目类型线索：Python/u);
  assert.match(prompt, /pyproject\.toml/u);
  assert.match(prompt, /验证入口线索：未知/u);
  assert.doesNotMatch(prompt, /VS Code 插件|npm run build|python -m pytest/u);
});

test("Python pytest configuration is a test entry and project documentation takes precedence", (context) => {
  const root = createWorkspace(context, {
    "pyproject.toml": "[tool.pytest.ini_options]\ntestpaths = ['tests']\n",
    "docs/TESTING.md": "# 验证\n在虚拟环境中运行 pytest。\n",
  });
  const prompt = promptFor(root);
  assert.match(prompt, /项目文档入口：.*docs\/TESTING\.md/u);
  assert.match(prompt, /python -m pytest/u);
  assert.match(prompt, /按项目文档确认命令/u);
  assert.doesNotMatch(prompt, /npm run build/u);
});

test("a standalone Go module uses its own minimal test entry", (context) => {
  const root = createWorkspace(context, { "go.mod": "module example.test/sample\n\ngo 1.22\n" });
  const prompt = promptFor(root);
  assert.match(prompt, /项目类型线索：Go/u);
  assert.match(prompt, /go\.mod/u);
  assert.match(prompt, /go test \.\/\.\.\./u);
  assert.doesNotMatch(prompt, /VS Code 插件|npm run build/u);
});

test("a multilingual workspace identifies each module and scopes its verification", (context) => {
  const root = createWorkspace(context, {
    "apps/界面/package.json": JSON.stringify({ scripts: { build: "tsc" } }),
    "apps/界面/tsconfig.json": "{}",
    "server/go.mod": "module example.test/server\n",
    "worker/pyproject.toml": "[project]\nname = 'worker'\n",
    "node_modules/dependency/package.json": "{}",
  });
  const prompt = promptFor(root);
  assert.match(prompt, /项目类型线索：多语言项目/u);
  assert.match(prompt, /apps\/界面.*TypeScript/u);
  assert.match(prompt, /server.*Go/u);
  assert.match(prompt, /worker.*Python/u);
  assert.match(prompt, /apps\/界面.*npm run build/u);
  assert.match(prompt, /server.*go test/u);
  assert.doesNotMatch(prompt, /node_modules|VS Code 插件/u);
});

test("unrecognized or broken manifests leave project type and verification unknown", (context) => {
  const root = createWorkspace(context, {
    "README.md": "# 未定项目\n",
    "package.json": "{",
    "go.mod/placeholder": "",
  });
  const prompt = promptFor(root);
  assert.match(prompt, /项目类型线索：未知/u);
  assert.match(prompt, /验证入口线索：未知/u);
  assert.match(prompt, /项目文档入口：.*README\.md/u);
  assert.doesNotMatch(prompt, /VS Code 插件|npm run build|go test/u);
});

test("architecture initialization does not dispatch when the user declines confirmation", async (context) => {
  const root = createWorkspace(context, { "go.mod": "module example.test/sample\n" });
  const warning = context.mock.method(vscode.window, "showWarningMessage", async () => undefined);
  const host = createHost({ runPrompt: async () => assert.fail("未确认时不应启动 AI 初始化") });
  await host.maybePromptInitializeArchitectureWithAi(root);
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(warning.mock.calls[0].arguments[0], t("workspaceHarness.confirmArchitectureInitialize"));
  assert.equal(fs.existsSync(path.join(root, "ARCHITECTURE.md")), false);
});

test("after confirmation the current conversation receives a coding prompt with workspace evidence", async (context) => {
  const root = createWorkspace(context, { "go.mod": "module example.test/sample\n" });
  const home = createWorkspace(context, {});
  context.mock.method(os, "homedir", () => home);
  const confirmLabel = t("workspaceHarness.confirmArchitectureInitializeAction");
  const warning = context.mock.method(vscode.window, "showWarningMessage", async () => confirmLabel);
  const settings = { interactiveModeByCli: { codex: "loop" as const } };
  const runPrompt = context.mock.fn<ModelSettingsHostDeps["runPrompt"]>(async () => undefined);
  const host = createHost({
    getWorkspaceSettings: () => settings,
    setWorkspaceSettings: (next) => Object.assign(settings, next),
    setPromptHistoryStore: () => undefined,
    getActiveConversationTab: () => ({ id: "active-tab", cli: "codex" }),
    isTabRunActive: () => false,
    postPanelState: async () => undefined,
    getWorkspacePreferredConfigIdForCli: () => null,
    getConfigHeartbeatSnapshot: () => null,
    resolvePromptRunTarget: () => null,
    runPrompt,
  });
  await host.maybePromptInitializeArchitectureWithAi(root);

  assert.equal(warning.mock.calls[0].arguments[0], t("workspaceHarness.confirmArchitectureInitialize"));
  assert.equal(runPrompt.mock.callCount(), 1);
  const [input, options] = runPrompt.mock.calls[0].arguments;
  assert.equal(options?.targetTabId, "active-tab");
  assert.equal(settings.interactiveModeByCli.codex, "coding");
  assert.equal(input.displayPrompt, "初始化当前工作区 ARCHITECTURE.md");
  assert.match(input.modelPrompt ?? "", /项目类型线索：Go/u);
  assert.doesNotMatch(input.modelPrompt ?? "", /npm run build/u);
});
