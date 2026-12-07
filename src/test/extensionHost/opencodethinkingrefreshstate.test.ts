import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

import type { CliName, OpenCodeThinkingState } from "../../cli/types";
import type { OpenCodeThinkingCapability } from "../../cli/openCodeModelCapabilities";
import type { OpenCodeCanonicalModelRole } from "../../cli/opencodeconfigmodels";
import type { PromptHistoryStore } from "../../promptHistoryStore";
import type { PanelState } from "../../webview/types";

type OpenCodeThinkingWithDefault = OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant">;

function createDefaultOpenCodeThinkingState(messageKey: OpenCodeThinkingState["messageKey"] = "follow-default"): OpenCodeThinkingWithDefault {
  return {
    providerId: null,
    modelId: null,
    reasoning: "unknown",
    options: [],
    configuredDefaultVariant: null,
    selectedVariant: null,
    status: "unknown",
    source: "fallback",
    disabled: true,
    messageKey,
  };
}

function writeFakeOpenCodeCommand(tempHome: string): string {
  const binDir = path.join(tempHome, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const commandPath = path.join(binDir, "opencode");
  fs.writeFileSync(
    commandPath,
    [
      "#!/bin/sh",
      "if [ \"$1\" = \"--version\" ]; then",
      "  echo opencode-test",
      "  exit 0",
      "fi",
      "if [ \"$1\" = \"models\" ]; then",
      "  exit 1",
      "fi",
      "exit 0",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.chmodSync(commandPath, 0o755);
  return binDir;
}

function writeOpenCodeConfig(tempHome: string, configId: string, content: string): void {
  const configDir = path.join(tempHome, ".opencode", "__config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, `${configId}.json`),
    JSON.stringify({
      id: configId,
      name: "OpenCode Test",
      platform: "opencode",
      createdAt: 1,
      updatedAt: 1,
      content,
      openCodeSkills: [],
    }, null, 2),
    "utf8",
  );
  fs.writeFileSync(path.join(tempHome, ".opencode", "config.json"), content, "utf8");
}

test("publishes fixed OpenCode thinking efforts without using configured variants", async () => {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-opencode-thinking-refresh-"));
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const originalPath = process.env.PATH;
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  process.env.PATH = `${writeFakeOpenCodeCommand(tempHome)}${path.delimiter}${originalPath ?? ""}`;

  try {
    const configId = "config-a";
    const configContent = JSON.stringify({
      model: "myAPI/gpt-5.6-sol",
      small_model: "myAPI/gpt-5.6-luna",
      provider: {
        myAPI: {
          models: {
            "gpt-5.6-sol": {
              name: "gpt-5.6-sol",
              reasoning: true,
              options: { reasoningEffort: "xhigh" },
              variants: {
                xhigh: { reasoningEffort: "xhigh" },
                max: { reasoningEffort: "max" },
                ultra: { reasoningEffort: "ultra" },
              },
            },
            "gpt-5.6-luna": {
              name: "gpt-5.6-luna",
              reasoning: true,
              options: { reasoningEffort: "medium" },
              variants: {
                medium: { reasoningEffort: "medium" },
              },
            },
          },
        },
      },
    });
    writeOpenCodeConfig(tempHome, configId, configContent);

    const {
      createModelSettingsHost,
    } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
    const {
      ensureCliModelStore,
    } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");

    let currentCli: CliName = "opencode";
    let modelStore = ensureCliModelStore();
    let workspaceSettings = {};
    let promptHistoryStore: PromptHistoryStore = { items: [] };
    let openCodeThinkingState = createDefaultOpenCodeThinkingState();
    let openCodeSmallThinkingState = createDefaultOpenCodeThinkingState();
    let openCodeModelsState: PanelState["openCodeModels"] = undefined;
    let openCodeThinkingContextKey = "";
    let openCodeThinkingConfigId: string | null = null;
    let openCodeThinkingExactModels: Record<OpenCodeCanonicalModelRole, string | null> = { main: null, subtask: null };
    let openCodeThinkingRequestId = 0;
    let postCount = 0;
    const getterCalls: string[] = [];
    const setterCalls: string[] = [];
    const refreshPanelSnapshots: Array<{ main: string | null; subtask: string | null; mainVariant: string | null }> = [];
    const modelSelectionStoreState = {
      store: modelStore,
      lastReadError: null,
      lastWriteError: null,
    };
    const configState: PanelState["configState"] = {
      configs: [{ id: configId, name: "OpenCode Test", platform: "opencode" }],
      activeConfigId: configId,
    };

    let host!: ReturnType<typeof createModelSettingsHost>;
    host = createModelSettingsHost({
      getCurrentCli: () => { getterCalls.push("currentCli"); return currentCli; },
      setCurrentCli: (cli) => { setterCalls.push("currentCli"); currentCli = cli; },
      getModelStore: () => { getterCalls.push("modelStore"); return modelStore; },
      setModelStore: (store) => { setterCalls.push("modelStore"); modelStore = store; modelSelectionStoreState.store = store; },
      getWorkspaceSettings: () => { getterCalls.push("workspaceSettings"); return workspaceSettings; },
      setWorkspaceSettings: (settings) => { setterCalls.push("workspaceSettings"); workspaceSettings = settings; },
      getPromptHistoryStore: () => { getterCalls.push("promptHistoryStore"); return promptHistoryStore; },
      setPromptHistoryStore: (store) => { setterCalls.push("promptHistoryStore"); promptHistoryStore = store; },
      getModelSelectionStoreState: () => modelSelectionStoreState,
      getActiveWorkspaceKey: () => { getterCalls.push("activeWorkspaceKey"); return "workspace"; },
      getConfigHeartbeatSnapshot: () => null,
      getOpenCodeThinkingState: () => { getterCalls.push("openCodeThinkingState"); return openCodeThinkingState; },
      setOpenCodeThinkingState: (state) => { setterCalls.push("openCodeThinkingState"); openCodeThinkingState = state; },
      getOpenCodeSmallThinkingState: () => { getterCalls.push("openCodeSmallThinkingState"); return openCodeSmallThinkingState; },
      setOpenCodeSmallThinkingState: (state) => { setterCalls.push("openCodeSmallThinkingState"); openCodeSmallThinkingState = state; },
      getOpenCodeModelsState: () => { getterCalls.push("openCodeModelsState"); return openCodeModelsState; },
      setOpenCodeModelsState: (state) => { setterCalls.push("openCodeModelsState"); openCodeModelsState = state; },
      getOpenCodeThinkingContextKey: () => { getterCalls.push("openCodeThinkingContextKey"); return openCodeThinkingContextKey; },
      setOpenCodeThinkingContextKey: (value) => { setterCalls.push("openCodeThinkingContextKey"); openCodeThinkingContextKey = value; },
      getOpenCodeThinkingConfigId: () => { getterCalls.push("openCodeThinkingConfigId"); return openCodeThinkingConfigId; },
      setOpenCodeThinkingConfigId: (value) => { setterCalls.push("openCodeThinkingConfigId"); openCodeThinkingConfigId = value; },
      getOpenCodeThinkingExactModels: () => { getterCalls.push("openCodeThinkingExactModels"); return openCodeThinkingExactModels; },
      setOpenCodeThinkingExactModels: (value) => { setterCalls.push("openCodeThinkingExactModels"); openCodeThinkingExactModels = value; },
      getOpenCodeThinkingRequestId: () => { getterCalls.push("openCodeThinkingRequestId"); return openCodeThinkingRequestId; },
      setOpenCodeThinkingRequestId: (value) => { setterCalls.push("openCodeThinkingRequestId"); openCodeThinkingRequestId = value; },
      getWorkspacePreferredConfigIdForCli: () => configId,
      resolveModelConfigIdForCli: () => configId,
      postPanelState: async () => {
        postCount += 1;
        refreshPanelSnapshots.push({
          main: host.getOpenCodeThinkingStateForRole("main").modelId,
          subtask: host.getOpenCodeThinkingStateForRole("subtask").modelId,
          mainVariant: host.getOpenCodeVariantForRun("opencode", "myAPI/gpt-5.6-sol", configId, configContent, "main"),
        });
      },
      resolveWorkspaceCwd: () => undefined,
      getExtensionUri: () => ({ fsPath: tempHome }) as any,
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
    getterCalls.length = 0;

    assert.equal(
      host.getOpenCodeVariantForRun("opencode", "myAPI/gpt-5.6-sol", configId, configContent, "main"),
      "medium",
    );
    assert.deepEqual(getterCalls, ["modelStore"], "a model-variant query reads only its model-store dependency");
    getterCalls.length = 0;
    openCodeThinkingState = { ...createDefaultOpenCodeThinkingState(), selectedVariant: "high" };
    assert.equal(host.getOpenCodeThinkingStateForRole("main").selectedVariant, "high", "host methods observe externally replaced state");
    assert.deepEqual(getterCalls, ["openCodeThinkingState"], "a main thinking-state query reads only the main role state");
    getterCalls.length = 0;
    assert.deepEqual(setterCalls, [], "a read-only host operation must not call unrelated dependency setters");

    await Promise.all([
      host.refreshOpenCodeThinkingState(configState),
      host.refreshOpenCodeThinkingState(configState),
    ]);

    assert.deepEqual(openCodeThinkingState.options.map((option) => option.value), [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ]);
    assert.equal(openCodeThinkingState.configuredDefaultVariant, null);
    assert.equal(openCodeThinkingState.selectedVariant, null);
    assert.equal(openCodeThinkingState.disabled, false);
    assert.equal(openCodeThinkingRequestId, 1, "overlapping refreshes commit once without replaying stale snapshots");
    assert.deepEqual(openCodeSmallThinkingState.options.map((option) => option.value), [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ]);
    assert.equal(openCodeThinkingExactModels.main, "myAPI/gpt-5.6-sol");
    assert.equal(openCodeThinkingExactModels.subtask, "myAPI/gpt-5.6-luna");
    assert.deepEqual(refreshPanelSnapshots, [{ main: "gpt-5.6-sol", subtask: "gpt-5.6-luna", mainVariant: "medium" }], "panel reentry sees the fully published main and subtask state");

    const modelStorePath = path.join(tempHome, ".sinitek_cli", "models.json");
    fs.mkdirSync(modelStorePath, { recursive: true });
    modelStore = {
      ...modelStore,
      selectedByConfigId: { ...modelStore.selectedByConfigId, "unrelated-update": "preserved-model" },
    };
    modelSelectionStoreState.store = modelStore;
    const beforeFailedCommit = JSON.parse(JSON.stringify(modelStore));
    assert.equal(host.selectLoopFullstackCli(configId, "grok"), false, "storage failure rejects the model selection commit");
    assert.deepEqual(modelStore, beforeFailedCommit, "model selection rolls back after storage failure");
    assert.deepEqual(modelSelectionStoreState.store, beforeFailedCommit, "host store mirror remains at the previous value");
    assert.equal(modelStore.selectedByConfigId["unrelated-update"], "preserved-model", "rollback preserves unrelated host updates");
    assert.match(String(modelSelectionStoreState.lastWriteError), /EISDIR|directory/i);
    fs.rmSync(modelStorePath, { recursive: true, force: true });
    assert.equal(
      host.getOpenCodeVariantForRun("opencode", "myAPI/gpt-5.6-sol", configId, configContent, "main"),
      "medium",
    );
    host.updateOpenCodeVariantForCurrentSelection("main", "high");
    assert.equal(
      host.getOpenCodeVariantForRun("opencode", "myAPI/gpt-5.6-sol", configId, configContent, "main"),
      "high",
    );
    assert.equal(openCodeThinkingState.selectedVariant, "high");
    assert.ok(postCount > 0);
  } finally {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    if (originalUserProfile === undefined) {
      delete process.env.USERPROFILE;
    } else {
      process.env.USERPROFILE = originalUserProfile;
    }
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});
