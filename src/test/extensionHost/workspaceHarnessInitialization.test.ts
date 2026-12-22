import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { installVscodeMock } from "../vscodeMock";
import type { ModelSettingsHostDeps } from "../../extensionHost/modelSettings";
import type { CliName } from "../../cli/types";

installVscodeMock();

const vscode = require("vscode") as typeof import("vscode");
const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
const { t } = require("../../i18n") as typeof import("../../i18n");
const configService = require("../../config/configService") as typeof import("../../config/configService");
const { isWorkspaceHarnessInstalled } = require("../../workspaceScaffold") as typeof import("../../workspaceScaffold");

function createHarnessHost(
  workspaceRoot?: string,
  getWorkspaceSettings: ModelSettingsHostDeps["getWorkspaceSettings"] = () => ({}),
  currentCli: CliName = "codex",
) {
  let modelStore = ensureCliModelStore();
  const initialThinkingState: ReturnType<ModelSettingsHostDeps["getOpenCodeThinkingState"]> = {
    providerId: null,
    modelId: null,
    reasoning: "unknown",
    options: [],
    configuredDefaultVariant: null,
    selectedVariant: null,
    status: "unknown",
    source: "fallback",
    disabled: true,
    messageKey: "follow-default",
  };
  let thinkingState = initialThinkingState;
  let smallThinkingState = initialThinkingState;
  let openCodeModelsState: import("../../webview/types").PanelState["openCodeModels"];
  let thinkingContextKey = "";
  let thinkingConfigId: string | null = null;
  let exactModels: { main: string | null; subtask: string | null } = { main: null, subtask: null };
  let requestId = 0;
  return createModelSettingsHost({
    getCurrentCli: () => currentCli,
    setCurrentCli: () => undefined,
    getModelStore: () => modelStore,
    setModelStore: (nextStore) => { modelStore = nextStore; },
    getWorkspaceSettings,
    setWorkspaceSettings: () => undefined,
    getPromptHistoryStore: () => ({ items: [] }),
    setPromptHistoryStore: () => undefined,
    getModelSelectionStoreState: () => ({ store: modelStore, lastReadError: null, lastWriteError: null }),
    getActiveWorkspaceKey: () => "workspace",
    getConfigHeartbeatSnapshot: () => null,
    getOpenCodeThinkingState: () => thinkingState,
    setOpenCodeThinkingState: (nextState) => { thinkingState = nextState; },
    getOpenCodeSmallThinkingState: () => smallThinkingState,
    setOpenCodeSmallThinkingState: (nextState) => { smallThinkingState = nextState; },
    getOpenCodeModelsState: () => openCodeModelsState,
    setOpenCodeModelsState: (nextState) => { openCodeModelsState = nextState; },
    getOpenCodeThinkingContextKey: () => thinkingContextKey,
    setOpenCodeThinkingContextKey: (value) => { thinkingContextKey = value; },
    getOpenCodeThinkingConfigId: () => thinkingConfigId,
    setOpenCodeThinkingConfigId: (value) => { thinkingConfigId = value; },
    getOpenCodeThinkingExactModels: () => exactModels,
    setOpenCodeThinkingExactModels: (value) => { exactModels = value; },
    getOpenCodeThinkingRequestId: () => requestId,
    setOpenCodeThinkingRequestId: (value) => { requestId = value; },
    getWorkspacePreferredConfigIdForCli: () => null,
    resolveModelConfigIdForCli: () => null,
    postPanelState: async () => undefined,
    resolveWorkspaceCwd: () => workspaceRoot,
    getExtensionUri: () => vscode.Uri.file(path.resolve(__dirname, "../../..")),
    updateStatusBar: () => undefined,
    getActiveConversationTab: () => null,
    getActiveConversationTabId: () => null,
    getConversationTabById: () => null,
    isTabRunActive: () => false,
    preloadUserMessageForPrompt: (input) => input,
    resolvePromptRunTarget: () => null,
    runPrompt: async () => undefined,
    sanitizeConversationTabRecord: () => null,
    logError: () => undefined,
  });
}

test("dispatch limit host uses task overrides and ignores the retired workspace value", () => {
  let settings: ReturnType<ModelSettingsHostDeps["getWorkspaceSettings"]> = {};
  const host = createHarnessHost(undefined, () => settings);
  const globalValue = host.getGlobalLoopPlusDecisionSubtaskMax();
  assert.equal(host.getEffectiveLoopPlusDecisionSubtaskMax(), globalValue);
  settings = { loopPlusDecisionSubtaskMax: 2 };
  assert.equal(host.getEffectiveLoopPlusDecisionSubtaskMax(), globalValue);
  assert.equal(host.getEffectiveLoopPlusDecisionSubtaskMax({ dispatchLimit: 21 }), 21);
  settings = { loopPlusDecisionSubtaskMax: 14 };
  assert.equal(host.getEffectiveLoopPlusDecisionSubtaskMax(), globalValue);
  assert.equal(host.getEffectiveLoopPlusDecisionSubtaskMax({ dispatchLimit: 30 }), 30);
  settings = {};
  assert.equal(host.getEffectiveLoopPlusDecisionSubtaskMax(), globalValue);
  assert.equal(host.getGlobalLoopPlusDecisionSubtaskMax(), globalValue);
});

for (const scenario of ["confirmed", "cancelled", "no-workspace", "scaffold-error"] as const) {
  test(`workspace harness initialization ${scenario} never starts CodeGraph`, async (context) => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek harness 测试-"));
    context.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
    const terminal = context.mock.method(vscode.window, "createTerminal", () => {
      throw new Error("Harness initialization must not open a CodeGraph terminal");
    });
    const warnings = context.mock.method(vscode.window, "showWarningMessage", async (message: string) => {
      if (scenario !== "cancelled" && message === t("workspaceHarness.confirmInitialize", { workspace: workspaceRoot })) {
        return t("workspaceHarness.confirmInitializeAction");
      }
      return undefined;
    });
    const information = context.mock.method(vscode.window, "showInformationMessage", async () => undefined);
    if (scenario === "scaffold-error") {
      fs.writeFileSync(path.join(workspaceRoot, ".ch"), "not a directory", "utf8");
    }
    const host = createHarnessHost(scenario === "no-workspace" ? undefined : workspaceRoot);

    assert.equal(await host.confirmAndInitializeWorkspaceHarness(), scenario === "confirmed");
    assert.equal(terminal.mock.callCount(), 0);
    assert.equal(host.isCodeGraphInstalling(), false);
    assert.equal(fs.existsSync(path.join(workspaceRoot, ".codegraph")), false);
    assert.equal(fs.existsSync(path.join(workspaceRoot, "AGENTS.md")), scenario === "confirmed");
    if (scenario === "confirmed") {
      for (const entry of [".ch", ".agents", "ARCHITECTURE.md", "CLAUDE.md"]) {
        assert.ok(fs.existsSync(path.join(workspaceRoot, entry)), entry);
      }
      assert.match(fs.readFileSync(path.join(workspaceRoot, ".gitignore"), "utf8"), /^\.codegraph\/$/m);
      assert.equal(information.mock.calls[0].arguments[0], t("workspaceHarness.initStarted"));
      assert.equal(warnings.mock.calls[1].arguments[0], t("workspaceHarness.confirmArchitectureInitialize"));
    } else {
      assert.equal(information.mock.callCount(), 0);
      const lastWarning = warnings.mock.calls.at(-1)?.arguments[0];
      if (scenario === "no-workspace") {
        assert.equal(lastWarning, t("workspaceHarness.noWorkspace"));
      } else if (scenario === "scaffold-error") {
        assert.equal(lastWarning, t("workspaceHarness.initFailed"));
      }
    }
  });
}

test("a previously installed Harness with a missing file can be cancelled and repaired through the host", async (context) => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek harness repair-"));
  context.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
  const agents = path.join(workspaceRoot, "AGENTS.md");
  const readme = path.join(workspaceRoot, ".ch", "docs", "README.md");
  const authoredRules = "# 项目自定义规则\r\n";
  fs.writeFileSync(agents, authoredRules);
  const host = createHarnessHost(workspaceRoot, () => ({ workspaceMemoryEnabled: true }));
  assert.equal(host.ensureActiveWorkspaceHarnessScaffold(), true);
  assert.equal(isWorkspaceHarnessInstalled(workspaceRoot), true);
  const installedRules = fs.readFileSync(agents, "utf8");
  assert.ok(installedRules.startsWith(authoredRules));
  const originalReadme = fs.readFileSync(readme);
  fs.unlinkSync(readme);
  assert.equal(isWorkspaceHarnessInstalled(workspaceRoot), false);

  const confirmLabel = t("workspaceHarness.confirmInitializeAction");
  const confirmPrompt = t("workspaceHarness.confirmInitialize", { workspace: workspaceRoot });
  let confirmed = false;
  const warnings = context.mock.method(vscode.window, "showWarningMessage", async (message: string) =>
    message === confirmPrompt && confirmed ? confirmLabel : undefined);

  assert.equal(await host.confirmAndInitializeWorkspaceHarness(), false);
  assert.deepEqual(warnings.mock.calls[0].arguments, [confirmPrompt, { modal: true }, confirmLabel]);
  assert.equal(fs.existsSync(readme), false);
  assert.equal(fs.readFileSync(agents, "utf8"), installedRules);

  confirmed = true;
  assert.equal(await host.confirmAndInitializeWorkspaceHarness(), true);
  assert.ok(isWorkspaceHarnessInstalled(workspaceRoot));
  assert.deepEqual(fs.readFileSync(readme), originalReadme);
  assert.equal(fs.readFileSync(agents, "utf8"), installedRules);
  assert.equal(fs.existsSync(path.join(workspaceRoot, ".codegraph")), false);
});

test("a pending workspace confirmation does not block an independent model refresh", async (context) => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek harness pending-"));
  context.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
  let finishWarning!: (value: string | undefined) => void;
  const pendingWarning = new Promise<string | undefined>((resolve) => { finishWarning = resolve; });
  context.mock.method(vscode.window, "showWarningMessage", () => pendingWarning);
  let finishConfigRead!: (value: any) => void;
  const pendingConfig = new Promise<any>((resolve) => { finishConfigRead = resolve; });
  context.mock.method(configService, "getCurrentConfig", () => pendingConfig);
  const host = createHarnessHost(workspaceRoot, () => ({}), "opencode");

  const confirmation = host.confirmAndInitializeWorkspaceHarness();
  let modelRefreshFinished = false;
  const modelRefresh = host.refreshOpenCodeThinkingState({ configs: [], activeConfigId: null }).then(() => { modelRefreshFinished = true; });
  await Promise.resolve();
  finishConfigRead({
    id: "refresh-during-confirmation",
    platform: "opencode",
    content: JSON.stringify({
      model: "myAPI/gpt-5.6-sol",
      small_model: "myAPI/gpt-5.6-luna",
      provider: { myAPI: { models: { "gpt-5.6-sol": {}, "gpt-5.6-luna": {} } } },
    }),
  });
  await modelRefresh;
  assert.equal(modelRefreshFinished, true, "model refresh resolves while the workspace modal is still pending");
  assert.equal(host.getOpenCodeThinkingStateForRole("main").modelId, "gpt-5.6-sol");
  assert.equal(host.getOpenCodeThinkingStateForRole("subtask").modelId, "gpt-5.6-luna");
  finishWarning(undefined);
  assert.equal(await confirmation, false, "cancelling the modal leaves workspace initialization cancelled");
});
