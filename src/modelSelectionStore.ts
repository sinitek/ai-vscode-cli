import * as fs from "fs";
import * as path from "path";
import { applyModelArg, supportsCliManagedModelSelection } from "./cli/modelArgs";
import { getCliArgs } from "./cli/config";
import {
  CLI_LIST,
  type CliName,
  type ThinkingMode,
} from "./cli/types";
import type { PanelState } from "./webview/types";
import {
  normalizeOpenCodeModelRole,
  type OpenCodeCanonicalModelRole,
  type OpenCodeModelRoleInput,
} from "./cli/opencodeconfigmodels";
import type { LoopSubtaskMode } from "./loopPlusSubtaskMode";
import type {
  LoopPlusConfigRole,
  LoopTaskRoleForModelSelection,
  CliModelStore,
  ModelSelectionStoreState,
  ModelSelectionStoreOptions,
} from "./modelSelectionStoreTypes";

import {
  ensureCliModelStore,
  normalizeCliModelName,
  mergeUniqueModelNames,
  normalizeLoopModelRoleFlags,
  isLoopTaskRoleValue,
  isKnownThinkingMode,
} from "./modelSelectionStoreNormalization";

export type {
  LoopPlusConfigRole,
  LoopTaskRoleForModelSelection,
  CliModelStore,
  ModelSelectionStoreState,
  ModelSelectionStoreLogger,
  ModelSelectionStoreOptions,
} from "./modelSelectionStoreTypes";

export {
  ensureCliModelStore,
  normalizeCliModelName,
  mergeUniqueModelNames,
  normalizeLoopModelRoleFlags,
  isLoopTaskRoleValue,
} from "./modelSelectionStoreNormalization";

export function createEmptyModelSelectionStoreState(): ModelSelectionStoreState {
  return {
    store: ensureCliModelStore(),
    lastReadError: null,
    lastWriteError: null,
  };
}

function findCaseInsensitiveRecordKey<T>(
  record: Record<string, T> | undefined,
  key: string
): string | null {
  if (!record || typeof record !== "object") {
    return null;
  }
  const lowerKey = key.toLowerCase();
  return Object.keys(record).find((candidate) => candidate.toLowerCase() === lowerKey) ?? null;
}

export function readModelStore(
  state: ModelSelectionStoreState,
  options: ModelSelectionStoreOptions
): CliModelStore | undefined {
  try {
    if (!fs.existsSync(options.modelStoreFile)) {
      state.lastReadError = null;
      return undefined;
    }
    const raw = fs.readFileSync(options.modelStoreFile, "utf8");
    const parsed = JSON.parse(raw) as CliModelStore;
    state.lastReadError = null;
    return parsed;
  } catch (error) {
    state.lastReadError = errorToMessage(error);
    options.logError?.("model-store-read-error", {
      path: options.modelStoreFile,
      error: state.lastReadError,
    });
    return undefined;
  }
}

export function writeModelStore(
  state: ModelSelectionStoreState,
  store: CliModelStore,
  options: ModelSelectionStoreOptions
): void {
  try {
    fs.mkdirSync(path.dirname(options.modelStoreFile), { recursive: true });
    fs.writeFileSync(options.modelStoreFile, JSON.stringify(store, null, 2), "utf8");
    state.lastWriteError = null;
  } catch (error) {
    state.lastWriteError = errorToMessage(error);
    options.logError?.("model-store-write-error", {
      path: options.modelStoreFile,
      error: state.lastWriteError,
    });
  }
}

export function loadModelStore(
  state: ModelSelectionStoreState,
  options: ModelSelectionStoreOptions
): CliModelStore {
  const stored = readModelStore(state, options);
  if (state.lastReadError) {
    return ensureCliModelStore(undefined, options);
  }
  const normalized = ensureCliModelStore(stored, options);
  writeModelStore(state, normalized, options);
  return normalized;
}

function supportsConfigScopedCliModel(cli: CliName): boolean {
  return cli === "codex" || cli === "grok" || cli === "kimi-code";
}

function supportsLoopRoleModelStorage(cli: CliName): boolean {
  return cli === "codex" || cli === "grok" || cli === "kimi-code";
}

export function getSelectedCliModelFromStore(
  store: CliModelStore,
  cli: CliName,
  configId: string | null
): string | null {
  if (!configId || !supportsConfigScopedCliModel(cli)) {
    return null;
  }
  return normalizeCliModelName(store?.selectedByConfigId?.[configId]);
}

export function getOpenCodeVariantFromStore(
  store: CliModelStore,
  configId: string | null,
  model: string | null | undefined
): string | null {
  const normalizedModel = normalizeCliModelName(model);
  if (!configId || !normalizedModel) {
    return null;
  }
  return normalizeCliModelName(store.openCodeVariantByConfigAndModel?.[configId]?.[normalizedModel]);
}

export function getOpenCodeRoleVariantFromStore(
  store: CliModelStore,
  configId: string | null,
  model: string | null | undefined,
  role: OpenCodeModelRoleInput
): string | null {
  const normalizedModel = normalizeCliModelName(model);
  if (!configId || !normalizedModel) {
    return null;
  }
  const normalizedRole = normalizeOpenCodeModelRole(role);
  const roleVariant = normalizeCliModelName(
    store.openCodeVariantByConfigModelAndRole?.[configId]?.[normalizedModel]?.[normalizedRole]
  );
  if (roleVariant) {
    return roleVariant;
  }
  return normalizedRole === "main"
    ? getOpenCodeVariantFromStore(store, configId, normalizedModel)
    : null;
}

export function getOpenCodeRoleModelFromStore(
  store: CliModelStore,
  configId: string | null,
  role: OpenCodeModelRoleInput
): string | null {
  if (!configId) {
    return null;
  }
  const normalizedRole = normalizeOpenCodeModelRole(role);
  return normalizeCliModelName(ensureCliModelStore(store).openCodeRoleModelsByConfigId[configId]?.[normalizedRole]);
}

export function setOpenCodeRoleModelInStore(
  store: CliModelStore,
  configId: string | null,
  role: OpenCodeModelRoleInput,
  model: string | null
): CliModelStore {
  if (!configId) {
    return ensureCliModelStore(store);
  }
  const nextStore = ensureCliModelStore(store);
  const selection = { ...(nextStore.openCodeRoleModelsByConfigId[configId] ?? {}) };
  const normalizedRole = normalizeOpenCodeModelRole(role);
  const normalizedModel = normalizeCliModelName(model);
  if (normalizedModel) {
    selection[normalizedRole] = normalizedModel;
    nextStore.openCodeRoleModelsByConfigId[configId] = selection;
  } else {
    delete selection[normalizedRole];
    if (Object.keys(selection).length === 0) {
      delete nextStore.openCodeRoleModelsByConfigId[configId];
    } else {
      nextStore.openCodeRoleModelsByConfigId[configId] = selection;
    }
  }
  return ensureCliModelStore(nextStore);
}

export function setOpenCodeVariantInStore(
  store: CliModelStore,
  configId: string | null,
  model: string | null | undefined,
  variant: string | null | undefined
): CliModelStore {
  const normalizedModel = normalizeCliModelName(model);
  if (!configId || !normalizedModel) {
    return store;
  }
  const normalizedVariant = normalizeCliModelName(variant);
  const currentVariant = getOpenCodeVariantFromStore(store, configId, normalizedModel);
  if (currentVariant === normalizedVariant) {
    return store;
  }
  const nextStore: CliModelStore = {
    ...store,
    openCodeVariantByConfigAndModel: {
      ...(store.openCodeVariantByConfigAndModel ?? {}),
    },
  };
  const nextByModel = {
    ...(nextStore.openCodeVariantByConfigAndModel[configId] ?? {}),
  };
  if (normalizedVariant) {
    nextByModel[normalizedModel] = normalizedVariant;
  } else {
    delete nextByModel[normalizedModel];
  }
  if (Object.keys(nextByModel).length > 0) {
    nextStore.openCodeVariantByConfigAndModel[configId] = nextByModel;
  } else {
    delete nextStore.openCodeVariantByConfigAndModel[configId];
  }
  return nextStore;
}

export function setOpenCodeRoleVariantInStore(
  store: CliModelStore,
  configId: string | null,
  model: string | null | undefined,
  role: OpenCodeModelRoleInput,
  variant: string | null | undefined
): CliModelStore {
  const normalizedModel = normalizeCliModelName(model);
  if (!configId || !normalizedModel) {
    return store;
  }
  const normalizedRole = normalizeOpenCodeModelRole(role);
  const normalizedVariant = normalizeCliModelName(variant);
  const currentVariant = getOpenCodeRoleVariantFromStore(store, configId, normalizedModel, normalizedRole);
  if (currentVariant === normalizedVariant) {
    return store;
  }
  const nextStore: CliModelStore = {
    ...store,
    openCodeVariantByConfigModelAndRole: {
      ...(store.openCodeVariantByConfigModelAndRole ?? {}),
    },
  };
  const nextByModel = {
    ...(nextStore.openCodeVariantByConfigModelAndRole[configId] ?? {}),
  };
  const nextByRole = {
    ...(nextByModel[normalizedModel] ?? {}),
  };
  if (normalizedVariant) {
    nextByRole[normalizedRole] = normalizedVariant;
  } else {
    delete nextByRole[normalizedRole];
  }
  if (Object.keys(nextByRole).length > 0) {
    nextByModel[normalizedModel] = nextByRole;
  } else {
    delete nextByModel[normalizedModel];
  }
  if (Object.keys(nextByModel).length > 0) {
    nextStore.openCodeVariantByConfigModelAndRole[configId] = nextByModel;
  } else {
    delete nextStore.openCodeVariantByConfigModelAndRole[configId];
  }
  return ensureCliModelStore(nextStore);
}

export function getManagedModelOptionsForCliFromStore(
  store: CliModelStore,
  cli: CliName,
  configId: string | null
): string[] {
  if (!configId || !supportsConfigScopedCliModel(cli)) {
    return [];
  }
  const storedOptions = Array.isArray(store?.optionsByConfigId?.[configId])
    ? store.optionsByConfigId[configId] ?? []
    : [];
  return mergeUniqueModelNames(storedOptions);
}

export function getCliModelLoopRoleFlagsFromStore(
  store: CliModelStore,
  cli: CliName,
  model: string,
  configId: string | null
): { main: boolean; subtask: boolean } {
  const normalizedModel = normalizeCliModelName(model);
  if (!configId || !normalizedModel || !supportsLoopRoleModelStorage(cli)) {
    return { main: true, subtask: true };
  }
  const rolesByModel = store?.loopRolesByConfigId?.[configId];
  const matchedKey = findCaseInsensitiveRecordKey(rolesByModel, normalizedModel);
  return normalizeLoopModelRoleFlags(matchedKey ? rolesByModel[matchedKey] : undefined);
}

function createLoopModelRoleFlagsLookup(store: CliModelStore, configId: string) {
  const rolesByModel = store?.loopRolesByConfigId?.[configId];
  const firstKeyByModel = new Map<string, string>();
  if (rolesByModel && typeof rolesByModel === "object") {
    // Preserve the first match in raw key order, including whitespace in keys.
    for (const key of Object.keys(rolesByModel)) {
      const lowerKey = key.toLowerCase();
      if (!firstKeyByModel.has(lowerKey)) {
        firstKeyByModel.set(lowerKey, key);
      }
    }
  }
  return (modelName: string) => {
    const matchedKey = firstKeyByModel.get(modelName.toLowerCase());
    return normalizeLoopModelRoleFlags(matchedKey ? rolesByModel[matchedKey] : undefined);
  };
}

export function getModelOptionsForCliFromStore(
  store: CliModelStore,
  cli: CliName,
  configId: string | null
): string[] {
  if (!configId || !supportsConfigScopedCliModel(cli)) {
    return [];
  }
  const storedOptions = Array.isArray(store?.optionsByConfigId?.[configId])
    ? store.optionsByConfigId[configId] ?? []
    : [];
  const selectedModel = getSelectedCliModelFromStore(store, cli, configId);
  return mergeUniqueModelNames(
    storedOptions,
    selectedModel ? [selectedModel] : []
  );
}

export function getLoopModelOptionsForCliFromStore(
  store: CliModelStore,
  cli: CliName,
  role: LoopTaskRoleForModelSelection,
  configId: string | null
): string[] {
  if (!configId || !supportsLoopRoleModelStorage(cli)) {
    return [];
  }
  const options = getModelOptionsForCliFromStore(store, cli, configId);
  if (options.length === 0) {
    return options;
  }
  const getRoleFlags = createLoopModelRoleFlagsLookup(store, configId);
  return options.filter((modelName) => {
    const roleFlags = getRoleFlags(modelName);
    return role === "main" ? roleFlags.main : roleFlags.subtask;
  });
}

function getLoopModelOptionsByRole(
  store: CliModelStore,
  options: readonly string[],
  configId: string | null,
): Record<LoopTaskRoleForModelSelection, string[]> {
  const main: string[] = [];
  const subtask: string[] = [];
  if (configId && options.length > 0) {
    const getRoleFlags = createLoopModelRoleFlagsLookup(store, configId);
    for (const modelName of options) {
      const flags = getRoleFlags(modelName);
      if (flags.main) {
        main.push(modelName);
      }
      if (flags.subtask) {
        subtask.push(modelName);
      }
    }
  }
  return { main, subtask };
}

export function getSelectedLoopCliModelFromStore(
  store: CliModelStore,
  cli: CliName,
  role: LoopTaskRoleForModelSelection,
  configId: string | null
): string | null {
  if (cli === "opencode") {
    return getOpenCodeRoleModelFromStore(store, configId, role);
  }
  if (!configId || !supportsLoopRoleModelStorage(cli)) {
    return null;
  }
  return getSelectedLoopModelFromOptions(
    getLoopModelOptionsForCliFromStore(store, cli, role, configId),
    store?.selectedLoopByConfigId?.[configId]?.[role],
    getSelectedCliModelFromStore(store, cli, configId),
  );
}

function getSelectedLoopModelFromOptions(
  options: readonly string[],
  selectedByRole: string | undefined,
  selectedModel: string | null,
): string | null {
  for (const selected of [normalizeCliModelName(selectedByRole), selectedModel]) {
    if (selected) {
      const lowerSelected = selected.toLowerCase();
      if (options.some((modelName) => modelName.toLowerCase() === lowerSelected)) {
        return selected;
      }
    }
  }
  return options[0] ?? null;
}

function loopThinkingStorageKey(cli: CliName, model: string | null | undefined): string | null {
  return normalizeCliModelName(model) ?? (cli === "claude" ? "__default__" : null);
}

function supportsLoopRoleThinkingStorage(cli: CliName): boolean {
  return supportsLoopRoleModelStorage(cli) || cli === "claude" || cli === "dsh" || cli === "pi";
}

export function getSelectedLoopThinkingModeFromStore(
  store: CliModelStore,
  cli: CliName,
  role: LoopTaskRoleForModelSelection,
  model: string | null | undefined,
  configId: string | null
): ThinkingMode | null {
  const normalizedModel = loopThinkingStorageKey(cli, model);
  if (!configId || !supportsLoopRoleThinkingStorage(cli) || !normalizedModel) {
    return null;
  }
  const roleThinking = store?.loopThinkingByConfigId?.[configId]?.[role];
  const matchedKey = cli === "pi" ? normalizedModel : findCaseInsensitiveRecordKey(roleThinking, normalizedModel);
  if (!matchedKey) {
    return null;
  }
  const stored = roleThinking?.[matchedKey];
  return isKnownThinkingMode(stored) ? stored : null;
}

export function setSelectedLoopThinkingModeInStore(
  store: CliModelStore,
  cli: CliName,
  role: LoopTaskRoleForModelSelection,
  model: string | null | undefined,
  thinkingMode: ThinkingMode | null,
  configId: string | null
): CliModelStore {
  const normalizedModel = loopThinkingStorageKey(cli, model);
  if (!configId || !supportsLoopRoleThinkingStorage(cli) || !normalizedModel) {
    return ensureCliModelStore(store);
  }
  const nextStore = ensureCliModelStore(store);
  const currentByRole = nextStore.loopThinkingByConfigId[configId] ?? {};
  const nextByRole: Partial<Record<LoopTaskRoleForModelSelection, Record<string, ThinkingMode>>> = { ...currentByRole };
  const currentByModel = nextByRole[role] ?? {};
  const nextByModel = { ...currentByModel };
  const matchedKey = cli === "pi" ? normalizedModel : findCaseInsensitiveRecordKey(nextByModel, normalizedModel);
  const targetKey = matchedKey ?? normalizedModel;
  if (thinkingMode && isKnownThinkingMode(thinkingMode)) {
    nextByModel[targetKey] = thinkingMode;
  } else {
    delete nextByModel[targetKey];
  }
  if (Object.keys(nextByModel).length > 0) {
    nextByRole[role] = nextByModel;
  } else {
    delete nextByRole[role];
  }
  if (Object.keys(nextByRole).length > 0) {
    nextStore.loopThinkingByConfigId[configId] = nextByRole;
  } else {
    delete nextStore.loopThinkingByConfigId[configId];
  }
  return ensureCliModelStore(nextStore);
}

export function selectCliModelInStore(
  store: CliModelStore,
  cli: CliName,
  model: string | null,
  configId: string | null,
): CliModelStore {
  if (!configId || !supportsConfigScopedCliModel(cli)) {
    return ensureCliModelStore(store);
  }
  const normalized = normalizeCliModelName(model);
  const nextStore = ensureCliModelStore(store);
  if (normalized) {
    nextStore.optionsByConfigId[configId] = mergeUniqueModelNames(nextStore.optionsByConfigId[configId] ?? [], [normalized]);
    nextStore.selectedByConfigId[configId] = normalized;
  } else {
    delete nextStore.selectedByConfigId[configId];
  }
  return ensureCliModelStore(nextStore);
}

export function selectCliLoopModelInStore(
  store: CliModelStore,
  cli: CliName,
  role: LoopTaskRoleForModelSelection,
  model: string | null,
  configId: string | null,
): CliModelStore {
  if (cli === "opencode") {
    return setOpenCodeRoleModelInStore(store, configId, role, model);
  }
  if (!configId || !supportsLoopRoleModelStorage(cli)) {
    return ensureCliModelStore(store);
  }
  const nextStore = ensureCliModelStore(store);
  const existingSelection = nextStore.selectedLoopByConfigId[configId] ?? {};
  const nextSelection: Partial<Record<LoopTaskRoleForModelSelection, string>> = { ...existingSelection };
  const normalizedModel = normalizeCliModelName(model);
  if (!normalizedModel) {
    delete nextSelection[role];
    if (Object.keys(nextSelection).length === 0) {
      delete nextStore.selectedLoopByConfigId[configId];
    } else {
      nextStore.selectedLoopByConfigId[configId] = nextSelection;
    }
    return ensureCliModelStore(nextStore);
  }
  const roleOptions = getLoopModelOptionsForCliFromStore(store, cli, role, configId);
  const existsInRoleOptions = roleOptions.some((option) => option.toLowerCase() === normalizedModel.toLowerCase());
  if (!existsInRoleOptions) {
    return ensureCliModelStore(store);
  }
  nextSelection[role] = normalizedModel;
  nextStore.selectedLoopByConfigId[configId] = nextSelection;
  return ensureCliModelStore(nextStore);
}

type LoopRoleCliField =
  | "selectedLoopSubtaskCliByConfigId"
  | "selectedLoopFrontendCliByConfigId"
  | "selectedLoopFullstackCliByConfigId";

function getLoopRoleCliFromStore(
  store: CliModelStore | undefined,
  field: LoopRoleCliField,
  mainConfigId: string | null | undefined,
): CliName | null {
  if (!mainConfigId) {
    return null;
  }
  const normalized = ensureCliModelStore(store);
  return normalized[field][mainConfigId] ?? null;
}

function selectLoopRoleCliInStore(
  store: CliModelStore | undefined,
  field: LoopRoleCliField,
  mainConfigId: string | null | undefined,
  cli: CliName | null,
): CliModelStore {
  const nextStore = ensureCliModelStore(store);
  if (!mainConfigId) {
    return nextStore;
  }
  if (!cli) {
    delete nextStore[field][mainConfigId];
    return nextStore;
  }
  nextStore[field][mainConfigId] = cli;
  return nextStore;
}

export function getSelectedLoopSubtaskCliFromStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
): CliName | null {
  return getLoopRoleCliFromStore(store, "selectedLoopSubtaskCliByConfigId", mainConfigId);
}

export function selectLoopSubtaskCliInStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
  cli: CliName | null,
): CliModelStore {
  return selectLoopRoleCliInStore(store, "selectedLoopSubtaskCliByConfigId", mainConfigId, cli);
}

export function getSelectedLoopFrontendModelFromStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
): string | null {
  if (!configId) {
    return null;
  }
  const normalized = ensureCliModelStore(store);
  return normalized.selectedLoopFrontendModelByConfigId[configId] ?? null;
}

export function selectLoopFrontendModelInStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  model: string | null,
): CliModelStore {
  const nextStore = ensureCliModelStore(store);
  if (!configId) {
    return nextStore;
  }
  const normalizedModel = normalizeCliModelName(model);
  if (!normalizedModel) {
    delete nextStore.selectedLoopFrontendModelByConfigId[configId];
    return nextStore;
  }
  nextStore.selectedLoopFrontendModelByConfigId[configId] = normalizedModel;
  return nextStore;
}

type IndependentLoopThinkingField =
  | "selectedLoopFrontendThinkingByConfigId"
  | "selectedLoopFullstackThinkingByConfigId";

function getIndependentLoopThinkingFromStore(
  store: CliModelStore | undefined,
  field: IndependentLoopThinkingField,
  configId: string | null | undefined,
  model: string | null | undefined,
): ThinkingMode | null {
  if (!configId) {
    return null;
  }
  const normalized = ensureCliModelStore(store);
  const key = normalizeCliModelName(model) ?? "__default__";
  return normalized[field][configId]?.[key] ?? null;
}

function setIndependentLoopThinkingInStore(
  store: CliModelStore | undefined,
  field: IndependentLoopThinkingField,
  configId: string | null | undefined,
  model: string | null | undefined,
  thinkingMode: ThinkingMode | null,
): CliModelStore {
  const nextStore = ensureCliModelStore(store);
  if (!configId) {
    return nextStore;
  }
  const key = normalizeCliModelName(model) ?? "__default__";
  const current = { ...(nextStore[field][configId] ?? {}) };
  if (thinkingMode && isKnownThinkingMode(thinkingMode)) {
    current[key] = thinkingMode;
  } else {
    delete current[key];
  }
  if (Object.keys(current).length > 0) {
    nextStore[field][configId] = current;
  } else {
    delete nextStore[field][configId];
  }
  return nextStore;
}

export function getSelectedLoopFrontendThinkingFromStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  model: string | null | undefined,
): ThinkingMode | null {
  return getIndependentLoopThinkingFromStore(store, "selectedLoopFrontendThinkingByConfigId", configId, model);
}

export function setSelectedLoopFrontendThinkingInStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  model: string | null | undefined,
  thinkingMode: ThinkingMode | null,
): CliModelStore {
  return setIndependentLoopThinkingInStore(store, "selectedLoopFrontendThinkingByConfigId", configId, model, thinkingMode);
}

export function getSelectedLoopFrontendCliFromStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
): CliName | null {
  return getLoopRoleCliFromStore(store, "selectedLoopFrontendCliByConfigId", mainConfigId);
}

export function selectLoopFrontendCliInStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
  cli: CliName | null,
): CliModelStore {
  return selectLoopRoleCliInStore(store, "selectedLoopFrontendCliByConfigId", mainConfigId, cli);
}

export function getSelectedLoopFullstackCliFromStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
): CliName | null {
  return getLoopRoleCliFromStore(store, "selectedLoopFullstackCliByConfigId", mainConfigId);
}

export function selectLoopFullstackCliInStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
  cli: CliName | null,
): CliModelStore {
  return selectLoopRoleCliInStore(store, "selectedLoopFullstackCliByConfigId", mainConfigId, cli);
}

export function getSelectedLoopSubtaskModeFromStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
): LoopSubtaskMode {
  if (!mainConfigId) {
    return "fullstack";
  }
  return ensureCliModelStore(store).selectedLoopSubtaskModeByConfigId[mainConfigId] ?? "fullstack";
}

export function selectLoopSubtaskModeInStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
  mode: LoopSubtaskMode,
): CliModelStore {
  const nextStore = ensureCliModelStore(store);
  if (!mainConfigId) {
    return nextStore;
  }
  nextStore.selectedLoopSubtaskModeByConfigId[mainConfigId] = mode;
  return nextStore;
}

export function getLoopRoleExplicitModelFromStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  role: LoopPlusConfigRole,
): { configured: boolean; model: string } {
  if (!configId) {
    return { configured: false, model: "" };
  }
  const bucket = ensureCliModelStore(store).loopRoleExplicitModelByConfigId[configId];
  if (!bucket || !Object.prototype.hasOwnProperty.call(bucket, role)) {
    return { configured: false, model: "" };
  }
  return { configured: true, model: bucket[role] ?? "" };
}

export function setLoopRoleExplicitModelInStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  role: LoopPlusConfigRole,
  model: string,
): CliModelStore {
  const nextStore = ensureCliModelStore(store);
  if (!configId) {
    return nextStore;
  }
  const current = { ...(nextStore.loopRoleExplicitModelByConfigId[configId] ?? {}) };
  current[role] = model.trim();
  nextStore.loopRoleExplicitModelByConfigId[configId] = current;
  if (role === "frontend") {
    if (current.frontend) {
      nextStore.selectedLoopFrontendModelByConfigId[configId] = current.frontend;
    } else {
      delete nextStore.selectedLoopFrontendModelByConfigId[configId];
    }
  }
  return nextStore;
}

export function getSelectedLoopFullstackThinkingFromStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  model: string | null | undefined,
): ThinkingMode | null {
  return getIndependentLoopThinkingFromStore(store, "selectedLoopFullstackThinkingByConfigId", configId, model);
}

export function setSelectedLoopFullstackThinkingInStore(
  store: CliModelStore | undefined,
  configId: string | null | undefined,
  model: string | null | undefined,
  thinkingMode: ThinkingMode | null,
): CliModelStore {
  return setIndependentLoopThinkingInStore(store, "selectedLoopFullstackThinkingByConfigId", configId, model, thinkingMode);
}

export function markLoopFullstackRoleSeededInStore(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
): CliModelStore {
  const nextStore = ensureCliModelStore(store);
  if (!mainConfigId) {
    return nextStore;
  }
  nextStore.loopFullstackRoleSeededByConfigId[mainConfigId] = true;
  return nextStore;
}

export function loopFullstackRoleNeedsSeed(
  store: CliModelStore | undefined,
  mainConfigId: string | null | undefined,
): boolean {
  if (!mainConfigId) {
    return false;
  }
  const normalized = ensureCliModelStore(store);
  if (normalized.loopFullstackRoleSeededByConfigId[mainConfigId]) {
    return false;
  }
  if (normalized.selectedLoopFullstackCliByConfigId[mainConfigId]) {
    return false;
  }
  return true;
}

export function setCliModelLoopRoleInStore(
  store: CliModelStore,
  cli: CliName,
  model: string,
  role: LoopTaskRoleForModelSelection,
  enabled: boolean,
  configId: string | null
): { store: CliModelStore; updated: boolean } {
  const normalizedModel = normalizeCliModelName(model);
  if (!configId || !normalizedModel || !supportsLoopRoleModelStorage(cli)) {
    return { store: ensureCliModelStore(store), updated: false };
  }
  const managedModels = getManagedModelOptionsForCliFromStore(store, cli, configId);
  const exists = managedModels.some((item) => item.toLowerCase() === normalizedModel.toLowerCase());
  if (!exists) {
    return { store: ensureCliModelStore(store), updated: false };
  }
  const nextStore = ensureCliModelStore(store);
  const existingFlags = getCliModelLoopRoleFlagsFromStore(store, cli, normalizedModel, configId);
  const nextFlags = {
    main: existingFlags.main,
    subtask: existingFlags.subtask,
  };
  if (role === "main") {
    nextFlags.main = enabled;
  } else {
    nextFlags.subtask = enabled;
  }
  if (!nextFlags.main && !nextFlags.subtask) {
    return { store: nextStore, updated: false };
  }
  const rolesByModel = {
    ...(nextStore.loopRolesByConfigId[configId] ?? {}),
  };
  rolesByModel[normalizedModel] = nextFlags;
  nextStore.loopRolesByConfigId[configId] = rolesByModel;

  const selectedByRole = nextStore.selectedLoopByConfigId[configId];
  if (selectedByRole) {
    const selectedModel = selectedByRole[role];
    if (selectedModel && selectedModel.toLowerCase() === normalizedModel.toLowerCase() && !enabled) {
      delete selectedByRole[role];
      if (Object.keys(selectedByRole).length === 0) {
        delete nextStore.selectedLoopByConfigId[configId];
      }
    }
  }

  return { store: ensureCliModelStore(nextStore), updated: true };
}

type ConfigModelChange = { previousKey: string; replacement: string | null };

function updateModelSelection<Key extends string>(
  selections: Partial<Record<Key, string>> | undefined,
  key: Key,
  { previousKey, replacement }: ConfigModelChange
): void {
  if (!selections || selections[key]?.toLowerCase() !== previousKey) {
    return;
  }
  if (replacement === null) {
    delete selections[key];
  } else {
    selections[key] = replacement;
  }
}

function updateModelKey<Value>(
  byModel: Record<string, Value> | undefined,
  { previousKey, replacement }: ConfigModelChange,
  preferredKey?: string
): void {
  if (!byModel) {
    return;
  }
  const matchingKeys = Object.keys(byModel).filter((key) => key.toLowerCase() === previousKey);
  if (matchingKeys.length === 0) {
    return;
  }
  const sourceKey = matchingKeys.find((key) => key === preferredKey) ?? matchingKeys[0];
  const value = byModel[sourceKey];
  for (const key of matchingKeys) {
    delete byModel[key];
  }
  if (replacement !== null) {
    byModel[replacement] = value;
  }
}

function updateConfigModelReferences(store: CliModelStore, configId: string, change: ConfigModelChange): void {
  const explicit = store.loopRoleExplicitModelByConfigId[configId];
  const legacyFrontend = store.selectedLoopFrontendModelByConfigId[configId];
  // Independent role readers use the selected model's exact spelling for thinking.
  updateModelKey(store.selectedLoopFrontendThinkingByConfigId[configId], change, explicit?.frontend ?? legacyFrontend);
  updateModelKey(store.selectedLoopFullstackThinkingByConfigId[configId], change, explicit?.fullstack);

  updateModelSelection(store.selectedByConfigId, configId, change);
  updateModelSelection(store.selectedLoopFrontendModelByConfigId, configId, change);
  updateModelKey(store.loopRolesByConfigId[configId], change);

  for (const role of ["main", "subtask"] as const) {
    updateModelSelection(store.selectedLoopByConfigId[configId], role, change);
    updateModelKey(store.loopThinkingByConfigId[configId]?.[role], change);
  }
  for (const role of ["frontend", "fullstack"] as const) {
    updateModelSelection(explicit, role, change);
  }
}

export function renameCliModelInStore(
  store: CliModelStore,
  cli: CliName,
  previousModel: string,
  nextModel: string,
  configId: string | null
): { store: CliModelStore; renamedModel: string | null } {
  const previousNormalized = normalizeCliModelName(previousModel);
  const nextNormalized = normalizeCliModelName(nextModel);
  if (!previousNormalized || !nextNormalized || !configId || !supportsConfigScopedCliModel(cli)) {
    return { store: ensureCliModelStore(store), renamedModel: null };
  }
  const previousKey = previousNormalized.toLowerCase();
  const nextKey = nextNormalized.toLowerCase();
  const nextStore = ensureCliModelStore(store);
  const currentOptions = nextStore.optionsByConfigId[configId] ?? [];
  if (previousKey !== nextKey && currentOptions.some((model) => model.toLowerCase() === nextKey)) {
    return { store: nextStore, renamedModel: null };
  }

  nextStore.optionsByConfigId[configId] = mergeUniqueModelNames(currentOptions.map((model) =>
    model.toLowerCase() === previousKey ? nextNormalized : model
  ));
  updateConfigModelReferences(nextStore, configId, { previousKey, replacement: nextNormalized });

  // Other profiles may still use either model name on this CLI.
  const cliThinking = nextStore.thinkingByCliAndModel[cli];
  if (cliThinking && cliThinking[nextNormalized] === undefined) {
    const matchedKey = findCaseInsensitiveRecordKey(cliThinking, previousNormalized);
    if (matchedKey) {
      cliThinking[nextNormalized] = cliThinking[matchedKey];
    }
  }

  return { store: ensureCliModelStore(nextStore), renamedModel: nextNormalized };
}

export function deleteCliModelFromStore(
  store: CliModelStore,
  cli: CliName,
  model: string,
  configId: string | null
): CliModelStore {
  const normalized = normalizeCliModelName(model);
  if (!normalized || !configId || !supportsConfigScopedCliModel(cli)) {
    return ensureCliModelStore(store);
  }
  const previousKey = normalized.toLowerCase();
  const nextStore = ensureCliModelStore(store);
  const currentOptions = nextStore.optionsByConfigId[configId] ?? [];
  nextStore.optionsByConfigId[configId] = currentOptions.filter((option) => option.toLowerCase() !== previousKey);
  updateConfigModelReferences(nextStore, configId, { previousKey, replacement: null });

  return ensureCliModelStore(nextStore);
}

export function moveCliModelInStore(
  store: CliModelStore,
  cli: CliName,
  model: string,
  direction: "up" | "down",
  configId: string | null
): { store: CliModelStore; movedModel: string | null } {
  const normalized = normalizeCliModelName(model);
  if (!normalized || !configId || !supportsConfigScopedCliModel(cli)) {
    return { store: ensureCliModelStore(store), movedModel: null };
  }
  const targetKey = normalized.toLowerCase();
  const nextStore = ensureCliModelStore(store);
  const currentOptions = [...(nextStore.optionsByConfigId[configId] ?? [])];
  const currentIndex = currentOptions.findIndex((modelName) => {
    const currentNormalized = normalizeCliModelName(modelName);
    return Boolean(currentNormalized && currentNormalized.toLowerCase() === targetKey);
  });
  if (currentIndex < 0) {
    return { store: nextStore, movedModel: null };
  }
  const nextIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
  if (nextIndex < 0 || nextIndex >= currentOptions.length) {
    return { store: nextStore, movedModel: normalized };
  }
  const swapped = currentOptions[currentIndex];
  currentOptions[currentIndex] = currentOptions[nextIndex];
  currentOptions[nextIndex] = swapped;
  nextStore.optionsByConfigId[configId] = mergeUniqueModelNames(currentOptions);
  return { store: ensureCliModelStore(nextStore), movedModel: normalized };
}

export function getModelOptionsForConfigFromStore(store: CliModelStore, configId: string | null): string[] {
  if (!configId) {
    return [];
  }
  return getModelOptionsForConfigFromNormalizedStore(ensureCliModelStore(store), configId);
}

function getModelOptionsForConfigFromNormalizedStore(store: CliModelStore, configId: string): string[] {
  const storedOptions = store.optionsByConfigId[configId] ?? [];
  const selectedModel = normalizeCliModelName(store.selectedByConfigId[configId]);
  return mergeUniqueModelNames(
    storedOptions,
    selectedModel ? [selectedModel] : []
  );
}

export function getManagedModelOptionsForConfigFromStore(store: CliModelStore, configId: string | null): string[] {
  if (!configId) {
    return [];
  }
  const normalizedStore = ensureCliModelStore(store);
  return mergeUniqueModelNames(normalizedStore.optionsByConfigId[configId] ?? []);
}

export function summarizeModelStoreByConfigId(store: CliModelStore): Record<string, number> {
  const normalizedStore = ensureCliModelStore(store);
  const configIds = new Set<string>([
    ...Object.keys(normalizedStore.optionsByConfigId),
    ...Object.keys(normalizedStore.selectedByConfigId),
  ]);
  const summary: Record<string, number> = {};
  Array.from(configIds)
    .sort((left, right) => left.localeCompare(right))
    .forEach((configId) => {
      summary[configId] = getModelOptionsForConfigFromNormalizedStore(normalizedStore, configId).length;
    });
  return summary;
}

export function countStoreModels(summary: Record<string, number>): number {
  return Object.values(summary).reduce((total, count) => total + count, 0);
}

export function getEffectiveCliArgs(cli: CliName, model: string | null): string[] {
  return applyModelArg(cli, getCliArgs(cli), model);
}

export function buildModelState(
  store: CliModelStore,
  getActiveConfigIdForCli: (cli: CliName) => string | null,
  activeConfigIdByCli: Partial<Record<CliName, string | null>> = {}
): PanelState["modelState"] {
  const normalizedStore = ensureCliModelStore(store);
  const selectedByCli = {} as Record<CliName, string | null>;
  const optionsByCli = {} as Record<CliName, string[]>;
  const managedByCli = {} as Record<CliName, string[]>;
  const selectedLoopByCli: NonNullable<PanelState["modelState"]["selectedLoopByCli"]> = {};
  const selectedLoopThinkingByCli: NonNullable<PanelState["modelState"]["selectedLoopThinkingByCli"]> = {};
  const loopOptionsByCli: NonNullable<PanelState["modelState"]["loopOptionsByCli"]> = {};
  const resolvedActiveConfigIdByCli: Partial<Record<CliName, string | null>> = {};
  for (const cli of CLI_LIST) {
    const providedConfigId = activeConfigIdByCli[cli];
    const activeConfigId = providedConfigId !== undefined ? providedConfigId : getActiveConfigIdForCli(cli);
    resolvedActiveConfigIdByCli[cli] = activeConfigId;
    const managedModels = getManagedModelOptionsForCliFromStore(store, cli, activeConfigId);
    selectedByCli[cli] = getSelectedCliModelFromStore(store, cli, activeConfigId);
    optionsByCli[cli] = getModelOptionsForCliFromStore(store, cli, activeConfigId);
    managedByCli[cli] = managedModels;
    if (supportsLoopRoleModelStorage(cli)) {
      const roleOptions = getLoopModelOptionsByRole(store, optionsByCli[cli], activeConfigId);
      const roleSelections = activeConfigId ? store?.selectedLoopByConfigId?.[activeConfigId] : undefined;
      const loopMainModel = getSelectedLoopModelFromOptions(roleOptions.main, roleSelections?.main, selectedByCli[cli]);
      const loopSubtaskModel = getSelectedLoopModelFromOptions(roleOptions.subtask, roleSelections?.subtask, selectedByCli[cli]);
      const loopMainThinkingMode = getSelectedLoopThinkingModeFromStore(store, cli, "main", loopMainModel, activeConfigId);
      const loopSubtaskThinkingMode = getSelectedLoopThinkingModeFromStore(store, cli, "subtask", loopSubtaskModel, activeConfigId);
      loopOptionsByCli[cli] = roleOptions;
      selectedLoopByCli[cli] = {
        main: loopMainModel,
        subtask: loopSubtaskModel,
      };
      if (loopMainThinkingMode || loopSubtaskThinkingMode) {
        selectedLoopThinkingByCli[cli] = {
          main: loopMainThinkingMode,
          subtask: loopSubtaskThinkingMode,
        };
      }
    } else if (cli === "opencode") {
      const openCodeRoleModels = normalizedStore.openCodeRoleModelsByConfigId[activeConfigId ?? ""];
      const openCodeMain = normalizeCliModelName(openCodeRoleModels?.main);
      const openCodeSubtask = normalizeCliModelName(openCodeRoleModels?.subtask);
      if (openCodeMain || openCodeSubtask) {
        selectedLoopByCli[cli] = {
          main: openCodeMain,
          subtask: openCodeSubtask,
        };
      }
    }
  }
  const optionalModelStateFields = {
    selectedLoopSubtaskCliByConfigId: normalizedStore.selectedLoopSubtaskCliByConfigId,
    selectedLoopFrontendCliByConfigId: normalizedStore.selectedLoopFrontendCliByConfigId,
    selectedLoopFullstackCliByConfigId: normalizedStore.selectedLoopFullstackCliByConfigId,
    selectedLoopSubtaskModeByConfigId: normalizedStore.selectedLoopSubtaskModeByConfigId,
    loopRoleExplicitModelByConfigId: normalizedStore.loopRoleExplicitModelByConfigId,
    selectedLoopFullstackThinkingByConfigId: normalizedStore.selectedLoopFullstackThinkingByConfigId,
    selectedLoopFrontendThinkingByConfigId: normalizedStore.selectedLoopFrontendThinkingByConfigId,
    loopFullstackRoleSeededByConfigId: normalizedStore.loopFullstackRoleSeededByConfigId,
  };
  return {
    selectedByCli,
    optionsByCli,
    managedByCli,
    ...(Object.keys(optionalModelStateFields.selectedLoopSubtaskCliByConfigId).length > 0
      ? { selectedLoopSubtaskCliByConfigId: { ...optionalModelStateFields.selectedLoopSubtaskCliByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.selectedLoopFrontendCliByConfigId).length > 0
      ? { selectedLoopFrontendCliByConfigId: { ...optionalModelStateFields.selectedLoopFrontendCliByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.selectedLoopFullstackCliByConfigId).length > 0
      ? { selectedLoopFullstackCliByConfigId: { ...optionalModelStateFields.selectedLoopFullstackCliByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.selectedLoopSubtaskModeByConfigId).length > 0
      ? { selectedLoopSubtaskModeByConfigId: { ...optionalModelStateFields.selectedLoopSubtaskModeByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.loopRoleExplicitModelByConfigId).length > 0
      ? { loopRoleExplicitModelByConfigId: { ...optionalModelStateFields.loopRoleExplicitModelByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.selectedLoopFullstackThinkingByConfigId).length > 0
      ? { selectedLoopFullstackThinkingByConfigId: { ...optionalModelStateFields.selectedLoopFullstackThinkingByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.selectedLoopFrontendThinkingByConfigId).length > 0
      ? { selectedLoopFrontendThinkingByConfigId: { ...optionalModelStateFields.selectedLoopFrontendThinkingByConfigId } }
      : {}),
    ...(Object.keys(optionalModelStateFields.loopFullstackRoleSeededByConfigId).length > 0
      ? { loopFullstackRoleSeededByConfigId: { ...optionalModelStateFields.loopFullstackRoleSeededByConfigId } }
      : {}),
    activeConfigIdByCli: resolvedActiveConfigIdByCli,
    ...(Object.keys(selectedLoopByCli).length > 0 ? { selectedLoopByCli } : {}),
    ...(Object.keys(selectedLoopThinkingByCli).length > 0 ? { selectedLoopThinkingByCli } : {}),
    ...(Object.keys(loopOptionsByCli).length > 0 ? { loopOptionsByCli } : {}),
  };
}

function errorToMessage(error: unknown): string {
  return error instanceof Error ? (error.message || String(error)) : String(error);
}
