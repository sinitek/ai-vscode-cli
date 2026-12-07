import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { createHash } from "crypto";
import { getCliCommand, getThinkingMode } from "../cli/config";
import { createCodeGraphInstallController } from "./codeGraphInstallController";
import { inspectCodeGraphStatus } from "../cli/codegraphStatus";
import { resolveOpenCodeModelForConfig } from "../cli/modelArgs";
import { CLI_LIST, LOOP_PLUS_INTERACTIVE_MODE, type CliName, type InteractiveMode, type OpenCodeThinkingMessageKey, type OpenCodeThinkingState, type ThinkingMode } from "../cli/types";
import { normalizeOpenCodeModelRole, parseOpenCodeConfigModels, toOpenCodeConfigFieldRole, validateOpenCodeModelOverride, type OpenCodeCanonicalModelRole, type OpenCodeModelRoleInput, type ParsedOpenCodeConfigModels } from "../cli/opencodeconfigmodels";
import { type OpenCodeThinkingCapability } from "../cli/openCodeModelCapabilities";
import { isOpenCodeThinkingEffort, normalizeOpenCodeThinkingEffort, OPENCODE_THINKING_EFFORTS } from "../cli/openCodeThinkingEffort";
import * as configService from "../config/configService";
import { type DshConfigModels, type DshReasoningOption } from "../cli/dshConfigModels";
import { type GrokConfigModels } from "../cli/grokConfigModels";
import { changeKimiCodeConfigModelList, type KimiCodeConfigModels, type KimiCodeModelListChange } from "../config/kimiCodeConfig";
import { ConfiguredModelRepository } from "../config/configuredModelRepository";
import { LOOP_MAIN_AI_FAILURE_LIMIT } from "../loopMainFailure";
import { resolveLoopPlusDecisionSubtaskMax } from "../loopPlusDecision";
import { resolveEffectiveLoopTaskDispatchLimit } from "../loopPlusDecision";
import { getLongTermMemoryRuntimeDisableReason, isLongTermMemoryRuntimeEnabled, type MemoryRuntimeGateSettings } from "../memory/runtimeGate";
import { resolveWorkspaceMemoryPaths } from "../memory/memoryPaths";
import { ensureWorkspaceHarnessScaffold } from "../workspaceScaffold";
import { createCliModelSelectionStrategies } from "./cliModelSelectionStrategies";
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
import { resolveDshActivePatchPath, resolveGrokConfigPath, resolveKimiCodeConfigPath } from "../shared/userHomePaths";

export type ModelSettingsHostDeps = {
  getCurrentCli: () => CliName; setCurrentCli: (cli: CliName) => void;
  getModelStore: () => CliModelStore; setModelStore: (store: CliModelStore) => void;
  getWorkspaceSettings: () => WorkspaceSettings; setWorkspaceSettings: (settings: WorkspaceSettings) => void;
  getPromptHistoryStore: () => PromptHistoryStore; setPromptHistoryStore: (store: PromptHistoryStore) => void;
  getModelSelectionStoreState: () => ModelSelectionStoreState;
  getActiveWorkspaceKey: () => string;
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
}, (event, payload) => logError(event, payload));
let loadedConfigStates: {
  workspaceKey: string;
  states: NonNullable<PanelState["configStateByCli"]>;
  preferredIds: Partial<Record<CliName, string | null>>;
} | null = null;
const cliModelSelectionStrategies = createCliModelSelectionStrategies({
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

const hostStateKeys = [
  "currentCli", "modelStore", "workspaceSettings", "promptHistoryStore", "openCodeThinkingState",
  "openCodeSmallThinkingState", "openCodeModelsState", "openCodeThinkingContextKey",
  "openCodeThinkingConfigId", "openCodeThinkingExactModels", "openCodeThinkingRequestId", "activeWorkspaceKey",
] as const;
type HostStateKey = typeof hostStateKeys[number];
const stateLocks = new Map<HostStateKey, Promise<void>>();
function readHostField(key: HostStateKey): unknown {
  switch (key) {
    case "currentCli": return deps.getCurrentCli();
    case "modelStore": return deps.getModelStore();
    case "workspaceSettings": return deps.getWorkspaceSettings();
    case "promptHistoryStore": return deps.getPromptHistoryStore();
    case "openCodeThinkingState": return deps.getOpenCodeThinkingState();
    case "openCodeSmallThinkingState": return deps.getOpenCodeSmallThinkingState();
    case "openCodeModelsState": return deps.getOpenCodeModelsState();
    case "openCodeThinkingContextKey": return deps.getOpenCodeThinkingContextKey();
    case "openCodeThinkingConfigId": return deps.getOpenCodeThinkingConfigId();
    case "openCodeThinkingExactModels": return deps.getOpenCodeThinkingExactModels();
    case "openCodeThinkingRequestId": return deps.getOpenCodeThinkingRequestId();
    case "activeWorkspaceKey": return deps.getActiveWorkspaceKey();
  }
}
function writeHostField(key: HostStateKey, state: HostState): void {
  switch (key) {
    case "currentCli": deps.setCurrentCli(state.currentCli); break;
    case "modelStore": deps.setModelStore(state.modelStore); break;
    case "workspaceSettings": deps.setWorkspaceSettings(state.workspaceSettings); break;
    case "promptHistoryStore": deps.setPromptHistoryStore(state.promptHistoryStore); break;
    case "openCodeThinkingState": deps.setOpenCodeThinkingState(state.openCodeThinkingState); break;
    case "openCodeSmallThinkingState": deps.setOpenCodeSmallThinkingState(state.openCodeSmallThinkingState); break;
    case "openCodeModelsState": deps.setOpenCodeModelsState(state.openCodeModelsState); break;
    case "openCodeThinkingContextKey": deps.setOpenCodeThinkingContextKey(state.openCodeThinkingContextKey); break;
    case "openCodeThinkingConfigId": deps.setOpenCodeThinkingConfigId(state.openCodeThinkingConfigId); break;
    case "openCodeThinkingExactModels": deps.setOpenCodeThinkingExactModels(state.openCodeThinkingExactModels); break;
    case "openCodeThinkingRequestId": deps.setOpenCodeThinkingRequestId(state.openCodeThinkingRequestId); break;
  }
}
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}
function cloneOperationValue<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  try { return structuredClone(value); } catch {
    try { return JSON.parse(JSON.stringify(value)) as T; } catch { return value; }
  }
}
function readHostState(keys: readonly HostStateKey[]): HostState {
  const values: Partial<HostState> = {};
  for (const key of keys) {
    const hostValue = readHostField(key);
    (values as any)[key] = cloneOperationValue(hostValue);
    // Model selection helpers use immutable top-level updates and intentionally retain
    // nested option/config references. Keep the host-owned store as the operation input.
    if (key === "modelStore") modelStore = hostValue as CliModelStore;
  }
  const state = values as HostState;
  if (keys.includes("currentCli")) currentCli = state.currentCli;
  if (keys.includes("workspaceSettings")) workspaceSettings = state.workspaceSettings;
  if (keys.includes("promptHistoryStore")) promptHistoryStore = state.promptHistoryStore;
  if (keys.includes("openCodeThinkingState")) openCodeThinkingState = state.openCodeThinkingState;
  if (keys.includes("openCodeSmallThinkingState")) openCodeSmallThinkingState = state.openCodeSmallThinkingState;
  if (keys.includes("openCodeModelsState")) openCodeModelsState = state.openCodeModelsState;
  if (keys.includes("openCodeThinkingContextKey")) openCodeThinkingContextKey = state.openCodeThinkingContextKey;
  if (keys.includes("openCodeThinkingConfigId")) openCodeThinkingConfigId = state.openCodeThinkingConfigId;
  if (keys.includes("openCodeThinkingExactModels")) openCodeThinkingExactModels = state.openCodeThinkingExactModels;
  if (keys.includes("openCodeThinkingRequestId")) openCodeThinkingRequestId = state.openCodeThinkingRequestId;
  if (keys.includes("activeWorkspaceKey")) activeWorkspaceKey = state.activeWorkspaceKey;
  return state;
}
function currentOwnedState(keys: readonly HostStateKey[]): HostState {
  const values: Partial<HostState> = {};
  for (const key of keys) (values as any)[key] = ({
    currentCli, modelStore, workspaceSettings, promptHistoryStore, openCodeThinkingState, openCodeSmallThinkingState,
    openCodeModelsState, openCodeThinkingContextKey, openCodeThinkingConfigId, openCodeThinkingExactModels,
    openCodeThinkingRequestId, activeWorkspaceKey,
  } as HostState)[key];
  return values as HostState;
}
function commitHostState(keys: readonly HostStateKey[], before: HostState): void {
  const after = currentOwnedState(keys);
  for (const key of keys) {
    if (key === "activeWorkspaceKey" || sameValue(before[key], after[key])) continue;
    // Commit only state this operation changed and only while the host still has its input value.
    if (sameValue(readHostField(key), before[key])) writeHostField(key, after);
  }
}
function withStateLocks<T>(keys: readonly HostStateKey[], operation: () => T | Promise<T>): Promise<T> {
  const orderedKeys = [...new Set(keys)].sort();
  const previous = orderedKeys.map((key) => stateLocks.get(key)).filter((lock): lock is Promise<void> => Boolean(lock));
  let release!: () => void;
  const ownLock = new Promise<void>((resolve) => { release = resolve; });
  for (const key of orderedKeys) stateLocks.set(key, ownLock);
  const finish = () => {
    for (const key of orderedKeys) if (stateLocks.get(key) === ownLock) stateLocks.delete(key);
    release();
  };
  if (previous.length === 0) {
    try { return Promise.resolve(operation()).finally(finish); }
    catch (error) { finish(); return Promise.reject(error); }
  }
  return Promise.all(previous).then(operation).finally(finish);
}
type HostStateOwnership = readonly HostStateKey[] | ((...args: any[]) => readonly HostStateKey[]);
function wrap<T extends (...args: any[]) => any>(fn: T, ownership: HostStateOwnership = []): T {
  const invoke = (...args: Parameters<T>): ReturnType<T> => {
    const keys = typeof ownership === "function" ? ownership(...args) : ownership;
    const before = readHostState(keys);
    const result = fn(...args);
    if (result && typeof (result as unknown as Promise<unknown>).then === "function") {
      return (result as unknown as Promise<unknown>).then((value) => { commitHostState(keys, before); return value; }, (error) => { commitHostState(keys, before); throw error; }) as ReturnType<T>;
    }
    commitHostState(keys, before);
    return result;
  };
  if (fn.constructor.name !== "AsyncFunction") return invoke as T;
  return ((...args: Parameters<T>) => {
    const keys = typeof ownership === "function" ? ownership(...args) : ownership;
    return withStateLocks(keys, () => invoke(...args));
  }) as T;
}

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

async function refreshOpenCodeThinkingState(configState: PanelState["configState"]): Promise<void> {
  const selectedCli = deps.getCurrentCli();
  const stateBeforePublish = {
    modelStore: cloneOperationValue(modelStore), thinking: cloneOperationValue(openCodeThinkingState),
    smallThinking: cloneOperationValue(openCodeSmallThinkingState), models: cloneOperationValue(openCodeModelsState),
    contextKey: openCodeThinkingContextKey, configId: openCodeThinkingConfigId,
    exactModels: cloneOperationValue(openCodeThinkingExactModels), requestId: openCodeThinkingRequestId,
  };
  const publishIfChanged = (key: HostStateKey, before: unknown, after: unknown, setter: () => void) => {
    if (!sameValue(before, after) && sameValue(readHostField(key), before)) setter();
  };
  if (selectedCli !== "opencode") {
    openCodeThinkingRequestId += 1;
    openCodeThinkingContextKey = `inactive:${selectedCli}`;
    openCodeThinkingConfigId = null;
    openCodeThinkingExactModels = { main: null, subtask: null };
    openCodeThinkingState = buildDefaultOpenCodeThinkingState();
    openCodeSmallThinkingState = buildDefaultOpenCodeThinkingState();
    openCodeModelsState = undefined;
    publishIfChanged("openCodeThinkingState", stateBeforePublish.thinking, openCodeThinkingState, () => deps.setOpenCodeThinkingState(openCodeThinkingState));
    publishIfChanged("openCodeSmallThinkingState", stateBeforePublish.smallThinking, openCodeSmallThinkingState, () => deps.setOpenCodeSmallThinkingState(openCodeSmallThinkingState));
    publishIfChanged("openCodeModelsState", stateBeforePublish.models, openCodeModelsState, () => deps.setOpenCodeModelsState(openCodeModelsState));
    publishIfChanged("openCodeThinkingContextKey", stateBeforePublish.contextKey, openCodeThinkingContextKey, () => deps.setOpenCodeThinkingContextKey(openCodeThinkingContextKey));
    publishIfChanged("openCodeThinkingConfigId", stateBeforePublish.configId, openCodeThinkingConfigId, () => deps.setOpenCodeThinkingConfigId(openCodeThinkingConfigId));
    publishIfChanged("openCodeThinkingExactModels", stateBeforePublish.exactModels, openCodeThinkingExactModels, () => deps.setOpenCodeThinkingExactModels(openCodeThinkingExactModels));
    publishIfChanged("openCodeThinkingRequestId", stateBeforePublish.requestId, openCodeThinkingRequestId, () => deps.setOpenCodeThinkingRequestId(openCodeThinkingRequestId));
    return;
  }

  const configId = deps.resolveModelConfigIdForCli("opencode", configState);
  const activeConfig = configId
    ? await configService.getConfigById("opencode", configId)
    : await configService.getCurrentConfig("opencode");
  const configContent = activeConfig?.content ?? "{}";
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
    return;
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
  // Publish the complete refresh result before notifying the panel. `postPanelState` may
  // synchronously re-enter host APIs while it builds the outgoing PanelState.
  publishIfChanged("modelStore", stateBeforePublish.modelStore, modelStore, () => deps.setModelStore(modelStore));
  publishIfChanged("openCodeThinkingState", stateBeforePublish.thinking, openCodeThinkingState, () => deps.setOpenCodeThinkingState(openCodeThinkingState));
  publishIfChanged("openCodeSmallThinkingState", stateBeforePublish.smallThinking, openCodeSmallThinkingState, () => deps.setOpenCodeSmallThinkingState(openCodeSmallThinkingState));
  publishIfChanged("openCodeModelsState", stateBeforePublish.models, openCodeModelsState, () => deps.setOpenCodeModelsState(openCodeModelsState));
  publishIfChanged("openCodeThinkingContextKey", stateBeforePublish.contextKey, openCodeThinkingContextKey, () => deps.setOpenCodeThinkingContextKey(openCodeThinkingContextKey));
  publishIfChanged("openCodeThinkingConfigId", stateBeforePublish.configId, openCodeThinkingConfigId, () => deps.setOpenCodeThinkingConfigId(openCodeThinkingConfigId));
  publishIfChanged("openCodeThinkingExactModels", stateBeforePublish.exactModels, openCodeThinkingExactModels, () => deps.setOpenCodeThinkingExactModels(openCodeThinkingExactModels));
  publishIfChanged("openCodeThinkingRequestId", stateBeforePublish.requestId, openCodeThinkingRequestId, () => deps.setOpenCodeThinkingRequestId(openCodeThinkingRequestId));
  void postPanelState();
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

function normalizeThinkingModeForCli(cli: CliName, mode: ThinkingMode): ThinkingMode {
  if (cli === "dsh" && mode === "off") {
    return "high";
  }
  if (cli === "grok" || cli === "dsh" || cli === "zcode" || cli === "opencode") {
    return mode;
  }
  if (cli === "kimi-code") {
    // kimi-code 支持 max，且不使用 codex 风格的 off→low 归一。
    // 非超集取值不在此处改写：真实可用档位由 ACP 会话公布，运行期只应用公布值。
    return mode;
  }
  if (cli !== "codex" && cli !== "claude" && mode === "max") {
    return "high";
  }
  if (cli !== "codex" && cli !== "claude" && mode === "xhigh") {
    return "high";
  }
  if (cli === "codex" && mode === "off") {
    return "low";
  }
  return mode;
}

function getWorkspaceThinkingMode(cli: CliName): ThinkingMode {
  if (workspaceSettings.thinkingMode && isThinkingMode(workspaceSettings.thinkingMode)) {
    return normalizeThinkingModeForCli(cli, workspaceSettings.thinkingMode);
  }
  return getThinkingMode(cli);
}

function getCliModelThinkingKey(model: string | null): string {
  return normalizeCliModelName(model) ?? DEFAULT_MODEL_STORE_KEY;
}

function getStoredCliModelThinkingMode(cli: CliName, model: string | null): ThinkingMode | null {
  const cliThinking = modelStore?.thinkingByCliAndModel?.[cli];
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
    "目标：",
    "- 阅读当前项目的真实目录、README、package/config、现有文档和关键源码入口。",
    "- 按当前项目实际架构更新根级 ARCHITECTURE.md。",
    "- 保留 Harness 模板要求的结构化、可导航、AI 友好风格，但不要写成通用模板或安装说明。",
    "- 内容应覆盖项目使命、运行边界、主要模块、数据/配置存储、关键流程、扩展点、验证方式和维护注意事项。",
    "",
    "范围与约束：",
    "- 只修改当前工作区根级 ARCHITECTURE.md；除非发现事实来源文档必须同步，否则不要改其他文件。",
    "- 不要替换技术栈，不要做无关重构，不要提交密钥、账号或机器私有信息。",
    "- 如果现有 ARCHITECTURE.md 已有项目特有内容，先保留有价值事实，再补齐缺失结构。",
    "- 如果某些架构事实无法自动确认，在 ARCHITECTURE.md 中明确标为待确认，不要编造。",
    "",
    "执行步骤：",
    "1. 快速读取 README.md、package.json、src/、media/、docs/、.ch/docs/ 中与插件运行相关的事实来源。",
    "2. 识别这是 VS Code 插件项目，并归纳 UI webview、extension host、CLI 调用、配置/历史/任务数据、Harness/记忆骨架等边界。",
    "3. 更新 ARCHITECTURE.md，使后续 AI 进入仓库时可以据此理解项目结构和修改边界。",
    "4. 运行最小相关验证；Node/TypeScript 项目至少执行 npm run build，若失败需说明原因和影响。",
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

async function refreshConfigModels(states: Record<CliName, PanelState["configState"]>): Promise<void> {
  loadedConfigStates = {
    workspaceKey: activeWorkspaceKey,
    states,
    preferredIds: Object.fromEntries(CLI_LIST.map((cli) => [cli, deps.getWorkspacePreferredConfigIdForCli(cli)])),
  };
  const currentState = states[currentCli];
  await Promise.all([
    refreshCodexConfigModel(currentState),
    refreshGrokConfigModels(currentState),
    refreshKimiCodeConfigModels(currentState),
    refreshZcodeConfigModels(currentState),
    refreshDshConfigModels(currentState),
  ]);
}

async function refreshCodexConfigModel(configState: PanelState["configState"]): Promise<void> {
  await configuredModels.refreshCodexConfigModel(resolveConfigModelId("codex", configState));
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
  return configuredModels.resolveKimiCodeModelForRun(selectedModel, () => getActiveConfigIdForCli("kimi-code"));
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
  return configuredModels.resolveZcodeModelWireForRun(selectedModel, () => getActiveConfigIdForCli("zcode"));
}

async function resolveDshModelForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveDshModelForRun(selectedModel, getActiveConfigIdForCli("dsh"));
}

async function resolveDshModelWireForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveDshModelWireForRun(selectedModel, getActiveConfigIdForCli("dsh"));
}

async function resolveGrokModelForRun(selectedModel: string | null): Promise<string> {
  return configuredModels.resolveGrokModelForRun(selectedModel, () => getActiveConfigIdForCli("grok"));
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
  const storedMain = getOpenCodeRoleModelFromStore(modelStore, configId, "main");
  const storedSubtask = getOpenCodeRoleModelFromStore(modelStore, configId, "subtask");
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

async function refreshLoopSubtaskOpenCodeModels(configState?: PanelState["configState"]): Promise<void> {
  if (currentCli === "opencode" && openCodeModelsState) {
    loopSubtaskOpenCodeModelsState = openCodeModelsState;
    return;
  }
  const configId = configState ? configState.activeConfigId : getActiveConfigIdForCli("opencode");
  try {
    const activeConfig = configId
      ? await configService.getConfigById("opencode", configId)
      : await configService.getCurrentConfig("opencode");
    if (!activeConfig) {
      loopSubtaskOpenCodeModelsState = {
        models: [],
        issues: [{ code: "provider-not-found", messageKey: "opencodeModels.issue.provider-not-found" }],
      };
      return;
    }
    loopSubtaskOpenCodeModelsState = openCodeModelsFromParsed(
      parseOpenCodeConfigModels(activeConfig.content ?? "{}"),
      configId,
    );
  } catch {
    loopSubtaskOpenCodeModelsState = {
      models: [],
      issues: [{ code: "metadata-unavailable", messageKey: "opencodeModels.issue.metadata-unavailable" }],
    };
  }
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
  refreshConfigModels: wrap(refreshConfigModels, ['currentCli', 'activeWorkspaceKey']),
  getSelectedCliModel: wrap(getSelectedCliModel, ['modelStore', 'activeWorkspaceKey']),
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
  resolveGrokModelForRun: wrap(resolveGrokModelForRun, ['activeWorkspaceKey']),
  cacheKimiCodeConfigModels: wrap(cacheKimiCodeConfigModels, []),
  refreshKimiCodeConfigModels: wrap(refreshKimiCodeConfigModels, ['currentCli', 'activeWorkspaceKey']),
  resolveKimiCodeModelForRun: wrap(resolveKimiCodeModelForRun, ['activeWorkspaceKey']),
  resolveKimiModelWireForRun: wrap(resolveKimiModelWireForRun, ['activeWorkspaceKey']),
  refreshZcodeConfigModels: wrap(refreshZcodeConfigModels, ['currentCli', 'activeWorkspaceKey']),
  resolveZcodeModelWireForRun: wrap(resolveZcodeModelWireForRun, ['activeWorkspaceKey']),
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
