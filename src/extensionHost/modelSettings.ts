import * as fs from "node:fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { createHash } from "crypto";
import { parse as parseToml } from "@iarna/toml";
import { getCliCommand, getThinkingMode } from "../cli/config";
import { getCliDisplayName } from "../cli/installer";
import { resolveCliCommand } from "../cli/commandResolution";
import { normalizeThinkingModeForCli } from "../cli/thinkingMode";
import { parseCodexConfigModel } from "../cli/codexConfigModel";
import { createCodeGraphInstallController } from "./codeGraphInstallController";
import { inspectCodeGraphStatus } from "../cli/codegraphStatus";
import { resolveOpenCodeModelForConfig } from "../cli/modelArgs";
import { CLI_LIST, LOOP_PLUS_INTERACTIVE_MODE, type CliName, type InteractiveMode, type OpenCodeThinkingMessageKey, type OpenCodeThinkingState, type ThinkingMode } from "../cli/types";
import { normalizeOpenCodeModelRole, parseOpenCodeConfigModels, toOpenCodeConfigFieldRole, validateOpenCodeModelOverride, type OpenCodeCanonicalModelRole, type OpenCodeModelRoleInput, type ParsedOpenCodeConfigModels } from "../cli/opencodeconfigmodels";
import { type OpenCodeThinkingCapability } from "../cli/openCodeModelCapabilities";
import { isOpenCodeThinkingEffort, normalizeOpenCodeThinkingEffort, OPENCODE_THINKING_EFFORTS } from "../cli/openCodeThinkingEffort";
import * as configService from "../config/configService";
import { parseDshConfigModels, readDshModelWireForRun, type DshConfigModels, type DshReasoningOption } from "../cli/dshConfigModels";
import { parseGrokConfigModels, type GrokConfigModels } from "../cli/grokConfigModels";
import { changeKimiCodeConfigModelList, parseKimiCodeConfigModels, type KimiCodeConfigModels, type KimiCodeModelListChange } from "../config/kimiCodeConfig";
import { getCanonicalConfigContent } from "../config/configprofilenormalization";
import { projectPiLoopModels } from "../config/piConfig";
import { readZcodeConfigModels } from "../config/zcodeConfig";
import { ConfiguredModelRepository } from "../config/configuredModelRepository";
import { LOOP_MAIN_AI_FAILURE_LIMIT } from "../loopMainFailure";
import { resolveLoopPlusDecisionSubtaskMax } from "../loopPlusDecision";
import { resolveEffectiveLoopTaskDispatchLimit } from "../loopPlusDecision";
import { getLongTermMemoryRuntimeDisableReason, isLongTermMemoryRuntimeEnabled, type MemoryRuntimeGateSettings } from "../memory/runtimeGate";
import { resolveWorkspaceMemoryPaths } from "../memory/memoryPaths";
import { ensureWorkspaceHarnessScaffold } from "../workspaceScaffold";
import { createCliModelSelectionStrategies, type CliModelSelectionFeature } from "./cliModelSelectionStrategies";
import { createVibeDelegationCapabilities, createVibeSelection, projectVibeDelegationNativeOptions } from "./vibeDelegationCapabilities";
import { projectVibeModelSelection, projectVibeOpenCodeModelSelection, projectVibeThinkingSelection } from "../webview/viewContentScript/cliModelStrategies";
import type { VibeDelegationCapabilityService } from "../vibeDelegationTypes";
import { isCliEnabled } from "../toolSettings";
import { buildModelState as buildModelSelectionState, deleteCliModelFromStore, ensureCliModelStore as ensureCliModelSelectionStore, getEffectiveCliArgs as getEffectiveCliArgsFromStore, getLoopRoleExplicitModelFromStore, getOpenCodeRoleModelFromStore, getOpenCodeRoleVariantFromStore, getSelectedLoopFullstackCliFromStore, getSelectedLoopFullstackThinkingFromStore, getSelectedLoopSubtaskCliFromStore, getSelectedLoopSubtaskModeFromStore, getSelectedLoopFrontendCliFromStore, selectLoopFrontendCliInStore, selectLoopFullstackCliInStore, selectLoopSubtaskModeInStore, getSelectedLoopThinkingModeFromStore, loadModelStore as loadModelSelectionStore, loopFullstackRoleNeedsSeed, markLoopFullstackRoleSeededInStore, mergeUniqueModelNames, moveCliModelInStore, normalizeCliModelName, readModelStore as readModelSelectionStore, renameCliModelInStore, selectCliModelInStore, selectLoopSubtaskCliInStore, setLoopRoleExplicitModelInStore, setOpenCodeRoleModelInStore, setOpenCodeRoleVariantInStore, setOpenCodeVariantInStore, setSelectedLoopFrontendThinkingInStore, setSelectedLoopFullstackThinkingInStore, setSelectedLoopThinkingModeInStore, writeModelStore as writeModelSelectionStore, type CliModelStore, type LoopPlusConfigRole, type ModelSelectionStoreState } from "../modelSelectionStore";
import type { LoopSubtaskMode } from "../loopPlusSubtaskMode";
import { setPromptHistoryGlobalInStore } from "../promptHistoryStore";
import { isInteractiveMode, isThinkingMode, isLoopTaskBlockedByMainAiFailureLimit as isLoopTaskBlockedByMainAiFailureLimitWithLimit, normalizeVisibleInteractiveMode, resolveLoopTaskSessionId as resolveLoopTaskSessionIdWithDeps, resolvePromptRunTargetSessionId as resolvePromptRunTargetSessionIdWithDeps } from "../promptRunState";
import { buildPromptHistoryState as buildPromptHistoryStateFromStore, clearPromptHistoryStore, cleanupPromptHistoryRetentionAcrossWorkspaces as cleanupPromptHistoryStoreRetentionAcrossWorkspaces, collectWorkspaceKeysForPromptHistoryCleanup as collectWorkspaceKeysForPromptHistoryStoreCleanup, deletePromptHistoryFile as deletePromptHistoryStoreFile, ensurePromptHistoryStore as ensurePromptHistoryStoreState, getPromptHistoryFilePath as getPromptHistoryStoreFilePath, loadPromptHistoryStore as loadPromptHistoryStoreFromStore, readPromptHistoryFile as readPromptHistoryStoreFile, recordPromptHistoryInStore, setPromptHistoryFavoriteInStore, writePromptHistoryFile as writePromptHistoryStoreFile, type PromptHistoryStore } from "../promptHistoryStore";
import { readToolSettings, resolveGlobalAutoCompactContextAfterRun, resolveGlobalHumanInteractionEnabled } from "../toolSettings";
import { t } from "../i18n";
import { logInfo } from "../logger";
import { isTimestampWithinHistoryRetention } from "../historyRetention";
import { loadWorkspaceSettings as loadWorkspaceSettingsFromStore, saveWorkspaceSettings as saveWorkspaceSettingsToStore, trySaveWorkspaceSettings as trySaveWorkspaceSettingsToStore, type ConversationTabRecordForWorkspaceSettings, type SaveWorkspaceSettingsResult, type WorkspaceSettings } from "../workspaceSettingsStore";
import type { PanelState, PromptHistoryItem } from "../webview/types";
import type { ConfigHeartbeatSnapshot } from "../webviewCommandCoordinator";
import type { PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import type { LoopTaskRecord } from "../loopTaskStore";
import { getConversationTabSessionIdForCli, type ConversationTabRecord } from "../sessionTabs";
import { isCliName } from "../panelStateBuilder";
import { isPlainObject, parseJsonObjectText, type JsonObject } from "../shared/jsonObject";
import { resolveDshActivePatchPath, resolveGrokConfigPath, resolveKimiCodeConfigPath } from "../shared/userHomePaths";
import { createKeyedStateOwnershipCoordinator, type StateOwnershipFields } from "./modelSettingsStateOwnership";

export type VibeDelegationTargetIdentity = Readonly<{
  cli: CliName;
  workspaceKey: string;
  configuredCommand: string;
  resolvedCommand: string;
  configId: string;
  profileRevision: string;
}>;

export type VibeDelegationTargetRestriction = {
  target: VibeDelegationTargetIdentity;
  scope: "all-grants";
  /** User-facing reason for the absence of an enforceable launch path. */
  reason: string;
};

export type ModelSettingsHostDeps = {
  getCurrentCli: () => CliName; setCurrentCli: (cli: CliName) => void;
  getModelStore: () => CliModelStore; setModelStore: (store: CliModelStore) => void;
  getWorkspaceSettings: () => WorkspaceSettings; setWorkspaceSettings: (settings: WorkspaceSettings) => void;
  getPromptHistoryStore: () => PromptHistoryStore; setPromptHistoryStore: (store: PromptHistoryStore) => void;
  getModelSelectionStoreState: () => ModelSelectionStoreState;
  getActiveWorkspaceKey: () => string;
  /** Read known restrictions without starting a CLI or preparing a session.
   * Return undefined when support is partial or depends on the parent turn, grant or session.
   */
  readVibeDelegationTargetRestriction?: (target: VibeDelegationTargetIdentity) => VibeDelegationTargetRestriction | undefined;
  getConfigHeartbeatSnapshot: () => ConfigHeartbeatSnapshot | null;
  getOpenCodeThinkingState: () => OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant">; setOpenCodeThinkingState: (state: OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant">) => void;
  getOpenCodeSmallThinkingState: () => OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant">; setOpenCodeSmallThinkingState: (state: OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant">) => void;
  getOpenCodeModelsState: () => PanelState["openCodeModels"]; setOpenCodeModelsState: (state: PanelState["openCodeModels"]) => void;
  getOpenCodeThinkingContextKey: () => string; setOpenCodeThinkingContextKey: (value: string) => void;
  getOpenCodeThinkingConfigId: () => string | null; setOpenCodeThinkingConfigId: (value: string | null) => void;
  getOpenCodeThinkingExactModels: () => Record<OpenCodeCanonicalModelRole, string | null>; setOpenCodeThinkingExactModels: (value: Record<OpenCodeCanonicalModelRole, string | null>) => void;
  getOpenCodeThinkingRequestId: () => number; setOpenCodeThinkingRequestId: (value: number) => void;
  getWorkspacePreferredConfigIdForCli: (cli: CliName) => string | null;
  resolveModelConfigIdForCli: (cli: CliName, configState: PanelState["configState"]) => string | null;
  postPanelState: () => Promise<void>;
  resolveWorkspaceCwd: () => string | undefined;
  getExtensionUri: () => vscode.Uri;
  updateStatusBar: () => void;
  getActiveConversationTab: () => { id: string; cli: CliName } | null;
  getActiveConversationTabId: () => string | null;
  getConversationTabById: (tabId: string) => ConversationTabRecord | null;
  isTabRunActive: (tabId: string | null) => boolean;
  preloadUserMessageForPrompt: (input: PromptRunInput, target: PromptRunTarget) => PromptRunInput;
  resolvePromptRunTarget: (tabId: string | null) => PromptRunTarget | null;
  runPrompt: (input: PromptRunInput, options?: { targetTabId?: string | null }) => Promise<void>;
  sanitizeConversationTabRecord: (value: unknown) => ConversationTabRecordForWorkspaceSettings | null;
  logError: (event: string, payload?: unknown) => Promise<void> | void;
};

type ConfiguredModelPanelProvider = {
  cli: "grok" | "kimi-code" | "zcode" | "dsh";
  getConfig: (configId: string | null) => Pick<GrokConfigModels, "labels" | "error"> | undefined;
  managed: boolean;
};

type ConfiguredModelPanelProjection = {
  options: string[];
  labels: Record<string, string>;
  managed: string[];
  selected: string | null;
  loopOptions: { main: string[]; subtask: string[] };
  selectedLoop: { main: string | null; subtask: string | null };
};

function projectConfiguredModelPanel(
  models: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  managed: boolean,
  selected: string | null,
  main: string | null,
  subtask: string | null,
): ConfiguredModelPanelProjection {
  return {
    options: [...models],
    labels: { ...labels },
    managed: managed ? [...models] : [],
    selected,
    loopOptions: { main: [...models], subtask: [...models] },
    selectedLoop: { main, subtask },
  };
}

type ArchitectureProjectEvidence = {
  family: "Node.js" | "Python" | "Go";
  type: string;
  files: string[];
  verification?: string;
};

const ARCHITECTURE_PACKAGE_MANAGERS = [
  { name: "npm", lockfiles: ["package-lock.json", "npm-shrinkwrap.json"] },
  { name: "pnpm", lockfiles: ["pnpm-lock.yaml"] },
  { name: "yarn", lockfiles: ["yarn.lock"] },
  { name: "bun", lockfiles: ["bun.lock", "bun.lockb"] },
];
const ARCHITECTURE_MODULE_CONTAINERS = new Set(["apps", "packages", "services"]);
const ARCHITECTURE_IGNORED_DIRECTORIES = new Set([
  "node_modules", "vendor", "dist", "build", "out", "venv", "docs", "examples", "test", "tests", "fixtures",
]);

function readArchitectureDirectory(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

function readArchitectureManifest(
  directory: string,
  file: string,
  parse: (text: string) => JsonObject,
): JsonObject | undefined {
  try {
    const text = fs.readFileSync(path.join(directory, file), "utf8").replace(/^\uFEFF/u, "");
    return text.trim() ? parse(text) : undefined;
  } catch {
    return undefined;
  }
}

function resolveArchitecturePackageManager(manifest: JsonObject | undefined, files: ReadonlySet<string>) {
  const declared = manifest?.packageManager;
  if (typeof declared === "string" && declared.trim()) {
    return ARCHITECTURE_PACKAGE_MANAGERS.find(({ name }) => declared.startsWith(`${name}@`))?.name ?? null;
  }
  const managers = ARCHITECTURE_PACKAGE_MANAGERS.filter(({ lockfiles }) => lockfiles.some((file) => files.has(file)));
  return managers.length > 1 ? null : managers[0]?.name;
}

function inspectArchitectureProject(
  directory: string,
  files: ReadonlySet<string>,
  workspacePackageManager?: string | null,
) {
  const projects: ArchitectureProjectEvidence[] = [];
  const packageJson = files.has("package.json")
    ? readArchitectureManifest(directory, "package.json", (text) => parseJsonObjectText(text, { mode: "strict" }))
    : undefined;
  const packageManager = resolveArchitecturePackageManager(packageJson, files);
  const tsconfig = files.has("tsconfig.json") ? "tsconfig.json"
    : [...files].sort().find((file) => /^tsconfig\.[\w.-]+\.json$/u.test(file));
  if (packageJson || tsconfig) {
    const engines = packageJson?.engines;
    const isExtension = isPlainObject(engines) && typeof engines.vscode === "string" && Boolean(engines.vscode.trim());
    const packageType = tsconfig ? "TypeScript" : "Node.js 工具链";
    const scripts = packageJson?.scripts;
    const script = isPlainObject(scripts)
      ? ["build", "test", "typecheck", "check", "lint", "compile"].find((name) =>
        typeof scripts[name] === "string" && scripts[name].trim().length > 0)
      : undefined;
    const manager = packageManager === undefined ? workspacePackageManager : packageManager;
    projects.push({
      family: "Node.js",
      type: isExtension ? (tsconfig ? "TypeScript / VS Code 插件" : "VS Code 插件") : packageType,
      files: [
        ...(packageJson ? [isExtension ? "`package.json` 的 `engines.vscode`" : "`package.json`"] : []),
        ...(tsconfig ? [`\`${tsconfig}\``] : []),
      ],
      verification: script && (manager === null
        ? `查阅 \`package.json\` 的 \`${script}\` 脚本并确认包管理器`
        : `\`${manager ?? "npm"} run ${script}\`（\`package.json\`）`),
    });
  }

  const pythonFiles = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "pytest.ini"]
    .filter((file) => files.has(file));
  if (pythonFiles.length > 0) {
    const pyproject = files.has("pyproject.toml")
      ? readArchitectureManifest(directory, "pyproject.toml", parseToml)
      : undefined;
    const tools = pyproject?.tool;
    const pytestConfig = files.has("pytest.ini") ? "pytest.ini"
      : isPlainObject(tools) && isPlainObject(tools.pytest) && isPlainObject(tools.pytest.ini_options)
        ? "pyproject.toml"
        : undefined;
    projects.push({
      family: "Python",
      type: "Python",
      files: pythonFiles.map((file) => `\`${file}\``),
      verification: pytestConfig && `\`python -m pytest\`（\`${pytestConfig}\`）`,
    });
  }

  const goFiles = ["go.mod", "go.work"].filter((file) => files.has(file));
  if (goFiles.length > 0) {
    projects.push({
      family: "Go",
      type: "Go",
      files: goFiles.map((file) => `\`${file}\``),
      verification: files.has("go.mod") ? "`go test ./...`（`go.mod`）" : undefined,
    });
  }
  return { projects, packageManager };
}

function buildArchitectureProjectEvidence(workspaceRoot: string): string[] {
  const rootEntries = readArchitectureDirectory(workspaceRoot);
  const moduleDirectories = (entries: fs.Dirent[]) => entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !ARCHITECTURE_IGNORED_DIRECTORIES.has(entry.name))
    .map((entry) => entry.name).sort();
  const modules = moduleDirectories(rootEntries).flatMap((name) =>
    ARCHITECTURE_MODULE_CONTAINERS.has(name)
      ? [name, ...moduleDirectories(readArchitectureDirectory(path.join(workspaceRoot, name))).map((child) => `${name}/${child}`)]
      : [name]);
  const projectTypes = new Set<string>();
  const families = new Set<ArchitectureProjectEvidence["family"]>();
  const projectLines: string[] = [];
  const verificationLines: string[] = [];
  const documents: string[] = [];
  let workspacePackageManager: string | null | undefined;
  let hasVerification = false;
  for (const location of [".", ...modules]) {
    const directory = path.join(workspaceRoot, location);
    const entries = location === "." ? rootEntries : readArchitectureDirectory(directory);
    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    const { projects, packageManager } = inspectArchitectureProject(directory, files, workspacePackageManager);
    if (location === ".") {
      workspacePackageManager = packageManager;
    } else if (projects.length === 0) {
      continue;
    }

    for (const project of projects) {
      families.add(project.family);
      projectTypes.add(project.type);
      projectLines.push(`- \`${location}\`：${project.type}（${project.files.join("、")}）`);
      hasVerification ||= Boolean(project.verification);
      verificationLines.push(`- \`${location}\`：${project.type}，${project.verification ?? "验证入口未知"}`);
    }

    const docs = ["docs", ".ch/docs"].flatMap((docDirectory) => readArchitectureDirectory(path.join(directory, docDirectory))
      .filter((entry) => entry.isFile()).map((entry) => `${docDirectory}/${entry.name}`));
    for (const file of [...files, ...docs].sort()) {
      if (!/^(?:README|CONTRIBUTING|TESTING)(?:\.(?:md|rst|txt))?$/iu.test(path.posix.basename(file))) {
        continue;
      }
      documents.push(`\`${location === "." ? file : `${location}/${file}`}\``);
    }
  }
  const projectType = families.size > 1 ? "多语言项目" : ([...projectTypes].join("、") || "未知");
  return [
    `项目类型线索：${projectType}`,
    ...projectLines,
    `项目文档入口：${documents.length ? documents.join("、") : "未发现常见入口"}`,
    hasVerification ? "验证入口线索：" : "验证入口线索：未知",
    ...(hasVerification ? verificationLines : []),
  ];
}

export function createModelSettingsHost(deps: ModelSettingsHostDeps) {
const DATA_DIR = path.join(os.homedir(), ".sinitek_cli");
const WORKSPACE_SETTINGS_DIR = path.join(DATA_DIR, "workspace-settings");
const PROMPT_HISTORY_DIR = path.join(DATA_DIR, "prompt-history");
const MODEL_STORE_FILE = path.join(DATA_DIR, "models.json");
const LEGACY_PROMPT_HISTORY_FILE = path.join(DATA_DIR, "prompt-history.json");
const DEFAULT_MODEL_STORE_KEY = "__default__";
const WORKSPACE_KEY_FALLBACK = "no-workspace";
const PROMPT_HISTORY_LIMIT = 200;
const ARCHITECTURE_INITIALIZATION_DISPLAY_PROMPT = "初始化当前工作区 ARCHITECTURE.md";
const configuredModels = new ConfiguredModelRepository({
  getCurrentConfig: (cli) => configService.getCurrentConfig(cli),
  getConfigById: (cli, configId) => configService.getConfigById(cli, configId),
  readGrokConfigText: () => configService.readGrokConfigText(),
  readPiProfileModelConfig: (configId) => configService.readPiProfileModelConfig(configId),
}, (event, payload) => logError(event, payload));
let loadedConfigStates: {
  workspaceKey: string;
  states: NonNullable<PanelState["configStateByCli"]>;
  preferredIds: Partial<Record<CliName, string | null>>;
} | null = null;
const cliModelSelectionStrategies = createCliModelSelectionStrategies({
  getPiLoopModels: (configId) => configuredModels.getPiLoopModels(configId),
  getCodexConfigModel(configId) {
    return configuredModels.getCodexConfigModel(configId);
  },
  getGrokConfigModels(configId) {
    return configuredModels.getGrokConfigModels(configId);
  },
  resolveDefaultGrokStoreKey() {
    return `grok:${resolveGrokConfigPath()}`;
  },
  getDshConfigModels(configId) {
    return configuredModels.getDshConfigModels(configId);
  },
  resolveDefaultDshStoreKey() {
    return `dsh:${resolveDshActivePatchPath()}`;
  },
  getKimiCodeConfigModels(configId) {
    return configuredModels.getKimiCodeConfigModels(configId);
  },
  resolveDefaultKimiCodeStoreKey() {
    return `kimi-code:${resolveKimiCodeConfigPath()}`;
  },
  getZcodeConfigModels(configId) {
    return configuredModels.getZcodeConfigModels(configId);
  },
  resolveDefaultZcodeStoreKey() {
    return "zcode:provider_config.json";
  },
});
let currentCli = deps.getCurrentCli();
let modelStore = deps.getModelStore();
let workspaceSettings = deps.getWorkspaceSettings();
let promptHistoryStore = deps.getPromptHistoryStore();
let openCodeThinkingState = deps.getOpenCodeThinkingState();
let openCodeSmallThinkingState = deps.getOpenCodeSmallThinkingState();
let openCodeModelsState = deps.getOpenCodeModelsState();
let openCodeThinkingContextKey = deps.getOpenCodeThinkingContextKey();
let openCodeThinkingConfigId = deps.getOpenCodeThinkingConfigId();
let openCodeThinkingExactModels = deps.getOpenCodeThinkingExactModels();
let openCodeThinkingRequestId = deps.getOpenCodeThinkingRequestId();
let activeWorkspaceKey = deps.getActiveWorkspaceKey();
const postPanelState = deps.postPanelState;
const resolveWorkspaceCwd = deps.resolveWorkspaceCwd;
const getConversationTabById = deps.getConversationTabById;
const updateStatusBar = deps.updateStatusBar;
const getActiveConversationTab = deps.getActiveConversationTab;
const getActiveConversationTabId = deps.getActiveConversationTabId;
const isTabRunActive = deps.isTabRunActive;
const preloadUserMessageForPrompt = deps.preloadUserMessageForPrompt;
const resolvePromptRunTarget = deps.resolvePromptRunTarget;
const runPrompt = deps.runPrompt;
const sanitizeConversationTabRecord = deps.sanitizeConversationTabRecord;
const logError = deps.logError;
type HostState = {
  currentCli: CliName;
  modelStore: CliModelStore;
  workspaceSettings: WorkspaceSettings;
  promptHistoryStore: PromptHistoryStore;
  openCodeThinkingState: ModelSettingsHostDeps["getOpenCodeThinkingState"] extends () => infer T ? T : never;
  openCodeSmallThinkingState: ModelSettingsHostDeps["getOpenCodeSmallThinkingState"] extends () => infer T ? T : never;
  openCodeModelsState: PanelState["openCodeModels"];
  openCodeThinkingContextKey: string;
  openCodeThinkingConfigId: string | null;
  openCodeThinkingExactModels: Record<OpenCodeCanonicalModelRole, string | null>;
  openCodeThinkingRequestId: number;
  activeWorkspaceKey: string;
};

type HostStateKey = keyof HostState & string;
const hostStateFields: StateOwnershipFields<HostState, HostStateKey> = {
  currentCli: { read: deps.getCurrentCli, write: deps.setCurrentCli, adopt: (_external, cloneOperationValue) => { currentCli = cloneOperationValue(); } },
  modelStore: {
    read: deps.getModelStore,
    write: deps.setModelStore,
    // Model selection helpers retain nested option/config references. Keep the host-owned store as the operation input.
    adopt: (external) => { modelStore = external; },
  },
  workspaceSettings: { read: deps.getWorkspaceSettings, write: deps.setWorkspaceSettings, adopt: (_external, cloneOperationValue) => { workspaceSettings = cloneOperationValue(); } },
  promptHistoryStore: { read: deps.getPromptHistoryStore, write: deps.setPromptHistoryStore, adopt: (_external, cloneOperationValue) => { promptHistoryStore = cloneOperationValue(); } },
  openCodeThinkingState: { read: deps.getOpenCodeThinkingState, write: deps.setOpenCodeThinkingState, adopt: (_external, cloneOperationValue) => { openCodeThinkingState = cloneOperationValue(); } },
  openCodeSmallThinkingState: { read: deps.getOpenCodeSmallThinkingState, write: deps.setOpenCodeSmallThinkingState, adopt: (_external, cloneOperationValue) => { openCodeSmallThinkingState = cloneOperationValue(); } },
  openCodeModelsState: { read: deps.getOpenCodeModelsState, write: deps.setOpenCodeModelsState, adopt: (_external, cloneOperationValue) => { openCodeModelsState = cloneOperationValue(); } },
  openCodeThinkingContextKey: { read: deps.getOpenCodeThinkingContextKey, write: deps.setOpenCodeThinkingContextKey, adopt: (_external, cloneOperationValue) => { openCodeThinkingContextKey = cloneOperationValue(); } },
  openCodeThinkingConfigId: { read: deps.getOpenCodeThinkingConfigId, write: deps.setOpenCodeThinkingConfigId, adopt: (_external, cloneOperationValue) => { openCodeThinkingConfigId = cloneOperationValue(); } },
  openCodeThinkingExactModels: { read: deps.getOpenCodeThinkingExactModels, write: deps.setOpenCodeThinkingExactModels, adopt: (_external, cloneOperationValue) => { openCodeThinkingExactModels = cloneOperationValue(); } },
  openCodeThinkingRequestId: { read: deps.getOpenCodeThinkingRequestId, write: deps.setOpenCodeThinkingRequestId, adopt: (_external, cloneOperationValue) => { openCodeThinkingRequestId = cloneOperationValue(); } },
  activeWorkspaceKey: { read: deps.getActiveWorkspaceKey, adopt: (_external, cloneOperationValue) => { activeWorkspaceKey = cloneOperationValue(); } },
};
const stateOwnership = createKeyedStateOwnershipCoordinator({
  fields: hostStateFields,
  getOwnedState: () => ({
    currentCli, modelStore, workspaceSettings, promptHistoryStore, openCodeThinkingState, openCodeSmallThinkingState,
    openCodeModelsState, openCodeThinkingContextKey, openCodeThinkingConfigId, openCodeThinkingExactModels,
    openCodeThinkingRequestId, activeWorkspaceKey,
  }),
});
const wrap = stateOwnership.wrap;

function buildDefaultOpenCodeThinkingState(
  messageKey: OpenCodeThinkingMessageKey = "follow-default",
  exactModel: string | null = null
): OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant"> {
  const separatorIndex = exactModel?.indexOf("/") ?? -1;
  return {
    providerId: separatorIndex > 0 ? exactModel!.slice(0, separatorIndex) : null,
    modelId: separatorIndex > 0 ? exactModel!.slice(separatorIndex + 1) : null,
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

function getOpenCodeThinkingStateForRole(
  role: OpenCodeModelRoleInput
): OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant"> {
  return normalizeOpenCodeModelRole(role) === "subtask" ? openCodeSmallThinkingState : openCodeThinkingState;
}

function setOpenCodeThinkingStateForRole(
  role: OpenCodeModelRoleInput,
  state: OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant">
): void {
  if (normalizeOpenCodeModelRole(role) === "subtask") {
    openCodeSmallThinkingState = state;
    return;
  }
  openCodeThinkingState = state;
}

function persistOpenCodeVariant(
  configId: string | null,
  exactModel: string | null,
  role: OpenCodeModelRoleInput,
  variant: string | null
): void {
  const normalizedRole = normalizeOpenCodeModelRole(role);
  let nextStore = setOpenCodeRoleVariantInStore(modelStore, configId, exactModel, normalizedRole, variant);
  if (normalizedRole === "main") {
    nextStore = setOpenCodeVariantInStore(nextStore, configId, exactModel, variant);
  }
  if (nextStore === modelStore) {
    return;
  }
  modelStore = nextStore;
  writeModelStore(modelStore);
}

function updateOpenCodeVariantForCurrentSelection(role: OpenCodeModelRoleInput, value: string | null): void {
  const normalizedRole = normalizeOpenCodeModelRole(role);
  if (currentCli !== "opencode" || !openCodeThinkingConfigId) {
    return;
  }
  const exactModel = openCodeThinkingExactModels[normalizedRole];
  if (!exactModel) {
    return;
  }
  const currentState = getOpenCodeThinkingStateForRole(normalizedRole);
  const trimmedValue = typeof value === "string" ? value.trim() : "";
  const nextVariant = isOpenCodeThinkingEffort(trimmedValue) ? trimmedValue : null;
  persistOpenCodeVariant(openCodeThinkingConfigId, exactModel, normalizedRole, nextVariant);
  setOpenCodeThinkingStateForRole(normalizedRole, {
    ...currentState,
    selectedVariant: nextVariant,
  });
}

function updateOpenCodeVariantForConfig(
  role: OpenCodeModelRoleInput,
  value: string | null,
  configId: string | null,
  model: string | null,
): void {
  const normalizedRole = normalizeOpenCodeModelRole(role);
  const exactModel = normalizeCliModelName(model);
  if (!configId || !exactModel) {
    return;
  }
  const trimmedValue = typeof value === "string" ? value.trim() : "";
  const nextVariant = isOpenCodeThinkingEffort(trimmedValue) ? trimmedValue : null;
  persistOpenCodeVariant(configId, exactModel, normalizedRole, nextVariant);
}

type ResolvedOpenCodeRoleModels = {
  main: string | null;
  subtask: string | null;
  fallback: Partial<Record<OpenCodeCanonicalModelRole, string>>;
};

function shouldClearOpenCodeRoleOverrideMirroringOppositeDefault(
  parsed: ParsedOpenCodeConfigModels,
  role: OpenCodeCanonicalModelRole,
  override: string
): boolean {
  const mainRef = normalizeCliModelName(parsed.mainModelRef);
  const subtaskRef = normalizeCliModelName(parsed.subtaskModelRef);
  if (!mainRef || !subtaskRef || mainRef === subtaskRef) {
    return false;
  }
  return role === "main"
    ? override === subtaskRef
    : override === mainRef;
}

function resolveOpenCodeRoleModelsForConfig(
  configId: string | null,
  configContent: string
): ResolvedOpenCodeRoleModels {
  const parsed = parseOpenCodeConfigModels(configContent);
  const issues = [...parsed.issues];
  let nextStore = modelStore;

  if (configId) {
    const legacyMain = normalizeCliModelName(modelStore.selectedByConfigId?.[configId]);
    const legacyLoopMain = normalizeCliModelName(modelStore.selectedLoopByConfigId?.[configId]?.main);
    const legacyLoopSubtask = normalizeCliModelName(modelStore.selectedLoopByConfigId?.[configId]?.subtask);
    const storedMain = getOpenCodeRoleModelFromStore(modelStore, configId, "main");
    const storedSubtask = getOpenCodeRoleModelFromStore(modelStore, configId, "subtask");
    if (!storedMain) {
      const legacyCandidate = legacyLoopMain ?? legacyMain;
      if (legacyCandidate) {
        const legacyValidation = validateOpenCodeModelOverride(parsed, "main", legacyCandidate);
        if (legacyValidation.ok && legacyValidation.modelRef) {
          nextStore = setOpenCodeRoleModelInStore(nextStore, configId, "main", legacyValidation.modelRef);
        }
      }
    }
    if (!storedSubtask && legacyLoopSubtask) {
      const legacyValidation = validateOpenCodeModelOverride(parsed, "subtask", legacyLoopSubtask);
      if (legacyValidation.ok && legacyValidation.modelRef) {
        nextStore = setOpenCodeRoleModelInStore(nextStore, configId, "subtask", legacyValidation.modelRef);
      }
    }
    if (
      modelStore.selectedByConfigId?.[configId]
      || modelStore.optionsByConfigId?.[configId]
      || modelStore.selectedLoopByConfigId?.[configId]
      || modelStore.loopRolesByConfigId?.[configId]
    ) {
      nextStore = ensureCliModelSelectionStore(nextStore);
      delete nextStore.selectedByConfigId[configId];
      delete nextStore.optionsByConfigId[configId];
      delete nextStore.selectedLoopByConfigId[configId];
      delete nextStore.loopRolesByConfigId[configId];
    }
  }

  const resolveRole = (role: OpenCodeCanonicalModelRole): string | null => {
    const override = getOpenCodeRoleModelFromStore(nextStore, configId, role);
    if (override) {
      if (shouldClearOpenCodeRoleOverrideMirroringOppositeDefault(parsed, role, override)) {
        nextStore = setOpenCodeRoleModelInStore(nextStore, configId, role, null);
        return role === "main"
          ? parsed.mainModel?.ref ?? null
          : parsed.subtaskModel?.ref ?? null;
      }
      const validation = validateOpenCodeModelOverride(parsed, role, override);
      if (validation.ok && validation.modelRef) {
        return validation.modelRef;
      }
      if (validation.issue) {
        issues.push(validation.issue);
      }
      nextStore = setOpenCodeRoleModelInStore(nextStore, configId, role, null);
    }
    return role === "main"
      ? parsed.mainModel?.ref ?? null
      : parsed.subtaskModel?.ref ?? null;
  };

  const main = resolveRole("main");
  const configuredSubtask = resolveRole("subtask");
  const fallback: Partial<Record<OpenCodeCanonicalModelRole, string>> = {};
  const subtask = configuredSubtask ?? main;
  if (!configuredSubtask && main) {
    fallback.subtask = "subtask model missing; using main model";
  }
  if (nextStore !== modelStore) {
    modelStore = nextStore;
    writeModelStore(modelStore);
  }
  openCodeModelsState = {
    models: parsed.candidates.map((candidate) => ({
      ref: candidate.ref,
      label: candidate.label,
      providerId: candidate.providerId,
      modelId: candidate.modelId,
    })),
    configPrimaryRef: parsed.mainModelRef,
    configSmallRef: parsed.subtaskModelRef,
    selectedPrimaryRef: main,
    selectedSmallRef: subtask,
    issues: issues.map((issue) => ({
      ...(issue.role ? { role: toOpenCodeConfigFieldRole(issue.role) } : {}),
      code: issue.code,
      messageKey: `opencodeModels.issue.${issue.code}`,
    })),
  };
  return { main, subtask, fallback };
}

const OPENCODE_STANDARD_THINKING_OPTIONS = OPENCODE_THINKING_EFFORTS.map((value) => ({
  value,
  label: value,
  source: "resolved-cli" as const,
}));

function buildStandardOpenCodeThinkingState(
  exactModel: string | null,
  selectedVariant: string | null,
): OpenCodeThinkingState & Pick<OpenCodeThinkingCapability, "configuredDefaultVariant"> {
  const separatorIndex = exactModel?.indexOf("/") ?? -1;
  const normalizedSelection = isOpenCodeThinkingEffort(selectedVariant) ? selectedVariant.trim() : null;
  return {
    providerId: separatorIndex > 0 ? exactModel!.slice(0, separatorIndex) : null,
    modelId: separatorIndex > 0 ? exactModel!.slice(separatorIndex + 1) : null,
    reasoning: "unknown",
    options: exactModel ? [...OPENCODE_STANDARD_THINKING_OPTIONS] : [],
    configuredDefaultVariant: null,
    selectedVariant: normalizedSelection,
    status: exactModel ? "ready" : "unknown",
    source: "fallback",
    disabled: !exactModel,
    messageKey: exactModel ? undefined : "select-model",
  };
}

async function readOpenCodeModelConfig(configId: string | null) {
  return configId
    ? configService.getConfigById("opencode", configId)
    : configService.getCurrentConfig("opencode");
}

function applyOpenCodeThinkingState(
  selectedCli: CliName,
  configId: string | null,
  configContent: string,
): boolean {
  if (selectedCli !== "opencode") {
    openCodeThinkingRequestId += 1;
    openCodeThinkingContextKey = `inactive:${selectedCli}`;
    openCodeThinkingConfigId = null;
    openCodeThinkingExactModels = { main: null, subtask: null };
    openCodeThinkingState = buildDefaultOpenCodeThinkingState();
    openCodeSmallThinkingState = buildDefaultOpenCodeThinkingState();
    openCodeModelsState = undefined;
    return false;
  }

  const roleModels = resolveOpenCodeRoleModelsForConfig(configId, configContent);
  const command = getCliCommand("opencode");
  const configHash = createHash("sha256").update(configContent).digest("hex");
  const contextKey = [
    command,
    configId ?? "current",
    configHash,
    roleModels.main ?? "",
    roleModels.subtask ?? "",
  ].join("\u0000");
  if (contextKey === openCodeThinkingContextKey) {
    return false;
  }

  openCodeThinkingContextKey = contextKey;
  openCodeThinkingConfigId = configId;
  openCodeThinkingExactModels = {
    main: roleModels.main,
    subtask: roleModels.subtask,
  };
  openCodeThinkingRequestId += 1;
  const refreshRoleThinking = (role: OpenCodeCanonicalModelRole, exactModel: string | null): void => {
    const persistedVariant = exactModel
      ? getOpenCodeRoleVariantFromStore(modelStore, configId, exactModel, role)
      : null;
    const selectedVariant = isOpenCodeThinkingEffort(persistedVariant) ? persistedVariant.trim() : null;
    if (exactModel && persistedVariant && !selectedVariant) {
      persistOpenCodeVariant(configId, exactModel, role, null);
    }
    setOpenCodeThinkingStateForRole(role, buildStandardOpenCodeThinkingState(exactModel, selectedVariant));
  };
  refreshRoleThinking("main", roleModels.main);
  refreshRoleThinking("subtask", roleModels.subtask);
  return true;
}

const commitOpenCodeThinkingState = wrap(applyOpenCodeThinkingState, [
  "modelStore", "openCodeThinkingState", "openCodeSmallThinkingState", "openCodeModelsState",
  "openCodeThinkingContextKey", "openCodeThinkingConfigId", "openCodeThinkingExactModels", "openCodeThinkingRequestId",
]);

async function refreshOpenCodeThinkingState(configState: PanelState["configState"]): Promise<void> {
  const cli = deps.getCurrentCli();
  const workspaceKey = deps.getActiveWorkspaceKey();
  const configId = configState.activeConfigId;
  const config = cli === "opencode" ? await readOpenCodeModelConfig(configId) : null;
  if (cli === deps.getCurrentCli() && workspaceKey === deps.getActiveWorkspaceKey()
      && commitOpenCodeThinkingState(cli, configId, config?.content ?? "{}")) {
    void postPanelState();
  }
}

function getOpenCodeVariantForRun(
  cli: CliName,
  model: string | null | undefined,
  configId: string | null,
  configContent: string | null | undefined,
  role: OpenCodeModelRoleInput = "main"
): string | null {
  const normalizedRole = normalizeOpenCodeModelRole(role);
  if (cli !== "opencode") {
    return null;
  }
  const resolution = resolveOpenCodeModelForConfig(model, configContent);
  const exactModel = resolution.error ? null : resolution.model;
  if (!exactModel) {
    return null;
  }
  const storedVariant = configId
    ? getOpenCodeRoleVariantFromStore(modelStore, configId, exactModel, normalizedRole)
    : null;
  return normalizeOpenCodeThinkingEffort(storedVariant);
}

function resolvePromptRunTargetSessionId(target: PromptRunTarget): string | null {
  return resolvePromptRunTargetSessionIdWithDeps(target, (candidate) => {
    const tab = getConversationTabById(candidate.tabId);
    return tab ? getConversationTabSessionIdForCli(tab, candidate.cli) : null;
  });
}

function resolveLoopTaskSessionId(target: PromptRunTarget): string | null {
  return resolveLoopTaskSessionIdWithDeps(target, (candidate) => {
    const tab = getConversationTabById(candidate.tabId);
    return tab ? getConversationTabSessionIdForCli(tab, candidate.cli) : null;
  });
}

function isLoopTaskBlockedByMainAiFailureLimit(
  task: Pick<LoopTaskRecord, "mainAiFailureCount" | "mainAiFailureLimitReached">
    & Partial<Pick<LoopTaskRecord, "schedulingMode">>,
): boolean {
  if (task.schedulingMode === "event_driven") return false;
  return isLoopTaskBlockedByMainAiFailureLimitWithLimit(task, LOOP_MAIN_AI_FAILURE_LIMIT);
}

function getWorkspaceThinkingMode(cli: CliName, settings = workspaceSettings): ThinkingMode {
  if (settings.thinkingMode && isThinkingMode(settings.thinkingMode)) {
    return normalizeThinkingModeForCli(cli, settings.thinkingMode);
  }
  return getThinkingMode(cli);
}

function getCliModelThinkingKey(model: string | null): string {
  return normalizeCliModelName(model) ?? DEFAULT_MODEL_STORE_KEY;
}

function getStoredCliModelThinkingMode(cli: CliName, model: string | null, store = modelStore): ThinkingMode | null {
  const cliThinking = store?.thinkingByCliAndModel?.[cli];
  if (!cliThinking || typeof cliThinking !== "object") {
    return null;
  }
  const stored = cliThinking[getCliModelThinkingKey(model)];
  if (!isThinkingMode(stored)) {
    return null;
  }
  return normalizeThinkingModeForCli(cli, stored);
}

function setCliModelThinkingMode(cli: CliName, model: string | null, thinkingMode: ThinkingMode): void {
  const normalizedThinkingMode = normalizeThinkingModeForCli(cli, thinkingMode);
  const nextStore = ensureCliModelStore(modelStore);
  const nextThinkingByCliAndModel = {
    ...nextStore.thinkingByCliAndModel,
  };
  nextThinkingByCliAndModel[cli] = {
    ...(nextThinkingByCliAndModel[cli] ?? {}),
    [getCliModelThinkingKey(model)]: normalizedThinkingMode,
  };
  nextStore.thinkingByCliAndModel = nextThinkingByCliAndModel;
  modelStore = ensureCliModelStore(nextStore);
  writeModelStore(modelStore);
}

function getEffectiveThinkingMode(cli: CliName, model: string | null = getSelectedCliModel(cli)): ThinkingMode {
  if (cli === "opencode") {
    return "off";
  }
  return getStoredCliModelThinkingMode(cli, model) ?? getWorkspaceThinkingMode(cli);
}

function getWorkspaceInteractiveMode(cli: CliName): InteractiveMode {
  const perCli = workspaceSettings.interactiveModeByCli;
  if (!perCli) {
    return "coding";
  }
  const mode = perCli[cli];
  return normalizeVisibleInteractiveMode(mode);
}

function setWorkspaceInteractiveModeForCli(cli: CliName, mode: InteractiveMode): boolean {
  const normalizedMode = normalizeVisibleInteractiveMode(mode);
  if (!workspaceSettings.interactiveModeByCli) {
    workspaceSettings.interactiveModeByCli = {};
  }
  if (workspaceSettings.interactiveModeByCli[cli] === normalizedMode) {
    return false;
  }
  workspaceSettings.interactiveModeByCli[cli] = normalizedMode;
  saveWorkspaceSettings(workspaceSettings);
  return true;
}

function getGlobalHumanInteractionEnabled(): boolean {
  return resolveGlobalHumanInteractionEnabled(readToolSettings());
}

function shouldRequireExplicitFinalAnswerForRun(input: { loopTaskId?: string }): boolean {
  return !input.loopTaskId;
}

function buildLongTermMemoryRuntimeSettings(): MemoryRuntimeGateSettings {
  const toolSettings = readToolSettings();
  return {
    memoryEnabled: toolSettings.memoryEnabled,
    globalMemoryEnabled: toolSettings.globalMemoryEnabled,
    memoryAutoExtractAfterCompact: toolSettings.memoryAutoExtractAfterCompact,
    memoryAutoExtractAfterLoopTask: toolSettings.memoryAutoExtractAfterLoopTask,
    workspaceSettings: {
      longTermMemoryEnabled: workspaceSettings.workspaceMemoryEnabled,
      workspaceMemoryEnabled: workspaceSettings.workspaceMemoryEnabled,
    },
  };
}

function getLongTermMemoryDisabledReason(): "disabled-by-setting" | null {
  return getLongTermMemoryRuntimeDisableReason(buildLongTermMemoryRuntimeSettings());
}

function getEffectiveLongTermMemoryEnabled(): boolean {
  return isLongTermMemoryRuntimeEnabled(buildLongTermMemoryRuntimeSettings());
}

function getActiveWorkspaceMemoryPaths() {
  return resolveWorkspaceMemoryPaths(resolveWorkspaceCwd() ?? null);
}

function ensureActiveWorkspaceHarnessScaffold(): boolean {
  const paths = getActiveWorkspaceMemoryPaths();
  if (!paths) {
    return false;
  }
  try {
    ensureWorkspaceHarnessScaffold(deps.getExtensionUri().fsPath, paths);
    return true;
  } catch (error) {
    void logError("workspace-harness-scaffold-error", {
      error: String(error),
      workspace: paths.workspaceRoot,
    });
    return false;
  }
}

async function confirmAndInitializeWorkspaceHarness(): Promise<boolean> {
  const workspaceRoot = resolveWorkspaceCwd();
  if (!workspaceRoot) {
    void vscode.window.showWarningMessage(t("workspaceHarness.noWorkspace"));
    return false;
  }
  const confirmLabel = t("workspaceHarness.confirmInitializeAction");
  const selection = await vscode.window.showWarningMessage(
    t("workspaceHarness.confirmInitialize", { workspace: workspaceRoot }),
    { modal: true },
    confirmLabel,
  );
  if (selection !== confirmLabel) {
    return false;
  }
  const scaffoldReady = ensureActiveWorkspaceHarnessScaffold();
  if (!scaffoldReady) {
    void vscode.window.showWarningMessage(t("workspaceHarness.initFailed"));
    return false;
  }
  void vscode.window.showInformationMessage(t("workspaceHarness.initStarted"));
  void maybePromptInitializeArchitectureWithAi(workspaceRoot);
  return true;
}

const codeGraphInstallController = createCodeGraphInstallController({
  resolveWorkspaceCwd,
  inspectStatus: (workspaceRoot) => inspectCodeGraphStatus({ workspaceRoot }),
  showWarningMessage: async (message, options, ...items) => await vscode.window.showWarningMessage(message, options, ...items),
  showInformationMessage: (message) => vscode.window.showInformationMessage(message),
  createTerminal: (options) => vscode.window.createTerminal(options),
  postPanelState,
  translate: (key, values) => t(`codegraph.${key}`, values),
  logInstall: (payload) => { void logInfo("codegraph-install-triggered", payload); },
});
const installCodeGraphForWorkspace = codeGraphInstallController.install;
const isCodeGraphInstalling = codeGraphInstallController.isInstalling;
const createCodeGraphTerminal = codeGraphInstallController.createTerminal;

function buildArchitectureInitializationModelPrompt(workspaceRoot: string): string {
  return [
    "你正在当前 VS Code 工作区执行 Harness 骨架初始化后的 ARCHITECTURE.md 初始化任务。",
    "",
    ...buildArchitectureProjectEvidence(workspaceRoot),
    "",
    "目标：",
    "- 阅读当前项目的真实目录、清单、项目文档和关键源码入口，核对以上线索。",
    "- 按当前项目实际架构更新根级 ARCHITECTURE.md。",
    "- 保留 Harness 模板要求的结构化、可导航、AI 友好风格，但不要写成通用模板或安装说明。",
    "- 内容应覆盖项目使命、运行边界、主要模块、数据/配置存储、关键流程、扩展点、验证方式和维护注意事项。",
    "",
    "范围与约束：",
    "- 只修改当前工作区根级 ARCHITECTURE.md；除非发现事实来源文档必须同步，否则不要改其他文件。",
    "- 不要替换技术栈，不要做无关重构，不要提交密钥、账号或机器私有信息。",
    "- 如果现有 ARCHITECTURE.md 已有项目特有内容，先保留有价值事实，再补齐缺失结构。",
    "- 以当前项目的文档、清单和源码为事实来源。骨架示例不能用作项目事实依据。",
    "- 无法从工作区确认的项目类型、业务事实或验证入口，在 ARCHITECTURE.md 中明确标为未知。",
    "",
    "执行步骤：",
    "1. 从实际存在的项目文档、配置和源码入口核实项目类型及验证方式，必要时继续查看子目录。",
    "2. 归纳有证据支持的模块职责、依赖方向和运行边界；多语言项目按各模块分别说明。",
    "3. 更新 ARCHITECTURE.md，使后续 AI 进入仓库时可以据此理解项目结构和修改边界。",
    "4. 优先按项目文档确认命令与运行目录，结合清单选择最小相关验证。入口或运行条件无法确认时，记录实际核对的文件和缺失项；验证失败时说明原因和影响。",
    "",
    `工作区：${workspaceRoot}`,
  ].join("\n");
}

async function maybePromptInitializeArchitectureWithAi(workspaceRoot: string): Promise<void> {
  const confirmLabel = t("workspaceHarness.confirmArchitectureInitializeAction");
  const selection = await vscode.window.showWarningMessage(
    t("workspaceHarness.confirmArchitectureInitialize"),
    { modal: true },
    confirmLabel,
  );
  if (selection !== confirmLabel) {
    return;
  }

  const targetTab = getActiveConversationTab();
  const targetCli = targetTab?.cli ?? currentCli;
  const targetTabId = targetTab?.id ?? getActiveConversationTabId();
  if (!targetTabId || isTabRunActive(targetTabId)) {
    void vscode.window.showWarningMessage(t("workspaceHarness.architectureInitBusy"));
    return;
  }

  if (currentCli !== targetCli) {
    currentCli = targetCli;
    updateStatusBar();
    workspaceSettings.currentCli = currentCli;
  }
  setWorkspaceInteractiveModeForCli(targetCli, "coding");
  workspaceSettings.currentCli = targetCli;
  saveWorkspaceSettings(workspaceSettings);
  await postPanelState();

  const activeConfigId = getActiveConfigIdForCli(targetCli);
  const selectedModel = getSelectedCliModel(targetCli, activeConfigId) ?? undefined;
  const promptInput: PromptRunInput = {
    displayPrompt: ARCHITECTURE_INITIALIZATION_DISPLAY_PROMPT,
    modelPrompt: buildArchitectureInitializationModelPrompt(workspaceRoot),
    contextTags: [],
    model: selectedModel,
  };
  const target = resolvePromptRunTarget(targetTabId);
  const preparedInput = target ? preloadUserMessageForPrompt(promptInput, target) : promptInput;
  recordPromptHistory(ARCHITECTURE_INITIALIZATION_DISPLAY_PROMPT, targetCli);
  void vscode.window.showInformationMessage(t("workspaceHarness.architectureInitStarted"));
  void runPrompt(preparedInput, { targetTabId });
}

function getGlobalAutoCompactContextAfterRun(): boolean {
  return resolveGlobalAutoCompactContextAfterRun(readToolSettings(), workspaceSettings);
}

function getGlobalLoopPlusDecisionSubtaskMax(): number {
  return resolveLoopPlusDecisionSubtaskMax(readToolSettings().loopPlusDecisionSubtaskMax);
}

function getEffectiveLoopPlusDecisionSubtaskMax(task?: { dispatchLimit?: number } | null): number {
  return resolveEffectiveLoopTaskDispatchLimit(
    task?.dispatchLimit,
    getGlobalLoopPlusDecisionSubtaskMax(),
  );
}

function getModelStoreOptions() {
  return {
    modelStoreFile: MODEL_STORE_FILE,
    defaultModelStoreKey: DEFAULT_MODEL_STORE_KEY,
    isThinkingMode,
    normalizeThinkingModeForCli,
    logError: (event: string, payload?: unknown) => void logError(event, payload),
  };
}

function getWorkspaceSettingsStoreOptions() {
  return {
    workspaceSettingsDir: WORKSPACE_SETTINGS_DIR,
    workspaceKey: activeWorkspaceKey,
    isCliName,
    isThinkingMode,
    isInteractiveMode,
    normalizeVisibleInteractiveMode,
    sanitizeConversationTabRecord: (value: unknown): ConversationTabRecordForWorkspaceSettings | null => sanitizeConversationTabRecord(value),
    logError: (event: string, payload?: unknown) => void logError(event, payload),
  };
}

function getPromptHistoryStoreOptions() {
  return {
    promptHistoryDir: PROMPT_HISTORY_DIR,
    legacyPromptHistoryFile: LEGACY_PROMPT_HISTORY_FILE,
    workspaceKey: activeWorkspaceKey,
    workspaceKeyFallback: WORKSPACE_KEY_FALLBACK,
    promptHistoryLimit: PROMPT_HISTORY_LIMIT,
    currentCli,
    isCliName,
    isTimestampWithinHistoryRetention,
    logInfo: (event: string, payload?: unknown) => void logInfo(event, payload),
    logError: (event: string, payload?: unknown) => void logError(event, payload),
  };
}

function errorToMessage(error: unknown): string {
  return error instanceof Error ? (error.message || String(error)) : String(error);
}

function ensureCliModelStore(store?: CliModelStore): CliModelStore {
  return ensureCliModelSelectionStore(store, getModelStoreOptions());
}

function readModelStore(): CliModelStore | undefined {
  return readModelSelectionStore(deps.getModelSelectionStoreState(), getModelStoreOptions());
}

function writeModelStore(store: CliModelStore): void {
  writeModelSelectionStore(deps.getModelSelectionStoreState(), store, getModelStoreOptions());
}

function loadModelStore(): CliModelStore {
  return loadModelSelectionStore(deps.getModelSelectionStoreState(), getModelStoreOptions());
}

function getActiveConfigIdForCli(cli: CliName): string | null {
  const workspacePreferredConfigId = deps.getWorkspacePreferredConfigIdForCli(cli);
  const loaded = loadedConfigStates?.workspaceKey === activeWorkspaceKey ? loadedConfigStates : null;
  const loadedState = loaded?.states[cli];
  if (loadedState) {
    return workspacePreferredConfigId !== loaded?.preferredIds[cli]
      ? workspacePreferredConfigId
      : loadedState.activeConfigId;
  }
  if (workspacePreferredConfigId) {
    return workspacePreferredConfigId;
  }
  const snapshot = deps.getConfigHeartbeatSnapshot();
  if (snapshot && snapshot.cli === cli && snapshot.activeConfigId) {
    return snapshot.activeConfigId;
  }
  return null;
}

function resolveConfigModelId(cli: CliName, configState: PanelState["configState"]): string | null {
  if (loadedConfigStates?.workspaceKey === activeWorkspaceKey && loadedConfigStates.states[cli]) {
    return getActiveConfigIdForCli(cli);
  }
  return currentCli === cli ? deps.resolveModelConfigIdForCli(cli, configState) : getActiveConfigIdForCli(cli);
}

async function prepareConfigModels(
  states: Record<CliName, PanelState["configState"]>,
  workspaceKey: string,
): Promise<() => void> {
  const commitModels = await configuredModels.prepareRefresh({
    codex: states.codex.activeConfigId,
    grok: states.grok.activeConfigId,
    dsh: states.dsh.activeConfigId,
    "kimi-code": states["kimi-code"].activeConfigId,
    zcode: states.zcode.activeConfigId,
    pi: states.pi.activeConfigId,
  });
  return () => {
    commitModels();
    loadedConfigStates = {
      workspaceKey,
      states,
      preferredIds: Object.fromEntries(CLI_LIST.map((cli) => [cli, deps.getWorkspacePreferredConfigIdForCli(cli)])),
    };
  };
}

async function refreshConfigModels(states: Record<CliName, PanelState["configState"]>): Promise<void> {
  const workspaceKey = deps.getActiveWorkspaceKey();
  const commit = await prepareConfigModels(states, workspaceKey);
  if (workspaceKey === deps.getActiveWorkspaceKey()) commit();
}

function getSelectedCliModel(cli: CliName, configId: string | null = getActiveConfigIdForCli(cli)): string | null {
  return cliModelSelectionStrategies[cli].getSelectedModel(modelStore, configId);
}

function cacheGrokConfigModels(configId: string, config: GrokConfigModels): void {
  configuredModels.cacheGrokConfigModels(configId, config);
}

async function refreshGrokConfigModels(configState: PanelState["configState"]): Promise<void> {
  await configuredModels.refreshGrokConfigModels(resolveConfigModelId("grok", configState));
}

function cacheDshConfigModels(configId: string, config: DshConfigModels): void {
  configuredModels.cacheDshConfigModels(configId, config);
}

async function refreshDshConfigModels(configState: PanelState["configState"]): Promise<void> {
  await configuredModels.refreshDshConfigModels(resolveConfigModelId("dsh", configState));
}

function cacheKimiCodeConfigModels(configId: string, config: KimiCodeConfigModels): void {
  configuredModels.cacheKimiCodeConfigModels(configId, config);
}

async function refreshKimiCodeConfigModels(configState: PanelState["configState"]): Promise<void> {
  await configuredModels.refreshKimiCodeConfigModels(resolveConfigModelId("kimi-code", configState));
}

async function resolveKimiCodeModelForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveKimiCodeModelForRun(selectedModel);
}

/**
 * Kimi Code 的 ACP `model` 配置项取值就是 `[models.<alias>]` 的别名本身，
 * 没有 DSH 那样的 JSON wire 编码，因此这里只做别名解析与空值校验。
 */
async function resolveKimiModelWireForRun(selectedModel: string | null): Promise<string> {
  return resolveKimiCodeModelForRun(selectedModel);
}

async function refreshZcodeConfigModels(configState: PanelState["configState"]): Promise<void> {
  await configuredModels.refreshZcodeConfigModels(resolveConfigModelId("zcode", configState));
}

async function resolveZcodeModelWireForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveZcodeModelWireForRun(selectedModel);
}

async function resolveDshModelForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveDshModelForRun(selectedModel, getActiveConfigIdForCli("dsh"));
}

async function resolveDshModelWireForRun(selectedModel: string | null, configId?: string | null): Promise<string> {
  if (configId === undefined) {
    return configuredModels.resolveDshModelWireForRun(selectedModel, getActiveConfigIdForCli("dsh"));
  }
  const staleOptions = () => Object.assign(new Error("目标 DSH 激活档案已变化，请重新查询委派选项。"), { code: "STALE_OPTIONS" });
  const readSelection = () => configService.readSharedConfigSelection("dsh").catch(() => null);
  const selection = await readSelection();
  if (!configId || !selection?.ready || selection.configId !== configId || !selection.revision) {
    throw staleOptions();
  }
  const profile = await configService.getConfigById("dsh", configId);
  const current = await readSelection();
  if (profile?.id !== configId || !current?.ready || current.configId !== configId || current.revision !== selection.revision) {
    throw staleOptions();
  }
  return readDshModelWireForRun(parseDshConfigModels(profile.content ?? profile.configContent ?? ""), selectedModel);
}

async function resolveGrokModelForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveGrokModelForRun(selectedModel);
}

function getModelDisplayName(cli: CliName, model: string | null): string | null {
  return cliModelSelectionStrategies[cli].getModelDisplayName(model, getActiveConfigIdForCli(cli));
}

function getSelectedLoopCliModel(
  cli: CliName,
  role: "main" | "subtask",
  configId: string | null = getActiveConfigIdForCli(cli),
): string | null {
  return cliModelSelectionStrategies[cli].getSelectedLoopModel(modelStore, role, configId);
}

function getSelectedLoopThinkingMode(
  cli: CliName,
  role: "main" | "subtask",
  model: string | null | undefined,
  configId: string | null = getActiveConfigIdForCli(cli),
): ThinkingMode | null {
  const selected = getSelectedLoopThinkingModeFromStore(
    modelStore,
    cli,
    role,
    model,
    cliModelSelectionStrategies[cli].resolveStoreConfigKey(configId),
  );
  if (cli === "pi") {
    const options = model ? configuredModels.getPiLoopModels(configId)?.thinkingOptionsByModel[model] : undefined;
    return selected && options?.includes(selected) ? selected : null;
  }
  if (cli !== "dsh" || !selected) {
    return selected;
  }
  const reasoningOptions = configuredModels.getDshConfigModels(configId)?.reasoningOptionsByModelId;
  const modelKey = Object.keys(reasoningOptions ?? {}).find((candidate) => (
    candidate.toLowerCase() === (normalizeCliModelName(model) ?? "").toLowerCase()
  ));
  return modelKey && reasoningOptions?.[modelKey]?.includes(selected as DshReasoningOption) ? selected : null;
}

function getManagedModelOptionsForCli(cli: CliName, configId: string | null = getActiveConfigIdForCli(cli)): string[] {
  return cliModelSelectionStrategies[cli].getManagedModelOptions(modelStore, configId);
}

function getModelOptionsForCli(cli: CliName, configId: string | null = getActiveConfigIdForCli(cli)): string[] {
  return cliModelSelectionStrategies[cli].getModelOptions(modelStore, configId);
}

function readVibeDelegationRestrictionReason(target: VibeDelegationTargetIdentity): string | undefined {
  try {
    const restriction = deps.readVibeDelegationTargetRestriction?.(target);
    if (restriction?.scope !== "all-grants") return undefined;
    const known = restriction.target;
    if (known.cli !== target.cli || known.workspaceKey !== target.workspaceKey
      || known.configuredCommand !== target.configuredCommand || known.resolvedCommand !== target.resolvedCommand
      || known.configId !== target.configId || known.profileRevision !== target.profileRevision) return undefined;
    return restriction.reason.trim() || undefined;
  } catch {
    // Failure to read a restriction is not evidence of a blocked target.
    return undefined;
  }
}

async function createVibeDelegationCapabilityService(): Promise<VibeDelegationCapabilityService> {
  return createVibeDelegationCapabilities({
    async readTarget(cli) {
      const currentWorkspaceKey = deps.getActiveWorkspaceKey();
      const shared = await configService.readSharedConfigSelection(cli).catch(() => undefined);
      const configId = shared?.ready ? shared.configId : null;
      const profile = configId ? await configService.getConfigById(cli, configId) : null;
      const enabled = isCliEnabled(cli, readToolSettings());
      const configuredCommand = getCliCommand(cli);
      const command = resolveCliCommand(configuredCommand);
      const installed = Boolean(command);
      const active = Boolean(profile);
      let unavailableReason = !enabled ? "CLI 已在设置中停用。"
        : !installed ? "未找到已配置的 CLI 命令。"
        : shared === undefined ? "无法读取当前 CLI 的激活配置状态。"
        : !configId ? "当前 CLI 尚无已确认的激活配置。"
        : !active ? "激活档案不存在或无法读取。" : undefined;
      if (!unavailableReason && command && configId && shared?.ready && currentWorkspaceKey === deps.getActiveWorkspaceKey()) {
        unavailableReason = readVibeDelegationRestrictionReason({
          cli, workspaceKey: currentWorkspaceKey, configuredCommand, resolvedCommand: command.command,
          configId, profileRevision: shared.revision,
        });
      }
      return {
        workspaceKey: currentWorkspaceKey,
        configId,
        profileRevision: shared?.revision ?? null,
        capability: {
          cli, displayName: getCliDisplayName(cli),
          enabled, installed, active,
          availability: unavailableReason ? "unavailable" : "pending_verification",
          reason: unavailableReason ?? "委派执行权限需按本轮工作区和授权范围核验。",
        },
      };
    },
    async readOptions(target, input) {
      const cli = input.cli;
      const configId = target.configId;
      const profile = configId ? await configService.getConfigById(cli, configId) : null;
      const configContent = profile ? getCanonicalConfigContent(profile) : "";
      if (configId && !profile) {
        return { source: "none", model: createVibeSelection([], null, {}, null, false), thinkingMode: createVibeSelection([], null, {}, null, false), reason: "无法读取激活档案。", availability: "unavailable" };
      }
      const pi = cli === "pi" && configId
        ? await configService.readPiProfileModelConfig(configId).then(projectPiLoopModels).catch(() => undefined) : undefined;
      const shared = await configService.readSharedConfigSelection(cli).catch(() => undefined);
      if (shared === undefined) {
        return { source: "none", model: createVibeSelection([], null), thinkingMode: createVibeSelection([], null),
          availability: "unavailable", reason: "无法读取当前 CLI 的激活配置状态。" };
      }
      if (target.workspaceKey !== deps.getActiveWorkspaceKey()
        || (shared?.revision ?? null) !== target.profileRevision || (shared?.ready ? shared.configId : null) !== configId) {
        return { source: "none", model: createVibeSelection([], null), thinkingMode: createVibeSelection([], null),
          availability: "unavailable", reason: "工作区或激活档案已变化，请重新查询。" };
      }
      const store = deps.getModelStore();
      const settings = deps.getWorkspaceSettings();
      if (cli === "opencode") {
        const parsed = parseOpenCodeConfigModels(configContent);
        const mainModel = configId
          ? getOpenCodeRoleModelFromStore(store, configId, "main") ?? parsed.mainModelRef
          : parsed.mainModelRef;
        const selected = input.model ?? mainModel;
        const variant = selected ? getOpenCodeRoleVariantFromStore(store, configId, selected, "main") : null;
        const model = projectVibeOpenCodeModelSelection(parsed.candidates, selected, mainModel);
        if (parsed.issues.length) model.reason = parsed.issues[0].message;
        return {
          source: configId ? "profile" : "none",
          model,
          thinkingMode: { ...projectVibeThinkingSelection(cli, variant), editable: Boolean(selected) },
        };
      }
      const grok = cli === "grok" ? parseGrokConfigModels(configContent) : undefined;
      const dsh = cli === "dsh" ? parseDshConfigModels(configContent) : undefined;
      const kimi = cli === "kimi-code" ? parseKimiCodeConfigModels(configContent) : undefined;
      const zcode = cli === "zcode" ? readZcodeConfigModels(configContent) : undefined;
      const codexModel = cli === "codex" ? parseCodexConfigModel(configContent) : null;
      const strategy = createCliModelSelectionStrategies({
        getCodexConfigModel: () => codexModel,
        getGrokConfigModels: () => grok,
        resolveDefaultGrokStoreKey: () => `grok:${resolveGrokConfigPath()}`,
        getDshConfigModels: () => dsh,
        getKimiCodeConfigModels: () => kimi,
        getZcodeConfigModels: () => zcode,
        getPiLoopModels: () => pi,
      })[cli];
      const modelOptions = strategy.getModelOptions(store, configId);
      const selected = cli === "claude" ? null : input.model ?? strategy.getSelectedModel(store, configId);
      const profileOptions = grok ?? dsh ?? kimi ?? zcode ?? pi;
      const labels = profileOptions?.labels ?? {};
      const thinkingPreference = (model: string | null) =>
        getStoredCliModelThinkingMode(cli, model, store) ?? getWorkspaceThinkingMode(cli, settings);
      if (cli === "kimi-code" || cli === "zcode" || cli === "pi") {
        return projectVibeDelegationNativeOptions(target, { ...input, cli }, {
          models: cli === "pi" ? pi?.models ?? [] : modelOptions,
          labels,
          selected: selected ?? profileOptions?.defaultModel ?? null,
          defaultModel: profileOptions?.defaultModel ?? null,
          thinkingPreference,
        });
      }
      const model = projectVibeModelSelection(cli, modelOptions, labels, selected, codexModel ?? profileOptions?.defaultModel);
      // The panel represents inheritance with an empty option. It is metadata
      // in the query protocol, where a model override must be a nonempty ID.
      model.options = model.options.filter((option) => option.value !== "");
      model.editable = model.options.some((option) => option.enabled);
      const reasoning = dsh?.reasoningOptionsByModelId;
      const dshModelKey = Object.keys(reasoning ?? {}).find((candidate) => candidate.toLowerCase() === model.selected?.toLowerCase());
      return {
        source: configId ? "profile" : "none",
        ...(cli === "grok" && !model.selected ? { availability: "unavailable" as const,
          reason: "Grok 当前没有可用于只读委派的激活模型。" } : {}),
        model,
        thinkingMode: projectVibeThinkingSelection(cli, thinkingPreference(model.selected), dshModelKey ? reasoning?.[dshModelKey] : undefined),
      };
    },
  });
}

function selectCliModel(cli: CliName, model: string | null, configId: string | null = getActiveConfigIdForCli(cli)): void {
  modelStore = cliModelSelectionStrategies[cli].selectModel(modelStore, model, configId);
  writeModelStore(modelStore);
}

function selectCliLoopModel(
  cli: CliName,
  role: "main" | "subtask",
  model: string | null,
  configId: string | null = getActiveConfigIdForCli(cli),
): void {
  modelStore = cliModelSelectionStrategies[cli].selectLoopModel(modelStore, role, model, configId);
  writeModelStore(modelStore);
}

function setSelectedLoopThinkingMode(
  cli: CliName,
  role: "main" | "subtask",
  model: string | null | undefined,
  thinkingMode: ThinkingMode | null,
  configId: string | null = getActiveConfigIdForCli(cli),
): void {
  if (cli === "pi" && thinkingMode && (!model
    || !configuredModels.getPiLoopModels(configId)?.thinkingOptionsByModel[model]?.includes(thinkingMode))) return;
  const dshOptions = cli === "dsh"
    ? configuredModels.getDshConfigModels(configId)?.reasoningOptionsByModelId
    : undefined;
  const dshModelKey = Object.keys(dshOptions ?? {}).find((candidate) => (
    candidate.toLowerCase() === (normalizeCliModelName(model) ?? "").toLowerCase()
  ));
  const canStoreDshMode = cli !== "dsh"
    || Boolean(thinkingMode && dshModelKey && dshOptions?.[dshModelKey]?.includes(thinkingMode as DshReasoningOption));
  const normalizedThinkingMode = thinkingMode && canStoreDshMode
    ? normalizeThinkingModeForCli(cli, thinkingMode)
    : null;
  modelStore = setSelectedLoopThinkingModeInStore(
    modelStore,
    cli,
    role,
    model,
    normalizedThinkingMode,
    cliModelSelectionStrategies[cli].resolveStoreConfigKey(configId),
  );
  writeModelStore(modelStore);
}

async function updateOpenCodeRoleModelForConfig(
  role: OpenCodeModelRoleInput,
  value: string | null,
  configId: string | null
): Promise<string | null> {
  const normalizedRole = normalizeOpenCodeModelRole(role);
  if (!configId) {
    return `OpenCode ${normalizedRole} model cannot be changed because there is no active config.`;
  }
  const activeConfig = await configService.getConfigById("opencode", configId);
  if (!activeConfig) {
    return `OpenCode ${normalizedRole} model cannot be changed because active config "${configId}" was not found.`;
  }
  const parsed = parseOpenCodeConfigModels(activeConfig.content);
  const validation = validateOpenCodeModelOverride(parsed, normalizedRole, value);
  if (!validation.ok) {
    return validation.issue?.message ?? `OpenCode ${normalizedRole} model selection is invalid.`;
  }
  const nextStore = setOpenCodeRoleModelInStore(modelStore, configId, normalizedRole, validation.modelRef);
  if (nextStore !== modelStore) {
    modelStore = nextStore;
    writeModelStore(modelStore);
  }
  return null;
}

function addCliModel(cli: CliName, model: string, configId: string | null = getActiveConfigIdForCli(cli)): string | null {
  const normalized = normalizeCliModelName(model);
  if (!normalized) {
    return null;
  }
  const nextStore = selectCliModelInStore(modelStore, cli, normalized, configId);
  if (nextStore === modelStore) {
    return null;
  }
  modelStore = nextStore;
  writeModelStore(modelStore);
  return normalized;
}

function renameCliModel(cli: CliName, previousModel: string, nextModel: string, configId: string | null = getActiveConfigIdForCli(cli)): string | null {
  const result = renameCliModelInStore(modelStore, cli, previousModel, nextModel, configId);
  if (!result.renamedModel) {
    return null;
  }
  modelStore = result.store;
  writeModelStore(modelStore);
  return result.renamedModel;
}

function deleteCliModel(cli: CliName, model: string, configId: string | null = getActiveConfigIdForCli(cli)): void {
  modelStore = deleteCliModelFromStore(modelStore, cli, model, configId);
  writeModelStore(modelStore);
}

function moveCliModel(cli: CliName, model: string, direction: "up" | "down", configId: string | null = getActiveConfigIdForCli(cli)): string | null {
  const result = moveCliModelInStore(modelStore, cli, model, direction, configId);
  if (!result.movedModel) {
    return null;
  }
  modelStore = result.store;
  writeModelStore(modelStore);
  return result.movedModel;
}

async function manageKimiCodeModelList(
  change: KimiCodeModelListChange,
  configId: string,
): Promise<{ applied: boolean; model: string | null; config: KimiCodeConfigModels }> {
  let content = "";
  const config = await configService.getConfigById("kimi-code", configId);
  if (!config) throw new Error("Kimi 配置档案不存在，请刷新后重试。");
  const changed = changeKimiCodeConfigModelList(config.configContent ?? config.content ?? "", change);
  if (!changed.ok) throw new Error(changed.error);
  content = changed.content;
  await configService.saveConfig({
    ...config,
    platform: "kimi-code",
    content,
    configContent: content,
    updatedAt: Date.now(),
  });
  const parsed = configuredModels.cacheKimiCodeConfigContent(configId, content);
  if (change.type === "add") selectCliModel("kimi-code", change.model, configId);
  return { applied: true, model: change.type === "delete" ? parsed.defaultModel : change.type === "rename" ? change.nextModel : change.model, config: parsed };
}

function getEffectiveCliArgs(cli: CliName, model: string | null = getSelectedCliModel(cli)): string[] {
  return getEffectiveCliArgsFromStore(cli, model);
}

let loopSubtaskOpenCodeModelsState: PanelState["openCodeModels"];

function getSelectedLoopSubtaskCli(configId: string | null | undefined): CliName | null {
  return getSelectedLoopSubtaskCliFromStore(modelStore, configId);
}

function selectLoopSubtaskCli(configId: string | null | undefined, cli: CliName | null): void {
  modelStore = selectLoopSubtaskCliInStore(modelStore, configId, cli);
  writeModelStore(modelStore);
}

function getSelectedLoopFrontendCli(configId: string | null | undefined): CliName | null {
  return getSelectedLoopFrontendCliFromStore(modelStore, configId);
}

function selectLoopFrontendCli(configId: string | null | undefined, cli: CliName | null): void {
  modelStore = selectLoopFrontendCliInStore(modelStore, configId, cli);
  writeModelStore(modelStore);
}

function commitModelStore(next: CliModelStore): boolean {
  const previous = modelStore;
  modelStore = next;
  writeModelStore(next);
  if (deps.getModelSelectionStoreState().lastWriteError) {
    modelStore = previous;
    return false;
  }
  return true;
}

function selectLoopFullstackCli(configId: string | null | undefined, cli: CliName | null): boolean {
  return commitModelStore(selectLoopFullstackCliInStore(modelStore, configId, cli));
}

function selectLoopSubtaskMode(configId: string | null | undefined, mode: LoopSubtaskMode): boolean {
  return commitModelStore(selectLoopSubtaskModeInStore(modelStore, configId, mode));
}

function setLoopRoleExplicitModel(configId: string | null | undefined, role: LoopPlusConfigRole, model: string): boolean {
  return commitModelStore(setLoopRoleExplicitModelInStore(modelStore, configId, role, model));
}

function setLoopRoleThinking(
  configId: string | null | undefined,
  role: LoopPlusConfigRole,
  model: string | null,
  thinkingMode: ThinkingMode | null,
): boolean {
  const next = role === "frontend"
    ? setSelectedLoopFrontendThinkingInStore(modelStore, configId, model, thinkingMode)
    : setSelectedLoopFullstackThinkingInStore(modelStore, configId, model, thinkingMode);
  return commitModelStore(next);
}

function seedLoopFullstackRole(mainConfigId: string | null | undefined): boolean {
  if (!mainConfigId || !loopFullstackRoleNeedsSeed(modelStore, mainConfigId)) {
    if (mainConfigId && getSelectedLoopFullstackCli(mainConfigId) && !modelStore.loopFullstackRoleSeededByConfigId?.[mainConfigId]) {
      return commitModelStore(markLoopFullstackRoleSeededInStore(modelStore, mainConfigId));
    }
    return true;
  }
  const subtaskCli = getSelectedLoopSubtaskCli(mainConfigId) ?? deps.getCurrentCli();
  const sameCli = subtaskCli === deps.getCurrentCli();
  const targetConfigId = sameCli ? mainConfigId : getActiveConfigIdForCli(subtaskCli);
  const model = getSelectedLoopCliModel(subtaskCli, "subtask", targetConfigId);
  const thinking = getSelectedLoopThinkingMode(subtaskCli, "subtask", model, targetConfigId);
  let next = selectLoopFullstackCliInStore(modelStore, mainConfigId, subtaskCli);
  if (targetConfigId) {
    next = setLoopRoleExplicitModelInStore(next, targetConfigId, "fullstack", model ?? "");
    if (thinking) {
      next = setSelectedLoopFullstackThinkingInStore(next, targetConfigId, model, thinking);
    }
  }
  next = markLoopFullstackRoleSeededInStore(next, mainConfigId);
  return commitModelStore(next);
}

function getSelectedLoopFullstackCli(configId: string | null | undefined): CliName | null {
  return getSelectedLoopFullstackCliFromStore(modelStore, configId);
}

function getSelectedLoopSubtaskMode(configId: string | null | undefined): LoopSubtaskMode {
  return getSelectedLoopSubtaskModeFromStore(modelStore, configId);
}

function getLoopRoleExplicitModel(configId: string | null | undefined, role: LoopPlusConfigRole): { configured: boolean; model: string } {
  return getLoopRoleExplicitModelFromStore(modelStore, configId, role);
}

function openCodeModelsFromParsed(
  parsed: ReturnType<typeof parseOpenCodeConfigModels>,
  configId: string | null,
): PanelState["openCodeModels"] {
  const store = deps.getModelStore();
  const storedMain = getOpenCodeRoleModelFromStore(store, configId, "main");
  const storedSubtask = getOpenCodeRoleModelFromStore(store, configId, "subtask");
  const main = storedMain ?? parsed.mainModel?.ref ?? null;
  const subtask = storedSubtask ?? parsed.subtaskModel?.ref ?? null;
  return {
    models: parsed.candidates.map((candidate) => ({
      ref: candidate.ref,
      label: candidate.label,
      providerId: candidate.providerId,
      modelId: candidate.modelId,
    })),
    configPrimaryRef: parsed.mainModelRef,
    configSmallRef: parsed.subtaskModelRef,
    configMainRef: parsed.mainModelRef,
    configSubtaskRef: parsed.subtaskModelRef,
    selectedPrimaryRef: main,
    selectedSmallRef: subtask ?? main,
    selectedMainRef: main,
    selectedSubtaskRef: subtask ?? main,
    issues: parsed.issues.map((issue) => ({
      ...(issue.role ? { role: toOpenCodeConfigFieldRole(issue.role) } : {}),
      code: issue.code,
      messageKey: `opencodeModels.issue.${issue.code}`,
    })),
  };
}

async function prepareLoopSubtaskOpenCodeModels(configId: string | null): Promise<() => PanelState["openCodeModels"]> {
  try {
    const config = await readOpenCodeModelConfig(configId);
    if (!config) {
      return () => ({ models: [], issues: [{ code: "provider-not-found", messageKey: "opencodeModels.issue.provider-not-found" }] });
    }
    const parsed = parseOpenCodeConfigModels(config.content ?? "{}");
    return () => openCodeModelsFromParsed(parsed, configId);
  } catch {
    return () => ({ models: [], issues: [{ code: "metadata-unavailable", messageKey: "opencodeModels.issue.metadata-unavailable" }] });
  }
}

async function prepareOpenCodeModels(cli: CliName, configId: string | null): Promise<() => void> {
  if (cli === "opencode") {
    const config = await readOpenCodeModelConfig(configId);
    return () => {
      commitOpenCodeThinkingState(cli, configId, config?.content ?? "{}");
      loopSubtaskOpenCodeModelsState = deps.getOpenCodeModelsState();
    };
  }
  const buildSubtaskModels = await prepareLoopSubtaskOpenCodeModels(configId);
  return () => {
    commitOpenCodeThinkingState(cli, configId, "{}");
    loopSubtaskOpenCodeModelsState = buildSubtaskModels();
  };
}

async function refreshLoopSubtaskOpenCodeModels(configState?: PanelState["configState"]): Promise<void> {
  const configId = configState ? configState.activeConfigId : getActiveConfigIdForCli("opencode");
  loopSubtaskOpenCodeModelsState = currentCli === "opencode" && openCodeModelsState
    ? openCodeModelsState
    : (await prepareLoopSubtaskOpenCodeModels(configId))();
}

function getLoopSubtaskOpenCodeModels(): PanelState["openCodeModels"] {
  const models = currentCli === "opencode" ? openCodeModelsState : loopSubtaskOpenCodeModelsState;
  if (!models) {
    return models;
  }
  const configId = currentCli === "opencode"
    ? openCodeThinkingConfigId
    : getActiveConfigIdForCli("opencode");
  const modelRef = models.selectedSubtaskRef ?? models.selectedSmallRef ?? null;
  const selectedSubtaskVariant = modelRef
    ? getOpenCodeRoleVariantFromStore(modelStore, configId, modelRef, "subtask")
    : null;
  return {
    ...models,
    ...(selectedSubtaskVariant ? { selectedSubtaskVariant } : {}),
  };
}

// Only configuration metadata and panel management differ; selection stays in the existing strategies.
const configuredModelPanelProviders: readonly ConfiguredModelPanelProvider[] = [
  { cli: "grok", getConfig: (id) => configuredModels.getGrokConfigModels(id), managed: false },
  { cli: "kimi-code", getConfig: (id) => configuredModels.getKimiCodeConfigModels(id), managed: true },
  { cli: "zcode", getConfig: (id) => configuredModels.getZcodeConfigModels(id), managed: true },
  { cli: "dsh", getConfig: (id) => configuredModels.getDshConfigModels(id), managed: false },
];

function buildModelState(
  activeConfigIdByCli: Partial<Record<CliName, string | null>> = {}
): PanelState["modelState"] {
  const state = buildModelSelectionState(modelStore, getActiveConfigIdForCli, activeConfigIdByCli);
  const resolvedIds = state.activeConfigIdByCli ?? {};
  const codexConfigId = resolvedIds.codex ?? null;
  const codexConfiguredModel = configuredModels.getCodexConfigModel(codexConfigId) ?? null;
  const codexMain = getSelectedLoopCliModel("codex", "main", codexConfigId);
  const codexSubtask = getSelectedLoopCliModel("codex", "subtask", codexConfigId);
  state.configuredDefaultByCli = { codex: codexConfiguredModel };
  state.optionsByCli.codex = getModelOptionsForCli("codex", codexConfigId);
  state.selectedByCli.codex = getSelectedCliModel("codex", codexConfigId);
  state.loopOptionsByCli = {
    ...state.loopOptionsByCli,
    codex: {
      main: mergeUniqueModelNames(codexConfiguredModel ? [codexConfiguredModel] : [], state.loopOptionsByCli?.codex?.main ?? []),
      subtask: mergeUniqueModelNames(codexConfiguredModel ? [codexConfiguredModel] : [], state.loopOptionsByCli?.codex?.subtask ?? []),
    },
  };
  state.selectedLoopByCli = { ...state.selectedLoopByCli, codex: { main: codexMain, subtask: codexSubtask } };
  const labelsByCli: NonNullable<PanelState["modelState"]["labelsByCli"]> = {};
  state.labelsByCli = labelsByCli;
  const loopOptionsByCli = state.loopOptionsByCli;
  const selectedLoopByCli = state.selectedLoopByCli;
  const selectedLoopThinkingByCli = state.selectedLoopThinkingByCli ??= {};
  const issues = { ...(state.issuesByCli ?? {}) };
  for (const provider of configuredModelPanelProviders) {
    const { cli } = provider;
    const configId = resolvedIds[cli] ?? null;
    const config = provider.getConfig(configId);
    const projection = projectConfiguredModelPanel(
      getModelOptionsForCli(cli, configId), config?.labels, provider.managed,
      getSelectedCliModel(cli, configId),
      getSelectedLoopCliModel(cli, "main", configId),
      getSelectedLoopCliModel(cli, "subtask", configId),
    );
    state.optionsByCli[cli] = projection.options;
    labelsByCli[cli] = projection.labels;
    state.managedByCli[cli] = projection.managed;
    state.selectedByCli[cli] = projection.selected;
    loopOptionsByCli[cli] = projection.loopOptions;
    selectedLoopByCli[cli] = projection.selectedLoop;
    selectedLoopThinkingByCli[cli] = {
      main: getSelectedLoopThinkingMode(cli, "main", projection.selectedLoop.main, configId),
      subtask: getSelectedLoopThinkingMode(cli, "subtask", projection.selectedLoop.subtask, configId),
    };
    if (config?.error) {
      issues[cli] = "目标 CLI 配置读取失败，不能派发子任务。";
    }
  }
  const dshConfigId = resolvedIds.dsh ?? null;
  const piConfigId = resolvedIds.pi ?? null;
  const piModels = configuredModels.getPiLoopModels(piConfigId);
  if (piModels) {
    state.optionsByCli.pi = piModels.models;
    labelsByCli.pi = piModels.labels;
    loopOptionsByCli.pi = { main: piModels.models, subtask: piModels.models };
    const main = getSelectedLoopCliModel("pi", "main", piConfigId);
    const subtask = getSelectedLoopCliModel("pi", "subtask", piConfigId);
    selectedLoopByCli.pi = { main, subtask };
    selectedLoopThinkingByCli.pi = {
      main: getSelectedLoopThinkingMode("pi", "main", main, piConfigId),
      subtask: getSelectedLoopThinkingMode("pi", "subtask", subtask, piConfigId),
    };
  } else if (configuredModels.getPiLoopModelError(piConfigId)) {
    issues.pi = "无法读取 Pi 档案，请检查配置。";
  }
  state.piLoopThinkingOptionsByModel = piModels?.thinkingOptionsByModel ?? {};
  const kimiConfigModels = configuredModels.getKimiCodeConfigModels(resolvedIds["kimi-code"] ?? null);
  state.kimiThinkingOptionsByModel = Object.fromEntries(
    Object.entries(kimiConfigModels?.thinkingOptionsByModel ?? {}).map(([model, options]) => [model, [...options]]),
  );
  state.kimiDefaultThinkingByModel = { ...(kimiConfigModels?.defaultThinkingByModel ?? {}) };
  const dshSelectedModel = state.selectedByCli.dsh;
  state.dshReasoningOptions = dshSelectedModel
    ? [...(configuredModels.getDshConfigModels(dshConfigId)?.reasoningOptionsByModelId[dshSelectedModel] ?? [])]
    : [];
  state.dshReasoningOptionsByModel = Object.fromEntries(
    Object.entries(configuredModels.getDshConfigModels(dshConfigId)?.reasoningOptionsByModelId ?? {})
      .map(([model, options]) => [model, [...options]]),
  );
  state.selectedLoopThinkingByCli = {
    ...state.selectedLoopThinkingByCli,
    codex: {
      main: getSelectedLoopThinkingMode("codex", "main", codexMain, codexConfigId),
      subtask: getSelectedLoopThinkingMode("codex", "subtask", codexSubtask, codexConfigId),
    },
    claude: {
      main: getSelectedLoopThinkingMode("claude", "main", null, resolvedIds.claude ?? null),
      subtask: getSelectedLoopThinkingMode("claude", "subtask", null, resolvedIds.claude ?? null),
    },
  };
  state.thinkingModeByCli = {
    codex: getEffectiveThinkingMode("codex", state.selectedByCli.codex),
    claude: getEffectiveThinkingMode("claude", null),
    opencode: "off",
    grok: getEffectiveThinkingMode("grok", state.selectedByCli.grok),
    dsh: getEffectiveThinkingMode("dsh", state.selectedByCli.dsh),
    "kimi-code": getEffectiveThinkingMode("kimi-code", state.selectedByCli["kimi-code"]),
    zcode: getEffectiveThinkingMode("zcode", state.selectedByCli.zcode),
  };
  if (Object.keys(issues).length > 0) {
    state.issuesByCli = issues;
  }
  return state;
}

function loadWorkspaceSettings(): WorkspaceSettings {
  return loadWorkspaceSettingsFromStore(getWorkspaceSettingsStoreOptions());
}

function saveWorkspaceSettings(next: WorkspaceSettings): void {
  saveWorkspaceSettingsToStore(next, getWorkspaceSettingsStoreOptions());
}

function trySaveWorkspaceSettings(next: WorkspaceSettings): SaveWorkspaceSettingsResult {
  return trySaveWorkspaceSettingsToStore(next, getWorkspaceSettingsStoreOptions());
}

function loadPromptHistoryStore(): PromptHistoryStore {
  return loadPromptHistoryStoreFromStore(getPromptHistoryStoreOptions());
}

function ensurePromptHistoryStore(store?: PromptHistoryStore): PromptHistoryStore {
  return ensurePromptHistoryStoreState(store, getPromptHistoryStoreOptions());
}

function buildPromptHistoryState(): PromptHistoryItem[] {
  return buildPromptHistoryStateFromStore(promptHistoryStore, getPromptHistoryStoreOptions());
}

function recordPromptHistory(prompt: string, cli: CliName): void {
  promptHistoryStore = recordPromptHistoryInStore(promptHistoryStore, prompt, cli, getPromptHistoryStoreOptions());
}

function setPromptHistoryFavorite(id: string, favorite?: boolean): void {
  promptHistoryStore = setPromptHistoryFavoriteInStore(promptHistoryStore, id, favorite, getPromptHistoryStoreOptions());
}

function setPromptHistoryGlobal(id: string, global?: boolean): void {
  promptHistoryStore = setPromptHistoryGlobalInStore(promptHistoryStore, id, global, getPromptHistoryStoreOptions());
}

function clearPromptHistory(): void {
  promptHistoryStore = clearPromptHistoryStore(promptHistoryStore, getPromptHistoryStoreOptions());
}

function getPromptHistoryFilePath(workspaceKey: string = activeWorkspaceKey): string {
  return getPromptHistoryStoreFilePath(getPromptHistoryStoreOptions(), workspaceKey);
}

function readPromptHistoryFile(workspaceKey: string = activeWorkspaceKey): PromptHistoryStore | undefined {
  return readPromptHistoryStoreFile(getPromptHistoryStoreOptions(), workspaceKey);
}

function writePromptHistoryFile(store: PromptHistoryStore, workspaceKey: string = activeWorkspaceKey): void {
  writePromptHistoryStoreFile(store, getPromptHistoryStoreOptions(), workspaceKey);
}

function deletePromptHistoryFile(workspaceKey: string): void {
  deletePromptHistoryStoreFile(getPromptHistoryStoreOptions(), workspaceKey);
}

function cleanupPromptHistoryRetentionAcrossWorkspaces(): void {
  cleanupPromptHistoryStoreRetentionAcrossWorkspaces(getPromptHistoryStoreOptions());
}

function collectWorkspaceKeysForPromptHistoryCleanup(): string[] {
  return collectWorkspaceKeysForPromptHistoryStoreCleanup(getPromptHistoryStoreOptions());
}

return {
  createVibeDelegationCapabilityService: wrap(createVibeDelegationCapabilityService, []),
  getOpenCodeThinkingStateForRole: wrap(getOpenCodeThinkingStateForRole, (role) => normalizeOpenCodeModelRole(role) === "subtask" ? ["openCodeSmallThinkingState"] : ["openCodeThinkingState"]),
  setOpenCodeThinkingStateForRole: wrap(setOpenCodeThinkingStateForRole, (role) => normalizeOpenCodeModelRole(role) === "subtask" ? ["openCodeSmallThinkingState"] : ["openCodeThinkingState"]),
  persistOpenCodeVariant: wrap(persistOpenCodeVariant, ['modelStore']),
  updateOpenCodeVariantForCurrentSelection: wrap(updateOpenCodeVariantForCurrentSelection, (role) => [
    "modelStore", "openCodeThinkingConfigId", "openCodeThinkingExactModels",
    normalizeOpenCodeModelRole(role) === "subtask" ? "openCodeSmallThinkingState" : "openCodeThinkingState",
  ]),
  updateOpenCodeVariantForConfig: wrap(updateOpenCodeVariantForConfig, ['modelStore']),
  resolveOpenCodeRoleModelsForConfig: wrap(resolveOpenCodeRoleModelsForConfig, ['modelStore', 'openCodeModelsState']),
  refreshOpenCodeThinkingState: wrap(refreshOpenCodeThinkingState, ['modelStore', 'activeWorkspaceKey', 'openCodeThinkingState', 'openCodeSmallThinkingState', 'openCodeModelsState', 'openCodeThinkingContextKey', 'openCodeThinkingConfigId', 'openCodeThinkingExactModels', 'openCodeThinkingRequestId']),
  getOpenCodeVariantForRun: wrap(getOpenCodeVariantForRun, ['modelStore']),
  resolvePromptRunTargetSessionId: wrap(resolvePromptRunTargetSessionId, []),
  resolveLoopTaskSessionId: wrap(resolveLoopTaskSessionId, []),
  isLoopTaskBlockedByMainAiFailureLimit: wrap(isLoopTaskBlockedByMainAiFailureLimit, []),
  normalizeThinkingModeForCli: wrap(normalizeThinkingModeForCli, []),
  getWorkspaceThinkingMode: wrap(getWorkspaceThinkingMode, ['workspaceSettings']),
  getCliModelThinkingKey: wrap(getCliModelThinkingKey, []),
  getStoredCliModelThinkingMode: wrap(getStoredCliModelThinkingMode, ['modelStore']),
  setCliModelThinkingMode: wrap(setCliModelThinkingMode, ['modelStore']),
  getEffectiveThinkingMode: wrap(getEffectiveThinkingMode, ['modelStore', 'workspaceSettings', 'activeWorkspaceKey']),
  getWorkspaceInteractiveMode: wrap(getWorkspaceInteractiveMode, ['workspaceSettings']),
  setWorkspaceInteractiveModeForCli: wrap(setWorkspaceInteractiveModeForCli, ['workspaceSettings']),
  getGlobalHumanInteractionEnabled: wrap(getGlobalHumanInteractionEnabled, []),
  shouldRequireExplicitFinalAnswerForRun: wrap(shouldRequireExplicitFinalAnswerForRun, []),
  buildLongTermMemoryRuntimeSettings: wrap(buildLongTermMemoryRuntimeSettings, ['workspaceSettings']),
  getLongTermMemoryDisabledReason: wrap(getLongTermMemoryDisabledReason, ['workspaceSettings']),
  getEffectiveLongTermMemoryEnabled: wrap(getEffectiveLongTermMemoryEnabled, ['workspaceSettings']),
  getActiveWorkspaceMemoryPaths: wrap(getActiveWorkspaceMemoryPaths, []),
  ensureActiveWorkspaceHarnessScaffold: wrap(ensureActiveWorkspaceHarnessScaffold, []),
  confirmAndInitializeWorkspaceHarness: wrap(confirmAndInitializeWorkspaceHarness, []),
  createCodeGraphTerminal: wrap(createCodeGraphTerminal, []),
  installCodeGraphForWorkspace: wrap(installCodeGraphForWorkspace, []),
  isCodeGraphInstalling: wrap(isCodeGraphInstalling, []),
  buildArchitectureInitializationModelPrompt: wrap(buildArchitectureInitializationModelPrompt, []),
  maybePromptInitializeArchitectureWithAi: wrap(maybePromptInitializeArchitectureWithAi, ['currentCli', 'workspaceSettings', 'promptHistoryStore', 'activeWorkspaceKey']),
  getGlobalAutoCompactContextAfterRun: wrap(getGlobalAutoCompactContextAfterRun, ['workspaceSettings']),
  getGlobalLoopPlusDecisionSubtaskMax: wrap(getGlobalLoopPlusDecisionSubtaskMax, []),
  getEffectiveLoopPlusDecisionSubtaskMax: wrap(getEffectiveLoopPlusDecisionSubtaskMax, []),
  getModelStoreOptions: wrap(getModelStoreOptions, []),
  getWorkspaceSettingsStoreOptions: wrap(getWorkspaceSettingsStoreOptions, ['activeWorkspaceKey']),
  getPromptHistoryStoreOptions: wrap(getPromptHistoryStoreOptions, ['currentCli', 'activeWorkspaceKey']),
  errorToMessage: wrap(errorToMessage, []),
  ensureCliModelStore: wrap(ensureCliModelStore, []),
  readModelStore: wrap(readModelStore, []),
  writeModelStore: wrap(writeModelStore, []),
  loadModelStore: wrap(loadModelStore, []),
  getActiveConfigIdForCli: wrap(getActiveConfigIdForCli, ['activeWorkspaceKey']),
  prepareConfigModels,
  prepareOpenCodeModels,
  refreshConfigModels: wrap(refreshConfigModels, ['currentCli', 'activeWorkspaceKey']),
  getSelectedCliModel: wrap(getSelectedCliModel, ['modelStore', 'activeWorkspaceKey']),
  getCliModelSelectionCapability: (cli: CliName, feature: CliModelSelectionFeature) => cliModelSelectionStrategies[cli].getCapability(feature),
  getSelectedLoopCliModel: wrap(getSelectedLoopCliModel, ['modelStore', 'activeWorkspaceKey']),
  getSelectedLoopThinkingMode: wrap(getSelectedLoopThinkingMode, ['modelStore', 'activeWorkspaceKey']),
  getSelectedLoopSubtaskCli: wrap(getSelectedLoopSubtaskCli, ['modelStore']),
  selectLoopSubtaskCli: wrap(selectLoopSubtaskCli, ['modelStore']),
  selectLoopFrontendCli: wrap(selectLoopFrontendCli, ['modelStore']),
  getSelectedLoopFrontendCli: wrap(getSelectedLoopFrontendCli, ['modelStore']),
  selectLoopFullstackCli: wrap(selectLoopFullstackCli, ['modelStore']),
  getSelectedLoopFullstackCli: wrap(getSelectedLoopFullstackCli, ['modelStore']),
  selectLoopSubtaskMode: wrap(selectLoopSubtaskMode, ['modelStore']),
  getSelectedLoopSubtaskMode: wrap(getSelectedLoopSubtaskMode, ['modelStore']),
  setLoopRoleExplicitModel: wrap(setLoopRoleExplicitModel, ['modelStore']),
  setLoopRoleThinking: wrap(setLoopRoleThinking, ['modelStore']),
  seedLoopFullstackRole: wrap(seedLoopFullstackRole, ['modelStore', 'activeWorkspaceKey']),
  getLoopRoleExplicitModel: wrap(getLoopRoleExplicitModel, ['modelStore']),
  refreshLoopSubtaskOpenCodeModels: wrap(refreshLoopSubtaskOpenCodeModels, ['modelStore', 'currentCli', 'activeWorkspaceKey', 'openCodeModelsState', 'openCodeThinkingConfigId']),
  getLoopSubtaskOpenCodeModels: wrap(getLoopSubtaskOpenCodeModels, ['modelStore', 'currentCli', 'activeWorkspaceKey', 'openCodeModelsState', 'openCodeThinkingConfigId']),
  getManagedModelOptionsForCli: wrap(getManagedModelOptionsForCli, ['modelStore', 'activeWorkspaceKey']),
  getModelOptionsForCli: wrap(getModelOptionsForCli, ['modelStore', 'activeWorkspaceKey']),
  cacheGrokConfigModels: wrap(cacheGrokConfigModels, []),
  refreshGrokConfigModels: wrap(refreshGrokConfigModels, ['currentCli', 'activeWorkspaceKey']),
  resolveGrokModelForRun,
  cacheKimiCodeConfigModels: wrap(cacheKimiCodeConfigModels, []),
  refreshKimiCodeConfigModels: wrap(refreshKimiCodeConfigModels, ['currentCli', 'activeWorkspaceKey']),
  resolveKimiCodeModelForRun,
  resolveKimiModelWireForRun,
  refreshZcodeConfigModels: wrap(refreshZcodeConfigModels, ['currentCli', 'activeWorkspaceKey']),
  resolveZcodeModelWireForRun,
  cacheDshConfigModels: wrap(cacheDshConfigModels, []),
  refreshDshConfigModels: wrap(refreshDshConfigModels, ['currentCli', 'activeWorkspaceKey']),
  resolveDshModelForRun: wrap(resolveDshModelForRun, ['activeWorkspaceKey']),
  resolveDshModelWireForRun: wrap(resolveDshModelWireForRun, ['activeWorkspaceKey']),
  getModelDisplayName: wrap(getModelDisplayName, ['modelStore', 'activeWorkspaceKey']),
  selectCliModel: wrap(selectCliModel, ['modelStore', 'activeWorkspaceKey']),
  selectCliLoopModel: wrap(selectCliLoopModel, ['modelStore', 'activeWorkspaceKey']),
  setSelectedLoopThinkingMode: wrap(setSelectedLoopThinkingMode, ['modelStore', 'activeWorkspaceKey']),
  updateOpenCodeRoleModelForConfig: wrap(updateOpenCodeRoleModelForConfig, ['modelStore']),
  addCliModel: wrap(addCliModel, ['modelStore', 'activeWorkspaceKey']),
  renameCliModel: wrap(renameCliModel, ['modelStore', 'activeWorkspaceKey']),
  deleteCliModel: wrap(deleteCliModel, ['modelStore', 'activeWorkspaceKey']),
  moveCliModel: wrap(moveCliModel, ['modelStore', 'activeWorkspaceKey']),
  manageKimiCodeModelList: wrap(manageKimiCodeModelList, ['modelStore', 'activeWorkspaceKey']),
  getEffectiveCliArgs: wrap(getEffectiveCliArgs, []),
  buildModelState: wrap(buildModelState, ['modelStore', 'activeWorkspaceKey', 'workspaceSettings']),
  loadWorkspaceSettings: wrap(loadWorkspaceSettings, ['activeWorkspaceKey']),
  saveWorkspaceSettings: wrap(saveWorkspaceSettings, ['activeWorkspaceKey']),
  trySaveWorkspaceSettings: wrap(trySaveWorkspaceSettings, ['activeWorkspaceKey']),
  loadPromptHistoryStore: wrap(loadPromptHistoryStore, ['currentCli', 'activeWorkspaceKey']),
  ensurePromptHistoryStore: wrap(ensurePromptHistoryStore, ['currentCli', 'activeWorkspaceKey']),
  buildPromptHistoryState: wrap(buildPromptHistoryState, ['promptHistoryStore', 'currentCli', 'activeWorkspaceKey']),
  recordPromptHistory: wrap(recordPromptHistory, ['promptHistoryStore', 'currentCli', 'activeWorkspaceKey']),
  setPromptHistoryFavorite: wrap(setPromptHistoryFavorite, ['promptHistoryStore', 'currentCli', 'activeWorkspaceKey']),
  setPromptHistoryGlobal: wrap(setPromptHistoryGlobal, ['promptHistoryStore', 'currentCli', 'activeWorkspaceKey']),
  clearPromptHistory: wrap(clearPromptHistory, ['promptHistoryStore', 'currentCli', 'activeWorkspaceKey']),
  getPromptHistoryFilePath: wrap(getPromptHistoryFilePath, ['currentCli', 'activeWorkspaceKey']),
  readPromptHistoryFile: wrap(readPromptHistoryFile, ['currentCli', 'activeWorkspaceKey']),
  writePromptHistoryFile: wrap(writePromptHistoryFile, ['currentCli', 'activeWorkspaceKey']),
  deletePromptHistoryFile: wrap(deletePromptHistoryFile, ['currentCli', 'activeWorkspaceKey']),
  cleanupPromptHistoryRetentionAcrossWorkspaces: wrap(cleanupPromptHistoryRetentionAcrossWorkspaces, ['currentCli', 'activeWorkspaceKey']),
  collectWorkspaceKeysForPromptHistoryCleanup: wrap(collectWorkspaceKeysForPromptHistoryCleanup, ['currentCli', 'activeWorkspaceKey']),
};
}

export function schedulingModeForInteractiveMode(mode: unknown): "event_driven" | undefined {
  return mode === LOOP_PLUS_INTERACTIVE_MODE ? "event_driven" : undefined;
}
